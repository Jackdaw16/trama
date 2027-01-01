import type { RebasePlan, RebaseStep, SeriesCommit } from '../../../shared/types'
import { call, toInfo } from '@/lib/api'
import { plural } from '@/lib/utils'
import { act } from './app'
import { openInBranch } from './amend'
import { settle, tellSequence, type Result } from './refs'
import { closeDialog, notify, openDialog, type RepoTab } from './store'

/** La lista de commits que se está ordenando. Solo es una propuesta: nada se escribe hasta confirmarla. */
export interface Layout { steps: RebaseStep[]; dropped: string[] }
export const layoutOf = (commits: SeriesCommit[]): Layout => ({ steps: commits.map((c) => ({ oid: c.oid, message: null, absorb: [], parts: [] })), dropped: [] })
const at = (l: Layout, oid: string): number => l.steps.findIndex((s) => s.oid === oid)

export function move(l: Layout, oid: string, to: number): Layout {
  const from = at(l, oid)
  if (from < 0 || to < 0 || to >= l.steps.length || to === from) return l
  const steps = [...l.steps]
  const [s] = steps.splice(from, 1)
  steps.splice(to, 0, s!)
  return { ...l, steps }
}
/** El mensaje que tendría ahora un paso. */
export const messageOf = (s: RebaseStep, known: ReadonlyMap<string, SeriesCommit>): string => s.message ?? known.get(s.oid)?.message ?? ''
/** ¿Se puede unir con el anterior? Un commit dividido no se une a la vez. */
export const canJoin = (l: Layout, oid: string): boolean => { const i = at(l, oid); return i > 0 && l.steps[i]!.parts.length === 0 && l.steps[i - 1]!.parts.length === 0 }
/** Une un commit con el anterior. `both`: junta los dos mensajes; si no, se queda el del anterior. */
export function join(l: Layout, oid: string, both: boolean, known: ReadonlyMap<string, SeriesCommit>): Layout {
  if (!canJoin(l, oid)) return l
  const i = at(l, oid)
  const [older, newer] = [l.steps[i - 1]!, l.steps[i]!]
  const merged: RebaseStep = { ...older, absorb: [...older.absorb, newer.oid, ...newer.absorb], message: both ? `${messageOf(older, known)}\n\n${messageOf(newer, known)}` : older.message }
  return { ...l, steps: [...l.steps.slice(0, i - 1), merged, ...l.steps.slice(i + 1)] }
}
/** Vuelve a dejar suelto, justo después, uno que se había unido. */
export function part(l: Layout, host: string, oid: string): Layout {
  const i = at(l, host)
  const s = l.steps[i]
  if (!s?.absorb.includes(oid)) return l
  return { ...l, steps: [...l.steps.slice(0, i), { ...s, absorb: s.absorb.filter((o) => o !== oid) }, { oid, message: null, absorb: [], parts: [] }, ...l.steps.slice(i + 1)] }
}
export function drop(l: Layout, oid: string): Layout {
  const s = l.steps.find((x) => x.oid === oid)
  return s ? { steps: l.steps.filter((x) => x !== s), dropped: [...l.dropped, s.oid, ...s.absorb] } : l
}
/** Vuelve a la lista donde estaba: detrás del último de los anteriores a él que siga en ella. */
export function restore(l: Layout, oid: string, commits: SeriesCommit[]): Layout {
  if (!l.dropped.includes(oid)) return l
  const order = commits.map((c) => c.oid)
  const before = new Set(order.slice(0, order.indexOf(oid)))
  const i = l.steps.findLastIndex((s) => before.has(s.oid))
  return { steps: [...l.steps.slice(0, i + 1), { oid, message: null, absorb: [], parts: [] }, ...l.steps.slice(i + 1)], dropped: l.dropped.filter((o) => o !== oid) }
}
export const patch = (l: Layout, oid: string, change: Partial<RebaseStep>): Layout => ({ ...l, steps: l.steps.map((s) => (s.oid === oid ? { ...s, ...change } : s)) })
/** Las correcciones (`fixup! …`) que siguen sueltas y cuyo commit está en la lista. */
export const loose = (l: Layout, commits: SeriesCommit[]): SeriesCommit[] => commits.filter((c) => c.fixes !== null && at(l, c.oid) >= 0 && l.steps.some((s) => s.oid === c.fixes && s.parts.length === 0) && l.steps[at(l, c.oid)]!.parts.length === 0)
/** Une cada corrección con el commit que corrige, en orden. `amend!` y `squash!` traen además su mensaje. */
export function place(l: Layout, commits: SeriesCommit[], known: ReadonlyMap<string, SeriesCommit>): Layout {
  let next = l
  for (const c of loose(l, commits)) {
    const host = next.steps.find((s) => s.oid === c.fixes)
    const own = next.steps.find((s) => s.oid === c.oid)
    if (!host || !own) continue
    const body = c.message.split('\n').slice(1).join('\n').trim()
    const message = /^amend! /.test(c.message) && body ? body : /^squash! /.test(c.message) && body ? `${messageOf(host, known)}\n\n${body}` : host.message
    next = { ...next, steps: next.steps.filter((s) => s !== own).map((s) => (s === host ? { ...s, message, absorb: [...s.absorb, own.oid, ...own.absorb] } : s)) }
  }
  return next
}
/** Une varios en el más antiguo de ellos, con los mensajes juntos. Vale aunque no estén seguidos. */
export function joinAll(l: Layout, oids: string[], known: ReadonlyMap<string, SeriesCommit>): Layout {
  const list = l.steps.filter((s) => oids.includes(s.oid))
  const [host, ...rest] = list
  if (!host || rest.length === 0) return l
  const merged: RebaseStep = { ...host, absorb: [...host.absorb, ...rest.flatMap((s) => [s.oid, ...s.absorb])], message: list.map((s) => messageOf(s, known)).join('\n\n') }
  return { ...l, steps: l.steps.filter((s) => !rest.includes(s)).map((s) => (s === host ? merged : s)) }
}

