import type { CopyOutcome, CopyPlan, CopyTarget, DiffDoc } from '../../shared/types'
import { AppError } from './app-error'
import { switchBranch, validateBranchName } from './branches'
import { classifyFailure } from './classify'
import { compareFiles, replay, withScratch } from './compare'
import { diffSimulated, emptyTree } from './diff'
import type { GitRunner } from './exec'
import { collisions, ignoredStop, treeChanges } from './merge'
import { dropUnused, savePoint, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { reviewSeries } from './rewrite'
import { readSequence } from './sequence'
import { blockedReason, readState, type RepoState } from './state'

/**
 * Llevar commits a otra rama: copiarlos (cherry-pick) o, si son los últimos de la rama activa y nadie más los tiene,
 * moverlos. Primero llegan al destino, se comprueba que están, y solo entonces se retiran del origen.
 */
export interface CopyRecord {
  plan: CopyPlan
  createdAt: number
  headKey: string
  statusKey: string
  target: CopyTarget
  /** Los que no cambian nada no se aplican: Git se detendría en cada uno. */
  apply: string[]
  tree: string | null
  /** Lo que hace falta para volver a calcular el resultado: sus árboles no se guardan en el repositorio. */
  steps: { oid: string; parent: string | null }[]
  added: Buffer[]
  move: { ref: string; base: string; tip: string } | null
}
const LIST = 200
const out = (b: Buffer): string => b.toString('utf8')

/** `oids`: en el orden en que se aplicarán. */
export async function planCopy(runner: GitRunner, repo: Repo, state: RepoState, oids: string[], target: CopyTarget, move: boolean, doubtful: string[], planId: string, signal: AbortSignal): Promise<CopyRecord> {
  const wanted = [...new Set(oids)]
  const meta = await runner.run({ cwd: repo.root, quiet: true, signal, args: ['log', '--no-walk=unsorted', '--stdin', '-z', '--no-show-signature', '--no-notes', '--no-color', '--no-decorate', '--format=%H%x00%P%x00%an%x00%at%x00%s'], stdin: `${wanted.join('\n')}\n` })
  if (meta.code !== 0) throw new AppError('NOT_FOUND', 'Alguno de esos commits no está en este clon.')
  const f = out(meta.stdout).split('\0')
  const commits = new Map<string, { oid: string; parents: string[]; author: string; time: number; subject: string }>()
  for (let i = 0; i + 4 < f.length; i += 5) commits.set(f[i]!, { oid: f[i]!, parents: f[i + 1]!.split(' ').filter(Boolean), author: f[i + 2]!, time: Number(f[i + 3]) || 0, subject: f[i + 4]! })
  const list = wanted.map((oid) => commits.get(oid)!)

  const active = state.head.kind === 'branch' ? state.head : null
  const fresh = target.kind === 'new'
  const start = fresh ? (/^refs\//.test(target.start) ? state.refs.find((r) => r.ref === target.start)?.oid : target.start) : state.branches.find((b) => b.ref === target.ref)?.oid
  if (!start) throw new AppError('NOT_FOUND', 'La rama de destino ya no existe.')
  const name = fresh ? target.name : target.ref.slice(11)
  const last = list.at(-1)!
  // Una rama que nace en el último de ellos ya los tiene: no hay nada que copiar.
  const same = fresh && start === last.oid && list.every((c, i) => i === 0 || c.parents[0] === list[i - 1]!.oid)
  const plan: CopyPlan = {
    planId: null, target: { name, oid: start, fresh, active: !fresh && active?.ref === target.ref }, from: active?.branch ?? null, same,
    commits: list.map((c) => ({ oid: c.oid, subject: c.subject, author: c.author, time: c.time, status: same ? 'clean' : 'unknown', paths: [] })), files: null, stops: [], notes: [], move: await reviewMove(runner, repo, state, list, doubtful)
  }
  const record: CopyRecord = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, target, apply: [], tree: null, steps: list.map((c) => ({ oid: c.oid, parent: c.parents[0] ?? null })), added: [], move: null }
  const stop = (code: CopyPlan['stops'][number]['code'], text: string, files?: string[]): void => { plan.stops.push({ code, text, ...(files ? { files } : {}) }) }
  const blocked = blockedReason(state)
  if (blocked) { stop('operation', blocked); return record }
  if (move && plan.move.reason === null) record.move = { ref: active!.ref, base: list[0]!.parents[0]!, tip: active!.oid }

  if (!same) {
    if (list.some((c) => c.parents.length > 1)) { stop('merge', 'Hay un commit de fusión. Copiar una fusión exige decidir qué lado se conserva: copia los commits que trajo, o fusiona la rama.'); return record }
    const changes = await withScratch(repo, async (env) => {
      const r = await replay(runner, repo, env, start, record.steps, signal)
      r.steps.forEach((s, i) => { plan.commits[i]!.status = s.status; plan.commits[i]!.paths = s.paths })
      record.apply = r.steps.filter((s) => s.status !== 'empty').map((s) => s.oid)
      if (r.steps.some((s) => s.status === 'conflict')) {
        // De los que no se pueden calcular se mira al menos qué archivos traen.
        const rest = await Promise.all(r.steps.flatMap((s, i) => (s.status === 'conflict' || s.status === 'unknown' ? [treeChanges(runner, repo, list[i]!.parents[0] ?? emptyTree(repo), s.oid)] : [])))
        const sure = await treeChanges(runner, repo, start, r.tree, env)
        return { added: [sure, ...rest].flatMap((c) => c.added), submodules: [sure, ...rest].some((c) => c.submodules) }
      }
      record.tree = r.tree
      plan.files = await compareFiles(runner, repo, start, r.tree, signal, env)
      return treeChanges(runner, repo, start, r.tree, env)
    })
    if (record.apply.length === 0) stop('nothing', `${name} ya tiene lo que hacen ${list.length === 1 ? 'este commit' : 'estos commits'}: no queda nada que copiar.`)
    if (changes.submodules) stop('submodule', 'Cambian un submódulo y Trama no los confirma. Hazlo con Git.')
    if (state.status.entries.length > 0) stop('dirty', 'Hay cambios sin confirmar. Para copiar commits, el árbol tiene que estar limpio, también sin archivos nuevos.', state.status.entries.slice(0, LIST).map((e) => e.path))
    const arriving = plan.target.active || state.status.oid === null ? [] : (await treeChanges(runner, repo, state.status.oid, start)).added
    record.added = [...arriving, ...changes.added]
    const dirty = new Set(state.status.entries.map((e) => e.path))
    const lost = (await collisions(runner, repo, record.added)).filter((p) => !dirty.has(p))
    if (lost.length > 0) plan.stops.push(ignoredStop(lost, 'esta copia'))
  }
  if (!fresh && state.branches.find((b) => b.ref === target.ref)?.busyWorktree) stop('worktree', `${name} está abierta en otro worktree. Hazlo desde allí.`)
  if (!active && !fresh) plan.notes.push(`HEAD está separado. Pasarás a ${name}.`)
  if (move && plan.move.reason !== null) stop('move', plan.move.reason)
  if (record.move) plan.notes.push(...plan.move.notes)
  if (plan.stops.length === 0) plan.planId = planId
  return record
}

/** Cómo quedará un archivo en el destino. */
export function copyDiff(runner: GitRunner, repo: Repo, { plan, steps, tree }: CopyRecord, path: string, signal: AbortSignal): Promise<DiffDoc> {
  if (!tree) throw new AppError('NOT_FOUND', 'Todavía no se sabe cómo quedaría ese archivo.')
  return withScratch(repo, async (env) => diffSimulated(runner, repo, plan.target.oid, (await replay(runner, repo, env, plan.target.oid, steps, signal)).tree, env, 'con los commits', path, signal))
}

/** ¿Se pueden retirar del origen? Solo los últimos de la rama activa, en su orden, y solo si constan como privados. */
async function reviewMove(runner: GitRunner, repo: Repo, state: RepoState, list: { oid: string; parents: string[] }[], doubtful: string[]): Promise<CopyPlan['move']> {
  const no = (reason: string, guarded = false): CopyPlan['move'] => ({ from: null, base: null, reason, guarded, notes: [] })
  if (state.head.kind !== 'branch') return no('HEAD está separado de cualquier rama.')
  const { branch, oid, ref } = state.head
  const row = list.at(-1)!.oid === oid && list.every((c, i) => c.parents.length === 1 && (i === 0 || c.parents[0] === list[i - 1]!.oid))
  if (!row) return no(`Mover retira commits del final de ${branch}, y estos no son los últimos tal cual. Cópialos, y quítalos después ordenando el historial.`)
  const { stops, notes } = await reviewSeries(runner, repo, state, ref, list.map((c) => c.oid), doubtful)
  if (stops.length > 0) return no(stops.map((s) => s.text).join(' '), stops.some((s) => s.code === 'protected'))
  return { from: branch, base: list[0]!.parents[0]!, reason: null, guarded: false, notes }
}

const changed = (what: string): AppError => new AppError('STALE_STATE', `${what} No se ha hecho nada: revisa la propuesta otra vez.`)

export async function runCopy(runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: CopyRecord, note: boolean): Promise<CopyOutcome> {
  const { plan, target } = record
  const { name } = plan.target
  let state = await readState(runner, repo)
  const blocked = blockedReason(state)
  if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
  if (state.headKey !== record.headKey) throw changed('La rama en la que estás se ha movido o es otra.')
  if (!plan.same && (state.statusKey !== record.statusKey || state.status.entries.length > 0)) throw changed('Los archivos han cambiado.')
  const now = target.kind === 'new' ? (/^refs\//.test(target.start) ? state.refs.find((r) => r.ref === target.start)?.oid : target.start) : state.branches.find((b) => b.ref === target.ref)?.oid
  if (now !== plan.target.oid) throw changed(`${target.kind === 'new' ? 'El punto de partida' : name} se ha movido.`)
  if (target.kind === 'new') await validateBranchName(runner, repo, state, name)
  const lost = await collisions(runner, repo, record.added)
  if (lost.length > 0) throw new AppError('IGNORED_COLLISION', ignoredStop(lost, 'esta copia').text, { detail: lost.slice(0, LIST).join('\n') })

  const here = state.head
  if (target.kind === 'new') {
    const args = ['switch', '--no-guess', '--no-track', '--no-overwrite-ignore', '--no-recurse-submodules', '-c', name, ...(plan.same && here.kind !== 'unborn' && here.oid === plan.target.oid ? [] : [plan.target.oid])]
    const r = await runner.run({ cwd: repo.root, kind: 'write', args })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido crear la rama.')
  } else if (!plan.target.active) await switchBranch(runner, repo, state, target.ref)

  let tip = plan.target.oid
  if (!plan.same) {
    state = await readState(runner, repo)
    if (state.head.kind !== 'branch' || state.head.branch !== name || state.head.oid !== plan.target.oid) throw new AppError('RESULT_UNKNOWN', `Otro programa ha movido ${name} a la vez. No se ha copiado nada.`)
    const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['cherry-pick', ...(note ? ['-x'] : []), ...record.apply] })
    state = await readState(runner, repo)
    if (state.operation === 'cherry-pick') {
      const info = await readSequence(runner, repo, state)
      // Parado por algo que no es un conflicto, como un hook o la firma: se cuenta qué ha dicho Git.
      if (info.conflicts === 0 && !info.empty) throw withOpen(classifyFailure(r, 'Git no ha podido confirmar uno de los commits.', true))
      return { status: 'conflicts', branch: name, info, kept: record.move ? plan.from : null }
    }
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido copiar los commits.')
    tip = state.status.oid ?? ''
    const count = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--count', `${plan.target.oid}..${tip}`, '--'] })
    const tree = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', `${tip}^{tree}`] })
    if (Number(out(count.stdout).trim()) !== record.apply.length || (record.tree !== null && out(tree.stdout).trim() !== record.tree))
      throw new AppError('RESULT_UNKNOWN', `Git ha terminado, pero ${name} no ha quedado como se había calculado.${record.move ? ` ${plan.from} conserva los suyos.` : ''} Míralo en el historial.`)
  }
  const done = { status: 'done' as const, branch: name, oid: tip, count: plan.same ? plan.commits.length : record.apply.length, skipped: plan.same ? 0 : plan.commits.length - record.apply.length }
  if (!record.move) return { ...done, moved: null }

  // Ya están en el destino. Ahora, y no antes, el origen vuelve a donde estaba.
  const { ref, base, tip: was } = record.move
  const point = await savePoint(runner, repo, journal, { operation: 'move', branch: plan.from!, before: was })
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', '-m', `reset: moving to ${base}`, ref, base, was] })
  if (r.code !== 0) {
    await dropUnused(runner, repo, journal, point).catch(() => undefined)
    throw new AppError('RESULT_UNKNOWN', `Los commits ya están en ${name}, pero ${plan.from} ha cambiado mientras tanto y no se le han quitado.`, { detail: r.stderr.trim().slice(0, 2000) })
  }
  await journal.put({ ...point, after: base }).catch(() => undefined)
  return { ...done, moved: { from: plan.from!, previous: was, now: base } }
}
const withOpen = (error: AppError): AppError => new AppError(error.code, `${error.message} La copia sigue en curso: continúa o aborta en Cambios.`, { cause: error, ...(error.detail ? { detail: error.detail } : {}) })
