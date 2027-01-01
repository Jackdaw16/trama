import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SequenceInfo, SequenceKind, SequenceOutcome, SequencePlan, SequenceStep } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { readBase } from './index-file'
import { editedSince, preserve, tuck, withStash } from './merge-abort'
import type { StatusEntry } from './parse-status'
import { savePoint, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { isSequence, readState, type RepoState } from './state'

/**
 * Operaciones que van commit a commit y se pueden quedar a medias: rebase, cherry-pick y series de reversiones, las haya
 * empezado Trama o no. Lo que queda por hacer lo guarda Git en el disco, así que se retoman también después de reiniciar.
 */
export interface SequenceRecord { plan: SequencePlan; createdAt: number; headKey: string; statusKey: string; touched: StatusEntry[] }

const OID = /^[0-9a-f]{7,64}$/
const text = (b: Buffer): string => b.toString('utf8').trim()
const COMMAND: Record<SequenceKind, string> = { rebase: 'rebase', 'cherry-pick': 'cherry-pick', sequencer: 'revert' }
export const SEQUENCE_NAME: Record<SequenceKind, { the: string; over: string }> = {
  rebase: { the: 'el rebase', over: 'Rebase abortado' }, 'cherry-pick': { the: 'el cherry-pick', over: 'Cherry-pick abortado' }, sequencer: { the: 'la serie de reversiones', over: 'Serie de reversiones abortada' }
}

async function subjects(runner: GitRunner, repo: Repo, oids: string[]): Promise<Map<string, { oid: string; subject: string }>> {
  const out = new Map<string, { oid: string; subject: string }>()
  if (oids.length === 0) return out
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '--no-walk=unsorted', '--ignore-missing', '--stdin', '--no-show-signature', '--no-color', '--format=%H %s'], stdin: `${oids.join('\n')}\n` })
  for (const line of r.stdout.toString('utf8').split('\n').filter(Boolean)) {
    const oid = line.slice(0, line.indexOf(' '))
    // El archivo de pasos puede guardar el identificador abreviado.
    for (const asked of oids) if (oid.startsWith(asked)) out.set(asked, { oid, subject: line.slice(oid.length + 1) })
  }
  return out
}

function parseTodo(todo: string): { action: string; oid: string | null; text: string }[] {
  return todo.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#')).map((line) => {
    const [action = '', ...rest] = line.split(/\s+/)
    const oid = rest.find((w) => OID.test(w)) ?? null
    const long: Record<string, string> = { p: 'pick', r: 'reword', e: 'edit', s: 'squash', f: 'fixup', x: 'exec', b: 'break', l: 'label', t: 'reset', m: 'merge', d: 'drop', u: 'update-ref' }
    return { action: long[action] ?? action, oid: ['exec', 'x', 'label', 'l', 'reset', 't', 'update-ref', 'u'].includes(action) ? null : oid, text: line.slice(action.length).trim() }
  })
}

