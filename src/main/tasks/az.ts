import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import type { OperationRecord } from '../../shared/types'
import { runTool, type Launcher, type ToolOutput } from '../cli/run'
import { AppError } from '../git/app-error'
import { redactSecrets, safeDetail } from '../git/redact'
import { buildGhEnv } from '../github/cli'

/**
 * Azure CLI con su extensión `azure-devops`. La sesión y los tokens son suyos: Trama no los pide, no los lee y no los
 * guarda. Cada orden nombra su organización y lleva `--detect=false`: ni la carpeta ni lo que haya configurado eligen.
 */
export type AzLocation = { state: 'ready'; launcher: Launcher } | { state: 'missing' } | { state: 'unsafe' }
const TIMEOUT = 90_000

const isFile = (path: string): boolean => { try { return existsSync(path) && statSync(path).isFile() } catch { return false } }

/**
 * En Windows, `az` es un `az.cmd`. Lanzarlo pasa por el intérprete de órdenes, que da significado a `%`, `&` o `^`: Node lo
 * rechaza sin intérprete y Trama no lo va a usar. Lo que hace ese guion es llamar al Python que lleva al lado, así que se
 * llama directamente. Si no está donde lo ponen los instaladores de Microsoft, se dice en lugar de probar otra cosa.
 */
export function locateAz(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, file: (path: string) => boolean = isFile): AzLocation {
  const get = (name: string): string | undefined => env[Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase()) ?? '']
  const path = (get('PATH') ?? '').split(platform === 'win32' ? win32.delimiter : posix.delimiter)
  if (platform !== 'win32') {
    const found = [...path.filter((d) => d && posix.isAbsolute(d)).map((d) => posix.join(d, 'az')), '/opt/homebrew/bin/az', '/usr/local/bin/az', '/usr/bin/az'].find(file)
    return found ? { state: 'ready', launcher: { file: found, env: { PYTHONUTF8: '1' } } } : { state: 'missing' }
  }
  const dirs = path.map((d) => d.replace(/^"|"$/g, '')).filter((d) => d && win32.isAbsolute(d))
  for (const base of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) { const root = get(base); if (root) dirs.push(win32.join(root, 'Microsoft SDKs', 'Azure', 'CLI2', 'wbin')) }
  let seen = false
  for (const dir of dirs) {
    if (!['az.cmd', 'az.bat'].some((f) => file(win32.join(dir, f)))) continue
    seen = true
    // Los instaladores MSI y ZIP dejan Python una carpeta por encima; un entorno de pip, en la misma.
    const above = win32.join(dir, '..', 'python.exe')
    if (file(above)) return { state: 'ready', launcher: { file: above, prefix: ['-X', 'utf8', '-IBm', 'azure.cli'], env: { AZ_INSTALLER: 'MSI' } } }
    const beside = win32.join(dir, 'python.exe')
    if (file(beside)) return { state: 'ready', launcher: { file: beside, prefix: ['-X', 'utf8', '-m', 'azure.cli'], env: { AZ_INSTALLER: 'PIP' } } }
  }
  return { state: seen ? 'unsafe' : 'missing' }
}

/** Nada de lo de `gh` ni de Git, y ajustes que valen solo para esta orden: no se toca la configuración de nadie. */
export function buildAzEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(buildGhEnv(source)).filter(([k]) => !/^(GH_|GITHUB_|PYTHON)/i.test(k) && k.toUpperCase() !== 'CLICOLOR_FORCE'))
  return {
    ...env, NO_COLOR: '1', AZURE_CORE_NO_COLOR: 'true', AZURE_CORE_ONLY_SHOW_ERRORS: 'true', AZURE_CORE_COLLECT_TELEMETRY: 'false',
    // Sin esto, la primera orden de `boards` descargaría e instalaría la extensión.
    AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no'
  }
}

export interface AzOptions {
  env: NodeJS.ProcessEnv
  neutralDir: string
  locate?: (() => AzLocation) | undefined
  onRecord?: ((record: Omit<OperationRecord, 'id'>) => void) | undefined
}
/** `null`, la opción sola. `hide`, un valor que no se apunta en el registro. */
type Option = [name: string, value: string | null, hide?: 'hide']
interface Invoke { area: string; resource: string; route?: Record<string, string>; query?: Record<string, string>; method?: 'GET' | 'POST' | 'PATCH'; version: string; media?: string; body?: unknown }

