import type { Context, FileOutcome, FileRow, MergeOutcome, MergePlan, RepoSnapshot } from '../../../shared/types'
import { call, toInfo } from '@/lib/api'
import { commitRemarks } from '@/lib/resolution'
import { plural, shortOid } from '@/lib/utils'
import { act, explain, openFile } from './app'
import { headEnd, refEnd, startCompare } from './compare'
import { revealCommit } from './history'
import { closeDialog, notify, openDialog, type End, type Goal, type RepoTab, type Route } from './store'

/** Llevar una rama a otra: qué se puede hacer con dos ramas y cómo se cuenta lo que ha pasado. */
export const isBranch = (e: End): boolean => e.kind === 'branch' || e.kind === 'remote'
const oidOf = (s: RepoSnapshot, ref: string): string | undefined => [...s.branches, ...s.remoteBranches].find((b) => b.ref === ref)?.oid
/** Dos nombres para el mismo commit: no hay nada que llevar de uno a otro. */
export const sameTip = (s: RepoSnapshot, { source, target }: Route): boolean => { const oid = oidOf(s, source.end); return oid !== undefined && oid === oidOf(s, target.end) }

/**
 * Dónde se fusionaría de verdad. Una rama remota nunca recibe nada: solo vale si una rama local, y solo una, la sigue.
 */
export function mergeTarget(s: RepoSnapshot, { source, target }: Route): { target: End; via?: End } | { reason: string } {
  if (target.kind === 'branch') return { target }
  if (target.kind !== 'remote') return { reason: 'Solo se puede fusionar en una rama local.' }
  const followers = s.branches.filter((b) => b.upstream === target.label && !b.upstreamGone)
  if (followers.length === 0) return { reason: `Ninguna rama local sigue a ${target.label}.` }
  if (followers.length > 1) return { reason: `Varias ramas locales siguen a ${target.label}: elige una directamente.` }
  const local = refEnd(followers[0]!.ref)
  return local.end === source.end ? { reason: `${local.label} es la rama que aporta los cambios.` } : { target: local, via: target }
}

export const openRoute = (tab: RepoTab, route: Route, at: { x: number; y: number }): void => tab.set({ route: { ...route, ...at } })
export function openMerge(tab: RepoTab, route: Route): void {
  const to = mergeTarget(tab.state.snapshot, route)
  if ('reason' in to) { notify(tab, { tone: 'warn', title: to.reason }); return }
  openDialog(tab, { kind: 'merge', route: { source: route.source, target: to.target }, ...(to.via ? { via: to.via } : {}) })
}
export const openPr = (tab: RepoTab, route: Route): void => openDialog(tab, { kind: 'pr', route })
/** Lo que se hace al elegir la segunda rama. En `route` se vuelve a preguntar, con el mismo menú que al soltar. */
export function follow(tab: RepoTab, goal: Goal | undefined, route: Route): void {
  if (goal === 'merge') openMerge(tab, route)
  else if (goal === 'pr') openPr(tab, route)
  else if (goal === 'route') openRoute(tab, route, { x: Math.round(window.innerWidth / 2) - 130, y: Math.round(window.innerHeight * 0.22) })
  else void startCompare(tab, route.target, route.source)
}
/** La rama activa es la sugerencia cuando no se ha dicho el destino. */
export function suggested(s: RepoSnapshot, source: End): End | null {
  const head = headEnd(s)
  return head?.kind === 'branch' && head.end !== source.end ? head : null
}

const see = (tab: RepoTab, oid: string): { label: string; run: () => void } => ({ label: 'Ver en historial', run: () => void revealCommit(tab, oid, shortOid(oid)) })
/** Abre en Cambios el primer archivo en conflicto. */
export function openFirstConflict(tab: RepoTab): void {
  const first = tab.state.snapshot.files.find((f) => f.kind === 'unmerged')
  tab.set({ view: 'changes' })
  if (first) openFile(tab, first, 'worktree')
}

export type MergeResult = { stale: string } | 'done' | undefined
export async function confirmMerge(tab: RepoTab, plan: MergePlan, message: string | null): Promise<MergeResult> {
  return act(tab, 'Fusionando', async (): Promise<MergeResult> => {
    let outcome: MergeOutcome
    try {
      outcome = await call('confirmMerge', tab.id, plan.planId!, message)
    } catch (error) {
      const info = toInfo(error)
      // Nada empezado y algo distinto: se vuelve a enseñar la propuesta y hace falta otra confirmación.
      if (info.code === 'STALE_STATE' && tab.state.snapshot.operation !== 'merge') return { stale: info.message }
      if (info.code === 'EMPTY_MESSAGE') throw error
      closeDialog(tab)
      if (tab.state.snapshot.operation === 'merge') openFirstConflict(tab)
      explain(tab, error)
      return 'done'
    }
    closeDialog(tab)
    const { branch } = outcome
    const from = plan.source.label
    const where = outcome.switched ? `Ahora estás en ${branch}. ` : ''
    if (outcome.status === 'conflicts') {
      openFirstConflict(tab)
      notify(tab, { tone: 'warn', title: `Fusión en curso · ${plural(outcome.conflicts, 'conflicto', 'conflictos')}`, text: `${where}${outcome.conflicts === 1 ? 'Resuélvelo' : 'Resuélvelos'} y termina la fusión, o abórtala.` })
    } else if (outcome.status === 'fast-forward')
      notify(tab, { tone: 'ok', title: `${branch} ha avanzado ${plural(outcome.commits, 'commit', 'commits')} hasta ${from}`, text: `${where}No se ha publicado nada.`, action: see(tab, outcome.oid) })
    else {
      const text = commitRemarks(outcome.commit)
      notify(tab, { tone: text ? 'warn' : 'ok', title: `${from} fusionada en ${branch}`, text: text ?? `${where}No se ha publicado nada.`, ...(text ? { sticky: true } : {}), action: see(tab, outcome.commit.oid) })
    }
    return 'done'
  })
}

