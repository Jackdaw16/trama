import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { CommitFile, CompareCommits, CompareEnd, CompareFiles, Comparison, ConflictRegion, ForecastConflict, MergeForecast } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { decodeText, emptyTree, listArgs } from './diff'
import type { GitResult, GitRunner } from './exec'
import { decodePath, splitNul } from './nul-split'
import { LOG_FORMAT, LogParser } from './parse-log'
import { parseNameStatus, parseNumstat } from './parse-names'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Comparar dos puntos de la historia. Todo son lecturas de objetos: ni HEAD, ni índice, ni disco, ni red
 * (`--no-lazy-fetch` en cada lectura). El pronóstico escribe sus objetos en un almacén temporal aparte.
 */
const MAX_COMMITS = 200
const MAX_FILES = 5000
const text = (r: GitResult): string => r.stdout.toString('utf8')

/** Un clon parcial o poco profundo puede no tener lo que hace falta. Se dice, no se descarga. */
function failure(repo: Repo, result: GitResult, fallback: string): AppError {
  if (/missing|unable to read|bad object|Could not (read|parse)|not a tree|promisor/i.test(result.stderr))
    return new AppError('OBJECTS_MISSING', repo.partialClone
      ? 'Este clon parcial no tiene todos los objetos de la comparación, y Trama no los descarga por su cuenta. Haz un fetch con Git y repite.'
      : 'Faltan objetos en este clon para poder comparar.')
  return classifyFailure(result, fallback)
}

