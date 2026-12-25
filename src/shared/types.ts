/** DTO serializables. Los datos de Git son snapshots inmutables que emite el proceso principal. */

export interface Context { repoId: string; generation: number }

export type StatusCode = '.' | 'M' | 'T' | 'A' | 'D' | 'R' | 'C' | 'U' | '?' | '!'

export type FileKind = 'tracked' | 'renamed' | 'copied' | 'untracked' | 'unmerged'

export interface FileRow {
  id: string
  path: string
  /** Ruta anterior en renombres y copias preparados. */
  origPath?: string
  kind: FileKind
  /** X de porcelain v2: índice frente a HEAD. */
  index: StatusCode
  /** Y de porcelain v2: disco frente a índice. */
  worktree: StatusCode
  submodule: boolean
  intentToAdd: boolean
  /** Git da otro registro para la misma ruta: una baja preparada y el archivo creado de nuevo en disco. */
  twin?: boolean
  /** Explicación cuando v1 solo permite inspeccionar el archivo. */
  locked?: string
  /** Cambia cuando cambia la comparación HEAD ↔ índice. */
  indexKey: string
  /** Cambia cuando cambia la comparación índice ↔ disco. */
  worktreeKey: string
}

export type Head =
  | { kind: 'branch'; branch: string; ref: string; oid: string }
  | { kind: 'unborn'; branch: string; ref: string }
  | { kind: 'detached'; oid: string }

export interface Upstream {
  /** Nombre corto, p. ej. `origin/main`. */
  name: string
  ref: string
  remote: string
  /** Ref en el remoto, p. ej. `refs/heads/main`. */
  remoteRef: string
  /** La ref de seguimiento ya no existe localmente. */
  gone: boolean
  ahead?: number
  behind?: number
}

export interface BranchRef {
  ref: string
  name: string
  oid: string
  time: number
  upstream?: string
  upstreamGone?: boolean
  /** Otro worktree enlazado la tiene extraída. */
  busyWorktree?: boolean
}
export interface RemoteBranchRef { ref: string; name: string; remote: string; oid: string; time: number }
export interface TagRef { ref: string; name: string; oid: string; annotated: boolean }
export interface StashEntry {
  oid: string
  selector: string
  title: string
  time: number
  /** Tiene tercer padre: incluye archivos sin seguimiento. */
  hasUntracked: boolean
}
export interface RemoteInfo { name: string; url: string }

export type OperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | 'sequencer'

export interface RepoSnapshot {
  repoId: string
  generation: number
  name: string
  path: string
  head: Head
  upstream: Upstream | null
  operation: OperationKind | null
  files: FileRow[]
  /** `paths` cuenta archivos distintos; el resto, apariciones en cada comparación. */
  counts: { paths: number; staged: number; unstaged: number; untracked: number; conflicts: number }
  branches: BranchRef[]
  remoteBranches: RemoteBranchRef[]
  tags: TagRef[]
  stashes: StashEntry[]
  remotes: RemoteInfo[]
  /** Identidad de las puntas visibles. Si cambia, el historial se invalida. */
  refsKey: string
  shallow: boolean
  partialClone: boolean
  linkedWorktree: boolean
  /** Último fetch lanzado desde esta sesión. */
  lastFetch: number | null
  /** Motivo por el que las escrituras están bloqueadas. */
  blocked: string | null
}

export interface RecentRepo { id: string; name: string; path: string; lastOpened: number }

export type OpenOutcome =
  | { status: 'cancelled' }
  | { status: 'trust'; requestId: string; path: string; root: string; widened: boolean; reason: 'new' | 'moved' }
  | { status: 'open'; snapshot: RepoSnapshot }

export interface GitInfo { path: string; version: string; supported: boolean; tested: boolean }
export type GitStatus = { available: true; info: GitInfo } | { available: false; reason: string; searched: string[] }

export type Theme = 'dark' | 'light'
export type DiffStyle = 'unified' | 'split'
export type AiLanguage = 'es' | 'en'
export interface PanelLayout { sidebar: number; details: number }
export type ColumnId = 'author' | 'date' | 'oid'
/** Columnas del historial. `graph` null: el ancho que pidan los carriles, con un tope. */
export interface HistoryColumns { graph: number | null; author: number; date: number; oid: number; hidden: ColumnId[] }

