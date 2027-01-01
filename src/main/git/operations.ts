import type { Operation, DeedKind, OperationsPage, RecoveryPoint } from '../../shared/types'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { guardsOf } from './guards'
import { kindOf } from './moves'
import { splitNul } from './nul-split'
import { listPoints, unreachable, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Lo que se ha hecho en este clon y cómo volver atrás. No hay un registro nuevo: se juntan el de Git, que dice por dónde ha
 * pasado cada rama, y los puntos de recuperación, que guardan lo que se dejó atrás. Cada fila ofrece solo lo que la evidencia
 * sostiene hoy: deshacer lo que nadie más tiene, revertir lo publicado o recuperar una copia.
 */
const LIMIT = 400
interface Step { ref: string; oid: string; at: number; why: string; subject: string; before: string | null }

async function steps(runner: GitRunner, repo: Repo): Promise<{ list: Step[]; truncated: boolean }> {
  const r = await runner.run({
    cwd: repo.root, quiet: true,
    args: ['log', '--walk-reflogs', '--branches', `--max-count=${LIMIT * 2 + 1}`, '-z', '--date=unix', '--no-show-signature', '--no-color', '--no-decorate', '--format=%H%x00%gD%x00%gs%x00%s', '--']
  })
  if (r.code !== 0) { if (/reflog|unknown revision|bad revision|does not have any commits/i.test(r.stderr)) return { list: [], truncated: false }; throw classifyFailure(r, 'Git no ha podido leer el registro de las ramas.') }
  const f = splitNul(r.stdout).map((b) => b.toString('utf8'))
  const list: Step[] = []
  const last = new Map<string, Step>()
  for (let i = 0; i + 3 < f.length; i += 4) {
    const at = /^(.*)@\{(\d+)\}$/s.exec(f[i + 1]!)
    if (!at) continue
    const step: Step = { ref: at[1]!.startsWith('refs/') ? at[1]! : `refs/heads/${at[1]!}`, oid: f[i]!, at: Number(at[2]), why: f[i + 2]!, subject: f[i + 3]!, before: null }
    // Van del más nuevo al más viejo: el siguiente de la misma rama es de donde venía.
    const newer = last.get(step.ref)
    if (newer) newer.before = step.oid
    last.set(step.ref, step)
    list.push(step)
  }
  return { list, truncated: f.length / 4 > LIMIT * 2 }
}

export interface Evidence {
  head: { ref: string | null; oid: string | null }
  /** Commits que ninguna rama, tag ni copia remota contiene. null: no se sabe. */
  lost: ReadonlySet<string> | null
  /** Los que no están en ningún remoto. */
  own: ReadonlySet<string>
  /** Los que no están en la rama actual. */
  away: ReadonlySet<string>
  tags: ReadonlySet<string>
  stashes: ReadonlySet<string>
  /** Por qué no se reescribe la rama actual, o null. */
  guard: string | null
}
const ADDS = new Set<DeedKind>(['commit', 'merge', 'cherry-pick', 'revert', 'pull'])
const POINTS: Record<string, DeedKind> = { amend: 'amend', uncommit: 'uncommit', clean: 'clean', tag: 'tag', rebase: 'rebase', prune: 'prune', worktree: 'worktree', move: 'move', stash: 'stash', discard: 'discard', 'rebase-abort': 'abort', 'pick-abort': 'abort' }
const short = (ref: string): string => ref.replace(/^refs\/heads\//, '')

export function joinOperations(list: Step[], points: RecoveryPoint[], e: Evidence): Operation[] {
  const free = new Map(points.map((p) => [p.id, p] as const))
  const out: Operation[] = []
  for (const s of list) {
    const reflog = kindOf(s.why)
    if (s.before === s.oid || reflog === 'branch' || reflog === 'switch' || s.before === null && reflog !== 'commit') continue
    // El mismo cambio consta en los dos sitios: manda el punto, que sabe cómo se llama lo que se hizo.
    const point = [...free.values()].find((p) => p.commit === s.before && p.after === s.oid && POINTS[p.operation] !== undefined)
    if (point) free.delete(point.id)
    const kind: DeedKind = point ? POINTS[point.operation]! : reflog
    const op: Operation = { id: `${s.ref}@${s.at}:${s.oid}`, kind, at: s.at, name: short(s.ref), subject: s.subject, before: s.before, after: s.oid, way: null, target: null, point: point?.id ?? null, published: !e.own.has(s.oid), note: null }
    out.push(ADDS.has(kind) ? adds(op, s.ref, e) : replaces(op, e))
  }
  for (const p of free.values()) {
    const kind = POINTS[p.operation] ?? 'other'
    const op: Operation = { id: p.id, kind, at: p.at / 1000, name: p.branch ?? '', subject: p.subject, before: p.commit, after: p.after, way: 'branch', target: p.oid, point: p.id, published: false, note: null }
    if (kind === 'tag') { op.way = 'tag'; if (e.tags.has(op.name)) { op.way = null; op.note = 'Ya vuelve a haber un tag con ese nombre.' } }
    if (kind === 'stash' || kind === 'discard') { op.way = kind === 'stash' ? 'stash' : 'files'; if (e.stashes.has(p.oid)) { op.way = null; op.note = 'Ya está en la lista de stash.' } }
    out.push(op)
  }
  return out.sort((a, b) => b.at - a.at)
}
/** Puso algo encima de la rama. Lo de antes sigue debajo: lo que se pregunta es cómo quitar lo nuevo. */
function adds(op: Operation, ref: string, e: Evidence): Operation {
  const { after } = op
  if (e.lost?.has(after!)) return { ...op, way: 'branch', target: after, note: 'Ninguna rama lo tiene ya. Solo lo recuerda el registro de Git, que caduca.' }
  if (op.kind === 'pull') return { ...op, note: 'Trajo lo que ya estaba en el remoto.' }
  if (e.away.has(after!)) return { ...op, note: `Está en ${op.name}: cámbiate a esa rama para deshacerlo o revertirlo.` }
  const tip = ref === e.head.ref && after === e.head.oid
  if (tip && !op.published && op.kind !== 'merge' && op.before !== null && !e.guard) return { ...op, way: 'undo', target: after }
  return { ...op, way: 'revert', target: after, note: op.published ? 'Está publicado: se revierte con un commit nuevo.' : e.guard ?? (tip ? 'Una fusión no se deshace: se revierte con un commit nuevo.' : 'Tiene otros encima: se revierte, o se quita con «Ordenar mis commits».') }
}
/** Cambió la rama por otra versión. Se recupera lo que había antes, si no está en otro sitio. */
function replaces(op: Operation, e: Evidence): Operation {
  if (op.point) return { ...op, way: 'branch', target: op.before }
  if (op.before && e.lost?.has(op.before)) return { ...op, way: 'branch', target: op.before, note: 'Lo de antes solo lo recuerda el registro de Git, que caduca.' }
  return { ...op, note: 'Lo de antes sigue en alguna rama.' }
}

export async function readOperations(runner: GitRunner, repo: Repo, state: RepoState, journal: RecoveryJournal): Promise<OperationsPage> {
  const [log, points] = await Promise.all([steps(runner, repo), listPoints(runner, repo, journal, state.broken)])
  const oids = [...new Set([...log.list.flatMap((s) => [s.oid, ...(s.before ? [s.before] : [])])])]
  const outside = async (...of: string[]): Promise<Set<string>> => {
    if (oids.length === 0) return new Set()
    const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 64 * 1024 * 1024 }, args: ['rev-list', '--stdin', '--not', ...of], stdin: `${oids.join('\n')}\n` })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido mirar dónde está cada commit.')
    return new Set(r.stdout.toString('latin1').split('\n').filter(Boolean))
  }
  const head = state.status.oid
  const [lost, own, away] = await Promise.all([unreachable(runner, repo, oids, state.broken), outside(...state.broken.filter((b) => b.ref.startsWith('refs/remotes/')).map((b) => `--exclude=${b.ref.slice(13)}`), '--remotes'), head ? outside(head) : new Set(oids)])
  const ref = state.head.kind === 'branch' ? state.head.ref : null
  const why = ref ? guardsOf(state).why(short(ref)) : null
  const items = joinOperations(log.list, points, {
    head: { ref, oid: head }, lost, own, away, tags: new Set(state.refs.filter((r) => r.ref.startsWith('refs/tags/')).map((r) => r.ref.slice(10))), stashes: new Set(state.stashes.map((s) => s.oid)),
    guard: ref ? (why ? `${short(ref)} ${why}: se revierte con un commit nuevo.` : null) : 'No hay ninguna rama activa: se revierte con un commit nuevo.'
  })
  return { items: items.slice(0, LIMIT), truncated: log.truncated || items.length > LIMIT }
}
