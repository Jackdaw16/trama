import type { TaskChange, TaskDetail, TaskQuery, TaskRow, TaskSource, TaskWritten } from '../../../shared/types'
import type { ErrorInfo } from '../../../shared/errors'
import { ApiError, call, operationId, toInfo } from '@/lib/api'
import { normalize } from '@/lib/utils'
import { closeDialog, isActive, notify, openDialog, report, type RepoTab, type TaskText, type TasksState } from './store'

/**
 * Tareas de una pestaña. Todo lo que llega pertenece a una consulta con su identificador: si ya no es la vigente, porque se
 * ha cambiado de filtro o de tarea, se tira. Cada pestaña tiene las suyas, así que nada cae en otra.
 */
const patch = (tab: RepoTab, change: Partial<TasksState>): void => tab.set((s) => ({ tasks: { ...s.tasks, ...change } }))
const cancel = (op: string | null): void => { if (op) void call('cancelOperation', op).catch(() => undefined) }
/** Pasado este tiempo, volver a la vista la pone al día sin pedirlo. */
export const STALE = 5 * 60_000

export async function openTasks(tab: RepoTab): Promise<void> {
  const ids = (): string => (tab.state.tasks.setup?.space.sources ?? []).map((s) => s.id).join()
  const before = ids()
  try { patch(tab, { setup: await call('taskSetup', tab.id) }) } catch (e) { patch(tab, { error: toInfo(e) }); return }
  // El espacio se puede haber cambiado desde la pestaña de otro de sus repositorios.
  if (tab.state.tasks.list && ids() !== before) { cancel(tab.state.tasks.op); patch(tab, { op: null, list: null }) }
  const { list, op, asked } = tab.state.tasks
  if (op) return
  if (!list) await loadTasks(tab)
  else if (Date.now() - asked > STALE) await loadTasks(tab, false)
}
/** Primero lo guardado, que no necesita red; después, lo de ahora. */
export async function loadTasks(tab: RepoTab, kept = true): Promise<void> {
  const { op: before, scope, state, pages } = tab.state.tasks
  cancel(before)
  const query: TaskQuery = { scope, state, pages }
  let op = operationId('tareas')
  patch(tab, { op, error: null, asked: Date.now() })
  const mine = (): boolean => tab.state.tasks.op === op
  try {
    if (kept && !tab.state.tasks.list) {
      const cached = await call('listTasks', tab.id, query, 'cache', op).catch(() => null)
      if (!mine()) return
      op = operationId('tareas')
      patch(tab, { op, ...(cached && cached.rows.length > 0 ? { list: cached } : {}) })
    }
    const list = await call('listTasks', tab.id, query, 'remote', op)
    if (!mine()) return
    patch(tab, { list, op: null })
    if (tab.state.tasks.selected && !tab.state.tasks.detail) void loadDetail(tab)
  } catch (e) {
    const info = toInfo(e)
    if (mine()) patch(tab, { op: null, error: info.code === 'CANCELLED' ? null : info })
  }
}
export function cancelTasks(tab: RepoTab): void { cancel(tab.state.tasks.op); patch(tab, { op: null }) }
/** Alcance, estado o páginas preguntan de nuevo. Con otro alcance, las filas de antes no valen ni un instante. */
export function setTaskQuery(tab: RepoTab, change: Partial<Pick<TasksState, 'scope' | 'state' | 'pages'>>): void {
  const more = change.pages !== undefined
  patch(tab, { ...change, ...(more ? {} : { pages: 1, list: null }) })
  void loadTasks(tab, !more)
}
export const setTaskFilter = (tab: RepoTab, change: Partial<Pick<TasksState, 'text' | 'provider' | 'place'>>): void => patch(tab, change)

/** Lo que se ve con los filtros puestos, en el orden de los orígenes. */
export function visibleTasks({ list, text, provider, place }: TasksState): { status: NonNullable<TasksState['list']>['sources'][number]; rows: TaskRow[] }[] {
  if (!list) return []
  const q = normalize(text.trim())
  const fits = (r: TaskRow): boolean => (provider === null || r.provider === provider) && (place === null || r.place === place) &&
    (q === '' || [r.ref, r.title, r.state, r.type ?? '', ...r.people, ...r.links.map((l) => l.branch)].some((t) => normalize(t).includes(q)))
  return list.sources.filter((s) => provider === null || s.provider === provider).map((status) => ({ status, rows: list.rows.filter((r) => r.sourceId === status.id && fits(r)) }))
}
export const findTask = (tab: RepoTab, key: string): TaskRow | undefined => (tab.state.tasks.detail?.row.key === key ? tab.state.tasks.detail.row : tab.state.tasks.list?.rows.find((r) => r.key === key))

