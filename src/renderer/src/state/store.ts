import { createContext, use } from 'react'
import { create, createStore, useStore, type StoreApi } from 'zustand'
import type { ErrorInfo } from '../../../shared/errors'
import type {
  AiDraft, AiLanguage, AiPreview, AiSuggestion, Bootstrap, CommitDetails, CommitRow, CompareFiles, Comparison, Context, DiffSide, LinePick, MergeForecast, PatchPlan, PushCheck, PushPlan, RepoSnapshot, TaskDetail, TaskList, TaskProvider, TaskScope, TaskSetup, TaskStateFilter, UndoToken
} from '../../../shared/types'
import type { DigestMode } from '../../../shared/digest'
import { GraphModel } from '@/features/history/layout'
import { toInfo } from '@/lib/api'
import { WORTH } from '@/lib/diagnosis'
import type { PatchRow } from '@/lib/patch'

/**
 * Estado de la interfaz. Lo común a la ventana vive en `useShell`; todo lo que pertenece a un proyecto, en su
 * `RepoTab`. Las acciones reciben la pestaña desde el clic y solo escriben en ella: una respuesta tardía no
 * puede caer en otra. Nada de esto se guarda en disco.
 */
export type View = 'history' | 'changes' | 'compare' | 'tasks'
export interface Draft { subject: string; body: string }
export interface Notice {
  id: number
  tone: 'ok' | 'warn' | 'error'
  title: string
  /** Explicación nuestra. */
  text?: string
  /** Salida de Git o lista de rutas, tal cual. */
  detail?: string
  action?: { label: string; run: () => void }
  sticky: boolean
}
export type TransportKind = 'fetch' | 'pull' | 'push' | 'verify' | 'clone' | 'pr' | 'tag' | 'check' | 'integrity'
export interface Transport { id: string; kind: TransportKind; phase: string; percent: number | null }

/** `back`: diálogo al que se vuelve, se confirme o no. */
interface Confirm { kind: 'confirm'; title: string; body: string; files?: string[]; confirm: string; danger?: boolean; back?: TabDialog; run: () => void }
/** Diálogos de la ventana. Mientras hay uno abierto no se cambia de pestaña. */
export type ShellDialog =
  | { kind: 'trust'; requestId: string; path: string; root: string; widened: boolean; reason: 'new' | 'moved' }
  | { kind: 'clone' } | { kind: 'settings' } | { kind: 'log' } | { kind: 'palette' } | { kind: 'shortcuts' } | Confirm
