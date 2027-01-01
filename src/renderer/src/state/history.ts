import type { DiffDoc } from '../../../shared/types'
import { ApiError, call, toInfo } from '@/lib/api'
import { GraphModel } from '@/features/history/layout'
import type { RepoTab } from './store'

let tick = 0

/** Abre o renueva el historial de una pestaña. La lista anterior se conserva a la vista hasta que llega la primera página. */
export async function syncHistory(tab: RepoTab): Promise<void> {
  const { snapshot } = tab.state
  const before = tab.history.getState()
  if (before.refsKey === snapshot.refsKey) return
  const wanted = before.rows.length
  const turn = ++tab.reading
  const current = (): boolean => turn === tab.reading
  tab.history.setState({ refsKey: snapshot.refsKey, loading: true, error: null, cursor: null, seeking: null })
  try {
    let page = await call('historyStart', tab.context)
    if (!current()) return
    let rows = page.rows
    // Se recarga hasta donde estaba el usuario para no perder ni la selección ni el desplazamiento.
    while (!page.done && rows.length < wanted) {
      page = await call('historyNext', tab.id, page.cursor)
      if (!current()) return
      rows = rows.concat(page.rows)
    }
    const graph = new GraphModel()
    graph.append(rows)
    const index = new Map(rows.map((r, i) => [r.oid, i] as const))
    const { selected: previous } = tab.history.getState()
    const { head } = snapshot
    const selected = previous && index.has(previous) ? previous : head.kind !== 'unborn' && index.has(head.oid) ? head.oid : (rows[0]?.oid ?? null)
    tab.history.setState((s) => ({ rows, graph, index, shallow: new Set(page.shallow), cursor: page.cursor, done: page.done, loading: false, picked: new Set([...s.picked].filter((o) => index.has(o))) }))
    if (selected !== previous) selectCommit(tab, selected)
  } catch (error) {
    if (!current()) return
    const info = toInfo(error)
    if (info.code === 'CURSOR_EXPIRED' || info.code === 'STALE_STATE') {
      // Las refs han vuelto a cambiar durante la carga: el siguiente snapshot lo reintenta.
      tab.history.setState({ loading: false, refsKey: null })
      setTimeout(() => void syncHistory(tab), 60)
    } else tab.history.setState({ loading: false, error: info })
  }
}

export function loadMore(tab: RepoTab): Promise<void> {
  tab.loadingMore ??= (async () => {
    const { cursor, done, loading } = tab.history.getState()
    if (!cursor || done || loading) return
    const turn = tab.reading
    tab.history.setState({ loading: true })
    try {
      const page = await call('historyNext', tab.id, cursor)
      if (turn !== tab.reading) return
      tab.history.setState((s) => {
        const start = s.rows.length
        s.graph.append(page.rows)
        page.rows.forEach((r, i) => s.index.set(r.oid, start + i))
        return { rows: s.rows.concat(page.rows), done: page.done, loading: false }
      })
    } catch (error) {
      if (turn !== tab.reading) return
      tab.history.setState({ loading: false })
      if (error instanceof ApiError && ['CURSOR_EXPIRED', 'HISTORY_CHANGED'].includes(error.code)) {
        tab.history.setState({ refsKey: null })
        void syncHistory(tab)
      } else tab.history.setState({ error: toInfo(error) })
    }
  })().finally(() => { tab.loadingMore = null })
  return tab.loadingMore
}

export function selectCommit(tab: RepoTab, oid: string | null, parentIndex = 0): void {
  tab.history.setState((s) => ({ selected: oid, parentIndex, file: null, detailsError: null, details: s.details?.oid === oid && s.details?.parentIndex === parentIndex ? s.details : null }))
  if (oid) void loadDetails(tab, oid, parentIndex)
}
/** Elegir en la lista como en cualquier lista: solo uno, alternar uno más, o un tramo desde el último que se pulsó. */
export function pickCommit(tab: RepoTab, oid: string, { toggle = false, range = false }: { toggle?: boolean; range?: boolean }): void {
  const { rows, index, selected, picked } = tab.history.getState()
  const from = tab.memory.get('history:from') as string | undefined ?? selected
  let next = new Set<string>()
  if (range && from && index.has(from) && index.has(oid)) {
    const [a, b] = [index.get(from)!, index.get(oid)!].sort((x, y) => x - y) as [number, number]
    next = new Set(rows.slice(a, b + 1).map((r) => r.oid))
  } else {
    if (toggle) { next = new Set(picked.size === 0 && selected ? [selected] : picked); if (!next.delete(oid)) next.add(oid) }
    tab.memory.set('history:from', oid)
  }
  if (next.size < 2) next.clear()
  if (next.size > 0 || picked.size > 0) tab.history.setState({ picked: next })
  selectCommit(tab, oid)
}
/** Los elegidos, del más antiguo al más reciente: el orden en que se escribieron y en el que se vuelven a aplicar. */
export function pickedCommits(tab: RepoTab): string[] {
  const { picked, index } = tab.history.getState()
  return [...picked].filter((o) => index.has(o)).sort((a, b) => index.get(b)! - index.get(a)!)
}
async function loadDetails(tab: RepoTab, oid: string, parentIndex: number): Promise<void> {
  const get = tab.history.getState
  const current = (): boolean => get().selected === oid && get().parentIndex === parentIndex
  // Al recorrer la lista con el teclado solo se pide el commit en el que uno se detiene.
  await new Promise((resolve) => setTimeout(resolve, 70))
  if (!current() || (get().details?.oid === oid && get().details?.parentIndex === parentIndex)) return
  try {
    const details = await call('inspectCommit', tab.context, oid, parentIndex)
    if (current()) tab.history.setState({ details })
  } catch (error) {
    const info = toInfo(error)
    if (current() && info.code !== 'CANCELLED') tab.history.setState({ detailsError: info })
  }
}
/** Dejar la pestaña cancela sus lecturas pesadas. Al volver se pide de nuevo solo lo que faltaba. */
export function resumeDetails(tab: RepoTab): void {
  const { selected, parentIndex, details } = tab.history.getState()
  if (selected && !details) void loadDetails(tab, selected, parentIndex)
}

/** Lleva la lista hasta un commit. Si no está cargado, avanza página a página y se puede cancelar. */
export async function revealCommit(tab: RepoTab, oid: string, label: string): Promise<boolean> {
  const { getState: get, setState: set } = tab.history
  tab.set({ view: 'history' })
  set({ file: null })
  if (!get().index.has(oid)) {
    const turn = tab.reading
    const seeking = { oid, label }
    set({ seeking })
    while (turn === tab.reading && get().seeking === seeking && !get().index.has(oid) && !get().done) {
      if (get().error) break
      await loadMore(tab)
      if (get().loading) await new Promise((r) => setTimeout(r, 30))
    }
    const cancelled = get().seeking !== seeking
    if (!cancelled) set({ seeking: null })
    if (cancelled || !get().index.has(oid)) return false
  }
  if (get().selected !== oid) selectCommit(tab, oid)
  set({ reveal: { oid, tick: ++tick } })
  return true
}
export const cancelSeek = (tab: RepoTab): void => tab.history.setState({ seeking: null })
export const openCommitFile = (tab: RepoTab, path: string | null): void => tab.history.setState({ file: path })
export function readCommitDiff(tab: RepoTab, path: string): Promise<DiffDoc> {
  const { selected, parentIndex } = tab.history.getState()
  return call('readCommitDiff', tab.context, selected!, parentIndex, path)
}