/** Cuenta un lote de archivos: cuántos sí y, por su nombre, cuáles no. */
export function tellFiles(tab: RepoTab, { done, failed }: FileOutcome, one: string, many: string, action?: { label: string; run: () => void }): void {
  const title = done === 1 ? one : many.replace('%', String(done))
  if (failed.length === 0) { notify(tab, { tone: 'ok', title, ...(action ? { action } : {}) }); return }
  notify(tab, { tone: 'warn', sticky: true, title: `${title}. ${failed.length === 1 ? 'Uno no se ha tocado' : `${failed.length} no se han tocado`}`, text: `${failed[0]!.path}: ${failed[0]!.reason}${failed.length > 1 ? ` Y ${failed.length - 1} más.` : ''}`, detail: failed.map((f) => `${f.path}\n  ${f.reason}`).join('\n') })
}

const list = (rows: FileRow[]): string[] => rows.map((r) => r.path)
/** `context` se fija al preguntar: si el archivo, su índice o su ruta cambian después, no se toca. */
export function askDiscard(tab: RepoTab, rows: FileRow[]): void {
  const context: Context = tab.context
  const ids = rows.map((r) => r.id)
  const gone = rows.every((r) => r.worktree === 'D')
  const kept = rows.filter((r) => r.index !== '.').length
  const [only] = rows
  const body = [
    gone ? 'Vuelve al disco la versión del índice.' : 'El disco vuelve a la versión del índice y lo que no está preparado se va.',
    kept > 0 && (rows.length === 1 ? 'Se conservará lo preparado.' : `Se conservará lo preparado${kept < rows.length ? ` en ${plural(kept, 'archivo', 'archivos')}` : ''}.`),
    !gone && 'Trama guarda antes una copia, que se recupera desde Historial de operaciones.'
  ].filter(Boolean).join(' ')
  openDialog(tab, {
    kind: 'confirm', danger: !gone, body, files: list(rows),
    title: gone ? (rows.length === 1 ? '¿Restaurar el archivo?' : `¿Restaurar ${rows.length} archivos?`) : rows.length === 1 && only ? '¿Descartar los cambios sin preparar?' : `¿Descartar los cambios sin preparar de ${rows.length} archivos?`,
    confirm: gone ? 'Restaurar' : 'Descartar cambios',
    run: () => discard(tab, context, ids, gone, true)
  })
}
function discard(tab: RepoTab, context: Context, ids: string[], gone: boolean, copy: boolean): void {
  void act(tab, gone ? 'Restaurando' : 'Descartando', async () => {
    try {
      const out = await call('discardFiles', context, ids, copy)
      tellFiles(tab, out, gone ? 'Archivo restaurado' : 'Cambios sin preparar descartados', gone ? '% archivos restaurados' : 'Cambios sin preparar descartados en % archivos', out.pointId ? { label: 'Recuperar…', run: () => openDialog(tab, { kind: 'operations' }) } : undefined)
    } catch (error) {
      const info = toInfo(error)
      if (info.code !== 'NO_BACKUP') throw error
      // Seguir sin copia es otra decisión, y se pregunta aparte.
      openDialog(tab, { kind: 'confirm', danger: true, title: '¿Descartar sin guardar una copia?', body: `${info.message} Si sigues, lo que no está preparado no se podrá recuperar.`, confirm: 'Descartar sin copia', run: () => discard(tab, context, ids, gone, false) })
    }
  })
}
export function askTrash(tab: RepoTab, rows: FileRow[]): void {
  const context: Context = tab.context
  const ids = rows.map((r) => r.id)
  openDialog(tab, {
    kind: 'confirm', danger: true, files: list(rows), confirm: 'Mover a la papelera',
    title: rows.length === 1 ? '¿Mover el archivo a la papelera?' : `¿Mover ${rows.length} archivos a la papelera?`,
    body: rows.length === 1 ? 'Git no lo sigue: solo existe en el disco. Podrás recuperarlo desde la papelera del sistema; si no se puede mover allí, se queda donde está.'
      : 'Git no los sigue: solo existen en el disco. Podrás recuperarlos desde la papelera del sistema; los que no se puedan mover allí se quedan donde están.',
    run: () => void act(tab, 'Moviendo a la papelera', async () => tellFiles(tab, await call('trashFiles', context, ids), 'Archivo movido a la papelera', '% archivos movidos a la papelera'))
  })
}