/** Diálogos de un proyecto. Se quedan en su pestaña: al volver siguen donde estaban. */
export type TabDialog =
  /** `name`: el que se propone. */
  | { kind: 'branch'; start: string | null; label: string | null; name?: string }
  /** `back`: diálogo al que se vuelve al acabar o al cancelar. */
  /** `pick`: los archivos desde los que se ha pedido. Sin él, todos los seguidos. */
  | { kind: 'stash'; back?: TabDialog; pick?: string[] }
  | { kind: 'stash-part'; path: string; patchId: string; hunks: number[]; lines: LinePick[] | null }
  | { kind: 'stash-branch'; oid: string; title: string }
  | { kind: 'lines'; path: string; side: 'index' | 'worktree'; patchId: string; hunk: number; rows: PatchRow[] }
  | { kind: 'patch'; plan: PatchPlan }
  /** Del más antiguo al más reciente. */
  | { kind: 'copy'; oids: string[] }
  /** `now`: cómo se llama hoy en el disco. */
  | { kind: 'file'; path: string; rev: string; now: string } | { kind: 'pick-file' }
  | { kind: 'search' }
  | { kind: 'worktrees' } | { kind: 'worktree-new'; start: string | null; label: string | null } | { kind: 'worktree-remove'; path: string }
  | { kind: 'remotes'; pick?: string } | { kind: 'guards'; name?: string } | { kind: 'identity' } | { kind: 'sync' }
  /** `onto`: dónde se vuelven a apoyar los commits. Sin él, donde ya están: solo se ordenan. `from`: el primero que se toca. */
  | { kind: 'rebase'; onto?: string; label?: string; from?: string; /** Se abre con estos ya unidos. */ join?: string[]; /** Se abre con las correcciones ya en su sitio. */ place?: boolean }
  | { kind: 'fixup' }
  /** `good`: donde funcionaba. */
  | { kind: 'bisect'; good?: string }
  | { kind: 'inside'; view: InsideView }
  | { kind: 'series'; before: End; after: End }
  | { kind: 'apply-stash'; oid: string; title: string }
  | { kind: 'push'; publish?: Publish; back?: TabDialog }
  | { kind: 'assistant' }
  | { kind: 'pick'; other: End | null; goal?: Goal }
  /** Texto suelto de una comparación que no es entre ramas. */
  | { kind: 'draft' }
  | { kind: 'pr'; route: Route }
  /** `via`: se soltó sobre esta rama remota y se fusiona en la local que la sigue. */
  | { kind: 'merge'; route: Route; via?: End }
  | { kind: 'abort' }
  | { kind: 'amend' } | { kind: 'uncommit' } | { kind: 'recovery' } | { kind: 'operations' }
  /** Entender un fallo. `back`: diálogo en el que ocurrió. */
  | { kind: 'explain'; error: ErrorInfo; back?: TabDialog }
  | { kind: 'digest'; mode: DigestMode; from?: string; to?: string }
  | { kind: 'groups' }
  | { kind: 'revert'; oid: string }
  /** `pick`: la rama desde la que se ha pedido. */
  | { kind: 'clean'; pick?: string }
  /** `branch`: la referencia completa de la rama local. */
  | { kind: 'tracking'; branch: string } | { kind: 'rename'; branch: string }
  | { kind: 'new-tag'; oid: string; label: string } | { kind: 'tags'; pick?: string }
  | { kind: 'sequence'; action: 'skip' | 'abort' }
  | { kind: 'health' } | { kind: 'moves' }
  | { kind: 'task-space' }
  /** Sin tarea, una nueva. */
  | { kind: 'task-edit'; key: string | null }
  | { kind: 'task-start'; key: string }
  | { kind: 'ignore'; files: { id: string; path: string }[]; context: Context }
  | Confirm

export type InsideView = 'submodules' | 'lfs' | 'folders'
/** Qué se va a hacer con la rama que se elija. Sin nada, comparar. */
export type Goal = 'route' | 'merge' | 'pr'
/** De dónde salen los cambios y quién los recibe. Siempre referencias completas de este repositorio. */
export interface Route { source: End; target: End }
/** Publicar una rama concreta en un destino concreto, esté activa o no. */
export interface Publish { ref: string; destinationRef: string; remote: string }

/** Extremo elegido en la interfaz para comparar: una ref completa o un OID. */
export interface End { end: string; label: string; kind: 'branch' | 'remote' | 'tag' | 'commit' }

