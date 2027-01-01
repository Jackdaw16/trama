import type { AiLanguage, ChangeGroup } from '../../shared/types'
import { facts, kindOf, type Fact } from '../ai/local/context'
import { plainSubject } from '../ai/local/summary'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { PATCH_OPTIONS, decodeText, emptyTree, readRegularFile } from './diff'
import type { GitRunner } from './exec'
import { parseNameStatus, parseNumstat } from './parse-names'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Qué cambios van juntos y cuáles parecen otra cosa. Solo mira hechos: nombres de archivo, carpetas y las palabras de las líneas
 * cambiadas. Un archivo va entero a un grupo. Es una propuesta: quien conoce el trabajo decide.
 */
const stem = (path: string): string => path.split('/').at(-1)!.replace(/^test_/, '').replace(/\..*$/, '').replace(/(?:Tests?|Spec|IT|_test|-test)$/, '').toLowerCase()
const folder = (path: string): string => path.split('/').slice(0, -1).join('/')
const WORD = /[\p{L}_$][\p{L}\p{N}_$]{3,}/gu
const COMMON = new Set('import export from const let var function return class public private protected static void string number boolean async await this that with true false null undefined interface type extends implements package override final self none else elif while when then catch throw throws raise except finally default switch case break continue readonly using namespace require module exports test describe expect assert value name data list item items index props state error result options config'.split(' '))

function words(f: Fact): Set<string> {
  const out = new Set<string>()
  for (const line of f.hunks.join('\n').split('\n')) if (/^[+-]/.test(line)) for (const m of line.slice(1).match(WORD) ?? []) if (!COMMON.has(m.toLowerCase())) out.add(m)
  return out
}
const LOCKS: [RegExp, RegExp][] = [[/(^|\/)package\.json$/, /package-lock\.json$|yarn\.lock$|pnpm-lock\.ya?ml$/], [/\.csproj$|Directory\.Packages\.props$/, /packages\.lock\.json$/], [/pom\.xml$/, /^$/], [/Cargo\.toml$/, /Cargo\.lock$/], [/pyproject\.toml$/, /(poetry|uv|pdm)\.lock$/], [/composer\.json$/, /composer\.lock$/], [/go\.mod$/, /go\.sum$/]]
const ALONE: Partial<Record<Fact['kind'], string>> = { docs: 'Es documentación.', ci: 'Es la automatización del repositorio.' }

/** `blank`: rutas en las que solo cambian espacios. */
export function groupFacts(all: Fact[], blank: ReadonlySet<string>, language: AiLanguage): ChangeGroup[] {
  const parent = all.map((_, i) => i)
  const why = new Map<number, Set<string>>()
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)))
  const join = (a: number, b: number, reason: string): void => {
    const [x, y] = [root(a), root(b)]
    if (x !== y) { parent[y] = x; why.set(x, new Set([...(why.get(x) ?? []), ...(why.get(y) ?? [])])) }
    const set = why.get(x) ?? new Set<string>(); set.add(reason); why.set(x, set)
  }
  const format = all.map((f) => blank.has(f.file.path) || (f.file.status.startsWith('R') && f.file.additions === 0 && f.file.deletions === 0))
  // Lo que solo mueve o reformatea va aparte: mezclado, tapa lo que de verdad cambia.
  const still = all.flatMap((_, i) => (format[i] ? [i] : []))
  still.slice(1).forEach((i) => join(still[0]!, i, 'Solo cambian espacios o nombres de archivo.'))
  if (still.length === 1) why.set(root(still[0]!), new Set(['Solo cambian espacios o el nombre del archivo.']))
  const live = all.flatMap((f, i) => (format[i] ? [] : [{ f, i }]))
  const said = new Map(live.map(({ f, i }) => [i, words(f)] as const))
  const spread = new Map<string, number>()
  for (const set of said.values()) for (const w of set) spread.set(w, (spread.get(w) ?? 0) + 1)
  for (const [n, a] of live.entries()) for (const b of live.slice(n + 1)) {
    const [pa, pb] = [a.f.file.path, b.f.file.path]
    if (LOCKS.some(([m, l]) => (m.test(pa) && l.test(pb)) || (m.test(pb) && l.test(pa)))) { join(a.i, b.i, 'Un archivo de dependencias y su bloqueo.'); continue }
    if (a.f.kind in ALONE !== b.f.kind in ALONE) continue
    if (a.f.kind in ALONE && a.f.kind === b.f.kind) { join(a.i, b.i, ALONE[a.f.kind]!); continue }
    if (stem(pa) === stem(pb) && stem(pa).length > 2 && stem(pa) !== 'index') { join(a.i, b.i, `Hablan de lo mismo por su nombre: ${stem(pa)}.`); continue }
    // Una palabra que cambia en dos o tres archivos y en ninguno más es lo que los une.
    const shared = [...said.get(a.i)!].filter((w) => said.get(b.i)!.has(w) && spread.get(w)! <= 3 && (/[a-z][A-Z]|_/.test(w) || w.length > 6))
    if (shared.length > 0) { join(a.i, b.i, `Cambian a la vez «${shared.sort((x, y) => y.length - x.length)[0]!}».`); continue }
    if (folder(pa) === folder(pb) && folder(pa).split('/').length >= 3) join(a.i, b.i, `Están en la misma carpeta: ${folder(pa)}.`)
  }
  const groups = new Map<number, Fact[]>()
  all.forEach((f, i) => { const r = root(i); groups.set(r, [...(groups.get(r) ?? []), f]) })
  const side = new Set(all.flatMap((f, i) => (format[i] || f.kind in ALONE ? [f.file.path] : [])))
  const minor = (g: ChangeGroup): number => (g.paths.every((p) => side.has(p)) ? 1 : 0)
  return [...groups].map(([r, list]): ChangeGroup => ({
    title: plainSubject(list, language), paths: list.flatMap((f) => [f.file.path]), origins: list.flatMap((f) => (f.file.origPath ? [f.file.origPath] : [])),
    why: [...(why.get(r) ?? [])].slice(0, 4), lines: list.reduce((n, f) => n + (f.file.additions ?? 0) + (f.file.deletions ?? 0), 0)
    // Primero lo que cambia el programa, de más a menos. La documentación y el formato acompañan.
  })).sort((a, b) => minor(a) - minor(b) || b.lines - a.lines)
}

