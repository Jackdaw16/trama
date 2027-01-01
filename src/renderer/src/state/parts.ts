import type { CopyPlan, LinePick, PatchScope, StashScope } from '../../../shared/types'
import type { ErrorInfo } from '../../../shared/errors'
import { call, toInfo } from '@/lib/api'
import { plural, shortOid } from '@/lib/utils'
import { act, afterIndex, show } from './app'
import { revealCommit } from './history'
import { openInBranch } from './amend'
import { settle, tellSequence, type Result } from './refs'
export type { Result } from './refs'
import { closeDialog, notify, openDialog, report, type RepoTab } from './store'

/** Trabajar con partes: líneas, commits sueltos, stashes de algunos archivos y parches. */

/** Devuelve el motivo si no se ha podido: el diálogo sigue abierto con lo marcado. */
export const moveLines = (tab: RepoTab, side: 'index' | 'worktree', patchId: string, lines: LinePick[]): Promise<ErrorInfo | null | undefined> => act(tab, side === 'worktree' ? 'Preparando' : 'Retirando', async (): Promise<ErrorInfo | null> => {
  try {
    const change = await call(side === 'worktree' ? 'stageLines' : 'unstageLines', tab.context, patchId, lines)
    tab.set({ picked: null })
    closeDialog(tab)
    afterIndex(tab, change)
    return null
  } catch (e) { return toInfo(e) }
})

const kept = (tab: RepoTab, title: string, text: string): void => notify(tab, { tone: 'ok', title, text })
export const saveStashFiles = (tab: RepoTab, ids: string[], scope: StashScope, title: string): Promise<Result> => act(tab, 'Guardando', async (): Promise<Result> => {
  try {
    await call('saveStashFiles', tab.context, ids, scope, title)
    kept(tab, `Stash guardado con ${plural(ids.length, 'archivo', 'archivos')}`, scope === 'disk' ? 'Lo preparado sigue en el índice.' : 'Los demás archivos no se han tocado.')
    return 'done'
  } catch (e) { return keep(e) }
})
export const saveStashPart = (tab: RepoTab, patchId: string, hunks: number[], lines: LinePick[] | null, title: string): Promise<Result> => act(tab, 'Guardando', async (): Promise<Result> => {
  try {
    await call('saveStashHunks', tab.context, patchId, hunks, lines, title)
    tab.set({ picked: null })
    closeDialog(tab)
    const n = lines?.reduce((a, l) => a + l.lines.length, 0)
    kept(tab, `Stash guardado con ${n === undefined ? plural(hunks.length, 'bloque', 'bloques') : plural(n, 'línea', 'líneas')}`, 'Lo demás del archivo sigue donde estaba.')
    return 'done'
  } catch (e) { return keep(e) }
})
const keep = (e: unknown): Result => { const error = toInfo(e); return error.code === 'STALE_STATE' ? { stale: error.message } : { error } }

export const applyStashFiles = (tab: RepoTab, planId: string, paths: string[]): Promise<Result> => act(tab, 'Recuperando', async (): Promise<Result> => {
  try {
    const { count } = await call('applyStashFiles', tab.id, planId, paths)
    closeDialog(tab)
    show(tab, 'changes')
    kept(tab, `${plural(count, 'archivo recuperado', 'archivos recuperados')} del stash, sin preparar`, 'La entrada se conserva en la lista.')
    return 'done'
  } catch (e) { return keep(e) }
})
export const branchStash = (tab: RepoTab, oid: string, name: string): Promise<Result> => act(tab, 'Abriendo el stash', async (): Promise<Result> => {
  try {
    await call('branchStash', tab.context, oid, name)
    closeDialog(tab)
    show(tab, 'changes')
    notify(tab, { tone: 'ok', title: `Ahora estás en ${name}, con el stash aplicado`, text: 'La entrada se conserva en la lista.' })
    return 'done'
  } catch (e) { return settle(tab, e) }
})
export const askDropStash = (tab: RepoTab, oid: string, title: string): void => openDialog(tab, {
  kind: 'confirm', danger: true, title: '¿Eliminar este stash?', body: `«${title}» sale de la lista. Se guarda en Puntos de recuperación, y desde ahí puede volver.`, confirm: 'Eliminar',
  run: () => void act(tab, 'Eliminando', async () => { await call('dropStash', tab.context, oid); notify(tab, { tone: 'ok', title: 'Stash eliminado de la lista', action: { label: 'Recuperar…', run: () => openDialog(tab, { kind: 'recovery' }) } }) })
})
export const restoreStash = (tab: RepoTab, oid: string, title: string): Promise<unknown> => act(tab, 'Recuperando', async () => { await call('restoreStash', tab.context, oid, title); notify(tab, { tone: 'ok', title: 'El stash vuelve a estar en la lista' }) })