export function selectTask(tab: RepoTab, key: string | null): void {
  const { selected, detail, detailOp } = tab.state.tasks
  if (selected === key && (detail || detailOp)) return
  cancel(detailOp)
  patch(tab, { selected: key, detail: null, detailOp: null, detailError: null })
  if (key) void loadDetail(tab)
}
export async function loadDetail(tab: RepoTab): Promise<void> {
  const { selected, detailOp } = tab.state.tasks
  const row = selected ? findTask(tab, selected) : undefined
  if (!row) return
  cancel(detailOp)
  const op = operationId('tarea')
  patch(tab, { detailOp: op })
  try {
    const detail = await call('taskDetail', row.sourceId, row.number, op)
    if (tab.state.tasks.detailOp === op) receive(tab, detail)
  } catch (e) {
    if (tab.state.tasks.detailOp === op) patch(tab, { detailOp: null, detailError: toInfo(e) })
  }
}
function receive(tab: RepoTab, detail: TaskDetail): void {
  tab.set((s) => ({ tasks: { ...s.tasks, detail, detailOp: null, detailError: null, list: s.tasks.list && { ...s.tasks.list, rows: s.tasks.list.rows.map((r) => (r.key === detail.row.key ? { ...detail.row, sourceId: r.sourceId } : r)) } } }))
}

// ── Escrituras ─────────────────────────────────────────────────────────────

/** Una escritura en el proveedor a la vez por pestaña. El fallo se devuelve: quien la pide lo enseña junto a lo escrito. */
export async function writeTask(tab: RepoTab, label: string, task: (op: string) => Promise<TaskWritten>): Promise<{ done: TaskWritten } | { error: ErrorInfo } | null> {
  if (tab.state.tasks.writing) return null
  patch(tab, { writing: label })
  try {
    const done = await task(operationId('tarea-escribe'))
    for (const note of done.notes) notify(tab, { tone: 'warn', title: note, sticky: true })
    return { done }
  } catch (e) {
    if (!isActive(tab)) tab.set({ unseen: 'error' })
    return { error: toInfo(e) }
  } finally { patch(tab, { writing: null }) }
}
/** Asignar y mover se confirman aparte. Dice qué se escribe, dónde y con qué cuenta. */
export function askChange(tab: RepoTab, detail: TaskDetail, change: Exclude<TaskChange, { kind: 'edit' }>): void {
  const { row, account } = detail
  const where = `${providerName(row)}${account ? `, con la cuenta ${account}` : ''}`
  const [title, body, confirm] = change.kind === 'assign'
    ? change.me ? [`¿Asignarte ${row.ref}?`, `${row.people.length > 0 ? `Ahora la tiene ${row.people.join(', ')}. ` : ''}Se escribe en ${where}. El estado no cambia.`, 'Asignármela'] : [`¿Quitarte ${row.ref}?`, `Dejará de estar a tu nombre en ${where}. El estado no cambia.`, 'Quitármela']
    : [`¿Pasar ${row.ref} a «${change.state}»?`, `Ahora está en «${row.state}». Se escribe en ${where}. No cambia quién la tiene ni toca ninguna rama.`, `Pasar a ${change.state}`]
  openDialog(tab, { kind: 'confirm', title, body, confirm, run: () => void applyChange(tab, detail, change) })
}
export async function applyChange(tab: RepoTab, detail: TaskDetail, change: TaskChange): Promise<ErrorInfo | null> {
  const { row, revision } = detail
  const result = await writeTask(tab, 'Guardando', (op) => call('changeTask', row.sourceId, row.number, revision, change, op))
  if (!result) return null
  if (tab.state.tasks.selected === row.key) await loadDetail(tab)
  if ('error' in result) { if (change.kind !== 'edit') report(tab, new ApiError(result.error)); return result.error }
  if (result.done.notes.length === 0) notify(tab, { tone: 'ok', title: `${row.ref} guardada` })
  return null
}
export const providerName = (row: { provider: string }): string => (row.provider === 'github' ? 'GitHub' : 'Azure Boards')

// ── Borradores ─────────────────────────────────────────────────────────────
export const blankText = (given: Partial<TaskText> = {}): TaskText => ({ title: '', body: '', attempt: crypto.randomUUID(), source: null, type: null, mine: true, fields: {}, ...given })
export const setTaskDraft = (tab: RepoTab, key: string, draft: TaskText | null): void => tab.set((s) => ({ tasks: { ...s.tasks, drafts: { ...s.tasks.drafts, [key]: draft ?? undefined } } }))

// ── Espacio ────────────────────────────────────────────────────────────────
export function takeSetup(tab: RepoTab, setup: NonNullable<TasksState['setup']>): void {
  cancel(tab.state.tasks.op)
  patch(tab, { setup, list: null, op: null, place: null, provider: null, scope: 'space' })
  void loadTasks(tab)
}
/** Un clic sobre lo que dicen los remotos: un espacio solo para este repositorio. */
export async function adoptSource(tab: RepoTab, source: TaskSource): Promise<void> {
  const { setup } = tab.state.tasks
  if (!setup) return
  try { takeSetup(tab, await call('saveTaskSpace', tab.id, { id: null, name: setup.space.name.slice(0, 60), repos: setup.space.repos.filter((r) => r.member).map((r) => r.id), sources: [source] })) } catch (e) { report(tab, e) }
}
export async function joinSpace(tab: RepoTab, spaceId: string): Promise<void> {
  try { takeSetup(tab, await call('joinTaskSpace', tab.id, spaceId)); closeDialog(tab) } catch (e) { report(tab, e) }
}