const LIST = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative']
const MAX_PATCH = 4 * 1024 * 1024
const MAX_FRESH = 64 * 1024
/** `index`: lo preparado. `all`: todo lo cambiado, también lo nuevo sin seguir. Un commit: lo que hace frente a su padre. */
export async function readGroups(runner: GitRunner, repo: Repo, state: RepoState, from: string, language: AiLanguage): Promise<ChangeGroup[]> {
  const head = state.status.oid ?? emptyTree(repo)
  let what: string[]
  if (from === 'index') what = ['--cached', head]
  else if (from === 'all') what = [head]
  else {
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--no-walk', '--parents', from, '--'] })
    if (r.code !== 0) throw new AppError('NOT_FOUND', 'Ese commit ya no está.')
    const [oid, parent] = r.stdout.toString('latin1').trim().split(' ')
    what = [parent ?? emptyTree(repo), oid!]
  }
  const run = (args: string[], maxBytes?: number) => runner.run({ cwd: repo.root, quiet: true, ...(maxBytes ? { limits: { maxBytes } } : {}), args: ['-c', 'core.quotePath=false', 'diff', ...args, ...what, '--'] })
  const [patch, names, stats, solid] = await Promise.all([run([...PATCH_OPTIONS], MAX_PATCH), run([...LIST, '--name-status', '-z', '-M']), run([...LIST, '--numstat', '-z', '-M']), run([...LIST, '--numstat', '-z', '-M', '-w', '--ignore-blank-lines'])])
  if (names.code !== 0) throw classifyFailure(names, 'Git no ha podido leer los cambios.')
  const [all, left] = [parseNumstat(stats.stdout), parseNumstat(solid.stdout)]
  const files = parseNameStatus(names.stdout).map((f) => ({ path: f.path, ...(f.origPath ? { origPath: f.origPath } : {}), status: f.status, additions: all.get(f.path)?.additions ?? null, deletions: all.get(f.path)?.deletions ?? null }))
  const blank = new Set(files.filter((f) => f.status === 'M' && (f.additions ?? 0) + (f.deletions ?? 0) > 0 && ((s) => !s || (s.additions === 0 && s.deletions === 0))(left.get(f.path))).map((f) => f.path))
  const list = facts({ patch: patch.code === 0 && !patch.limit ? decodeText(patch.stdout).text : null, files, converted: false })
  if (from === 'all') for (const e of state.status.entries.filter((x) => x.type === 'untracked').slice(0, 500)) {
    const read = await readRegularFile(repo, e.path, MAX_FRESH).catch(() => null)
    const content = read && 'data' in read && !read.data.includes(0) ? decodeText(read.data).text : ''
    const file = { path: e.path, status: 'A', additions: content.split('\n').length, deletions: 0 }
    list.push({ file, kind: kindOf(file), hunks: content ? [content.split('\n').slice(0, 400).map((l) => `+${l}`).join('\n')] : [], swaps: [] })
  }
  return list.length === 0 ? [] : groupFacts(list, blank, language)
}
