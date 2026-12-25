import { existsSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, posix, win32 } from 'node:path'
import type { OperationRecord } from '../../shared/types'
import { runTool, type Launcher, type ToolOutput } from '../cli/run'
import { AppError } from '../git/app-error'
import { redactSecrets, safeDetail } from '../git/redact'

/**
 * GitHub CLI como único camino a la API. La sesión y el token son suyos: Trama no los pide, no los lee y no los guarda.
 * Siempre contra github.com, sin intérprete, con los argumentos separados y el contenido por la entrada estándar.
 */
export type GhLauncher = Launcher
export type GhMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'
export interface ApiResult { status: number; body: unknown }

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
  async api(gh: GhLauncher, method: GhMethod, endpoint: string, body?: unknown, signal?: AbortSignal): Promise<ApiResult> {
    const args = ['api', '--hostname', 'github.com', '--method', method, endpoint, ...(body === undefined ? [] : ['--input', '-'])]
    const { code, stdout, stderr } = await this.run(gh, args, body === undefined ? undefined : JSON.stringify(body), signal)
    let parsed: unknown = null
    try { parsed = JSON.parse(stdout) } catch { /* sin cuerpo o con otra cosa */ }
    if (code === 0) return { status: method === 'POST' ? 201 : 200, body: parsed }
    const status = /\(HTTP (\d{3})\)/.exec(stderr)?.[1]
    if (status) return { status: Number(status), body: parsed }
    if (code === 4 || /gh auth login|not logged in|authentication (required|token)/i.test(stderr)) return { status: 401, body: null }
    const detail = safeDetail(redactSecrets(stderr))
    throw new AppError('NETWORK', 'No se ha podido hablar con GitHub.', { ...(detail ? { detail } : {}) })
  }

  /** Una orden de `gh` con sus argumentos. Los textos van siempre por la entrada: lo que hay aquí queda en el registro. */
  run(gh: GhLauncher, args: string[], stdin?: string, signal?: AbortSignal): Promise<ToolOutput> {
    return runTool({
      launcher: gh, args, shown: `gh ${args.join(' ')}`, where: 'github.com', cwd: this.options.neutralDir, env: buildGhEnv(this.options.env), stdin, timeout: TIMEOUT, signal, onRecord: this.options.onRecord,
      words: { slow: 'GitHub no ha respondido a tiempo.', big: 'La respuesta de GitHub es demasiado grande.', missing: 'No se ha podido ejecutar GitHub CLI.', code: 'GH_MISSING' }
    })
  }

  /**
   * La cuenta activa según la configuración de `gh`, sin preguntar a GitHub. Con un token en el entorno manda ese token, y
   * de quién es no se sabe sin conexión.
   */
  async localLogin(gh: GhLauncher, signal?: AbortSignal): Promise<string | null> {
    const env = buildGhEnv(this.options.env)
    if (['GH_TOKEN', 'GITHUB_TOKEN'].some((k) => env[k])) return null
    const { code, stdout } = await this.run(gh, ['config', 'get', '--host', 'github.com', 'user'], undefined, signal)
    const login = stdout.trim()
    return code === 0 && /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(login) ? login : null
  }
}