/** Reparto entre las dos listas de Cambios. `share` es la parte de Preparados, de 0 a 1; null, según el número de archivos. */
export interface ChangesLayout { share: number | null; folded: DiffSide | null }
export type RefsView = 'tree' | 'list'
/** Carpetas de ramas abiertas o plegadas a mano. Las que no están siguen el criterio general. */
export type RefFolds = Record<string, boolean>

export interface Preferences {
  theme: Theme
  diffStyle: DiffStyle
  wrapLines: boolean
  layout: PanelLayout
  columns: HistoryColumns
  changes: ChangesLayout
  refsView: RefsView
  /** Por ruta del repositorio. */
  folds: Record<string, RefFolds>
}
/** Las carpetas se guardan de un repositorio en uno. */
export type PreferencesPatch = Partial<Omit<Preferences, 'folds'>> & { folds?: { path: string; state: RefFolds } }

export interface Bootstrap {
  appVersion: string
  platform: string
  git: GitStatus
  recents: RecentRepo[]
  preferences: Preferences
  preferencesRecovered: boolean
}

// ── Historial ──────────────────────────────────────────────────────────────
export interface CommitRow { oid: string; parents: string[]; author: string; time: number; subject: string }
export interface HistoryPage { cursor: string; rows: CommitRow[]; done: boolean; refsKey: string; shallow: string[] }

export interface CommitFile {
  path: string
  origPath?: string
  status: StatusCode
  score?: number
  additions: number | null
  deletions: number | null
}
export interface CommitDetails {
  oid: string
  parents: string[]
  /** Padres que declara el objeto pero que este clon poco profundo no tiene. */
  missingParents: string[]
  author: { name: string; email: string; time: number }
  committer: { name: string; email: string; time: number }
  subject: string
  body: string
  parentIndex: number
  files: CommitFile[]
  filesTruncated: boolean
}

// ── Diferencias ────────────────────────────────────────────────────────────
export type DiffSide = 'index' | 'worktree'
export interface FileKey { fileId: string; side: DiffSide }

export interface HunkInfo { index: number; header: string; oldStart: number; oldLines: number; newStart: number; newLines: number }

/** Imagen de mapa de bits reconocida por su contenido, nunca por su extensión. */
export interface ImageVersion { mime: string; size: number; base64: string }

export interface DiffBase {
  path: string
  origPath?: string
  from: string
  to: string
  /** Clave de contenido; si difiere de la fila vigente, la comparación está obsoleta. */
  key: string
  oldMode?: string
  newMode?: string
}
export type DiffDoc = DiffBase &
  (
    | { kind: 'patch'; patch: string; hunks: HunkInfo[]; additions: number; deletions: number; patchId: string | null; encoding: 'utf-8' | 'windows-1252' }
    | { kind: 'binary'; oldSize: number | null; newSize: number | null }
    | { kind: 'image'; before: ImageVersion | null; after: ImageVersion | null }
    | { kind: 'too-large'; limit: 'bytes' | 'lines' | 'line-length'; size: number | null }
    | { kind: 'empty' | 'mode-only' | 'rename-only' | 'unchanged' }
    | { kind: 'metadata'; reason: string }
  )

// ── Operaciones ────────────────────────────────────────────────────────────
export interface UndoToken { id: string; label: string }
export interface IndexChange {
  count: number
  undo: UndoToken | null
  /** Eliminaciones preparadas que ahora son modificaciones, porque se ha preparado el archivo recreado. */
  replaced: string[]
  /** Rutas que otro programa cambió en el índice justo después. Trama no las toca: hay que revisarlas. */
  review: string[]
  /** De esas, las que ha dejado preparadas para eliminarse. */
  gone?: string[]
}

