import { lstat, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CommitOutcome, CompareEnd, MergeOutcome, MergePlan, MergeStop, PendingKind } from '../../shared/types'
import { AppError } from './app-error'
import { switchBranch } from './branches'
import { classifyFailure } from './classify'
import { commit } from './commit'
import { compareEnds, compareFiles, simulateMerge } from './compare'
import { readPending } from './conflicts'
import type { GitRunner } from './exec'
import { holdHead } from './head-hold'
import { IndexDraft, readBase } from './index-file'
import { astray, contains } from './landing'
import { decodePath, splitNul } from './nul-split'
import type { Repo } from './repo'
import { blockedReason, readState, type RepoState } from './state'

/**
 * Llevar una rama a otra. Se revisa con los commits ya fijados y se confirma una sola vez, sobre lo mismo que se
 * enseñó: si una rama se ha movido o el árbol ha cambiado, no se empieza. Nunca se escribe en `refs/remotes/`, no se
 * fuerza nada y no se repite nada.
 */
export interface MergeRecord {
  plan: MergePlan
  createdAt: number
  headKey: string
  statusKey: string
  /** Árbol que tiene que resultar. Sin él la fusión tiene conflictos o es un avance rápido. */
  tree: string | null
  /** Rutas que aparecerán en el disco y que hoy no están en la rama de destino. */
  added: Buffer[]
}

const LIST = 200
const GITLINK = '160000'
const text = (b: Buffer): string => b.toString('utf8')

// ── Revisar ────────────────────────────────────────────────────────────────

export async function planMerge(runner: GitRunner, repo: Repo, state: RepoState, targetRef: string, sourceRef: string, planId: string, signal: AbortSignal): Promise<MergeRecord> {
  if (targetRef === sourceRef) throw new AppError('BAD_REQUEST', 'El origen y el destino son la misma rama.')
  const branch = state.branches.find((b) => b.ref === targetRef)
  if (!branch) throw new AppError('NOT_FOUND', 'El destino de una fusión tiene que ser una rama local, y esa ya no existe.')
  if (!/^refs\/(heads|remotes)\//.test(sourceRef)) throw new AppError('BAD_REQUEST', 'El origen de una fusión tiene que ser una rama.')
  if (branch.name.startsWith('-')) throw new AppError('INVALID_REF_NAME', 'El nombre de la rama se confunde con una opción.')

  const { target, source, bases, relation, sourceOnly, targetOnly, notes } = await compareEnds(runner, repo, state, targetRef, sourceRef, signal)
  const kind: MergePlan['kind'] = relation === 'same' || relation === 'behind' ? 'up-to-date' : relation === 'unrelated' ? 'unrelated' : relation === 'ahead' ? 'fast-forward' : 'merge'
  const active = state.head.kind === 'branch' && state.head.ref === targetRef
  const plan: MergePlan = {
    planId: null, kind, target, source, active, from: state.head.kind === 'branch' ? state.head.branch : null,
    commits: sourceOnly, own: targetOnly.total, files: null, conflicts: [], message: null, stops: [], notes
  }
  const record = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, tree: null as string | null, added: [] as Buffer[] }
  if (kind === 'up-to-date' || kind === 'unrelated') return record

  for (const note of [await pending(runner, repo, state, branch), active ? null : await strandedHead(runner, repo, state)]) if (note) plan.notes = [...plan.notes, note]
  plan.files = await compareFiles(runner, repo, bases[0]!, source.oid, signal)
  const changes = kind === 'fast-forward'
    ? await treeChanges(runner, repo, target.oid, source.oid)
    : await simulateMerge(runner, repo, target.oid, source.oid, async ({ tree, paths, env }) => {
        plan.conflicts = paths
        if (paths.length === 0) record.tree = tree
        return treeChanges(runner, repo, target.oid, tree, env)
      }, signal)
  if (kind === 'merge') plan.message = await defaultMessage(runner, repo, branch.name, source)

  // Al cambiar de rama también aparecen archivos: los del destino que no tiene la rama en la que se está.
  const arriving = active || state.status.oid === null ? [] : (await treeChanges(runner, repo, state.status.oid, target.oid)).added
  record.added = changes.added
  plan.stops = await stopsOf(runner, repo, state, branch, [...arriving, ...changes.added], kind === 'merge' && changes.submodules)
  if (kind === 'fast-forward' && changes.submodules) plan.notes = [...plan.notes, 'Cambia algún submódulo. Trama no lo actualiza en el disco: hazlo después con Git.']
  if (plan.stops.length === 0) plan.planId = planId
  return record
}

