import { homedir, userInfo } from 'node:os'
import type { ConnectionCause, ConnectionCheck } from '../../shared/types'
import { AppError } from './app-error'
import type { GitRunner } from './exec'
import { safeDetail } from './redact'
import { transportOf } from './remote-url'
import type { RemoteConfig, TransportOptions } from './remotes'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Por qué no se ha podido hablar con un remoto, a partir de lo que dicen Git, curl y SSH. Cada causa se arregla en un
 * sitio distinto: confundir «no existe» con «no tienes permiso» hace perder la tarde.
 */
export type Cause = ConnectionCause

const SIGNS: [Cause, RegExp][] = [
  ['protocol', /transport '.*' not allowed/i],
  ['no-tool', /'remote-https?' is not a git command|cannot run ssh|ssh: (command )?not found|ssh'?: No such file|unable to find remote helper/i],
  ['protected', /protected branch|GH006|GH013|repository rule violations|TF402455|pushes to this branch are not permitted/i],
  ['host-key', /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i],
  ['proxy', /Could not resolve proxy|from proxy after CONNECT|CONNECT tunnel failed|proxy authentication required/i],
  ['dns', /Could not resolve host(name)?|Name or service not known|nodename nor servname|Temporary failure in name resolution|No such host is known/i],
  ['tls', /SSL certificate problem|certificate verif|SSL_ERROR|schannel|self.signed certificate|unable to get local issuer|TLS connect error/i],
  ['auth-ssh', /Permission denied \(|Too many authentication failures|no matching host key type/i],
  ['forbidden', /Permission to \S+ denied to|ERROR: Permission to|You are not allowed to (push|upload|access)|TF401027|needs? the following permission|write access to repository not granted|deploy key.*read.only|requested URL returned error: 403|HTTP 403/i],
  ['auth-https', /Authentication failed|could not read (Username|Password)|terminal prompts disabled|HTTP 401|requested URL returned error: 401|Invalid username or/i],
  ['not-found', /repository '.*' (not found|does not exist)|Repository not found|does not appear to be a git repository|requested URL returned error: 404|TF401019|could not be found or you don't have permission/i],
  ['timeout', /timed out/i],
  ['refused', /Connection refused|Failed to connect|No route to host|Network is unreachable|Couldn't connect to server/i],
  ['hook', /pre-receive hook declined|hook declined/i],
  ['cut', /Connection reset|early EOF|RPC failed|unexpected disconnect|Connection closed by|the remote end hung up|Could not read from remote repository|SSL|TLS/i]
]
export const causeOf = (stderr: string): Cause | null => SIGNS.find(([, sign]) => sign.test(stderr))?.[0] ?? null

const PUBLIC = /^(?:github\.com|ssh\.github\.com|gitlab\.com|bitbucket\.org|(?:ssh\.|vs-ssh\.)?(?:dev\.azure\.com|visualstudio\.com)|codeberg\.org)$/i
export const hostOf = (url: string): string => /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^:/]+)/i.exec(url)?.[1] ?? /^(?:[^@\s/]+@)?([^:/\s]+):/.exec(url)?.[1] ?? ''

/** Para pegar en una incidencia: sin servidores propios, rutas, cuentas ni nombres de repositorio. */
export function anonymize(text: string, urls: string[], root: string): string {
  let out = safeDetail(text, 3000) ?? ''
  const hide = (what: string, as: string): void => { if (what.length > 1) out = out.replaceAll(what, as) }
  for (const url of urls) {
    const host = hostOf(url)
    const path = (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*\/?/i, '') : url.replace(/^[^:]*:/, '')).replace(/\.git\/?$/, '').replace(/^\/+|\/+$/g, '')
    hide(path, '‹repositorio›')
    if (!PUBLIC.test(host)) hide(host, '‹servidor›')
  }
  hide(root, '‹carpeta›')
  hide(homedir(), '‹inicio›')
  let user = ''
  try { user = userInfo().username } catch { /* Sin nombre de usuario no hay nada que ocultar. */ }
  return out
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '‹ip›')
    .replace(/[^\s@'"<>()]+@(?=[\w‹.-])/g, '‹cuenta›@')
    .replace(/(Permission to )\S+( denied to )[^\s.]+/gi, '$1‹repositorio›$2‹cuenta›')
    .replace(/SHA256:\S+/g, '‹huella›')
    .replace(/(?:\/(?:home|Users)\/|[A-Z]:\\Users\\)[^\s/\\'"]+/g, '‹inicio›')
    .replace(user.length > 2 ? new RegExp(`\\b${user.replace(/[^\w]/g, '\\$&')}\\b`, 'g') : /(?!)/g, '‹cuenta›')
}

/**
 * Comprobación que se pide a propósito. Leer consulta las ramas del servidor. Publicar hace el saludo de un envío y se
 * detiene antes de enviar nada (`--dry-run`): dice si la cuenta puede escribir, no si una regla protege la rama.
 */
export async function checkConnection(runner: GitRunner, repo: Repo, state: RepoState, config: RemoteConfig, what: 'read' | 'write', request: object, options: TransportOptions): Promise<ConnectionCheck> {
  const url = what === 'write' ? (config.pushUrl ?? config.fetchUrl) : config.fetchUrl
  const transport = transportOf(url)
  const base = { remote: config.name, what, transport: transport === 'https' || transport === 'ssh' ? transport : 'other', host: hostOf(url) } as const
  const oid = state.status.oid
  if (what === 'write' && oid === null) throw new AppError('NO_COMMITS', 'Hace falta al menos un commit para comprobar si se puede publicar.')
  const ref = state.head.kind === 'branch' ? state.head.ref : 'refs/heads/main'
  const started = Date.now()
  const r = await runner.run({
    cwd: repo.root, ...request, timeoutMs: 45_000, ...(options.signal ? { signal: options.signal } : {}),
    args: what === 'read' ? ['ls-remote', '--symref', '--', config.name, 'HEAD'] : ['push', '--dry-run', '--porcelain', '--no-verify', '--no-follow-tags', '--no-recurse-submodules', '--', config.name, `${oid!}:${ref}`]
  }).catch((error: unknown) => { if (error instanceof AppError && error.code === 'TIMEOUT') return { code: -1, stdout: Buffer.alloc(0), stderr: 'Connection timed out', limit: null }; throw error })
  const text = r.stdout.toString('utf8')
  const done = { ...base, ms: Date.now() - started }
  // Que rechace el avance significa que ha mirado la rama: la cuenta puede escribir.
  const refused = what === 'write' && /^!\t/m.test(text) && /rejected/.test(text)
  if (r.code === 0 || refused) {
    const there = /^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(text)?.[1] ?? null
    const here = state.refs.find((x) => x.ref === `refs/remotes/${config.name}/HEAD`)?.symref.replace(`refs/remotes/${config.name}/`, '') ?? null
    return { ...done, ok: true, cause: null, principal: there === null ? null : { there: there.slice(11), here, same: here === there.slice(11) }, report: '' }
  }
  return { ...done, ok: false, cause: causeOf(r.stderr), principal: null, report: anonymize(r.stderr, [config.fetchUrl, ...(config.pushUrl ? [config.pushUrl] : [])], repo.root) }
}
