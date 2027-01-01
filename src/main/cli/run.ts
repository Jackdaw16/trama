import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { OperationRecord } from '../../shared/types'
import { AppError } from '../git/app-error'

/**
 * Lanza una herramienta del proveedor, `gh` o `az`. Siempre un ejecutable con ruta absoluta y los argumentos en lista,
 * sin intérprete, en un directorio neutro, con límite de tiempo y de tamaño.
 */
/** `verbatim`: la línea ya va montada para cmd.exe y Node no debe entrecomillarla otra vez. */
export interface Launcher { file: string; prefix?: string[]; env?: Record<string, string>; verbatim?: boolean }
export interface ToolOutput { code: number; stdout: string; stderr: string }
export interface ToolRequest {
  launcher: Launcher
  args: string[]
  /** Lo que se apunta en el registro. Sin texto de nadie: ni títulos ni descripciones. */
  shown: string
  where: string
  cwd: string
  env: NodeJS.ProcessEnv
  stdin?: string | undefined
  timeout: number
  signal?: AbortSignal | undefined
  onRecord?: ((record: Omit<OperationRecord, 'id'>) => void) | undefined
  words: { slow: string; big: string; missing: string; code: 'GH_MISSING' | 'AZ_MISSING' | 'TOOL_MISSING' }
}
const MAX = 32 * 1024 * 1024

/** `az` es un guion que arranca Python: hay que terminar el grupo entero, o el hijo seguiría hablando con el servidor. */
function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    const root = process.env['SystemRoot'] ?? 'C:\\Windows'
    spawn(join(root, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill('SIGKILL'))
    return
  }
  try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
}

export function runTool(r: ToolRequest): Promise<ToolOutput> {
  const at = Date.now()
  const t0 = performance.now()
  return new Promise((resolve, reject) => {
    if (r.signal?.aborted) { reject(new AppError('CANCELLED', 'Operación cancelada.')); return }
    const child = spawn(r.launcher.file, [...(r.launcher.prefix ?? []), ...r.args], {
      cwd: r.cwd, env: { ...r.env, ...r.launcher.env }, shell: false, windowsHide: true, windowsVerbatimArguments: r.launcher.verbatim === true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
    })
    const chunks: Buffer[] = []
    const errors: Buffer[] = []
    let bytes = 0
    let errorBytes = 0
    let why: AppError | null = null
    const stop = (error: AppError): void => { why ??= error; killTree(child) }
    const onAbort = (): void => stop(new AppError('CANCELLED', 'Operación cancelada.'))
    r.signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => stop(new AppError('TIMEOUT', r.words.slow)), r.timeout)
    const done = (code: number | null, error?: AppError): void => {
      clearTimeout(timer)
      r.signal?.removeEventListener('abort', onAbort)
      const failed = error ?? why
      r.onRecord?.({
        at, kind: 'transport', folder: r.where, command: r.shown, ms: Math.round(performance.now() - t0), exitCode: code,
        outcome: failed?.code === 'CANCELLED' ? 'cancelled' : failed?.code === 'TIMEOUT' ? 'timeout' : failed || code !== 0 ? 'failed' : 'ok'
      })
      if (failed) reject(failed)
      else resolve({ code: code ?? -1, stdout: Buffer.concat(chunks).toString('utf8'), stderr: Buffer.concat(errors).toString('utf8') })
    }
    child.stdout.on('data', (c: Buffer) => { bytes += c.length; if (bytes > MAX) stop(new AppError('NETWORK', r.words.big)); else chunks.push(c) })
    child.stderr.on('data', (c: Buffer) => { if (errorBytes < 64 * 1024) { errorBytes += c.length; errors.push(c) } })
    child.on('error', (cause) => done(null, new AppError(r.words.code, r.words.missing, { cause })))
    child.on('close', (code) => done(code))
    child.stdin.on('error', () => undefined)
    child.stdin.end(r.stdin ?? '')
  })
}