/** Lo descartado vuelve como un stash, y de ahí se eligen los archivos viendo antes qué cambia. */
export const recoverFiles = async (tab: RepoTab, oid: string, title: string): Promise<void> => {
  const done = await act(tab, 'Recuperando', async () => { await call('restoreStash', tab.context, oid, title); return true })
  if (done) openDialog(tab, { kind: 'apply-stash', oid, title })
}

// ── Parches ────────────────────────────────────────────────────────────────
const saved = (tab: RepoTab, name: string | null): void => { if (name) notify(tab, { tone: 'ok', title: `Parche guardado en ${name}` }) }
export const exportCommits = (tab: RepoTab, oids: string[]): Promise<void> => call('exportCommits', tab.context, oids).then((n) => saved(tab, n), (e: unknown) => { report(tab, e) })
export const exportChanges = (tab: RepoTab, ids: string[], scope: PatchScope): Promise<void> => call('exportChanges', tab.context, ids, scope).then((n) => saved(tab, n), (e: unknown) => { report(tab, e) })
export const openPatch = (tab: RepoTab): Promise<void> => call('openPatch', tab.context).then((plan) => { if (plan) openDialog(tab, { kind: 'patch', plan }) }, (e: unknown) => { report(tab, e) })
export const confirmPatch = (tab: RepoTab, planId: string): Promise<Result> => act(tab, 'Aplicando el parche', async (): Promise<Result> => {
  try {
    const { count } = await call('confirmPatch', tab.id, planId)
    closeDialog(tab)
    show(tab, 'changes')
    kept(tab, `Parche aplicado en ${plural(count, 'archivo', 'archivos')}`, 'Está en el disco, sin preparar y sin confirmar.')
    return 'done'
  } catch (e) { return keep(e) }
})

// ── Llevar commits ─────────────────────────────────────────────────────────
export const COPYING = 'Llevando commits'
export const confirmCopy = (tab: RepoTab, plan: CopyPlan, note: boolean): Promise<Result> => act(tab, COPYING, async (): Promise<Result> => {
  try {
    const out = await call('confirmCopy', tab.id, plan.planId!, note)
    closeDialog(tab)
    tab.history.setState({ picked: new Set() })
    if (out.status === 'conflicts') {
      tellSequence(tab, { kind: 'cherry-pick', saved: null, status: out.info.conflicts > 0 ? 'conflicts' : 'stopped', info: out.info }, 'continue')
      if (out.kept) notify(tab, { tone: 'warn', sticky: true, title: `${out.kept} conserva sus commits`, text: `No se le quitan hasta que estén en ${out.branch}. Cuando termines aquí, puedes quitarlos desde ${out.kept} ordenando el historial.` })
      return 'done'
    }
    const what = plural(out.count, 'commit', 'commits')
    const see = { label: 'Ver en historial', run: () => void revealCommit(tab, out.oid, shortOid(out.oid)) }
    if (out.moved) {
      const { from, previous, now } = out.moved
      notify(tab, { tone: 'ok', sticky: true, title: `${what} ${out.count === 1 ? 'movido' : 'movidos'} de ${from} a ${out.branch}`, text: `${from} vuelve a ${shortOid(now)}. Su punta anterior se conserva.`, action: { label: 'Abrir la anterior en otra rama…', run: () => openInBranch(tab, { oid: previous, branch: from, operation: 'move' }) } })
    } else notify(tab, { tone: 'ok', title: plan.same ? `Rama ${out.branch} creada con ${what}` : `${what} ${out.count === 1 ? 'copiado' : 'copiados'} a ${out.branch}`, text: `${out.skipped > 0 ? `${plural(out.skipped, 'ya estaba y se ha saltado', 'ya estaban y se han saltado')}. ` : ''}No se ha publicado nada.`, action: see })
    return 'done'
  } catch (e) {
    const info = toInfo(e)
    // Se ha quedado a medias: lo que toca está en Cambios.
    if (tab.state.snapshot.operation === 'cherry-pick') { closeDialog(tab); show(tab, 'changes'); report(tab, e); return 'done' }
    return info.code === 'STALE_STATE' ? { stale: info.message } : settle(tab, e)
  }
})