/** Fusionar en una rama que va por detrás de su remota obliga a volver a fusionar antes de publicar. */
async function pending(runner: GitRunner, repo: Repo, state: RepoState, branch: { ref: string; name: string; upstream?: string; upstreamGone?: boolean }): Promise<string | null> {
  const follows = branch.upstreamGone ? undefined : state.refs.find((r) => r.ref === branch.ref)?.upstream
  if (!follows?.startsWith('refs/remotes/')) return null
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--count', follows, `^${branch.ref}`, '--'] })
  const n = r.code === 0 ? Number(text(r.stdout).trim()) : 0
  return n > 0 ? `${branch.name} tiene ${n === 1 ? 'un commit' : `${n} commits`} por traer de ${branch.upstream}. Conviene hacer Pull antes de fusionar.` : null
}

/** Con HEAD separado, cambiar de rama puede dejar atrás commits que nadie más nombra. */
async function strandedHead(runner: GitRunner, repo: Repo, state: RepoState): Promise<string | null> {
  if (state.head.kind !== 'detached') return null
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--count=1', `--contains=${state.head.oid}`, 'refs/heads', 'refs/remotes', 'refs/tags'] })
  return r.code === 0 && r.stdout.length === 0 ? `Estás en ${state.head.oid.slice(0, 8)}, un commit que ninguna rama contiene. Crea una rama ahí antes de irte si lo quieres conservar.` : null
}

async function stopsOf(runner: GitRunner, repo: Repo, state: RepoState, branch: { name: string; busyWorktree?: boolean }, arriving: Buffer[], submodules: boolean): Promise<MergeStop[]> {
  const stops: MergeStop[] = []
  const blocked = blockedReason(state)
  if (blocked) stops.push({ code: 'operation', text: blocked })
  else if (state.status.entries.length > 0)
    stops.push({ code: 'dirty', text: 'Hay cambios sin confirmar. Para fusionar, el árbol tiene que estar limpio, también sin archivos nuevos.', files: state.status.entries.slice(0, LIST).map((e) => e.path) })
  if (branch.busyWorktree) stops.push({ code: 'worktree', text: `${branch.name} está abierta en otro worktree. Fusiona desde allí o ciérralo antes.` })
  if (submodules) stops.push({ code: 'submodule', text: 'La fusión cambia un submódulo y Trama no los confirma. Hazla con Git.' })
  const dirty = new Set(state.status.entries.map((e) => e.path))
  const lost = (await collisions(runner, repo, arriving)).filter((p) => !dirty.has(p))
  if (lost.length > 0) stops.push(ignoredStop(lost))
  return stops
}
export const ignoredStop = (files: string[], from = 'la rama'): { code: 'ignored'; text: string; files: string[] } => ({ code: 'ignored', text: `${files.length === 1 ? 'Un archivo ignorado del disco ocupa' : 'Archivos ignorados del disco ocupan'} el sitio de otros que trae ${from}. Git los sobrescribiría sin avisar: muévelos o cámbiales el nombre.`, files })