export class AzureCli {
  #extension = 0
  #who: { at: number; name: Promise<string | null> } | null = null
  constructor(private readonly options: AzOptions) {
    // Si Trama se cerró a la fuerza en mitad de una orden, su archivo se quedó ahí. Solo hay una Trama a la vez.
    try { for (const name of readdirSync(options.neutralDir)) if (/^az-[A-Za-z0-9]{6}$/.test(name)) rmSync(join(options.neutralDir, name), { recursive: true, force: true }) } catch { /* todavía no existe */ }
  }

  find(): AzLocation { return this.options.locate ? this.options.locate() : locateAz(this.options.env) }
  #launcher(): Launcher {
    const at = this.find()
    if (at.state === 'ready') return at.launcher
    throw new AppError('AZ_MISSING', at.state === 'missing' ? 'No se encuentra Azure CLI.' : 'Azure CLI está instalado de una forma que Trama no puede lanzar con seguridad.', { detail: at.state })
  }

  async #run(words: string[], options: Option[], org: string | null, signal?: AbortSignal): Promise<ToolOutput> {
    const launcher = this.#launcher()
    const all: Option[] = [...options, ...(org === null ? [] : [['org', `https://dev.azure.com/${org}`], ['detect', 'false']] satisfies Option[]), ['output', 'json']]
    // `az` sustituye por el contenido de un archivo cualquier valor que empiece por `@`, también en `clave=valor`.
    for (const [name, value] of all) if (value !== null && /^(?:[^=]*=)?@/.test(value)) throw new AppError('BAD_REQUEST', `Azure CLI no admite un valor que empiece por @ (${name}).`)
    return runTool({
      launcher, args: [...words, ...all.map(([n, v]) => (v === null ? `--${n}` : `--${n}=${v}`))],
      shown: `az ${[...words, ...all.map(([n, v, hide]) => (v === null ? `--${n}` : `--${n}=${hide ? '…' : v}`))].join(' ')}`,
      where: org ? `dev.azure.com/${org}` : 'azure', cwd: this.options.neutralDir, env: buildAzEnv(this.options.env), timeout: TIMEOUT, signal, onRecord: this.options.onRecord,
      words: { slow: 'Azure no ha respondido a tiempo.', big: 'La respuesta de Azure es demasiado grande.', missing: 'No se ha podido ejecutar Azure CLI.', code: 'AZ_MISSING' }
    })
  }

  /** La extensión se mira en local: preguntar por ella no la instala. */
  async #needsExtension(signal?: AbortSignal): Promise<void> {
    if (Date.now() - this.#extension < 10 * 60_000) return
    const { code, stdout } = await this.#run(['extension', 'list'], [], null, signal)
    let list: unknown = null
    try { list = JSON.parse(stdout) } catch { /* otra cosa */ }
    if (code !== 0 || !Array.isArray(list) || !list.some((e) => (e as { name?: unknown }).name === 'azure-devops')) throw new AppError('AZ_EXTENSION', 'Azure CLI no tiene la extensión azure-devops.')
    this.#extension = Date.now()
  }

  /** Una orden de la extensión. Devuelve lo que diga en JSON, o null si no dice nada, que es como contesta «cero resultados». */
  async ask(org: string, words: string[], options: Option[], signal?: AbortSignal): Promise<unknown> {
    await this.#needsExtension(signal)
    return read(await this.#run(words, options, org, signal))
  }

  /** Recurso REST fijo a través de `az devops invoke`. El cuerpo va en un archivo privado que dura lo que la orden. */
  async invoke(org: string, r: Invoke, signal?: AbortSignal): Promise<unknown> {
    await this.#needsExtension(signal)
    const list = (name: string, values: Record<string, string> | undefined): Option[] => Object.entries(values ?? {}).map(([k, v]) => [name, `${k}=${v}`])
    // `az` espera los pares sueltos detrás de la opción; repetirla se queda con la última.
    const pairs = (name: string, values: Record<string, string> | undefined): string[] => { const all = list(name, values).map(([, v]) => v!); return all.length ? [`--${name}`, ...all] : [] }
    for (const v of [...Object.values(r.route ?? {}), ...Object.values(r.query ?? {})]) if (v.startsWith('@')) throw new AppError('BAD_REQUEST', 'Azure CLI no admite un valor que empiece por @.')
    let dir: string | null = null
    try {
      const file: Option[] = []
      if (r.body !== undefined) {
        dir = mkdtempSync(join(this.options.neutralDir, 'az-'))
        const path = join(dir, 'cuerpo.json')
        writeFileSync(path, JSON.stringify(r.body), { mode: 0o600, flag: 'wx' })
        file.push(['in-file', path, 'hide'], ['media-type', r.media ?? 'application/json'])
      }
      return read(await this.#run(['devops', 'invoke', ...pairs('route-parameters', r.route), ...pairs('query-parameters', r.query)], [['area', r.area], ['resource', r.resource], ['http-method', r.method ?? 'GET'], ['api-version', r.version], ...file], org, signal))
    } finally { if (dir) rmSync(dir, { recursive: true, force: true }) }
  }

  /**
   * La cuenta de `az login`, sin conexión. Con varias, la extensión prueba una tras otra y no dice cuál ha valido; con un
   * token personal en el entorno manda el token, y Trama no lo mira. En los dos casos la identidad queda como desconocida.
   */
  localAccount(): Promise<string | null> {
    if (buildAzEnv(this.options.env)['AZURE_DEVOPS_EXT_PAT']) return Promise.resolve(null)
    // Varios orígenes a la vez preguntan lo mismo: una sola orden. No se recuerda más, porque la cuenta puede cambiar.
    if (this.#who && Date.now() - this.#who.at < 3000) return this.#who.name
    const name = this.#account()
    const who = { at: Date.now(), name }
    this.#who = who
    name.catch(() => { if (this.#who === who) this.#who = null })
    return name
  }
  async #account(): Promise<string | null> {
    const { code, stdout } = await this.#run(['account', 'list'], [['all', null]], null)
    if (code !== 0) return null
    try {
      const names = new Set((JSON.parse(stdout) as { user?: { name?: unknown } }[]).map((a) => String(a.user?.name ?? '').toLowerCase()))
      const [only] = names
      return names.size === 1 && only ? only : null
    } catch { return null }
  }
}

function read({ code, stdout, stderr }: ToolOutput): unknown {
  if (code === 0) {
    if (stdout.trim() === '') return null
    try { return JSON.parse(stdout) as unknown } catch { throw new AppError('NETWORK', 'Azure ha contestado algo que no se entiende.') }
  }
  const text = safeDetail(redactSecrets(stderr.replace(/^(ERROR|WARNING): /gm, '')))
  const detail = text ? { detail: text } : {}
  if (/az devops login|run the login command|az login|TF400813|AADSTS|\b401\b|Unauthorized|token.*(expired|revoked)/i.test(stderr)) throw new AppError('AZURE_AUTH', 'Azure CLI no tiene una sesión que valga para esta organización.', detail)
  if (/misspelled or not recognized|requires the extension|not in the '.*' command group/i.test(stderr)) throw new AppError('AZ_EXTENSION', 'Azure CLI no tiene la extensión azure-devops.', detail)
  if (/Max retries|getaddrinfo|Name or service not known|NameResolution|Failed to establish|Connection (aborted|refused|reset)|ConnectionError|timed out|Temporary failure/i.test(stderr)) throw new AppError('NETWORK', 'No se ha podido hablar con Azure DevOps.', detail)
  if (/TF401232|TF401175|does not exist|VS800075|\b404\b/i.test(stderr)) throw new AppError('NOT_FOUND', 'Azure no lo encuentra, o tu cuenta no puede verlo.', detail)
  if (/TF237111|TF50309|VS403|permission|not authorized|\b403\b/i.test(stderr)) throw new AppError('AZURE_REJECTED', 'Tu cuenta no tiene permiso para eso en Azure.', detail)
  throw new AppError('AZURE_REJECTED', 'Azure no lo ha aceptado.', detail)
}
