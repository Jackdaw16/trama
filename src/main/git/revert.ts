import type { DiffDoc, RevertOutcome, RevertPlan } from '../../shared/types'
import { AppError } from './app-error'
import { commit } from './commit'
import { readParents } from './commits'
import { compareFiles, resolveEnd, simulateMerge } from './compare'
import { readPending } from './conflicts'
import { diffSimulated } from './diff'
import type { GitRunner } from './exec'
import { IndexDraft, readBase } from './index-file'
import { contains } from './landing'
import { calculate, collisions, ignoredStop, treeChanges } from './merge'
import type { Repo } from './repo'
import { blockedReason, readState, type RepoState } from './state'

/**
 * Revertir un commit: otro que deshace lo que hizo. No reescribe nada, así que sirve también con lo publicado. Se simula
 * antes y se confirma por el mismo camino que una fusión: Git lo calcula con la rama retenida y, si sale lo que se enseñó,
 * se crea el commit. Con conflictos queda en curso, y se termina o se aborta igual que una fusión.
 */
export interface RevertRecord {
  plan: RevertPlan
  createdAt: number
  headKey: string
  statusKey: string
  /** Lado al que se va: el padre que se conserva. */
  parent: string | null
  /** Árbol que tiene que resultar. null si se esperan conflictos. */
  tree: string | null
  added: Buffer[]
}

const LIST = 200

export async function planRevert(runner: GitRunner, repo: Repo, state: RepoState, oid: string, mainline: number | null, planId: string, signal: AbortSignal): Promise<RevertRecord> {
  const { parents, missing } = await readParents(runner, repo, oid)
  const meta = await runner.run({ cwd: repo.root, quiet: true, signal, args: ['log', '-1', '--no-show-signature', '--no-notes', '--no-color', '--format=%s%x00%an%x00%at', oid, '--'] })
  const [subject = '', author = '', time = '0'] = meta.stdout.toString('utf8').replace(/\n$/, '').split('\0')
  const branch = state.head.kind === 'branch' ? state.head.branch : null
  const plan: RevertPlan = {
    planId: null, repository: repo.name, worktree: repo.root, branch, head: state.status.oid, commit: { oid, subject, author, time: Number(time) }, parents: [], mainline: null, files: null, conflicts: [], message: null, stops: [], notes: []
  }
  const record: RevertRecord = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, parent: null, tree: null, added: [] }
  const stop = (code: RevertPlan['stops'][number]['code'], text: string, files?: string[]): void => { plan.stops.push({ code, text, ...(files ? { files } : {}) }) }

  const blocked = blockedReason(state)
  if (blocked) { stop('operation', blocked); return record }
  if (state.head.kind !== 'branch') { stop('outside', 'HEAD está separado de cualquier rama. Crea una rama aquí antes.'); return record }
  if ((await contains(runner, repo, oid, 'HEAD')) !== true) { stop('outside', `Este commit no está en ${branch}: no hay nada que deshacer en ella. Cambia antes a la rama que lo tiene.`); return record }
  if (missing.length > 0) { stop('shallow', 'El padre de este commit no está en este clon poco profundo, así que no se sabe qué cambió.'); return record }
  if (parents.length === 0) { stop('first', 'Es el primer commit: revertirlo vaciaría el proyecto. Trama no lo hace.'); return record }
  if (parents.length > 1) {
    plan.parents = await Promise.all(parents.map(async (p) => ({ oid: p, subject: (await resolveEnd(runner, repo, state, p)).subject })))
    // Cuál se conserva lo decide quien sabe qué fusionó. Ninguno se da por bueno.
    if (mainline === null || mainline > parents.length) return record
    plan.mainline = mainline
    plan.notes.push('Git seguirá dando por fusionado lo que entró aquí. Para volver a traerlo habrá que revertir esta reversión: fusionar otra vez no basta.')
  }
  const parent = parents[(mainline ?? 1) - 1]!
  record.parent = parent
  const head = state.head.oid
  const changes = await simulateMerge(runner, repo, head, parent, async ({ tree, paths, env }) => {
    plan.conflicts = paths
    if (paths.length === 0) record.tree = tree
    plan.files = await compareFiles(runner, repo, head, tree, signal, env)
    return treeChanges(runner, repo, head, tree, env)
  }, signal, oid)
  record.added = changes.added
  if (plan.files?.files.length === 0 && plan.conflicts.length === 0) { stop('nothing', `Lo que hizo este commit ya no está en ${branch}: no queda nada que revertir.`); return record }
  plan.message = messageFor(oid, subject, parents.length > 1 ? parent : null)
  if (state.status.entries.length > 0) stop('dirty', 'Hay cambios sin confirmar. Para revertir, el árbol tiene que estar limpio, también sin archivos nuevos.', state.status.entries.slice(0, LIST).map((e) => e.path))
  if (changes.submodules) stop('submodule', 'Revertirlo cambia un submódulo y Trama no los confirma. Hazlo con Git.')
  const dirty = new Set(state.status.entries.map((e) => e.path))
  const lost = (await collisions(runner, repo, changes.added)).filter((p) => !dirty.has(p))
  if (lost.length > 0) plan.stops.push(ignoredStop(lost, 'esta reversión'))
  if (plan.stops.length === 0) plan.planId = planId
  return record
}