/** Cambios entre dos árboles: rutas que no estaban y si hay submódulos de por medio. */
export async function treeChanges(runner: GitRunner, repo: Repo, from: string, to: string, env?: Record<string, string>): Promise<{ added: Buffer[]; submodules: boolean }> {
  const r = await runner.run({ cwd: repo.root, quiet: true, ...(env ? { env } : {}), args: ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', '--no-relative', from, to, '--'] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer qué archivos cambian.')
  const records = splitNul(r.stdout)
  const added: Buffer[] = []
  let submodules = false
  for (let i = 0; i + 1 < records.length; i += 2) {
    const [before, after, , , status] = records[i]!.toString('latin1').replace(/^:/, '').split(' ')
    if (before === GITLINK || after === GITLINK) submodules = true
    if (status === 'A') added.push(records[i + 1]!)
  }
  return { added, submodules }
}

const FOLDED = process.platform === 'win32' || process.platform === 'darwin'
const fold = (path: string): string => (FOLDED ? path.toLowerCase() : path)

/**
 * Lo que hay en el disco, fuera de Git, justo donde va a aparecer un archivo. `--no-overwrite-ignore` solo protege el
 * cambio de rama y el avance rápido: en una fusión normal Git sobrescribe lo ignorado y no dice nada.
 */
export async function collisions(runner: GitRunner, repo: Repo, arriving: Buffer[]): Promise<string[]> {
  const seen = new Map<string, string>()
  const unknown = new Set<string>()
  for (const bytes of arriving) {
    const { text: path } = decodePath(bytes)
    const parts = path.split('/')
    // De fuera adentro: si una carpeta de la ruta es hoy un archivo, ese archivo es lo que estorba.
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join('/')
      const known = seen.get(at) ?? await kindOf(join(repo.root, at))
      seen.set(at, known)
      if (known === 'missing') break
      if (i === parts.length ? true : known === 'file') { unknown.add(at); break }
    }
  }
  if (unknown.size === 0) return []
  const listing = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-files', '-z'] })
  if (listing.code !== 0) throw classifyFailure(listing, 'Git no ha podido leer el índice.')
  const tracked = new Set(splitNul(listing.stdout).map((p) => fold(decodePath(p).text)))
  const out: string[] = []
  for (const at of unknown) {
    if (tracked.has(fold(at))) continue
    if (seen.get(at) === 'file') out.push(at)
    else { const inside = await untrackedInside(repo.root, at, tracked); if (inside) out.push(inside) }
  }
  return out.sort()
}
async function kindOf(path: string): Promise<'missing' | 'file' | 'folder'> {
  try { return (await lstat(path)).isDirectory() ? 'folder' : 'file' } catch { return 'missing' }
}
/** Una carpeta que solo tiene archivos seguidos la retira Git. Con cualquier otra cosa dentro, no. */
async function untrackedInside(root: string, folder: string, tracked: ReadonlySet<string>): Promise<string | null> {
  for (const item of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
    const path = `${folder}/${item.name}`
    if (tracked.has(fold(path))) continue
    if (!item.isDirectory()) return path
    const deeper = await untrackedInside(root, path, tracked)
    if (deeper) return deeper
  }
  return null
}

/** El mismo mensaje que propone `git merge`, con la configuración del usuario. */
async function defaultMessage(runner: GitRunner, repo: Repo, into: string, source: CompareEnd): Promise<string> {
  const what = source.kind === 'remote' ? 'remote-tracking branch' : 'branch'
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['fmt-merge-msg', '--into-name', into], stdin: Buffer.from(`${source.oid}\t\t${what} '${source.label}' of .\n`, 'utf8') })
  return (r.code === 0 && text(r.stdout).trim()) || `Merge ${what} '${source.label}' into ${into}`
}

// ── Hacer ──────────────────────────────────────────────────────────────────

const changed = (what: string): AppError => new AppError('STALE_STATE', `${what} No se ha fusionado nada: revisa la propuesta otra vez.`)

/** Todo lo revisado sigue igual: las dos ramas en su commit y, según el momento, la rama puesta y el árbol. */
function assertSame(state: RepoState, { plan }: MergeRecord): void {
  for (const end of [plan.target, plan.source]) {
    const now = state.refs.find((r) => r.ref === end.ref)?.oid
    if (now !== end.oid) throw changed(now ? `${end.label} ya no está en ${end.oid.slice(0, 8)}: se ha movido a ${now.slice(0, 8)}.` : `${end.label} ya no existe.`)
  }
  const blocked = blockedReason(state)
  if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
}