export interface CommitOutcome {
  oid: string
  subject: string
  branch: string | null
  /** Un hook cambió el contenido: lo confirmado difiere de lo revisado. */
  contentChanged: boolean
  /**
   * Lo que otro programa cambió en el índice mientras se confirmaba. No ha entrado en el commit y sigue como lo dejó.
   * `committed`: el commit sí lleva ese archivo, en la versión anterior a ese cambio. `deleted`: lo que ha dejado
   * preparado es su eliminación. null si no se ha podido leer.
   */
  aside: { path: string; committed: boolean; deleted?: true }[] | null
  /**
   * El commit lleva otro mensaje. Todos los `git commit` de una carpeta comparten COMMIT_EDITMSG: si dos coinciden, uno
   * puede quedarse con el texto del otro. También puede haberlo reescrito un hook.
   */
  messageChanged?: true
}

export type PreflightLevel = 'block' | 'warn' | 'info'
export interface PreflightFinding { level: PreflightLevel; code: string; message: string; path?: string; line?: number }
export interface PreflightReport { findings: PreflightFinding[]; additions: number; deletions: number; files: number; partial: boolean }

/** Un tramo donde las dos versiones cambian las mismas líneas. */
export interface ConflictRegion {
  /** Línea en la versión de destino donde empieza el tramo. */
  line: number
  before: string[]
  target: string[]
  base: string[] | null
  source: string[]
  after: string[]
  clipped: boolean
}
export interface ForecastConflict {
  path: string
  /** Tipo que da Git: `content`, `modify/delete`, `add/add`, `rename/delete`… */
  kind: string
  regions: ConflictRegion[]
}
export interface MergeForecast {
  source: string
  target: string
  /** unknown: Git no puede calcularlo aquí; `reason` dice por qué. */
  status: 'clean' | 'conflicts' | 'up-to-date' | 'fast-forward' | 'unrelated' | 'unknown'
  conflicts: string[]
  /** Dónde chocan. Solo los primeros archivos, y solo texto. */
  details: ForecastConflict[]
  /** Commits que aportaría la rama simulada. */
  incoming: number
  outgoing: number
  reason?: string
}

// ── Comparación ────────────────────────────────────────────────────────────
export interface CompareEnd {
  /** null si se eligió un commit suelto. */
  ref: string | null
  kind: 'branch' | 'remote' | 'tag' | 'commit'
  label: string
  /** Fijado al comparar: aunque la ref avance, la comparación sigue siendo la misma. */
  oid: string
  subject: string
}
export interface CompareCommits { total: number; rows: CommitRow[] }
export interface Comparison {
  /** Quien recibiría los cambios. */
  target: CompareEnd
  /** Quien los aporta. */
  source: CompareEnd
  bases: string[]
  relation: 'same' | 'ahead' | 'behind' | 'diverged' | 'unrelated'
  /** Commits que solo tiene cada lado. */
  sourceOnly: CompareCommits
  targetOnly: CompareCommits
  /** Limitaciones que afectan a lo que se ve. */
  notes: string[]
}
export interface CompareFiles { from: string; to: string; files: CommitFile[]; truncated: boolean }

// ── Conflictos ─────────────────────────────────────────────────────────────
export type ConflictSegment =
  | { kind: 'same'; lines: string[] }
  /** `base` null: no se conoce la versión anterior de este tramo. */
  | { kind: 'conflict'; ours: string[]; base: string[] | null; theirs: string[] }
export type ConflictDoc =
  /** `ancestor`: hay una versión anterior común. Si la hay y un tramo trae `base: null`, es que no se ha podido identificar. */
  | { kind: 'text'; path: string; key: string; segments: ConflictSegment[]; labels: { ours: string; theirs: string }; ancestor: boolean }
  | { kind: 'unsupported'; path: string; reason: string }
export interface MergeInfo { heads: string[]; message: string; remaining: number }

