import { spawn, type ChildProcess } from 'node:child_process'
import { basename, join } from 'node:path'
import { AppError } from './app-error'
import { redactArgs } from './redact'
import type { OperationRecord } from '../../shared/types'

export type GitKind = 'read' | 'write' | 'transport'

export interface OutputLimits {
  maxBytes: number
  maxLines?: number
  maxLineBytes?: number
}
export type LimitHit = 'bytes' | 'lines' | 'line-length'

export interface GitRequest {
  cwd: string
  args: string[]
  kind?: GitKind
  stdin?: Buffer | string
  signal?: AbortSignal
  timeoutMs?: number
  env?: Record<string, string>
  limits?: OutputLimits
  /** `check-ignore` no admite `--literal-pathspecs`. Quien lo quita antepone `./` a cada ruta, que la hace literal igualmente. */
  prefixedPaths?: boolean
  /** Lecturas de sondeo que no aportan nada al registro visible. */
  quiet?: boolean
  /** Fragmentos de stderr en directo, para el progreso de los transportes. */
  onStderr?: (chunk: string) => void
}

export interface GitResult {
  code: number
  stdout: Buffer
  stderr: string
  limit: LimitHit | null
}

export interface GitStream {
  stdout: AsyncGenerator<Buffer, void, void>
  /** Resuelve al cerrar el proceso. */
  done: Promise<{ code: number | null; stderr: string }>
  cancel: () => void
}

/** Un Git al que se le habla por su entrada. Si Trama muere, la entrada se cierra y Git deshace lo que tuviera a medias. */
export interface GitDialog {
  /** Resuelve a true cuando la salida contiene `text`, y a false si Git termina antes. */
  until: (text: string) => Promise<boolean>
  /** Otra orden para el mismo Git. Sin ella, al cerrar no llega a hacer lo que tuviera preparado. */
  send: (text: string) => void
  close: () => Promise<{ code: number | null; stderr: string }>
}

const READ_TIMEOUT = 60_000
const STDERR_MAX = 64 * 1024
/** Un demonio de fsmonitor o un hook pueden heredar las tuberías y mantenerlas abiertas. */
const PIPE_GRACE = 2_000

export interface RunnerOptions {
  executable: string
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  onRecord?: (record: Omit<OperationRecord, 'id'>) => void
}

export class GitRunner {
  readonly executable: string
  readonly #env: NodeJS.ProcessEnv
  readonly #platform: NodeJS.Platform
  readonly #onRecord: RunnerOptions['onRecord']
  readonly #active = new Set<ChildProcess>()

  constructor(options: RunnerOptions) {
    this.executable = options.executable
    this.#env = options.env
    this.#platform = options.platform ?? process.platform
    this.#onRecord = options.onRecord
  }

  get activeCount(): number {
    return this.#active.size
  }

  argv(kind: GitKind, args: string[], prefixedPaths = false): string[] {
    const base = ['--no-pager', ...(prefixedPaths ? [] : ['--literal-pathspecs'])]
    if (kind === 'read') base.push('--no-optional-locks', '--no-lazy-fetch')
    return [...base, ...args]
  }