export async function runMerge(runner: GitRunner, repo: Repo, record: MergeRecord, message: string | null): Promise<MergeOutcome> {
  const { plan } = record
  const { target, source } = plan
  const name = target.label
  let state = await readState(runner, repo)
  assertSame(state, record)
  if (state.headKey !== record.headKey) throw changed('La rama en la que estás ha cambiado.')
  if (state.statusKey !== record.statusKey || state.status.entries.length > 0) throw changed('Los archivos han cambiado.')
  if (plan.kind === 'merge' && !message?.trim()) throw new AppError('EMPTY_MESSAGE', 'Escribe el mensaje del commit de fusión.')
  if (message?.includes('\0')) throw new AppError('BAD_REQUEST', 'El mensaje contiene caracteres no permitidos.')

  let switched = false
  let merging = false
  try {
    if (!plan.active) {
      await switchBranch(runner, repo, state, target.ref!)
      switched = true
      state = await readState(runner, repo)
      assertSame(state, record)
      if (state.head.kind !== 'branch' || state.head.ref !== target.ref) throw changed('Otro programa ha cambiado de rama a la vez.')
      if (state.status.entries.length > 0) throw changed('Al cambiar de rama han aparecido cambios en el árbol.')
    }
    const lost = await collisions(runner, repo, record.added)
    if (lost.length > 0) throw new AppError('IGNORED_COLLISION', ignoredStop(lost).text, { detail: lost.slice(0, LIST).join('\n') })
    const done = { branch: name, switched, from: target.oid, commits: plan.commits.total }
    if (plan.kind === 'fast-forward') return { ...done, status: 'fast-forward', oid: await fastForward(runner, repo, target, source) }

    await startMerge(runner, repo, state, source, message!)
    merging = true
    const base = await readBase(repo)
    state = await readState(runner, repo)
    if (state.head.kind !== 'branch' || state.head.ref !== target.ref || state.head.oid !== target.oid)
      throw new AppError('RESULT_UNKNOWN', `Otro programa ha movido ${name} justo al fusionar.`)
    const conflicts = state.status.entries.filter((e) => e.type === 'unmerged').length
    if (conflicts > 0) return { ...done, status: 'conflicts', conflicts }
    return { ...done, status: 'merged', commit: await finish(runner, repo, state, base, record, message!) }
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    // Antes de culpar a la fusión: ¿sigue abierta, o el commit ya existe y lo incierto es dónde ha quedado?
    const open = merging && error.commit === undefined && (await readPending(runner, repo, await readState(runner, repo)).then(() => true, () => false))
    const now = [open && `La fusión está hecha y sin confirmar: termínala o abórtala en Cambios.`, switched && `El cambio de rama sí se hizo: ahora estás en ${name}.`].filter(Boolean).join(' ')
    throw now === '' ? error : new AppError(error.code, `${error.message} ${now}`, { cause: error, ...(error.detail ? { detail: error.detail } : {}), ...(error.commit ? { commit: error.commit } : {}) })
  }
}

async function finish(runner: GitRunner, repo: Repo, state: RepoState, base: Awaited<ReturnType<typeof readBase>>, { plan, tree }: MergeRecord, message: string): Promise<CommitOutcome> {
  const heads = (await readPending(runner, repo, state)).heads
  if (heads.join() !== plan.source.oid) throw new AppError('STALE_STATE', 'La fusión en curso no es la que has revisado.')
  if (tree === null) throw new AppError('STALE_STATE', 'El pronóstico esperaba conflictos y Git no ha encontrado ninguno. No se ha confirmado.')
  const draft = await IndexDraft.open(runner, repo, base)
  let outcome: CommitOutcome
  try {
    const unchanged = async (): Promise<boolean> => (await readPending(runner, repo, state)).heads.join() === heads.join()
    outcome = await commit(runner, repo, state, draft, message, { pending: { kind: 'merge', heads, unchanged, expected: tree } })
  } finally {
    await draft.dispose()
  }
  // `git merge` lo lanza al acabar y no atiende a su resultado. Muchos proyectos instalan dependencias aquí.
  await runner.run({ cwd: repo.root, kind: 'write', args: ['hook', 'run', '--ignore-missing', 'post-merge', '--', '0'] }).catch(() => undefined)
  return outcome
}