/** El mensaje que escribe `git revert`, también al revertir una reversión. */
export function messageFor(oid: string, subject: string, parent: string | null): string {
  const again = /^Revert "((?!Revert ").*)$/.exec(subject)
  return `${again ? `Reapply "${again[1]}` : `Revert "${subject}"`}\n\nThis reverts commit ${oid}${parent ? `, reversing\nchanges made to ${parent}` : ''}.`
}

/** La diferencia de un archivo: de como está ahora a como quedará. Se vuelve a simular, porque el resultado no se guarda. */
export function revertDiff(runner: GitRunner, repo: Repo, { plan, parent }: RevertRecord, path: string, signal: AbortSignal): Promise<DiffDoc> {
  if (!plan.head || !parent) throw new AppError('NOT_FOUND', 'Todavía no se sabe cómo quedaría ese archivo.')
  return simulateMerge(runner, repo, plan.head, parent, ({ tree, env }) => diffSimulated(runner, repo, plan.head!, tree, env, 'revertido', path, signal), signal, plan.commit.oid)
}

const changed = (what: string): AppError => new AppError('STALE_STATE', `${what} No se ha revertido nada: revisa la propuesta otra vez.`)

export async function runRevert(runner: GitRunner, repo: Repo, record: RevertRecord, message: string): Promise<RevertOutcome> {
  const { plan } = record
  const { oid } = plan.commit
  const branch = plan.branch!
  let state = await readState(runner, repo)
  const blocked = blockedReason(state)
  if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
  if (state.headKey !== record.headKey) throw changed(`${branch} se ha movido, o ya no es la rama en la que estás.`)
  if (state.statusKey !== record.statusKey || state.status.entries.length > 0) throw changed('Los archivos han cambiado.')
  const lost = await collisions(runner, repo, record.added)
  if (lost.length > 0) throw new AppError('IGNORED_COLLISION', ignoredStop(lost, 'esta reversión').text, { detail: lost.slice(0, LIST).join('\n') })

  try {
    await calculate(runner, repo, state, 'revert', ['revert', '--no-commit', '--no-edit', ...(plan.mainline === null ? [] : ['--mainline', String(plan.mainline)]), oid])
    const base = await readBase(repo)
    state = await readState(runner, repo)
    if (state.head.kind !== 'branch' || state.head.branch !== branch || state.head.oid !== plan.head) throw new AppError('RESULT_UNKNOWN', `Otro programa ha movido ${branch} justo al revertir.`)
    const conflicts = state.status.entries.filter((e) => e.type === 'unmerged').length
    if (conflicts > 0) return { branch, reverted: oid, status: 'conflicts', conflicts }
    if (record.tree === null) throw new AppError('STALE_STATE', 'El pronóstico esperaba conflictos y Git no ha encontrado ninguno. No se ha confirmado.')
    const current = state
    const unchanged = async (): Promise<boolean> => (await readPending(runner, repo, current)).heads.join() === oid
    if (!(await unchanged())) throw new AppError('STALE_STATE', 'La reversión en curso no es la que has revisado.')
    const draft = await IndexDraft.open(runner, repo, base)
    try {
      return { branch, reverted: oid, status: 'reverted', commit: await commit(runner, repo, state, draft, message, { pending: { kind: 'revert', heads: [], unchanged, expected: record.tree } }) }
    } finally {
      await draft.dispose()
    }
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    // Antes de empezar no había nada en curso. Si ahora lo hay, y el commit no existe, es que se ha quedado a medias.
    const open = error.commit === undefined && (await readState(runner, repo)).operation === 'revert'
    throw open ? new AppError(error.code, `${error.message} La reversión está hecha y sin confirmar: termínala o abórtala en Cambios.`, { cause: error, ...(error.detail ? { detail: error.detail } : {}) }) : error
  }
}