export interface PushFlow { remote: string | null; publish: Publish | null; plan: PushPlan | null; error: ErrorInfo | null; check: PushCheck | null }
export interface AssistantFlow {
  language: AiLanguage
  preview: AiPreview | null
  suggestion: AiSuggestion | null
  error: ErrorInfo | null
  waiting: boolean
  /** Borrador al pedir la sugerencia: si cambia mientras tanto, no se pisa sin avisar. */
  asked: string
}
export type ProposalKind = 'commit' | 'pr'
/** Propuesta del modelo local, desde que se pide hasta que se usa o se descarta. */
export interface LocalFlow {
  op: string
  language: AiLanguage
  /** Qué describe: lo preparado, o el par de commits. Si cambia, la propuesta ya no vale. */
  key: string
  /** Texto que había al pedirla: si cambia mientras tanto, no se pisa sin avisar. */
  asked: string
  phase: 'loading' | 'generating' | null
  draft: AiDraft | null
  error: ErrorInfo | null
}
export interface CompareState {
  target: End
  source: End
  data: Comparison | null
  error: ErrorInfo | null
  mode: 'contributes' | 'states'
  files: Partial<Record<'contributes' | 'states', CompareFiles>>
  filesError: ErrorInfo | null
  forecast: MergeForecast | null
  forecastError: ErrorInfo | null
  file: string | null
}
/** Texto de una tarea a medio escribir. `attempt` identifica el envío: reintentarlo no lo duplica. */
export interface TaskText { title: string; body: string; attempt: string; source: string | null; type: string | null; mine: boolean; fields: Record<string, string> }
export interface TasksState {
  setup: TaskSetup | null
  scope: TaskScope
  state: TaskStateFilter
  pages: number
  /** Filtros de lo ya cargado: no vuelven a preguntar. */
  text: string
  provider: TaskProvider | null
  place: string | null
  list: TaskList | null
  /** Cuándo se preguntó por última vez, conteste o no. */
  asked: number
  /** Consulta vigente. Lo que conteste otra se descarta. */
  op: string | null
  error: ErrorInfo | null
  selected: string | null
  detail: TaskDetail | null
  detailOp: string | null
  detailError: ErrorInfo | null
  /** Escritura en el proveedor. Aparte de `busy`: que Azure tarde no detiene Git. */
  writing: string | null
  /** `new`, `edit:` o `comment:` más la clave de la tarea. */
  drafts: Readonly<Record<string, TaskText | undefined>>
}
/** Decisiones sobre un archivo en conflicto, todavía sin escribir en el disco. */
export interface Resolution { key: string; ids: string[]; picks: (Pick | null)[] }
export type PickSource = 'ours' | 'theirs' | 'both' | 'reversed' | 'edit'
/** `from: null` es un tramo sin decidir que conserva lo que se escribió en él. */
export interface Pick { from: PickSource | null; text: string; written: string | null }
/** Cómo estaba el repositorio al dejar la pestaña, para contar al volver qué ha cambiado. */
export interface Away { oid: string | null; branch: string | null; files: ReadonlyMap<string, string>; where: string }

export interface TabState {
  snapshot: RepoSnapshot
  lost: { code: string; message: string } | null
  view: View
  /** Archivo abierto en Cambios. La ruta permite seguirlo si su registro cambia de tipo. */
  file: { fileId: string; side: DiffSide; path: string } | null
  /** Bloques elegidos en la diferencia abierta. Solo valen para ese contenido exacto. */
  picked: { key: string; hunks: number[] } | null
  /** Un borrador por rama: cambiar de rama nunca arrastra el mensaje de otra. */
  drafts: Readonly<Record<string, Draft>>
  /** Escritura local en curso. Bloquea los botones para que un doble clic no la repita. */
  busy: string | null
  transport: Transport | null
  dialog: TabDialog | null
  notices: Notice[]
  /** Aviso llegado mientras la pestaña no estaba a la vista. */
  unseen: Notice['tone'] | null
  undo: UndoToken | null
  push: PushFlow | null
  /** Envío cuyo resultado no se conoce. Se recuerda hasta comprobarlo o descartarlo. */
  uncertain: PushPlan | null
  assistant: AssistantFlow | null
  proposals: Readonly<Partial<Record<ProposalKind, LocalFlow | undefined>>>
  /** Extremo marcado con «Seleccionar para comparar». */
  marked: End | null
  /** Menú de lo que se puede hacer con dos ramas, donde se soltó una sobre otra. */
  route: (Route & { x: number; y: number }) | null
  compare: CompareState | null
  resolutions: Readonly<Record<string, Resolution | undefined>>
  /** Tramos con marcas de cada archivo en conflicto, para la versión del disco que se leyó. */
  marks: Readonly<Record<string, { worktreeKey: string; total: number } | undefined>>
  /** Mensaje de la fusión en curso si se ha editado; null usa el que propone Git. */
  mergeMessage: string | null
  away: Away | null
  tasks: TasksState
}

