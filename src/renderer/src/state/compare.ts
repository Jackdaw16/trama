import type { DiffDoc, RepoSnapshot } from '../../../shared/types'
import { call, toInfo } from '@/lib/api'
import type { CompareState, End, RepoTab } from './store'

/** Extremo para la rama activa, o null con HEAD separado o sin commits. */
export const headEnd = (s: RepoSnapshot): End | null =>
  s.head.kind === 'branch' ? { end: s.head.ref, label: s.head.branch, kind: 'branch' } : s.head.kind === 'detached' ? { end: s.head.oid, label: `HEAD (${s.head.oid.slice(0, 8)})`, kind: 'commit' } : null
export const refEnd = (ref: string): End => ({
  end: ref, label: ref.replace(/^refs\/(heads|remotes|tags)\//, ''), kind: ref.startsWith('refs/heads/') ? 'branch' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag'
})
export const commitEnd = (oid: string): End => ({ end: oid, label: oid.slice(0, 8), kind: 'commit' })
export const sameEnd = (a: End, b: End): boolean => a.end === b.end

const tokens = new WeakMap<RepoTab, number>()

/** Abre la comparación: qué aporta `source` a `target`. Solo lee; ni HEAD, ni índice, ni disco cambian. */
export async function startCompare(tab: RepoTab, target: End, source: End, keep: Partial<CompareState> = {}): Promise<void> {
  const token = (tokens.get(tab) ?? 0) + 1
  tokens.set(tab, token)
  const current = (): boolean => tokens.get(tab) === token && tab.state.compare !== null
  const update = (patch: Partial<CompareState>): void => { if (current()) tab.set((s) => ({ compare: { ...s.compare!, ...patch } })) }
  tab.set({ view: 'compare', marked: null, compare: { target, source, data: null, error: null, mode: 'contributes', files: {}, filesError: null, forecast: null, forecastError: null, file: null, ...keep } })
  for (const key of ['compare:files', 'compare:summary']) if (!keep.file) tab.memory.delete(key)
  try {
    const data = await call('compare', tab.context, target.end, source.end)
    if (!current()) return
    // Sin base común no hay «qué aporta»: se enseñan los dos estados y se explica.
    const mode = data.bases.length === 0 ? 'states' : (keep.mode ?? 'contributes')
    update({ data, mode })
    // Se simula con los OID ya fijados: si una rama se mueve entre medias, el pronóstico es de lo mismo que se ve.
    call('forecastMerge', tab.context, data.target.oid, data.source.oid)
      .then((f) => update({ forecast: { ...f, target: target.label, source: source.label } }), (e: unknown) => update({ forecastError: toInfo(e) }))
    await loadFiles(tab, mode)
  } catch (error) {
    const info = toInfo(error)
    if (info.code !== 'CANCELLED') update({ error: info })
  }
}

async function loadFiles(tab: RepoTab, mode: CompareState['mode']): Promise<void> {
  const token = tokens.get(tab)
  const { data, files } = tab.state.compare ?? {}
  if (!data || files?.[mode]) return
  const from = mode === 'states' ? data.target.oid : data.bases[0]
  if (!from) return
  try {
    const list = await call('compareFiles', tab.context, from, data.source.oid)
    if (tokens.get(tab) === token) tab.set((s) => (s.compare ? { compare: { ...s.compare, filesError: null, files: { ...s.compare.files, [mode]: list } } } : {}))
  } catch (error) {
    const info = toInfo(error)
    if (tokens.get(tab) === token && info.code !== 'CANCELLED') tab.set((s) => (s.compare ? { compare: { ...s.compare, filesError: info } } : {}))
  }
}

export function setCompareMode(tab: RepoTab, mode: CompareState['mode']): void {
  tab.set((s) => (s.compare ? { compare: { ...s.compare, mode, file: null, filesError: null } } : {}))
  void loadFiles(tab, mode)
}
export const openCompareFile = (tab: RepoTab, file: string | null): void => tab.set((s) => (s.compare ? { compare: { ...s.compare, file } } : {}))
export function swapCompare(tab: RepoTab): void {
  const { compare } = tab.state
  if (compare) void startCompare(tab, compare.source, compare.target, { mode: compare.mode })
}
/** Vuelve a leer las mismas referencias donde estén ahora. Solo por petición expresa. */
export function refreshCompare(tab: RepoTab): void {
  const { compare } = tab.state
  if (compare) void startCompare(tab, compare.target, compare.source, { mode: compare.mode, file: compare.file })
}
/** Al dejar la pestaña se cancelan estas lecturas; al volver se retoma lo que faltaba, con los mismos OID. */
export function resumeCompare(tab: RepoTab): void {
  const { compare } = tab.state
  if (!compare || compare.error) return
  if (!compare.data) { void startCompare(tab, compare.target, compare.source, { mode: compare.mode }); return }
  void loadFiles(tab, compare.mode)
  if (!compare.forecast) {
    const token = tokens.get(tab)
    call('forecastMerge', tab.context, compare.data.target.oid, compare.data.source.oid).then((f) => {
      if (tokens.get(tab) === token) tab.set((s) => (s.compare ? { compare: { ...s.compare, forecastError: null, forecast: { ...f, target: s.compare.target.label, source: s.compare.source.label } } } : {}))
    }, () => undefined)
  }
}
export function closeCompare(tab: RepoTab): void {
  tokens.set(tab, (tokens.get(tab) ?? 0) + 1)
  tab.set((s) => ({ compare: null, view: s.view === 'compare' ? 'history' : s.view }))
}

export function readCompareDiff(tab: RepoTab, path: string): Promise<DiffDoc> {
  const { files, mode } = tab.state.compare!
  const list = files[mode]!
  return call('readCompareDiff', tab.context, list.from, list.to, path)
}

/** Refs que ya no están donde se fijaron. La comparación no cambia sola: se avisa y se ofrece actualizar. */
export function movedEnds(compare: CompareState, s: RepoSnapshot): string[] {
  if (!compare.data) return []
  const now = new Map([...s.branches, ...s.remoteBranches, ...s.tags].map((r) => [r.ref, r.oid] as const))
  return [compare.data.target, compare.data.source].filter((e) => e.ref !== null && now.get(e.ref) !== e.oid).map((e) => e.label)
}
