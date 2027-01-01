import type { AbortOutcome, AbortPlan } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { readPending } from './conflicts'
import type { GitRunner } from './exec'
import { IndexDraft, readBase, writeIndexEntries } from './index-file'
import { splitNul } from './nul-split'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { lockReason, readState, type RepoState } from './state'

/**
 * Abortar lo que está en curso con `git merge --abort` o `git revert --abort`, y nada más fuerte. Git devuelve a HEAD todo
 * lo que la operación tocó, incluidas las decisiones ya tomadas: si las hay, antes se guardan en un stash que se puede volver a aplicar.
 */
export interface AbortRecord { plan: AbortPlan; createdAt: number; headKey: string; statusKey: string; touched: StatusEntry[] }

const NUL = Buffer.from([0])
const NAME = { merge: ['la fusión', 'Fusión abortada'], revert: ['la reversión', 'Reversión abortada'] } as const
const line = (b: Buffer): string => b.toString('utf8').trim()

export async function planAbort(runner: GitRunner, repo: Repo, state: RepoState, planId: string): Promise<AbortRecord> {
  const { kind, heads } = await readPending(runner, repo, state)
  if (state.head.kind !== 'branch') throw new AppError('OPERATION_IN_PROGRESS', 'HEAD está separado de cualquier rama. Abórtalo con Git.')
  // Lo que Git devolverá a HEAD: lo que está en conflicto y lo que en el índice ya no es HEAD.
  const touched = state.status.entries.filter((e) => e.type === 'unmerged' || (e.type !== 'untracked' && e.x !== '.'))
  const kept = state.status.entries.filter((e) => !touched.includes(e))
  const edited = await editedSince(runner, repo)
  const own = touched.filter((e) => edited === null || edited.has(e.pathBytes.toString('latin1')))
  const [head] = heads
  const source = kind === 'merge' && [...state.branches, ...state.remoteBranches].find((b) => b.oid === head)
  return {
    plan: {
      planId, kind, branch: state.head.branch, oid: state.head.oid, source: source ? source.ref.replace(/^refs\/(heads|remotes)\//, '') : (head ?? '').slice(0, 8),
      edited: own.map((e) => e.path), undone: touched.length, kept: kept.map((e) => e.path)
    },
    createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, touched
  }
}

/**
 * Rutas que ya no están como las dejó Git al empezar. Lo sabe por AUTO_MERGE, que guarda justo ese resultado. Si no
 * lo hay, por ejemplo porque la fusión se empezó con otra herramienta, null: se trata todo como editado.
 */
export async function editedSince(runner: GitRunner, repo: Repo): Promise<Set<string> | null> {
  const auto = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--quiet', '--verify', 'AUTO_MERGE^{tree}'] })
  if (auto.code !== 0) return null
  const tree = line(auto.stdout)
  const out = new Set<string>()
  for (const cached of [false, true]) {
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['diff', ...(cached ? ['--cached'] : []), '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-relative', '--ignore-submodules=none', tree, '--'] })
    if (r.code !== 0) return null
    const fields = splitNul(r.stdout)
    // Una ruta en conflicto sale siempre como distinta en el índice (`U`). Eso no es una edición.
    for (let i = 0; i + 1 < fields.length; i += 2) if (fields[i]!.toString('latin1') !== 'U') out.add(fields[i + 1]!.toString('latin1'))
  }
  return out
}