export interface HistoryState {
  refsKey: string | null
  rows: CommitRow[]
  graph: GraphModel
  index: Map<string, number>
  shallow: Set<string>
  cursor: string | null
  done: boolean
  loading: boolean
  error: ErrorInfo | null
  selected: string | null
  /** Varios elegidos a la vez, para hacer algo con todos. Con uno solo manda `selected`. */
  picked: ReadonlySet<string>
  parentIndex: number
  details: CommitDetails | null
  detailsError: ErrorInfo | null
  /** Archivo histórico abierto en el centro. */
  file: string | null
  /** Búsqueda incremental de una punta que aún no se ha cargado. */
  seeking: { oid: string; label: string } | null
  /** Orden de desplazar la lista hasta un commit. `tick` permite repetir el mismo destino. */
  reveal: { oid: string; tick: number } | null
  query: string
  follow: boolean
  /** Primera fila visible. Se guarda por OID para que los commits nuevos no muevan la lista. */
  anchor: { oid: string; offset: number } | null
}

export const blankHistory = (): HistoryState => ({
  refsKey: null, rows: [], graph: new GraphModel(), index: new Map(), shallow: new Set(), cursor: null, done: false, loading: false, error: null,
  selected: null, picked: new Set(), parentIndex: 0, details: null, detailsError: null, file: null, seeking: null, reveal: null, query: '', follow: false, anchor: null
})

/** Un proyecto abierto. */
export class RepoTab {
  readonly id: string
  readonly path: string
  readonly store: StoreApi<TabState>
  readonly history: StoreApi<HistoryState>
  /** Restos de la interfaz: scroll, filtros, última diferencia. Solo en memoria. */
  readonly memory = new Map<string, unknown>()
  /** Lectura de historial vigente: una respuesta de otra se descarta. */
  reading = 0
  loadingMore: Promise<void> | null = null

  constructor(snapshot: RepoSnapshot) {
    this.id = snapshot.repoId
    this.path = snapshot.path
    this.history = createStore<HistoryState>()(blankHistory)
    this.store = createStore<TabState>()(() => ({
      snapshot, lost: null, view: snapshot.files.length > 0 ? 'changes' : 'history', file: null, picked: null, drafts: {}, busy: null, transport: null, dialog: null,
      notices: [], unseen: null, undo: null, push: null, uncertain: null, assistant: null, proposals: {}, marked: null, route: null, compare: null, resolutions: {}, marks: {}, mergeMessage: null, away: null,
      tasks: { setup: null, scope: 'mine', state: 'open', pages: 1, text: '', provider: null, place: null, list: null, asked: 0, op: null, error: null, selected: null, detail: null, detailOp: null, detailError: null, writing: null, drafts: {} }
    }))
  }

  get state(): TabState { return this.store.getState() }
  set(patch: Partial<TabState> | ((s: TabState) => Partial<TabState>)): void { this.store.setState(patch) }
  get context(): Context { return { repoId: this.id, generation: this.state.snapshot.generation } }
}

interface ShellState {
  boot: Bootstrap | null
  tabs: readonly RepoTab[]
  active: string | null
  dialog: ShellDialog | null
  /** Avisos sin proyecto: la bienvenida o un fallo al abrir. */
  notices: Notice[]
  opening: boolean
  /** Solo para clonar, que todavía no tiene pestaña. */
  transport: Transport | null
}
export const useShell = create<ShellState>()(() => ({ boot: null, tabs: [], active: null, dialog: null, notices: [], opening: false, transport: null }))
export const shell = useShell.getState

export const findTab = (id: string): RepoTab | undefined => shell().tabs.find((t) => t.id === id)
export const activeTab = (): RepoTab | null => { const { active } = shell(); return active === null ? null : (findTab(active) ?? null) }
export const isActive = (tab: RepoTab): boolean => shell().active === tab.id

// ── Acceso desde los componentes ───────────────────────────────────────────
export const TabContext = createContext<RepoTab | null>(null)
export function useRepoTab(): RepoTab {
  const tab = use(TabContext)
  if (!tab) throw new Error('Falta la pestaña')
  return tab
}
export const useTab = <T,>(selector: (s: TabState) => T): T => useStore(useRepoTab().store, selector)
export const useHistory = <T,>(selector: (s: HistoryState) => T): T => useStore(useRepoTab().history, selector)
export const useSnapshot = (): RepoSnapshot => useTab((s) => s.snapshot)