export async function resolveEnd(runner: GitRunner, repo: Repo, state: RepoState, end: string): Promise<CompareEnd> {
  const isRef = end.startsWith('refs/')
  if (isRef && !state.refs.some((r) => r.ref === end)) throw new AppError('NOT_FOUND', 'Esa referencia ya no existe.')
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '-1', '--no-show-signature', '--no-color', '--format=%H%x00%s', `${end}^{commit}`, '--'] })
  if (r.code !== 0) throw new AppError('NOT_FOUND', isRef ? 'Esa referencia no apunta a ningún commit.' : 'Ese commit no está en este clon.')
  const [oid, subject] = text(r).replace(/\n$/, '').split('\0')
  const kind = end.startsWith('refs/heads/') ? 'branch' : end.startsWith('refs/remotes/') ? 'remote' : end.startsWith('refs/tags/') ? 'tag' : 'commit'
  return { ref: isRef ? end : null, kind, label: isRef ? end.replace(/^refs\/(heads|remotes|tags)\//, '') : oid!.slice(0, 8), oid: oid!, subject: subject ?? '' }
}

export async function compareEnds(runner: GitRunner, repo: Repo, state: RepoState, targetEnd: string, sourceEnd: string, signal: AbortSignal): Promise<Comparison> {
  const [target, source] = await Promise.all([resolveEnd(runner, repo, state, targetEnd), resolveEnd(runner, repo, state, sourceEnd)])
  const opts = { cwd: repo.root, signal }
  const [counts, base, sourceOnly, targetOnly] = await Promise.all([
    runner.run({ ...opts, args: ['rev-list', '--left-right', '--count', `${target.oid}...${source.oid}`, '--'] }),
    runner.run({ ...opts, quiet: true, args: ['merge-base', '--all', target.oid, source.oid] }),
    commitsOnly(runner, opts, source.oid, target.oid),
    commitsOnly(runner, opts, target.oid, source.oid)
  ])
  if (counts.code !== 0) throw failure(repo, counts, 'Git no ha podido comparar los dos extremos.')
  if (base.code > 1) throw failure(repo, base, 'Git no ha podido buscar la base común.')
  const [left, right] = text(counts).trim().split('\t').map(Number) as [number, number]
  const bases = text(base).split('\n').filter(Boolean)
  const relation = target.oid === source.oid ? 'same' : bases.length === 0 ? 'unrelated' : left === 0 ? 'ahead' : right === 0 ? 'behind' : 'diverged'
  const notes: string[] = []
  if (bases.length > 1) notes.push(`Hay ${bases.length} bases comunes igual de cercanas. «Qué aporta» se mide desde ${bases[0]!.slice(0, 8)}; el pronóstico las tiene en cuenta todas.`)
  if (bases.length === 0 && state.shallow.length > 0) notes.push('Este clon es poco profundo: la base común puede existir y no estar aquí.')
  return { target, source, bases, relation, sourceOnly: { total: right, rows: sourceOnly }, targetOnly: { total: left, rows: targetOnly }, notes }
}

async function commitsOnly(runner: GitRunner, opts: { cwd: string; signal: AbortSignal }, of: string, not: string): Promise<CompareCommits['rows']> {
  const r = await runner.run({ ...opts, quiet: true, args: ['log', '--topo-order', `--max-count=${MAX_COMMITS}`, '--no-color', '--no-decorate', '--no-show-signature', '--no-notes', '-z', LOG_FORMAT, of, `^${not}`, '--'] })
  if (r.code !== 0) return []
  const parser = new LogParser()
  return [...parser.push(r.stdout), ...parser.end()]
}

/** Archivos que difieren entre dos árboles. `from` es la base común o el otro extremo, según lo que se pregunte. */
export async function compareFiles(runner: GitRunner, repo: Repo, from: string, to: string, signal: AbortSignal, env?: Record<string, string>): Promise<CompareFiles> {
  const opts = { cwd: repo.root, signal, limits: { maxBytes: 64 * 1024 * 1024 }, ...(env ? { env } : {}) }
  const [names, stats] = await Promise.all([
    runner.run({ ...opts, args: listArgs(to, from, '--name-status') }),
    runner.run({ ...opts, quiet: true, args: listArgs(to, from, '--numstat') })
  ])
  if (names.code !== 0) throw failure(repo, names, 'Git no ha podido listar los archivos.')
  const all = parseNameStatus(names.stdout)
  const counts = stats.code === 0 ? parseNumstat(stats.stdout) : new Map<string, Pick<CommitFile, 'additions' | 'deletions'>>()
  return { from, to, truncated: all.length > MAX_FILES, files: all.slice(0, MAX_FILES).map((f) => ({ ...f, ...(counts.get(f.path) ?? {}) })) }
}

/**
 * Pronóstico de fusión entre dos extremos cualesquiera: `git merge-tree` calcula el resultado sin tocar índice,
 * disco ni refs. Los objetos temporales van a un almacén aparte, de modo que el repositorio tampoco los recibe.
 */
export async function forecastMerge(runner: GitRunner, repo: Repo, target: CompareEnd, source: CompareEnd, signal?: AbortSignal): Promise<MergeForecast> {
  const opts = { cwd: repo.root, ...(signal ? { signal } : {}) }
  const counts = await runner.run({ ...opts, args: ['rev-list', '--left-right', '--count', `${target.oid}...${source.oid}`, '--'] })
  if (counts.code !== 0) throw failure(repo, counts, 'Git no ha podido comparar las ramas.')
  const [outgoing, incoming] = text(counts).trim().split('\t').map(Number) as [number, number]
  const base = { source: source.label, target: target.label, conflicts: [] as string[], details: [] as ForecastConflict[], incoming, outgoing }
  if (incoming === 0) return { ...base, status: 'up-to-date' }
  if (outgoing === 0) return { ...base, status: 'fast-forward' }
  const mergeBase = await runner.run({ ...opts, args: ['merge-base', target.oid, source.oid], quiet: true })
  if (mergeBase.code !== 0) return { ...base, status: 'unrelated' }

  try {
    return await simulateMerge(runner, repo, target.oid, source.oid, async ({ tree, paths, kinds, env }) => {
      if (paths.length === 0) return { ...base, status: 'clean' }
      const details: ForecastConflict[] = []
      for (const path of paths.slice(0, 20)) {
        const kind = kinds.get(path) ?? 'content'
        const regions = /^(content|add\/add)/.test(kind) ? await readRegions(runner, opts, env, tree, path) : []
        details.push({ path, kind, regions })
      }
      return { ...base, status: 'conflicts', conflicts: paths, details }
    }, signal)
  } catch (error) {
    if (error instanceof AppError && error.code === 'OBJECTS_MISSING') return { ...base, status: 'unknown', reason: error.message }
    throw error
  }
}

export interface Simulated {
  /** Árbol que resultaría. Con conflictos, los archivos afectados llevan marcas. */
  tree: string
  /** Rutas en conflicto. Vacío si la fusión sería limpia. */
  paths: string[]
  kinds: Map<string, string>
  /** Con este entorno se pueden leer los objetos del resultado. Deja de valer al volver. */
  env: Record<string, string>
}
/**
 * Calcula una fusión en un almacén temporal y deja leer el resultado antes de borrarlo. `base`: el punto de partida, si no es
 * el antepasado común. Revertir es justo eso: ir hacia el padre de un commit partiendo de él.
 */
export async function simulateMerge<T>(runner: GitRunner, repo: Repo, target: string, source: string, read: (result: Simulated) => Promise<T>, signal?: AbortSignal, base?: string): Promise<T> {
  return withScratch(repo, async (env) => read({ ...(await mergeTrees(runner, repo, env, target, source, signal, base)), env }))
}

/** Un almacén aparte para lo que se calcula sin querer guardarlo. Lee del repositorio y escribe solo en él. Se borra al volver. */
export async function withScratch<T>(repo: Repo, task: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), 'trama-forecast-'))
  try {
    return await task({ GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: quoteAlternate(repo.objectsDir) })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Una fusión de tres versiones calculada en `env`. Con `base`, los dos lados pueden ser árboles sueltos. */
export async function mergeTrees(runner: GitRunner, repo: Repo, env: Record<string, string>, target: string, source: string, signal?: AbortSignal, base?: string): Promise<Omit<Simulated, 'env'>> {
  const result = await runner.run({
    cwd: repo.root, ...(signal ? { signal } : {}), env, args: ['-c', 'merge.conflictStyle=zdiff3', 'merge-tree', '--write-tree', '-z', '--messages', ...(base ? [`--merge-base=${base}`] : []), target, source]
  })
  if (result.code !== 0 && result.code !== 1) throw failure(repo, result, 'Git no ha podido simular el resultado.')
  const parsed = parseMergeTree(result.stdout)
  return { ...parsed, paths: result.code === 0 ? [] : parsed.paths }
}

export interface Replayed { oid: string; status: 'clean' | 'conflict' | 'empty' | 'unknown'; paths: string[]; /** Árbol después de este paso. null si no se puede saber. */ tree: string | null }
/**
 * Qué pasaría al aplicar estos commits, uno tras otro, sobre `onto`. Detrás de un conflicto ya no se puede saber nada: depende
 * de cómo se resuelva. Un commit que no cambia nada está ya dentro.
 */
export async function replay(runner: GitRunner, repo: Repo, env: Record<string, string>, onto: string, steps: { oid: string; parent: string | null }[], signal?: AbortSignal): Promise<{ steps: Replayed[]; tree: string }> {
  const treeOf = async (at: string): Promise<string> => text(await runner.run({ cwd: repo.root, quiet: true, env, args: ['rev-parse', '--verify', `${at}^{tree}`] })).trim()
  let tree = await treeOf(onto)
  let lost = false
  const out: Replayed[] = []
  for (const { oid, parent } of steps) {
    if (lost) { out.push({ oid, status: 'unknown', paths: [], tree: null }); continue }
    const r = await mergeTrees(runner, repo, env, tree, oid, signal, parent ?? emptyTree(repo))
    if (r.paths.length > 0) { lost = true; out.push({ oid, status: 'conflict', paths: r.paths, tree: null }); continue }
    out.push({ oid, status: r.tree === tree ? 'empty' : 'clean', paths: [], tree: r.tree })
    tree = r.tree
  }
  return { steps: out, tree }
}

/** Salida de `merge-tree -z --messages`: árbol, entradas en conflicto, separador vacío y mensajes por ruta. */
export function parseMergeTree(data: Buffer): { tree: string; paths: string[]; kinds: Map<string, string> } {
  const records = splitNul(data)
  const tree = records[0]?.toString('latin1') ?? ''
  const paths = new Set<string>()
  let i = 1
  for (; i < records.length && records[i]!.length > 0; i++) {
    const tab = records[i]!.indexOf(9)
    paths.add(decodePath(records[i]!.subarray(tab + 1)).text)
  }
  const kinds = new Map<string, string>()
  // Cada mensaje: número de rutas, las rutas, un tipo estable y el texto.
  for (i++; i < records.length; ) {
    const count = Number(records[i]!.toString('latin1'))
    if (!Number.isInteger(count) || count < 0 || i + count + 2 >= records.length) break
    const touched = records.slice(i + 1, i + 1 + count).map((r) => decodePath(r).text)
    // El tipo estable llama `contents` también a un alta contra otra; el texto (en inglés, por LC_ALL) lo distingue.
    const type = /^CONFLICT \(([^)]+)\)/.exec(records[i + 2 + count]!.toString('utf8'))?.[1]
    if (type) for (const path of touched) if (paths.has(path)) kinds.set(path, type)
    i += count + 3
  }
  return { tree, paths: [...paths], kinds }
}