export const REBASING = 'Ordenando commits'
export const confirmRebase = (tab: RepoTab, plan: RebasePlan): Promise<Result> => act(tab, REBASING, async (): Promise<Result> => {
  try {
    const out = await call('confirmRebase', tab.id, plan.planId!)
    closeDialog(tab)
    tab.history.setState({ picked: new Set() })
    if (out.status === 'stopped') {
      tellSequence(tab, { kind: 'rebase', saved: null, status: out.info.conflicts > 0 ? 'conflicts' : 'stopped', info: out.info }, 'continue')
      if (out.reason) notify(tab, { tone: 'warn', sticky: true, title: 'Git se ha parado', detail: out.reason })
      return 'done'
    }
    tab.set({ undo: null })
    notify(tab, { tone: 'ok', sticky: true, title: plan.onto && plan.onto.oid !== null && plan.rows.every((r) => !r.kept) && plan.same === false ? `${out.branch} tiene ahora sus ${plural(out.count, 'commit', 'commits')} encima de ${plan.onto.label}` : `${out.branch} queda con ${plural(out.count, 'commit', 'commits')}`, text: 'No se ha publicado nada, y la versión anterior se conserva.', action: { label: 'Abrir la anterior en otra rama…', run: () => openInBranch(tab, { oid: out.previous, branch: out.branch, operation: 'rebase' }) } })
    return 'done'
  } catch (e) { const error = toInfo(e); return error.code === 'STALE_STATE' ? { stale: error.message } : settle(tab, e) }
})

/** Confirma lo preparado como corrección de otro commit. El mensaje es el de `git commit --fixup`: cualquier Git sabe colocarla. */
export const commitFixup = (tab: RepoTab, target: SeriesCommit): Promise<Result> => act(tab, 'Confirmando', async (): Promise<Result> => {
  const subject = target.message.split('\n')[0]!.replace(/^(?:(?:fixup|squash|amend)! )+/, '')
  try {
    await call('commit', tab.context, `fixup! ${subject}\n`)
    closeDialog(tab)
    tab.set({ undo: null })
    notify(tab, { tone: 'ok', sticky: true, title: `Corrección de «${subject}» confirmada`, text: 'Es un commit aparte hasta que la unas.', action: { label: 'Unirla ahora…', run: () => openDialog(tab, { kind: 'rebase', place: true }) } })
    return 'done'
  } catch (e) { return settle(tab, e) }
})
