import type { RepoSnapshot, SearchQuery } from '../../../shared/types'
import { call, toInfo } from '@/lib/api'
import { shortOid } from '@/lib/utils'
import { act, show } from './app'
import { revealCommit } from './history'
import type { Result } from './refs'
import { closeDialog, notify, openDialog, type RepoTab } from './store'

const headOid = (s: RepoSnapshot): string | null => (s.head.kind === 'unborn' ? null : s.head.oid)
export const BLANK: SearchQuery = { message: '', author: '', since: '', until: '', path: '', content: '', by: 'text', exact: false, from: null }
/** Abre la búsqueda en todo el historial. Lo que ya se haya buscado manda sobre lo que se proponga. */
export function openSearch(tab: RepoTab, start: Partial<SearchQuery> = {}): void {
  if (!tab.memory.has('search:found') && Object.values(start).some(Boolean)) tab.memory.set('search:query', { ...BLANK, ...start })
  openDialog(tab, { kind: 'search' })
}
/** Abre el historial de un archivo. `now`: cómo se llama hoy en el disco, que es donde se recuperaría una versión. */
export function traceFile(tab: RepoTab, path: string, rev: string | null = headOid(tab.state.snapshot), now = path): void {
  if (rev) openDialog(tab, { kind: 'file', path, rev, now })
}
export const confirmRestore = (tab: RepoTab, planId: string): Promise<Result> => act(tab, 'Recuperando', async (): Promise<Result> => {
  try {
    const { path, saved } = await call('confirmRestore', tab.id, planId)
    closeDialog(tab)
    show(tab, 'changes')
    notify(tab, { tone: 'ok', sticky: saved !== null, title: `${path.split('/').at(-1)!} recuperado, sin preparar`, text: saved ? `Lo que había está en el stash «${saved.title}».` : 'Los demás archivos no se han tocado.', ...(saved ? { action: { label: 'Ver el stash…', run: () => openDialog(tab, { kind: 'apply-stash', oid: saved.oid, title: saved.title }) } } : {}) })
    return 'done'
  } catch (e) { const error = toInfo(e); return error.code === 'STALE_STATE' ? { stale: error.message } : { error } }
})
/** Del diálogo al grafo, con ese commit elegido. */
export function goToCommit(tab: RepoTab, oid: string): void { closeDialog(tab); void revealCommit(tab, oid, shortOid(oid)) }