export async function readSequence(runner: GitRunner, repo: Repo, state: RepoState): Promise<SequenceInfo> {
  const kind = state.operation
  if (!isSequence(kind)) throw new AppError('NOT_FOUND', 'No hay ninguna serie de commits en curso.')
  const read = (...names: string[]): Promise<string> => readFile(join(repo.gitDir, ...names), 'utf8').then((s) => s.trim(), () => '')
  const pseudo = async (ref: string): Promise<string | null> => text((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--quiet', '--verify', ref] })).stdout) || null
  const conflicts = state.status.entries.filter((e) => e.type === 'unmerged').length
  const staged = state.status.entries.some((e) => e.type !== 'untracked' && e.type !== 'unmerged' && e.x !== '.')
  const loose = state.status.entries.some((e) => e.type !== 'untracked' && e.type !== 'unmerged' && e.y !== '.')

  let current: string | null
  let original: string | null
  let branch = state.head.kind === 'branch' ? state.head.branch : null
  let onto: string | null = null
  let done = 0
  let total: number
  let todo: ReturnType<typeof parseTodo>
  let amending = false
  if (kind === 'rebase') {
    const dir = (await read('rebase-merge', 'head-name')) === '' && (await read('rebase-apply', 'head-name')) !== '' ? 'rebase-apply' : 'rebase-merge'
    const apply = dir === 'rebase-apply'
    branch = (await read(dir, 'head-name')).replace(/^refs\/heads\//, '') || null
    if (branch === 'detached HEAD') branch = null
    original = (await read(dir, 'orig-head')) || null
    onto = (await read(dir, 'onto')) || null
    done = Number(await read(dir, apply ? 'next' : 'msgnum')) || 0
    total = Number(await read(dir, apply ? 'last' : 'end')) || done
    todo = apply ? [] : parseTodo(await read(dir, 'git-rebase-todo'))
    current = (await read(dir, apply ? 'original-commit' : 'stopped-sha')) || (await pseudo('REBASE_HEAD'))
    // Parado en un «edit»: el commit ya está hecho y lo que se cambie lo corrige.
    amending = !apply && (await read(dir, 'amend')) !== ''
  } else {
    current = await pseudo(kind === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD')
    original = (await read('sequencer', 'head')) || null
    todo = parseTodo(await read('sequencer', 'todo'))
    // El primero de la lista es el que está a medias.
    if (current && todo[0]?.oid && current.startsWith(todo[0].oid)) todo = todo.slice(1)
    if (original && state.status.oid) done = Number(text((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--count', `${original}..${state.status.oid}`, '--'] })).stdout)) || 0
    original ??= state.status.oid
    total = done + (current ? 1 : 0) + todo.length
    done += current ? 1 : 0
  }
  const names = await subjects(runner, repo, [...(current ? [current] : []), ...todo.flatMap((t) => (t.oid ? [t.oid] : []))])
  const next = todo.map((t): SequenceStep => { const c = t.oid ? names.get(t.oid) : undefined; return { action: t.action, oid: c?.oid ?? t.oid, text: c?.subject ?? t.text } })
  const ontoRef = onto === null ? undefined : [...state.branches, ...state.remoteBranches].find((b) => b.oid === onto)
  const commands = todo.find((t) => t.action === 'exec')
  const editor = todo.find((t) => t.action === 'reword' || (t.action === 'merge' && / -c /.test(` ${t.text} `)))
  const outside = commands ? 'Entre los pasos que faltan hay órdenes que ejecutar (exec). Sigue en una terminal, donde veas lo que lanzan.' : editor ? 'Falta un paso que pide el mensaje en un editor (reword). Sigue en una terminal.' : null
  const files = (n: number): string => `Queda${n === 1 ? '' : 'n'} ${n === 1 ? 'un archivo' : `${n} archivos`} por resolver.`
  return {
    kind, branch, original, onto: onto === null ? null : { oid: onto, label: ontoRef ? ontoRef.ref.replace(/^refs\/(heads|remotes)\//, '') : onto.slice(0, 8) },
    done, total: Math.max(total, done), current: current ? (names.get(current) ?? { oid: current, subject: '' }) : null, next, conflicts,
    empty: conflicts === 0 && !staged && current !== null && !amending,
    stops: {
      continue: conflicts > 0 ? files(conflicts) : outside ?? (kind === 'rebase' && loose ? 'Hay cambios sin preparar en archivos con seguimiento, y Git no sigue hasta que los prepares con git add o los descartes.'
        : kind !== 'rebase' && !staged && current !== null ? 'Tal como está resuelto, este commit ya no cambia nada: omítelo.' : null),
      skip: outside ?? (current === null || amending ? 'No hay ningún commit a medias que omitir.' : null),
      abort: original === null ? 'No consta dónde estaba la rama antes de empezar. Abórtalo con Git.' : null
    }
  }
}

/** Revisión para omitir el commit a medias o para abortar entero. Solo lee. */
export async function planSequence(runner: GitRunner, repo: Repo, state: RepoState, action: 'skip' | 'abort', planId: string): Promise<SequenceRecord> {
  const info = await readSequence(runner, repo, state)
  const stop = info.stops[action]
  const tracked = state.status.entries.filter((e) => e.type !== 'untracked' && e.type !== 'ignored')
  // Rebase devuelve el disco entero a un commit. Los demás, solo lo que tocaron.
  const touched = info.kind === 'rebase' ? tracked : tracked.filter((e) => e.type === 'unmerged' || e.x !== '.')
  const edited = await editedSince(runner, repo)
  const own = touched.filter((e) => edited === null || edited.has(e.pathBytes.toString('latin1')) || (e.type !== 'unmerged' && e.y !== '.'))
  const made: SequencePlan['made'] = { total: 0, rows: [] }
  const from = info.kind === 'rebase' ? info.onto?.oid : info.original
  if (action === 'abort' && from && state.status.oid && from !== state.status.oid) {
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '--no-show-signature', '--no-color', '--format=%H %s', `${from}..${state.status.oid}`, '--'] })
    const rows = r.stdout.toString('utf8').split('\n').filter(Boolean)
    made.total = rows.length
    made.rows = rows.slice(0, 50).map((l) => ({ oid: l.slice(0, l.indexOf(' ')), subject: l.slice(l.indexOf(' ') + 1) }))
  }
  return {
    plan: { planId: stop ? null : planId, action, info, edited: own.map((e) => e.path), kept: state.status.entries.filter((e) => !touched.includes(e)).map((e) => e.path), made, stop },
    createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, touched
  }
}

/** Qué ha quedado después de mandar seguir a Git. Lo dice el repositorio, no su código de salida. */
async function outcome(runner: GitRunner, repo: Repo, before: SequenceInfo, r: { code: number; stderr: string; stdout: Buffer }, saved: SequenceOutcome['saved']): Promise<SequenceOutcome> {
  const state = await readState(runner, repo)
  const base = { kind: before.kind, saved }
  if (!isSequence(state.operation)) {
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido continuar.')
    return { ...base, status: 'done', branch: state.head.kind === 'branch' ? state.head.branch : null, oid: state.status.oid ?? '', previous: before.original }
  }
  const info = await readSequence(runner, repo, state)
  if (info.conflicts > 0) return { ...base, status: 'conflicts', info }
  const moved = info.current?.oid !== before.current?.oid || info.done !== before.done
  // Parada prevista: un paso «edit», un «break» o un commit que se ha quedado vacío.
  if (moved && (r.code === 0 || info.empty)) return { ...base, status: 'stopped', info }
  throw classifyFailure(r, 'Git no ha podido continuar y sigue en el mismo commit.')
}

export async function continueSequence(runner: GitRunner, repo: Repo, state: RepoState): Promise<SequenceOutcome> {
  const info = await readSequence(runner, repo, state)
  if (info.stops.continue) throw new AppError(info.conflicts > 0 ? 'CONFLICTS' : 'OPERATION_IN_PROGRESS', info.stops.continue)
  return outcome(runner, repo, info, await runner.run({ cwd: repo.root, kind: 'write', args: [COMMAND[info.kind], '--continue'] }), null)
}

export async function runSequence(runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: SequenceRecord): Promise<SequenceOutcome> {
  const { plan, touched } = record
  const { info, action } = plan
  const words = SEQUENCE_NAME[info.kind]
  const base = await readBase(repo)
  const state = await readState(runner, repo)
  if (state.headKey !== record.headKey || state.statusKey !== record.statusKey)
    throw new AppError('STALE_STATE', `Los archivos o ${words.the} han cambiado desde que lo revisaste. No se ha hecho nada; míralo otra vez.`)
  const where = info.branch ?? 'HEAD'
  const saved = plan.edited.length > 0 ? await preserve(runner, repo, state, base, touched, `${action === 'abort' ? words.over : 'Commit omitido'}: ${info.current?.subject.slice(0, 80) || info.current?.oid.slice(0, 8) || where}`, where) : null
  const stay = saved ? ` Lo que habías decidido está en el stash «${saved.title}».` : ''
  if (saved) await tuck(runner, repo, touched).catch((error: unknown) => { throw error instanceof AppError ? withStash(error, stay) : error })
  if (action === 'skip') return outcome(runner, repo, info, await runner.run({ cwd: repo.root, kind: 'write', args: [COMMAND[info.kind], '--skip'] }), saved)

  // Lo que ya se había recolocado deja de estar en ninguna rama.
  if (plan.made.total > 0) await savePoint(runner, repo, journal, { operation: info.kind === 'rebase' ? 'rebase-abort' : 'pick-abort', branch: where, before: state.status.oid! })
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: [COMMAND[info.kind], '--abort'] })
  if (r.code !== 0) throw withStash(classifyFailure(r, `Git no ha podido abortar ${words.the} y sigue en curso. Trama no lo fuerza.`), stay)
  const now = await readState(runner, repo)
  const back = info.branch === null ? now.head.kind === 'detached' : now.head.kind === 'branch' && now.head.branch === info.branch
  if (now.operation !== null || !back || now.status.oid !== info.original)
    throw new AppError('RESULT_UNKNOWN', `Git dice que ha abortado ${words.the}, pero ${where} no ha quedado como antes de empezar. Revisa el estado.${stay}`, { ...(r.stderr.trim() ? { detail: r.stderr.trim().slice(0, 2000) } : {}) })
  return { kind: info.kind, saved, status: 'aborted', branch: info.branch, oid: info.original!, previous: null }
}
