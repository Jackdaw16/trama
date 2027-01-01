import { copyFile, lstat, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IgnoreOutcome, IgnorePlan, IgnoreRequest } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { newFileReason } from './discard'
import type { GitRunner } from './exec'
import { decodePath, splitNul } from './nul-split'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { entryKey, readState, type RepoState } from './state'

/**
 * Añadir reglas al `.gitignore` de la raíz. Qué oculta de verdad lo dice Git, antes y después: antes, sobre una copia
 * de los `.gitignore` con la regla ya puesta; después, sobre los de verdad. Nunca se prepara el archivo, no se toca lo
 * que ya tenía y no se deja de seguir nada.
 */
export interface IgnoreRecord { plan: IgnorePlan; createdAt: number; before: Buffer | null; added: string[]; keys: string[] }

const FILE = '.gitignore'
const SAMPLE = 200

/** Un nombre literal dentro de una regla: sin comodines, sin negación y sin que se pierdan los espacios del final. */
export const escapeRule = (path: string): string => path.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, (s) => '\\ '.repeat(s.length))

export function rulesFor(paths: string[], scope: 'file' | 'folder' | 'extension'): string[] {
  const out = new Set<string>()
  for (const path of paths) {
    const at = path.lastIndexOf('/')
    const name = path.slice(at + 1)
    if (scope === 'file') out.add(`/${escapeRule(path)}`)
    else if (scope === 'folder') { if (at > 0) out.add(`/${escapeRule(path.slice(0, at))}/`) } else {
      const dot = name.lastIndexOf('.')
      if (dot > 0 && dot < name.length - 1) out.add(`*${escapeRule(name.slice(dot))}`)
    }
  }
  return [...out]
}

/** Regla efectiva por ruta. `rule` empieza por `!` cuando la vuelve a incluir; null si ninguna la nombra. */
interface Match { path: string; where: string; line: number; rule: string }
async function check(runner: GitRunner, repo: Repo, paths: string[], tree?: string): Promise<Map<string, Match>> {
  const out = new Map<string, Match>()
  if (paths.length === 0) return out
  const r = await runner.run({
    cwd: tree ?? repo.root, quiet: true, prefixedPaths: true, args: ['check-ignore', '--verbose', '--non-matching', '-z', '--no-index', '--stdin'],
    stdin: Buffer.from(paths.map((p) => `./${p}\0`).join(''), 'utf8'), ...(tree ? { env: { GIT_DIR: repo.gitDir, GIT_WORK_TREE: tree } } : {})
  })
  if (r.code > 1) throw classifyFailure(r, 'Git no ha podido comprobar la regla.')
  const f = splitNul(r.stdout).map((b) => decodePath(b).text)
  for (let i = 0; i + 3 < f.length; i += 4) if (f[i + 2]) out.set(f[i + 3]!.slice(2), { path: f[i + 3]!.slice(2), where: f[i]!, line: Number(f[i + 1]), rule: f[i + 2]! })
  return out
}
const hidden = (m: Match | undefined): boolean => m !== undefined && !m.rule.startsWith('!')
/** De estas rutas, las que Git dejaría de enseñar si no estuvieran en el índice. */
export const unseen = async (runner: GitRunner, repo: Repo, paths: string[]): Promise<string[]> => { const rules = await check(runner, repo, paths); return paths.filter((p) => hidden(rules.get(p))) }

async function readRules(repo: Repo): Promise<Buffer | null> {
  const path = join(repo.root, FILE)
  const info = await lstat(path).catch(() => null)
  if (info === null) return null
  // Git tampoco sigue un `.gitignore` que sea un enlace.
  if (!info.isFile()) throw new AppError('UNSUPPORTED_FILE', `El ${FILE} de la raíz no es un archivo ordinario. Edítalo a mano.`)
  if (info.size > 4 * 1024 * 1024) throw new AppError('UNSUPPORTED_FILE', `El ${FILE} de la raíz es demasiado grande para editarlo desde aquí.`)
  return readFile(path)
}

/** El texto que se añade, con el mismo salto de línea que ya usa el archivo. */
function addition(before: Buffer | null, rules: string[]): string {
  const text = before?.toString('latin1') ?? ''
  const eol = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n'
  return `${text === '' || text.endsWith('\n') ? '' : eol}${rules.map((r) => r + eol).join('')}`
}

function parseRules(raw: string): string[] {
  const rules = raw.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (rules.length === 0) throw new AppError('BAD_REQUEST', 'Escribe al menos una regla.')
  // eslint-disable-next-line no-control-regex
  if (rules.some((l) => /[\u0000-\u0008\u000a-\u001f\u007f]/.test(l))) throw new AppError('BAD_REQUEST', 'Una regla no puede contener caracteres de control.')
  return rules
}

