import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, posix, win32 } from 'node:path'
import type { OperationRecord } from '../../shared/types'
import { AppError } from '../git/app-error'
import { redactSecrets, safeDetail } from '../git/redact'

/**
 * GitHub CLI como único camino a la API. La sesión y el token son suyos: Trama no los pide, no los lee y no los guarda.
 * Siempre contra github.com, sin intérprete, con los argumentos separados y el contenido por la entrada estándar.
 */
export interface GhLauncher { file: string; prefix?: string[]; env?: Record<string, string> }
export interface ApiResult { status: number; body: unknown }

const MAX = 32 * 1024 * 1024
const TIMEOUT = 30_000

/** Solo rutas absolutas: nunca se ejecuta un `gh` que esté en la carpeta del repositorio. */
export function locateGh(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): GhLauncher | null {
  const get = (name: string): string | undefined => env[Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase()) ?? '']
  const path = (get('PATH') ?? '').split(platform === 'win32' ? ';' : delimiter)
  const out: string[] = []
  if (platform === 'win32') {
    for (const entry of path) { const dir = entry.replace(/^"|"$/g, ''); if (dir && win32.isAbsolute(dir)) out.push(win32.join(dir, 'gh.exe')) }
    for (const base of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) { const root = get(base); if (root) out.push(win32.join(root, 'GitHub CLI', 'gh.exe')) }
    const local = get('LOCALAPPDATA')
    if (local) out.push(win32.join(local, 'Programs', 'GitHub CLI', 'gh.exe'), win32.join(local, 'Microsoft', 'WinGet', 'Links', 'gh.exe'))
  } else {
    for (const dir of path) if (dir && isAbsolute(dir)) out.push(posix.join(dir, 'gh'))
    out.push('/opt/homebrew/bin/gh', '/usr/local/bin/gh')
  }
  const file = out.find((p) => { try { return existsSync(p) && statSync(p).isFile() } catch { return false } })
  return file ? { file } : null
}

const AI_SECRET = /^(ANTHROPIC|OPENAI|CLAUDE|GEMINI|GOOGLE_AI|MISTRAL|COHERE|GROQ|XAI|DEEPSEEK|AZURE_OPENAI)(_|$)/i
/** `gh` necesita su configuración, el proxy y, si el usuario la usa, su variable de token. Nada de Git ni de otros servicios. */
export function buildGhEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    const upper = key.toUpperCase()
    if (value === undefined || AI_SECRET.test(upper) || upper.startsWith('GIT_')) continue
    // Cambiarían de servidor o de repositorio, o escribirían las peticiones enteras en la salida.
    if (['GH_HOST', 'GH_REPO', 'GH_DEBUG', 'DEBUG', 'GH_FORCE_TTY', 'CLICOLOR_FORCE', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].includes(upper)) continue
    env[key] = value
  }
  return { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', NO_COLOR: '1' }
}

export interface GithubOptions {
  env: NodeJS.ProcessEnv
  /** Directorio neutro: `gh` no debe leer nada del repositorio abierto. */
  neutralDir: string
  /** Lo sustituyen las pruebas. En producción se busca en cada revisión: puede instalarse con Trama abierta. */
  locate?: () => GhLauncher | null
  onRecord?: (record: Omit<OperationRecord, 'id'>) => void
}

export class GithubCli {
  constructor(private readonly options: GithubOptions) {}

  find(): GhLauncher | null { return this.options.locate ? this.options.locate() : locateGh(this.options.env) }

  /**
   * Una petición. Si GitHub contesta, devuelve su código aunque sea un error. Si no se sabe si contestó, falla con
   * `NETWORK`, `TIMEOUT` o `CANCELLED`, y quien llama decide si lo que pidió puede haberse hecho.
   */
  async api(gh: GhLauncher, method: 'GET' | 'POST', endpoint: string, body?: unknown, signal?: AbortSignal): Promise<ApiResult> {
    const args = ['api', '--hostname', 'github.com', '--method', method, endpoint, ...(body === undefined ? [] : ['--input', '-'])]
    const { code, stdout, stderr } = await this.#run(gh, args, body === undefined ? undefined : JSON.stringify(body), signal)
    let parsed: unknown = null
    try { parsed = JSON.parse(stdout) } catch { /* sin cuerpo o con otra cosa */ }
    if (code === 0) return { status: method === 'POST' ? 201 : 200, body: parsed }
    const status = /\(HTTP (\d{3})\)/.exec(stderr)?.[1]
    if (status) return { status: Number(status), body: parsed }
    if (code === 4 || /gh auth login|not logged in|authentication (required|token)/i.test(stderr)) return { status: 401, body: null }
    const detail = safeDetail(redactSecrets(stderr))
    throw new AppError('NETWORK', 'No se ha podido hablar con GitHub.', { ...(detail ? { detail } : {}) })
  }

  #run(gh: GhLauncher, args: string[], stdin: string | undefined, signal: AbortSignal | undefined): Promise<{ code: number; stdout: string; stderr: string }> {
    const at = Date.now()
    const t0 = performance.now()
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new AppError('CANCELLED', 'Operación cancelada.')); return }
      const child = spawn(gh.file, [...(gh.prefix ?? []), ...args], { cwd: this.options.neutralDir, env: { ...buildGhEnv(this.options.env), ...gh.env }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      const chunks: Buffer[] = []
      let bytes = 0
      let stderr = ''
      let why: AppError | null = null
      const stop = (error: AppError): void => { why ??= error; child.kill('SIGKILL') }
      const onAbort = (): void => stop(new AppError('CANCELLED', 'Operación cancelada.'))
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => stop(new AppError('TIMEOUT', 'GitHub no ha respondido a tiempo.')), TIMEOUT)
      const done = (code: number | null, error?: AppError): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        const failed = error ?? why
        this.options.onRecord?.({
          at, kind: 'transport', folder: 'github.com', command: `gh ${args.join(' ')}`, ms: Math.round(performance.now() - t0), exitCode: code,
          outcome: failed?.code === 'CANCELLED' ? 'cancelled' : failed?.code === 'TIMEOUT' ? 'timeout' : failed || code !== 0 ? 'failed' : 'ok'
        })
        if (failed) reject(failed)
        else resolve({ code: code ?? -1, stdout: Buffer.concat(chunks).toString('utf8'), stderr })
      }
      child.stdout.on('data', (c: Buffer) => { bytes += c.length; if (bytes > MAX) stop(new AppError('NETWORK', 'La respuesta de GitHub es demasiado grande.')); else chunks.push(c) })
      child.stderr.on('data', (c: Buffer) => { if (stderr.length < 64 * 1024) stderr += c.toString('utf8') })
      child.on('error', (cause) => done(null, new AppError('GH_MISSING', 'No se ha podido ejecutar GitHub CLI.', { cause })))
      child.on('close', (code) => done(code))
      child.stdin.on('error', () => undefined)
      child.stdin.end(stdin ?? '')
    })
  }
}