// ── Fusionar ───────────────────────────────────────────────────────────────
/** Por qué no se puede fusionar ahora. `dirty` y `operation` se arreglan desde Cambios. */
export interface MergeStop { code: 'dirty' | 'operation' | 'worktree' | 'ignored' | 'submodule'; text: string; files?: string[] }
export interface MergePlan {
  /** null si no se puede confirmar: hay impedimentos o nada que hacer. */
  planId: string | null
  kind: 'fast-forward' | 'merge' | 'up-to-date' | 'unrelated'
  /** Rama local que recibe los cambios. */
  target: CompareEnd
  source: CompareEnd
  /** El destino ya es la rama activa. Si no, confirmar también cambia de rama. */
  active: boolean
  /** Rama en la que se está al revisar. null con HEAD separado. */
  from: string | null
  commits: CompareCommits
  /** Commits que el destino tiene y el origen no. */
  own: number
  files: CompareFiles | null
  conflicts: string[]
  /** Mensaje que propone Git. null si no se crea ningún commit. */
  message: string | null
  stops: MergeStop[]
  notes: string[]
}
export type MergeOutcome = { branch: string; switched: boolean; from: string; commits: number } & (
  | { status: 'fast-forward'; oid: string }
  | { status: 'merged'; commit: CommitOutcome }
  | { status: 'conflicts'; conflicts: number }
)
/** Lo que pasará al abortar la fusión en curso. */
export interface AbortPlan {
  planId: string
  branch: string
  oid: string
  /** Lo que se estaba fusionando: nombre si alguna rama apunta ahí, o el OID abreviado. */
  source: string
  /** Archivos con decisiones o ediciones posteriores a la fusión. Se guardan antes en un stash. */
  edited: string[]
  /** Archivos que vuelven a como estaban en la rama. */
  undone: number
  /** Cambios que la fusión no toca. Siguen en el disco. */
  kept: string[]
}
export interface AbortOutcome { branch: string; saved: { oid: string; title: string } | null }

// ── Archivos sueltos ───────────────────────────────────────────────────────
export interface FileFailure { path: string; reason: string }
/** Resultado de un lote. `failed` nombra los que no se han tocado y dice por qué. */
export interface FileOutcome { done: number; failed: FileFailure[] }
export type IgnoreScope = 'file' | 'folder' | 'extension'
export type IgnoreRequest = { scope: IgnoreScope } | { rules: string }
export interface IgnorePlan {
  planId: string
  /** Lo que se escribirá, una regla por línea. */
  rules: string[]
  /** Reglas que ya estaban. No se repiten. */
  duplicated: string[]
  creates: boolean
  /** De los elegidos, los que Git dejará de mostrar y los que no, con el motivo. */
  hidden: string[]
  visible: FileFailure[]
  /** Otros archivos nuevos que también desaparecerían de la lista. */
  also: string[]
  alsoTotal: number
  /** Archivos seguidos que coinciden. A ellos no les afecta. */
  tracked: string[]
  trackedTotal: number
  /** Alcances que tienen sentido para estos archivos. */
  scopes: IgnoreScope[]
}
export interface IgnoreOutcome { rules: string[]; created: boolean; hidden: number; visible: FileFailure[] }

export interface StashPlan { staged: string[]; unstaged: string[]; excludedUntracked: number }

export interface PullOutcome { from: string; to: string; commits: number }
export interface FetchOutcome { remote: string; updated: number }

export interface PushPlan {
  planId: string
  branch: string
  oid: string
  remote: string
  /** Dirección de escritura, sin credenciales. */
  destination: string
  /** Dirección de lectura cuando no es la misma. El último fetch no dice nada del destino. */
  readsFrom: string | null
  destinationRef: string
  setUpstream: boolean
  /** null cuando no se conoce el estado del destino. */
  outgoing: { oid: string; subject: string }[] | null
  outgoingTotal: number | null
  behind: number | null
}
export interface PushOutcome {
  branch: string
  destination: string
  oid: string
  created: boolean
  upToDate: boolean
  /** Seguimiento local en una primera publicación. `pending`: el envío llegó, pero la rama no sigue todavía a la remota. */
  tracking: 'unchanged' | 'configured' | 'pending'
  trackingReason?: string
}
/** Comprobación de un envío incierto contra el destino de escritura aprobado. */
export interface PushCheck {
  /**
   * confirmed: la rama remota apunta al commit enviado. contained: apunta a otro que lo incluye.
   * different: apunta a otro y no se puede demostrar si el envío llegó. absent: la rama no existe allí.
   * unknown: no se ha podido consultar.
   */
  status: 'confirmed' | 'contained' | 'different' | 'absent' | 'unknown'
  /** null cuando no se puede afirmar. */
  published: boolean | null
  remoteOid: string | null
  destination: string
  reason?: string
}