// ── Avisos y diálogos ──────────────────────────────────────────────────────
let noticeId = 0
/** Los avisos se quedan en el proyecto que los produjo. El tiempo de los que se cierran solos corre a la vista. */
export function notify(tab: RepoTab | null, notice: Omit<Notice, 'id' | 'sticky'> & { sticky?: boolean }): void {
  const next: Notice = { ...notice, id: ++noticeId, sticky: notice.sticky ?? notice.tone === 'error' }
  // Un aviso de éxito releva al anterior: lo ya hecho no compite con lo que se acaba de hacer.
  const superseded = (n: Notice): boolean => (n.title === next.title && n.tone === next.tone) || (n.tone === 'ok' && !n.sticky && !n.action && next.tone === 'ok')
  const add = (list: Notice[]): Notice[] => [...list.filter((n) => !superseded(n)).slice(-3), next]
  if (!tab) { useShell.setState((s) => ({ notices: add(s.notices) })); return }
  tab.set((s) => ({ notices: add(s.notices), ...(isActive(tab) ? {} : { unseen: worst(s.unseen, next.tone) }) }))
}
const RANK = { ok: 0, warn: 1, error: 2 }
const worst = (a: Notice['tone'] | null, b: Notice['tone']): Notice['tone'] => (a !== null && RANK[a] > RANK[b] ? a : b)
export function dismiss(tab: RepoTab | null, id: number): void {
  const without = (list: Notice[]): Notice[] => list.filter((n) => n.id !== id)
  if (tab) tab.set((s) => ({ notices: without(s.notices) }))
  else useShell.setState((s) => ({ notices: without(s.notices) }))
}
/** Lo que se mira en el propio repositorio: ahí el diagnóstico dice más que una explicación. */
const INSIDE = new Set(['BROKEN_REF', 'REF_CONFLICT', 'INDEX_LOCKED', 'OBJECTS_MISSING'])
export function report(tab: RepoTab | null, error: unknown): ErrorInfo {
  const info = toInfo(error)
  if (info.code === 'CANCELLED') return info
  if (info.code === 'STALE_STATE') notify(tab, { tone: 'warn', title: info.message })
  else notify(tab, { tone: 'error', title: info.message, ...(info.detail ? { detail: info.detail } : {}), ...(tab && INSIDE.has(info.code) ? { action: { label: 'Ver diagnóstico', run: () => openDialog(tab, { kind: 'health' }) } } : tab && WORTH.has(info.code) ? { action: { label: 'Entenderlo…', run: () => openDialog(tab, { kind: 'explain', error: info }) } } : {}) })
  return info
}

export const openShell = (dialog: ShellDialog): void => useShell.setState({ dialog })
export const closeShell = (): void => useShell.setState({ dialog: null })
/** Los avisos se ven por encima del diálogo. Uno de algo que ya salió bien no puede taparle los botones a lo siguiente. */
export const openDialog = (tab: RepoTab, dialog: TabDialog): void => tab.set((s) => ({ dialog, notices: s.notices.filter((n) => n.tone !== 'ok') }))
export function closeDialog(tab: RepoTab): void {
  for (const key of tab.memory.keys()) if (key.startsWith('dialog:')) tab.memory.delete(key)
  tab.set({ dialog: null })
}

/** El auxiliar avisa de por dónde va. Solo interesa a la propuesta que lo pidió. */
export function setProposalPhase(tab: RepoTab, op: string, phase: string): void {
  for (const kind of ['commit', 'pr'] as const) {
    const flow = tab.state.proposals[kind]
    if (flow?.op === op && flow.phase) tab.set((s) => ({ proposals: { ...s.proposals, [kind]: { ...flow, phase: phase === 'loading' ? 'loading' : 'generating' } } }))
  }
}