export async function runAbort(runner: GitRunner, repo: Repo, record: AbortRecord): Promise<AbortOutcome> {
  const { plan, touched } = record
  const [name, title] = NAME[plan.kind]
  const base = await readBase(repo)
  const state = await readState(runner, repo)
  if (state.headKey !== record.headKey || state.statusKey !== record.statusKey)
    throw new AppError('STALE_STATE', `Los archivos o ${name} han cambiado desde que lo revisaste. No se ha abortado nada; míralo otra vez.`)
  const saved = plan.edited.length > 0 ? await preserve(runner, repo, state, base, touched, `${title}: ${plan.source} en ${plan.branch}`) : null
  const stay = saved ? ` Lo que habías decidido está guardado en el stash «${saved.title}».` : ''

  // Git se niega si un archivo de los que tocó tiene ediciones sin preparar. Ya están a salvo: se preparan y deja de hacerlo.
  if (saved) await tuck(runner, repo, touched).catch((error: unknown) => { throw error instanceof AppError ? withStash(error, stay) : error })
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: [plan.kind, '--abort'] })
  if (r.code !== 0) throw withStash(classifyFailure(r, `Git no ha podido abortar ${name} y sigue en curso. Trama no lo fuerza.`), stay)

  const now = await readState(runner, repo)
  const left = now.status.entries.filter((e) => e.type === 'unmerged' || (e.type !== 'untracked' && e.x !== '.'))
  if (now.operation === plan.kind || left.length > 0 || now.head.kind !== 'branch' || now.head.branch !== plan.branch || now.head.oid !== plan.oid)
    throw new AppError('RESULT_UNKNOWN', `Git dice que ha abortado ${name}, pero ${plan.branch} no ha quedado como antes de empezarla. Revisa el estado.${stay}`, { ...(left.length > 0 ? { detail: left.map((e) => e.path).join('\n') } : {}) })
  return { branch: plan.branch, saved }
}
/** Prepara lo editado que ya está a salvo en un stash: Git solo devuelve a HEAD archivos sin ediciones sueltas. */
export async function tuck(runner: GitRunner, repo: Repo, touched: StatusEntry[]): Promise<void> {
  const loose = touched.filter((e) => e.type !== 'unmerged' && e.y !== '.' && lockReason(e) === undefined)
  if (loose.length === 0) return
  const add = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-index', '-z', '--add', '--remove', '--stdin'], stdin: Buffer.concat(loose.flatMap((e) => [e.pathBytes, NUL])) })
  if (add.code !== 0) throw classifyFailure(add, 'Git no ha podido apartar tus ediciones.')
}
export const withStash = (error: AppError, stay: string): AppError => (stay === '' ? error : new AppError(error.code, error.message + stay, { cause: error, ...(error.detail ? { detail: error.detail } : {}) }))

/**
 * Guarda el disco tal como está en una entrada de stash normal. `git stash push` no funciona con conflictos, así que
 * se construye igual que él, sobre un índice privado: ni el índice real ni el disco cambian.
 */
export async function preserve(runner: GitRunner, repo: Repo, state: RepoState, base: Awaited<ReturnType<typeof readBase>>, touched: StatusEntry[], title: string, where = state.status.branch): Promise<{ oid: string; title: string }> {
  const draft = await IndexDraft.open(runner, repo, base)
  const run = async (args: string[], stdin?: Buffer, extra: Record<string, string> = {}): Promise<string> => {
    const r = await runner.run({ cwd: repo.root, kind: 'write', args, env: { ...draft.env, ...extra }, ...(stdin ? { stdin } : {}) })
    if (r.code !== 0) throw classifyFailure(r, 'No se han podido guardar tus ediciones, así que no se ha abortado nada.')
    return line(r.stdout)
  }
  const head = state.status.oid!
  // Como `git stash`: sin nombre configurado, el stash se crea igualmente.
  const known = await runner.run({ cwd: repo.root, quiet: true, args: ['var', 'GIT_COMMITTER_IDENT'] })
  const who: Record<string, string> = known.code === 0 ? {} : { GIT_AUTHOR_NAME: 'git', GIT_AUTHOR_EMAIL: 'git@stash', GIT_COMMITTER_NAME: 'git', GIT_COMMITTER_EMAIL: 'git@stash' }
  try {
    const conflicts = touched.filter((e) => e.type === 'unmerged')
    if (conflicts.length > 0) await writeIndexEntries(runner, repo, draft, await atHead(runner, repo, head, conflicts))
    const index = await run(['commit-tree', '-p', head, '-m', `index on ${where}: ${title}`, await run(['write-tree'])], undefined, who)
    await run(['update-index', '-z', '--add', '--remove', '--stdin'], Buffer.concat(touched.filter((e) => e.exact && !e.sub.startsWith('S')).flatMap((e) => [e.pathBytes, NUL])))
    const oid = await run(['commit-tree', '-p', head, '-p', index, '-m', `On ${where}: ${title}`, await run(['write-tree'])], undefined, who)
    await run(['stash', 'store', '--quiet', '-m', `On ${where}: ${title}`, oid])
    const now = (await readState(runner, repo)).stashes.find((s) => s.oid === oid)
    if (!now) throw new AppError('RESULT_UNKNOWN', 'Git no ha guardado tus ediciones en el stash. No se ha abortado nada.')
    return { oid, title }
  } finally {
    await draft.dispose()
  }
}

async function atHead(runner: GitRunner, repo: Repo, head: string, entries: StatusEntry[]): Promise<{ pathBytes: Buffer; mode: string; oid: string }[]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-tree', '-r', '-z', '--full-tree', head] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer la rama.')
  const known = new Map<string, { mode: string; oid: string }>()
  for (const record of splitNul(r.stdout)) {
    const tab = record.indexOf(9)
    const [mode, , oid] = record.toString('latin1', 0, tab).split(' ')
    known.set(record.toString('latin1', tab + 1), { mode: mode!, oid: oid! })
  }
  return entries.map((e) => ({ pathBytes: e.pathBytes, mode: '', oid: '', ...known.get(e.pathBytes.toString('latin1')) }))
}