  /** Ejecuta Git y devuelve el código de salida. Quien llama decide qué códigos son un fallo. */
  run(request: GitRequest): Promise<GitResult> {
    const kind = request.kind ?? 'read'
    const args = this.argv(kind, request.args, request.prefixedPaths)
    const timeoutMs = request.timeoutMs ?? (kind === 'read' ? READ_TIMEOUT : 0)
    const startedAt = Date.now()
    const t0 = performance.now()

    return new Promise<GitResult>((resolve, reject) => {
      if (request.signal?.aborted) {
        reject(new AppError('CANCELLED', 'Operación cancelada.'))
        return
      }
      const chunks: Buffer[] = []
      let stderr = ''
      let stderrBytes = 0
      let bytes = 0
      let lines = 0
      let lineBytes = 0
      let limit: LimitHit | null = null
      let settled = false
      let stopReason: 'cancelled' | 'timeout' | null = null
      let exitCode: number | null = null
      let timer: NodeJS.Timeout | undefined
      let grace: NodeJS.Timeout | undefined

      let child: ChildProcess
      try {
        child = this.#spawn(request, args)
      } catch (error) {
        reject(this.#spawnError(error))
        return
      }

      const finish = (error: AppError | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(grace)
        request.signal?.removeEventListener('abort', onAbort)
        this.#active.delete(child)
        const outcome = stopReason ?? (error || (exitCode !== 0 && limit === null) ? 'failed' : 'ok')
        if (!request.quiet) {
          this.#onRecord?.({
            at: startedAt,
            kind,
            folder: basename(request.cwd),
            command: redactArgs(request.args),
            ms: Math.round(performance.now() - t0),
            outcome,
            exitCode
          })
        }
        if (error) reject(error)
        else resolve({ code: exitCode ?? -1, stdout: Buffer.concat(chunks, bytes), stderr, limit })
      }
      const stop = (reason: 'cancelled' | 'timeout'): void => {
        if (settled || stopReason) return
        stopReason = reason
        this.kill(child)
      }
      const onAbort = (): void => stop('cancelled')
      request.signal?.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs > 0) timer = setTimeout(() => stop('timeout'), timeoutMs)

      const end = (): void => {
        if (stopReason === 'cancelled') finish(new AppError('CANCELLED', 'Operación cancelada.'))
        else if (stopReason === 'timeout')
          finish(new AppError('TIMEOUT', 'Git no ha respondido a tiempo. Puedes volver a intentarlo.'))
        else finish(null)
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        if (limit !== null) return
        if (request.limits) {
          const hit = checkLimits(chunk, request.limits, { bytes, lines, lineBytes })
          if (hit.limit) {
            limit = hit.limit
            this.kill(child)
            return
          }
          lines = hit.lines
          lineBytes = hit.lineBytes
        }
        chunks.push(chunk)
        bytes += chunk.length
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        request.onStderr?.(text)
        if (stderrBytes < STDERR_MAX) stderr += text
        stderrBytes += chunk.length
      })
      child.on('error', (error) => finish(this.#spawnError(error)))
      child.on('exit', (code) => {
        exitCode = code
        grace = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
          end()
        }, PIPE_GRACE)
      })
      child.on('close', (code) => {
        exitCode = code
        end()
      })
      if (request.stdin !== undefined && child.stdin) {
        // Git puede cerrar stdin antes de leerlo entero; el código de salida ya cuenta lo ocurrido.
        child.stdin.on('error', () => undefined)
        child.stdin.end(request.stdin)
      }
    })
  }

  /** Lectura incremental con control de flujo: el proceso se detiene si nadie consume. */
  stream(request: GitRequest): GitStream {
    const args = this.argv('read', request.args)
    const startedAt = Date.now()
    const t0 = performance.now()
    let child: ChildProcess
    try {
      child = this.#spawn(request, args)
    } catch (error) {
      throw this.#spawnError(error)
    }
    let stderr = ''
    let cancelled = false
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < STDERR_MAX) stderr += chunk.toString('utf8')
    })
    let failure: AppError | null = null
    const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
      let settled = false
      const settle = (code: number | null): void => {
        if (settled) return
        settled = true
        this.#active.delete(child)
        this.#onRecord?.({
          at: startedAt,
          kind: 'read',
          folder: basename(request.cwd),
          command: redactArgs(request.args),
          ms: Math.round(performance.now() - t0),
          outcome: cancelled ? 'cancelled' : code === 0 ? 'ok' : 'failed',
          exitCode: code
        })
        resolve({ code, stderr })
      }
      child.on('error', (error) => {
        failure = this.#spawnError(error)
        settle(null)
      })
      child.on('close', (code) => settle(code))
    })
    const stdout = child.stdout
    const kill = (): void => {
      if (cancelled) return
      cancelled = true
      stdout?.destroy()
      this.kill(child)
    }
    async function* read(): AsyncGenerator<Buffer, void, void> {
      if (!stdout) return
      try {
        for await (const chunk of stdout) yield chunk as Buffer
      } catch (error) {
        if (!cancelled) throw error
      }
      if (failure) throw failure
    }
    return { stdout: read(), done, cancel: kill }
  }

  /** Arranca un Git que se queda esperando órdenes. Quien llama tiene que cerrarlo siempre. */
  dialog(request: GitRequest & { stdin: string }): GitDialog {
    let child: ChildProcess
    try {
      child = this.#spawn(request, this.argv(request.kind ?? 'write', request.args))
    } catch (error) {
      throw this.#spawnError(error)
    }
    let stdout = ''
    let stderr = ''
    let wake = (): void => undefined
    const done = new Promise<number | null>((resolve) => {
      child.on('error', () => resolve(null))
      child.on('close', (code) => resolve(code))
    }).then((code) => { this.#active.delete(child); return code })
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('latin1'); wake() })
    child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_MAX) })
    child.stdin?.on('error', () => undefined)
    child.stdin?.write(request.stdin)
    return {
      until: async (text) => {
        for (let over = false; ;) {
          if (stdout.includes(text)) return true
          if (over) return false
          over = await Promise.race([done.then(() => true), new Promise<boolean>((resolve) => { wake = () => resolve(false) })])
        }
      },
      send: (text) => { child.stdin?.write(text) },
      close: async () => { child.stdin?.end(); return { code: await done, stderr } }
    }
  }

  kill(child: ChildProcess): void {
    if (child.exitCode !== null || child.signalCode !== null) return
    if (this.#platform === 'win32' && child.pid) {
      // `cmd\git.exe` es un lanzador: hay que terminar también al proceso real que creó.
      const root = process.env['SystemRoot'] ?? 'C:\\Windows'
      const killer = spawn(join(root, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => child.kill())
      return
    }
    child.kill('SIGTERM')
  }

  /** Cierra las lecturas que sigan abiertas al salir de la aplicación. */
  killAll(): void {
    for (const child of this.#active) this.kill(child)
  }

  #spawn(request: GitRequest, args: string[]): ChildProcess {
    const child = spawn(this.executable, args, {
      cwd: request.cwd,
      env: request.env ? { ...this.#env, ...request.env } : this.#env,
      shell: false,
      windowsHide: true,
      stdio: [request.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
    })
    this.#active.add(child)
    return child
  }

  #spawnError(error: unknown): AppError {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR')
      return new AppError('ACCESS_LOST', 'No se puede abrir la carpeta del repositorio o el ejecutable de Git.', { cause: error })
    if (code === 'EACCES' || code === 'EPERM')
      return new AppError('PERMISSION_DENIED', 'El sistema ha denegado el acceso al ejecutar Git.', { cause: error })
    return new AppError('GIT_FAILED', 'No se ha podido iniciar Git.', { cause: error })
  }
}

function checkLimits(
  chunk: Buffer,
  limits: OutputLimits,
  seen: { bytes: number; lines: number; lineBytes: number }
): { limit: LimitHit | null; lines: number; lineBytes: number } {
  let { lines, lineBytes } = seen
  if (seen.bytes + chunk.length > limits.maxBytes) return { limit: 'bytes', lines, lineBytes }
  let from = 0
  for (;;) {
    const at = chunk.indexOf(10, from)
    const end = at < 0 ? chunk.length : at
    lineBytes += end - from
    if (limits.maxLineBytes !== undefined && lineBytes > limits.maxLineBytes)
      return { limit: 'line-length', lines, lineBytes }
    if (at < 0) break
    lines++
    lineBytes = 0
    if (limits.maxLines !== undefined && lines > limits.maxLines) return { limit: 'lines', lines, lineBytes }
    from = at + 1
  }
  return { limit: null, lines, lineBytes }
}
