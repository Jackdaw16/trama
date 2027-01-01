import type { IdentityChange, IdentityReport, RemotePlan, WorktreeRemoval, WorktreeStart } from '../../../shared/types'
import { call, toInfo } from '@/lib/api'
import { plural, shortOid } from '@/lib/utils'
import { act, applyOutcome } from './app'
import { settle, type Result } from './refs'
import { closeDialog, notify, openDialog, report, shell, type RepoTab } from './store'

/** Otras carpetas, remotos, protección e identidad: lo que rodea al trabajo, no el trabajo. */
export async function openWorktree(tab: RepoTab, path: string): Promise<void> {
  closeDialog(tab)
  try { await applyOutcome(await call('openWorktree', tab.context, path)) } catch (e) { report(tab, e) }
}
/** La carpeta donde está abierta una rama, en su pestaña. */
export async function openBranchFolder(tab: RepoTab, ref: string): Promise<void> {
  try {
    const found = (await call('worktrees', tab.context)).find((w) => w.branch === ref && !w.current)
    if (!found || found.missing) { openDialog(tab, { kind: 'worktrees' }); return }
    await openWorktree(tab, found.path)
  } catch (e) { report(tab, e) }
}
export const createWorktree = (tab: RepoTab, token: string, folder: string, start: WorktreeStart, enter: boolean): Promise<Result> => act(tab, 'Creando la carpeta', async (): Promise<Result> => {
  try {
    const { path } = await call('createWorktree', tab.context, token, folder, start)
    closeDialog(tab)
    if (!enter) notify(tab, { tone: 'ok', title: `Carpeta ${folder} creada`, text: 'Comparte commits, ramas y stashes con esta. Sus archivos y lo que prepares son aparte.', action: { label: 'Abrirla', run: () => void openWorktree(tab, path) } })
    else queueMicrotask(() => void openWorktree(tab, path))
    return 'done'
  } catch (e) { return settle(tab, e) }
})
export const removeWorktree = (tab: RepoTab, plan: WorktreeRemoval): Promise<Result> => act(tab, 'Retirando la carpeta', async (): Promise<Result> => {
  try {
    const { saved } = await call('confirmWorktreeRemoval', tab.id, plan.planId!)
    openDialog(tab, { kind: 'worktrees' })
    notify(tab, { tone: 'ok', title: plan.missing ? 'Git ya no cuenta con esa carpeta' : 'Carpeta retirada', ...(plan.branch ? { text: `La rama ${plan.branch.slice(11)} sigue aquí.` } : saved ? { text: `Su commit ${shortOid(saved)} está en Puntos de recuperación.` } : {}) })
    return 'done'
  } catch (e) { return settle(tab, e) }
})
/** Si una pestaña tiene esa carpeta abierta. Hay que cerrarla antes de retirarla. */
export const tabAt = (path: string): RepoTab | undefined => shell().tabs.find((t) => t.path === path)

const DONE: Record<RemotePlan['action'], (name: string, removed: number) => string> = {
  add: (n) => `Remoto ${n} añadido`, edit: (n) => `Dirección de ${n} cambiada`, rename: (n) => `El remoto se llama ahora ${n}`, remove: (n) => `Remoto ${n} retirado de este clon`, prune: (n, r) => `${plural(r, 'copia retirada', 'copias retiradas')} de ${n}`
}
export const confirmRemote = (tab: RepoTab, plan: RemotePlan): Promise<Result> => act(tab, 'Guardando', async (): Promise<Result> => {
  try {
    const out = await call('confirmRemote', tab.id, plan.planId!)
    notify(tab, { tone: 'ok', title: DONE[plan.action](out.name, out.removed), ...(out.saved > 0 ? { text: `${plural(out.saved, 'punta guardada', 'puntas guardadas')} en Puntos de recuperación.`, action: { label: 'Ver…', run: () => openDialog(tab, { kind: 'recovery' }) } } : {}) })
    return 'done'
  } catch (e) { const error = toInfo(e); return error.code === 'STALE_STATE' ? { stale: error.message } : { error } }
})
export const setProtect = (tab: RepoTab, pattern: string, on: boolean): Promise<Result> => act(tab, 'Guardando', async (): Promise<Result> => {
  try { await call('setProtect', tab.context, pattern, on); return 'done' } catch (e) { const error = toInfo(e); return { error } }
})
export const applyIdentity = (tab: RepoTab, change: IdentityChange | null): Promise<IdentityReport | { error: ReturnType<typeof toInfo> } | undefined> => act(tab, 'Guardando', async () => {
  try {
    const now = await call('applyIdentity', tab.context, change)
    notify(tab, { tone: 'ok', title: change ? `Los commits de este repositorio irán a nombre de ${change.name}` : 'Este repositorio vuelve a usar tu identidad global', ...(change ? { text: 'Los que ya están hechos no cambian.' } : {}) })
    return now
  } catch (e) { return { error: toInfo(e) } }
})