// ── Pull requests ──────────────────────────────────────────────────────────
export type GithubSession = { state: 'ready'; login: string } | { state: 'no-cli' } | { state: 'no-session' } | { state: 'error'; reason: string }
export interface PrChoice { remote: string; repo: string }
export interface PrSide {
  /** Referencia elegida en Trama. */
  ref: string
  label: string
  remote: string
  /** `OWNER/REPO` en GitHub.com. */
  repo: string
  /** Rama en GitHub. Puede llamarse distinto que la local. */
  branch: string
  local: string
  /** Última copia que trajo un fetch. */
  copy: string | null
  /** Donde está ahora en GitHub. Falta si no se ha podido preguntar. */
  published?: string | null
}
export interface PrCompare { total: number; commits: { oid: string; subject: string }[]; from: 'clone' | 'github'; base: string; head: string }
export interface PrPlan {
  planId: string
  session: GithubSession
  base: PrSide | null
  head: PrSide | null
  /** Repositorios entre los que se puede elegir. */
  choices: { base: PrChoice[]; head: PrChoice[] }
  fork: boolean
  existing: { number: number; draft: boolean; title: string } | null
  /** Lo que llevará la PR: siempre entre ramas publicadas si hay sesión. */
  compare: PrCompare | null
  /** La rama local tiene algo que GitHub no. `commits` null: no se sabe cuántos. */
  publish: { status: 'absent' | 'different'; commits: number | null; remote: string; branch: string; destination: string } | null
  notes: string[]
  /** Por qué no se puede crear. */
  problem: string | null
}
export interface PrDraft { title: string; body: string; draft: boolean }
export interface PrCreated { planId: string; number: number; url: string; draft: boolean; repo: string; notes: string[] }

export interface CloneRequest { url: string; parentToken: string; folder: string; operationId: string }

// ── Asistente ──────────────────────────────────────────────────────────────
/** Dónde se genera el texto. Anthropic se elige a propósito y repositorio a repositorio; en todo lo demás, el modelo local. */
export type AiEngine = 'local' | 'anthropic'
export interface AiState {
  engine: AiEngine
  language: AiLanguage
  /** Nombre del modelo que lleva esta copia de Trama, o null si no lo lleva. */
  local: string | null
  /** Solo para Anthropic. */
  hasKey: boolean
  model: string
}
/** Propuesta del modelo local. No cambia nada hasta que se aplica, y para aplicarla hay que comprobar que sigue valiendo. */
export interface AiDraft {
  draftId: string
  kind: 'commit' | 'pr'
  subject: string
  body: string
  /** `summary`: hecho solo con la lista de archivos, sin modelo. */
  source: 'model' | 'summary'
  /** Texto exacto que ha leído el modelo, si ha leído alguno. */
  seen: string | null
  notes: string[]
  /** Entre qué commits se ha hecho una PR. */
  range: { base: string; from: string; to: string } | null
}
export interface AiPreview {
  previewId: string
  provider: 'Anthropic'
  endpoint: string
  model: string
  language: AiLanguage
  files: { path: string; origPath?: string; status: string }[]
  bytes: number
  system: string
  /** Contenido exacto del mensaje `user`. */
  content: string
  warnings: string[]
}
export interface AiSuggestion { subject: string; body: string }

// ── Registro y eventos ─────────────────────────────────────────────────────
export interface OperationRecord {
  id: number
  at: number
  kind: 'read' | 'write' | 'transport'
  /** Nombre de la carpeta donde se ejecutó. */
  folder: string
  command: string
  ms: number
  outcome: 'ok' | 'failed' | 'cancelled' | 'timeout'
  exitCode: number | null
}

export type AppEvent =
  | { type: 'snapshot'; snapshot: RepoSnapshot }
  | { type: 'repo-lost'; repoId: string; error: { code: string; message: string } }
  | { type: 'progress'; operationId: string; phase: string; percent: number | null }
  | { type: 'close-requested' }