const COMMON = ['--no-squash', '--no-autostash', '--no-overwrite-ignore']

async function fastForward(runner: GitRunner, repo: Repo, target: CompareEnd, source: CompareEnd): Promise<string> {
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['merge', '--ff-only', ...COMMON, source.oid], env: { GIT_REFLOG_ACTION: `merge ${source.label}` } })
  if (r.code !== 0) throw classifyFailure(r, `Git no ha podido avanzar ${target.label}.`)
  // A la rama, no a HEAD: si otro programa cambió de rama justo antes, la que ha avanzado es la otra.
  const found = await contains(runner, repo, source.oid, target.ref!)
  if (!found) throw await astray(runner, repo, source.oid, target.label, found)
  return source.oid
}

/**
 * El commit fijado, pero con el nombre de su rama: es lo que Git escribe en las marcas de conflicto, y «>>>>>>> 5d0c…»
 * no le dice nada a quien abre el archivo en su editor. Git lee «rama-0-g5d0c…» como el commit 5d0c, se mueva o no la rama.
 */
async function named(runner: GitRunner, repo: Repo, source: CompareEnd): Promise<string> {
  const name = `${source.label}-0-g${source.oid.slice(0, 16)}`
  if (name.startsWith('-')) return source.oid
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`] })
  return r.code === 0 && text(r.stdout).trim() === source.oid ? name : source.oid
}

const startMerge = async (runner: GitRunner, repo: Repo, state: RepoState, source: CompareEnd, message: string): Promise<void> =>
  calculate(runner, repo, state, 'merge', ['merge', '--no-ff', '--no-commit', ...COMMON, '-m', message, await named(runner, repo, source)])

/**
 * Calcula una fusión o una reversión en el índice y en el disco, sin confirmar. La rama queda retenida mientras tanto: si
 * alguien la moviera a mitad, el resultado partiría de un commit y se confirmaría sobre otro.
 */
export async function calculate(runner: GitRunner, repo: Repo, state: RepoState, kind: PendingKind, args: string[]): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'trama-merge-'))
  const trace = join(dir, 'traza')
  try {
    const release = await holdHead(runner, repo, state, join(dir, 'sin-hooks'))
    try {
      let over = false
      const running = runner.run({
        cwd: repo.root, kind: 'write', args,
        env: { GIT_TRACE2_PERF: trace, GIT_TRACE2_PERF_BRIEF: '1' }
      }).finally(() => { over = true })
      running.catch(() => undefined)
      // Con reftable, retener una referencia las retiene todas y Git no podría anotar ORIG_HEAD. Basta con que ya haya leído HEAD.
      if (repo.refFormat !== 'files') {
        for (const limit = Date.now() + 5000; !over && Date.now() < limit; await new Promise((resolve) => setTimeout(resolve, 2)))
          if ((await readFile(trace, 'latin1').catch(() => '')).includes('do_read_index')) break
        await release()
      }
      const r = await running
      if (r.code === 0) return
      const now = await readState(runner, repo)
      // Con conflictos Git termina con 1, y es un resultado, no un fallo.
      if (r.code === 1 && now.operation === kind && now.status.entries.some((e) => e.type === 'unmerged')) return
      throw classifyFailure(r, kind === 'merge' ? 'Git no ha podido empezar la fusión.' : 'Git no ha podido empezar la reversión.')
    } finally {
      await release()
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