const CONTEXT = 2
const MAX_SIDE = 40
const MAX_REGIONS = 12

async function readRegions(runner: GitRunner, opts: { cwd: string }, env: Record<string, string>, tree: string, path: string): Promise<ConflictRegion[]> {
  const blob = await runner.run({ ...opts, env, quiet: true, args: ['cat-file', 'blob', `${tree}:${path}`], limits: { maxBytes: 512 * 1024 } })
  if (blob.code !== 0 || blob.limit || blob.stdout.subarray(0, 8000).includes(0)) return []
  return conflictRegions(decodeText(blob.stdout).text)
}

/** Localiza los tramos marcados por Git en un archivo fusionado a medias. */
export function conflictRegions(content: string): ConflictRegion[] {
  const lines = content.split('\n').map((l) => l.replace(/\r$/, ''))
  const out: ConflictRegion[] = []
  // Las líneas de la versión de destino: todo lo que está fuera de los tramos, más su lado.
  let position = 1
  for (let i = 0; i < lines.length && out.length < MAX_REGIONS; i++) {
    if (!/^<{7,} /.test(lines[i]!)) { position++; continue }
    const start = i
    const target: string[] = []; const base: string[] = []; const source: string[] = []
    let side: string[] = target
    let hasBase = false
    let closed = false
    for (i++; i < lines.length; i++) {
      const line = lines[i]!
      if (side === target && /^\|{7,}( |$)/.test(line)) { side = base; hasBase = true } else if (side !== source && /^={7,}$/.test(line)) side = source
      else if (side === source && /^>{7,} /.test(line)) { closed = true; break } else side.push(line)
    }
    if (!closed) break
    const clip = (l: string[]): string[] => l.slice(0, MAX_SIDE)
    out.push({
      line: position, before: lines.slice(Math.max(0, start - CONTEXT), start), after: lines.slice(i + 1, i + 1 + CONTEXT).filter((l) => !/^<{7,} /.test(l)),
      target: clip(target), base: hasBase ? clip(base) : null, source: clip(source), clipped: [target, base, source].some((l) => l.length > MAX_SIDE)
    })
    position += target.length
  }
  return out
}

/** Git separa los almacenes con el separador del PATH y admite comillas para rutas que lo contengan. */
function quoteAlternate(path: string): string {
  return path.includes(delimiter) || path.startsWith('"') ? `"${path.replace(/(["\\])/g, '\\$1')}"` : path
}