export async function planIgnore(runner: GitRunner, repo: Repo, state: RepoState, entries: StatusEntry[], request: IgnoreRequest, planId: string): Promise<IgnoreRecord> {
  if (entries.length === 0) throw new AppError('NOTHING_SELECTED', 'No hay archivos seleccionados.')
  for (const e of entries) {
    const reason = newFileReason(state, e)
    if (reason) throw new AppError('UNSUPPORTED_FILE', `${e.path}: ${reason}`)
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(e.path)) throw new AppError('UNSUPPORTED_FILE', `${JSON.stringify(e.path)}: su nombre tiene caracteres que no caben en una regla.`)
  }
  const chosen = entries.map((e) => e.path)
  const rules = 'rules' in request ? parseRules(request.rules) : rulesFor(chosen, request.scope)
  if (rules.length === 0) throw new AppError('BAD_REQUEST', 'scope' in request && request.scope === 'folder' ? 'Estos archivos están en la raíz: no hay carpeta que ignorar.' : 'Estos archivos no tienen extensión.')
  const before = await readRules(repo)
  const present = new Set(before?.toString('utf8').split(/\r?\n/) ?? [])
  const added = rules.filter((r) => !present.has(r))

  const others = state.status.entries.filter((e) => e.type === 'untracked' && !chosen.includes(e.path)).map((e) => e.path)
  const matches = await simulate(runner, repo, before, added, [...chosen, ...others])
  const tracked = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-files', '-z'], limits: { maxBytes: 64 * 1024 * 1024 } })
  const known = tracked.code === 0 ? splitNul(tracked.stdout).map((p) => decodePath(p)).filter((p) => p.exact).map((p) => p.text) : []
  // Solo lo que coincide con lo que se añade: que una regla antigua nombre un archivo seguido no viene a cuento.
  const own = new Set(added)
  const still = [...(await simulate(runner, repo, before, added, known)).values()].filter((m) => hidden(m) && own.has(m.rule)).map((m) => m.path)
  const also = others.filter((p) => hidden(matches.get(p)))
  const plan: IgnorePlan = {
    planId, rules, duplicated: rules.filter((r) => present.has(r)), creates: before === null,
    hidden: chosen.filter((p) => hidden(matches.get(p))), also: also.slice(0, SAMPLE), alsoTotal: also.length,
    visible: chosen.filter((p) => !hidden(matches.get(p))).map((path) => ({ path, reason: explain(matches.get(path)) })),
    tracked: still.slice(0, SAMPLE), trackedTotal: still.length,
    scopes: (['file', 'folder', 'extension'] as const).filter((s) => rulesFor(chosen, s).length > 0)
  }
  return { plan, createdAt: Date.now(), before, added, keys: entries.map(entryKey) }
}
const explain = (m: Match | undefined): string => (m ? `Lo vuelve a incluir ${m.where}, línea ${m.line}: ${m.rule}` : 'Ninguna regla coincide con él.')

/** Copia los `.gitignore` que intervienen a una carpeta temporal, añade la regla y pregunta a Git. El repositorio no se toca. */
async function simulate(runner: GitRunner, repo: Repo, before: Buffer | null, added: string[], paths: string[]): Promise<Map<string, Match>> {
  if (paths.length === 0) return new Map()
  const tree = await mkdtemp(join(tmpdir(), 'trama-ignore-'))
  try {
    await writeFile(join(tree, FILE), Buffer.concat([before ?? Buffer.alloc(0), Buffer.from(addition(before, added), 'utf8')]))
    const folders = new Set<string>()
    for (const p of paths) for (let at = p.lastIndexOf('/'); at > 0 && !folders.has(p.slice(0, at)); at = p.lastIndexOf('/', at - 1)) folders.add(p.slice(0, at))
    for (const folder of folders) {
      const nested = join(repo.root, folder, FILE)
      if (!(await lstat(nested).catch(() => null))?.isFile()) continue
      await mkdir(join(tree, folder), { recursive: true })
      await copyFile(nested, join(tree, folder, FILE))
    }
    return await check(runner, repo, paths, tree)
  } finally {
    await rm(tree, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function runIgnore(runner: GitRunner, repo: Repo, record: IgnoreRecord): Promise<IgnoreOutcome> {
  const { plan, before, added } = record
  const state = await readState(runner, repo)
  if (record.keys.some((k) => !state.entries.has(k))) throw new AppError('STALE_STATE', 'Algún archivo ya no está en la lista. Revisa la regla otra vez.')
  const now = await readRules(repo)
  if (before === null ? now !== null : !now?.equals(before)) throw new AppError('STALE_STATE', `Otro programa ha cambiado ${FILE} mientras lo revisabas. No se ha escrito nada: mira la regla otra vez.`)
  if (added.length > 0) await append(join(repo.root, FILE), before, Buffer.from(addition(before, added), 'utf8'))
  const chosen = [...plan.hidden, ...plan.visible.map((v) => v.path)]
  const matches = await check(runner, repo, chosen)
  return { rules: added, created: before === null, hidden: chosen.filter((p) => hidden(matches.get(p))).length, visible: chosen.filter((p) => !hidden(matches.get(p))).map((path) => ({ path, reason: explain(matches.get(path)) })) }
}

/** Escribe solo detrás de lo que ya hay. Si falla a mitad, se recorta lo añadido. */
async function append(path: string, before: Buffer | null, data: Buffer): Promise<void> {
  const failed = (cause: unknown): AppError => new AppError('PERMISSION_DENIED', `No se ha podido escribir ${FILE}.`, { cause })
  const handle = await open(path, before === null ? 'wx' : 'r+').catch((cause: unknown) => { throw failed(cause) })
  const start = before?.length ?? 0
  try {
    for (let at = 0; at < data.length;) at += (await handle.write(data, at, data.length - at, start + at)).bytesWritten
    await handle.sync()
  } catch (cause) {
    await handle.truncate(start).catch(() => undefined)
    throw failed(cause)
  } finally {
    await handle.close()
  }
}

