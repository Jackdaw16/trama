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
  /** Por qué está protegida, para leerlo detrás de su nombre. */
  guard?: string
}
export interface RemoteBranchRef { ref: string; name: string; remote: string; oid: string; time: number }
export interface TagRef { ref: string; name: string; oid: string; annotated: boolean }
/**
 * Referencia que Git no puede seguir. `missing`: apunta a un objeto que no está en este clon. `unreadable`: su archivo no
 * contiene un identificador. `dangling`: es simbólica y la rama a la que lleva ya no existe.
 */
export interface BrokenRef { ref: string; problem: 'missing' | 'unreadable' | 'dangling'; oid: string | null }
export interface StashEntry {
  oid: string
  selector: string
  title: string
  time: number
  /** Tiene tercer padre: incluye archivos sin seguimiento. */
  hasUntracked: boolean
}
export interface RemoteInfo { name: string; url: string }

/** `sequencer`: varias reversiones seguidas. `am`: parches aplicados con `git am`, que Trama no continúa. */
export type OperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | 'sequencer' | 'am'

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
  /** Patrones de ramas protegidas propios de este clon. */
  protect: string[]
  /** El historial se lee sin ellas. */
  broken: BrokenRef[]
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
/** Líneas cambiadas de un bloque, contadas desde 0 sin las marcas de «sin salto final». */
export interface LinePick { hunk: number; lines: number[] }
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
  /** `reverting`: el otro lado no es una rama que llega, sino el archivo como estaba antes del commit que se revierte. */
  | { kind: 'text'; path: string; key: string; segments: ConflictSegment[]; labels: { ours: string; theirs: string }; ancestor: boolean; reverting: boolean }
  | { kind: 'unsupported'; path: string; reason: string }
/** Lo que Trama sabe terminar y abortar. */
export type PendingKind = 'merge' | 'revert'
/** `heads`: las ramas que se fusionan, o el commit que se revierte. */
export interface PendingInfo { kind: PendingKind; heads: string[]; message: string; remaining: number }

// ── Series de commits a medias ─────────────────────────────────────────────
export type SequenceKind = 'rebase' | 'cherry-pick' | 'sequencer'
export interface SequenceStep { action: string; oid: string | null; text: string }
export interface SequenceInfo {
  kind: SequenceKind
  /** Rama a la que se vuelve al acabar, o null si se empezó con HEAD separado. */
  branch: string | null
  /** Dónde estaba antes de empezar. */
  original: string | null
  onto: { oid: string; label: string } | null
  /** El commit a medias cuenta como hecho: «paso 2 de 5». */
  done: number
  total: number
  current: { oid: string; subject: string } | null
  next: SequenceStep[]
  conflicts: number
  /** Resuelto de forma que ya no cambia nada. */
  empty: boolean
  /** Por qué no se puede cada cosa desde Trama, o null si se puede. */
  stops: { continue: string | null; skip: string | null; abort: string | null }
}
export interface SequencePlan {
  planId: string | null
  action: 'skip' | 'abort'
  info: SequenceInfo
  /** Se pierde del disco. Antes se guarda en un stash. */
  edited: string[]
  /** No se toca. */
  kept: string[]
  /** Commits ya hechos que dejarían de estar en la rama. */
  made: { total: number; rows: { oid: string; subject: string }[] }
  stop: string | null
}
export type SequenceOutcome = { kind: SequenceKind; saved: { oid: string; title: string } | null } & (
  | { status: 'done' | 'aborted'; branch: string | null; oid: string; previous: string | null }
  | { status: 'conflicts'; info: SequenceInfo }
  | { status: 'stopped'; info: SequenceInfo }
)

// ── Llevar commits a otra rama ─────────────────────────────────────────────
/** `start`: referencia completa u OID donde nace la rama nueva. */
export type CopyTarget = { kind: 'branch'; ref: string } | { kind: 'new'; name: string; start: string }
/** `empty`: el destino ya tiene lo que hace, y se salta. `unknown`: va detrás de un conflicto. */
export interface CopyCommit { oid: string; subject: string; author: string; time: number; status: 'clean' | 'conflict' | 'empty' | 'unknown'; paths: string[] }
export interface CopyStop { code: 'operation' | 'dirty' | 'merge' | 'nothing' | 'submodule' | 'ignored' | 'worktree' | 'move'; text: string; files?: string[] }
export interface CopyPlan {
  planId: string | null
  target: { name: string; oid: string; fresh: boolean; active: boolean }
  from: string | null
  /** La rama nueva nace en el último de ellos: son los mismos commits, no copias. */
  same: boolean
  commits: CopyCommit[]
  files: CompareFiles | null
  stops: CopyStop[]
  notes: string[]
  /** Si se pueden retirar de la rama activa al acabar. `guarded`: no, porque está protegida. */
  move: { from: string | null; base: string | null; reason: string | null; guarded: boolean; notes: string[] }
}
export type CopyOutcome =
  | { status: 'done'; branch: string; oid: string; count: number; skipped: number; moved: { from: string; previous: string; now: string } | null }
  /** `kept`: la rama de origen, que conserva los suyos hasta que se resuelva. */
  | { status: 'conflicts'; branch: string; info: SequenceInfo; kept: string | null }

// ── Stash por partes y parches ─────────────────────────────────────────────
export type StashScope = 'all' | 'disk'
/** `all`: todo lo que se apartó. `disk`: solo lo que entonces no estaba preparado. */
export type StashUse = 'all' | 'disk'
/** `fresh`: no lo seguía Git. `problem`: por qué no se puede traer. */
export interface StashFile extends CommitFile { fresh: boolean; problem: string | null }
export interface StashView {
  planId: string | null
  oid: string
  title: string
  time: number
  base: string
  /** Con qué se compara para enseñar la diferencia de cada archivo. */
  from: string
  /** Commit con los archivos nuevos, si los hay. */
  fresh: string | null
  use: StashUse
  /** Distingue lo preparado de lo que no lo estaba. */
  split: boolean
  files: StashFile[]
  stop: string | null
  /** Dónde está HEAD respecto al commit en que se guardó. */
  here: 'same' | 'later' | 'elsewhere'
}
export type PatchScope = 'index' | 'worktree'
export interface PatchProblem { path: string; text: string }
export interface PatchPlan {
  planId: string | null
  /** Nombre del archivo, sin la ruta. */
  file: string
  files: CompareFiles | null
  paths: string[]
  problems: PatchProblem[]
  /** Ya tienen cambios tuyos: se mezclarían con los del parche. */
  mixed: string[]
  stop: string | null
}

// ── De dónde viene cada cosa ───────────────────────────────────────────────
export interface FileVersion { oid: string; parent: string | null; author: string; time: number; subject: string; /** Cómo se llamaba entonces. */ path: string; origPath?: string; status: StatusCode }
export interface FileLog { rows: FileVersion[]; done: boolean }
export interface LineRange { start: number; end: number }
export interface Blame {
  rev: string
  path: string
  commits: { oid: string; author: string; time: number; subject: string; path: string; /** El clon no llega más atrás, o es el primero de todos. */ boundary: boolean }[]
  /** `commit`: posición en `commits`. */
  lines: { commit: number; text: string }[]
  encoding: 'utf-8' | 'windows-1252'
  stop: string | null
}
export interface LineStep { oid: string; parent: string | null; author: string; time: number; subject: string; path: string; /** Solo lo que le hizo a esas líneas. */ doc: DiffDoc | null }
export interface LineLog extends LineRange { rows: LineStep[]; done: boolean }
export interface RestorePlan {
  planId: string | null
  oid: string
  from: string
  to: string
  /** Ya hay algo en el disco con ese nombre. */
  exists: boolean
  same: boolean
  /** Título del stash donde se guardará antes lo que hay, si no está en ningún otro sitio. */
  backup: string | null
  stop: string | null
}
export interface SearchQuery {
  message: string
  author: string
  /** AAAA-MM-DD, los dos incluidos. */
  since: string
  until: string
  path: string
  content: string
  /** `text`: cambia cuántas veces aparece (-S). `pattern`: una línea cambiada encaja con la expresión (-G). */
  by: 'text' | 'pattern'
  exact: boolean
  /** null: en todas las ramas, tags y copias remotas. */
  from: string | null
}
export interface SeriesPair { kind: 'same' | 'changed' | 'removed' | 'added'; before: { n: number; oid: string } | null; after: { n: number; oid: string } | null; subject: string; /** La diferencia entre los dos parches. */ diff: string | null }
export interface SeriesDiff { before: CompareEnd; after: CompareEnd; /** Rama desde la que se cuenta cada serie. null: desde lo que comparten. */ base: string | null; counts: [number, number]; pairs: SeriesPair[]; stop: string | null }

// ── Espacio de trabajo: worktrees, remotos, protección e identidad ─────────
export interface WorktreeInfo {
  path: string
  name: string
  /** Referencia completa, o null con HEAD separado. */
  branch: string | null
  oid: string | null
  /** `current`: el de esta pestaña. `main`: la carpeta original, que Git no deja retirar. */
  current: boolean
  main: boolean
  /** Motivo, o vacío si se bloqueó sin darlo. null: no está bloqueado. */
  locked: string | null
  /** La carpeta ya no está donde Git la apuntó. */
  missing: boolean
  /** Archivos con cambios. null: no se ha podido leer. */
  changes: number | null
  operation: OperationKind | null
}
export interface WorktreeRemoval { planId: string | null; path: string; branch: string | null; missing: boolean; stop: string | null; notes: string[]; /** Archivos ignorados que se borrarían con la carpeta. */ ignored: string[]; /** Commits que solo están en su HEAD. */ alone: string | null }
export type WorktreeStart = { kind: 'branch'; ref: string } | { kind: 'new'; name: string; start: string } | { kind: 'detached'; start: string }
export interface RemoteDetails {
  name: string; fetchUrl: string
  /** Vacío si publica en la misma dirección. */
  pushUrls: string[]
  /** Alguna dirección guarda una clave dentro. No se enseña. */
  secret: boolean
  /** Por qué Trama no opera con él. */
  trouble: string | null
  branches: number; followers: string[]
}
export type RemoteAction = { do: 'add'; name: string; url: string } | { do: 'edit'; name: string; url: string; pushUrl: string | null } | { do: 'rename'; name: string; to: string } | { do: 'remove'; name: string } | { do: 'prune'; name: string }
export interface RemotePlan {
  planId: string | null; action: RemoteAction['do']; name: string; stop: string | null
  /** Campo al que se refiere `stop`. */
  field: 'name' | 'url' | 'push' | null
  notes: string[]
  /** Copias locales de ramas remotas a las que afecta. `only`: guarda commits que no están en ningún otro sitio de este clon. */
  branches: { name: string; oid: string; only: boolean }[]
  /** Ramas locales que se quedan sin seguimiento o que cambian de nombre de seguimiento. */
  followers: string[]
}
export interface RemoteOutcome { name: string; removed: number; saved: number }
export interface IdentityValue { value: string; scope: 'system' | 'global' | 'local' | 'worktree' | 'command'; origin: string }
export interface IdentityReport {
  name: IdentityValue | null; email: IdentityValue | null
  /** Claves que este clon tiene puestas por su cuenta. */
  own: string[]
  signing: { on: boolean; from: IdentityValue | null; format: string; key: IdentityValue | null }
}
export type SigningFormat = 'openpgp' | 'ssh' | 'x509'
/** `sign: null`: lo que diga la configuración global. */
export interface IdentityChange { name: string; email: string; sign: boolean | null; format: SigningFormat; key: string | null }
export interface IdentityProfile extends IdentityChange { id: string; label: string }

// ── Buscar dónde se rompió ─────────────────────────────────────────────────
export interface BisectCommit { oid: string; subject: string; author: string; time: number }
export interface BisectPlan { planId: string | null; good: BisectCommit; bad: BisectCommit; /** Cuántos pueden ser el culpable. */ commits: number; steps: number; stop: string | null }
export interface BisectState {
  /** Carpeta aparte donde se prueba. null: no hay ninguna búsqueda. */
  path: string | null
  missing: boolean
  good: BisectCommit | null
  bad: BisectCommit | null
  /** El que toca probar. */
  current: BisectCommit | null
  left: number
  steps: number
  log: (BisectCommit & { verdict: 'good' | 'bad' | 'skip' })[]
  culprit: BisectCommit | null
  /** Solo quedan commits que no se han podido probar: es uno de estos. */
  suspects: BisectCommit[]
  tools: ('maven' | 'dotnet')[]
  /** Archivos con seguimiento cambiados a mano en esa carpeta. */
  edited: number
}
/** `folder`: subcarpeta donde se lanza, vacía para la raíz. */
export interface BisectTest { tool: 'maven' | 'dotnet'; filter: string; folder: string }
/** `approval`: vale para esta orden exacta en esta carpeta. */
export interface BisectCommand { shown: string; folder: string; approval: string | null; missing: string | null }
export interface BisectRun { oid: string; subject: string; verdict: 'good' | 'bad' | 'skip' | 'stop'; reason: string; tail: string; ms: number }

// ── Lo que hay dentro: submódulos, archivos grandes y carpetas ─────────────
export interface SubmoduleInfo {
  path: string; name: string; url: string | null; expected: string
  /** null: no se ha traído. */
  actual: string | null
  branch: string | null; ahead: number | null; behind: number | null; changes: number
  /** Está en un commit que no tiene ninguna rama: moverlo lo perdería de vista. */
  alone: boolean
  trouble: string | null
}
export interface LfsReport {
  /** null: Git LFS no está instalado. */
  version: string | null
  /** Git sabe usarlo (`git lfs install`). */
  configured: boolean
  patterns: string[]
  total: number
  /** Siguen siendo un puntero: el contenido no se ha descargado. */
  pending: { path: string; size: number }[]
  more: number
}
export interface SparseState { on: boolean; /** Por carpetas. Con patrones propios, Trama solo sabe volver al árbol completo. */ cone: boolean; dirs: string[]; total: number; present: number }
export interface SparsePlan { planId: string | null; dirs: string[] | null; leaving: { total: number; paths: string[] }; /** Ignorados por Git que se borrarían del todo al salir su carpeta. */ lost: { total: number; paths: string[] }; arriving: number; present: number; stop: string | null }

// ── Ordenar commits ────────────────────────────────────────────────────────
/** `fixes`: a cuál corrige, si su asunto lo dice (`fixup! …`). */
export interface SeriesCommit { oid: string; author: string; time: number; message: string; fixes: string | null }
export interface Series {
  branch: string | null
  head: string | null
  /** El commit en el que se apoya el más antiguo. */
  base: string | null
  onto: { oid: string; label: string } | null
  /** Del más antiguo al más reciente. */
  commits: SeriesCommit[]
  stop: string | null
  /** Hay más detrás que no se ofrecen. */
  clipped: boolean
}
/** Una parte de un commit dividido. `hunks: null`: el archivo entero. Lo que no se reparte queda en la última, que es el propio paso. */
export interface RebasePart { message: string; files: { path: string; hunks: number[] | null }[] }
/** `message: null`: el que ya tiene. `absorb`: los que se unen a él, en orden. */
export interface RebaseStep { oid: string; message: string | null; absorb: string[]; parts: RebasePart[] }
export interface RebaseStop { code: 'operation' | 'dirty' | 'private' | 'message' | 'submodule' | 'ignored'; text: string; files?: string[] }
export interface RebasePlan {
  planId: string | null
  branch: string
  head: string
  onto: { oid: string; label: string } | null
  /** Cómo quedaría la rama, del más antiguo al más reciente. `kept`: el mismo commit, sin rehacer. */
  rows: { oid: string; subject: string; status: 'clean' | 'conflict' | 'empty' | 'unknown'; paths: string[]; kept: boolean }[]
  rewritten: number
  unchanged: boolean
  /** Los archivos quedan exactamente como ahora: solo cambia la historia. */
  same: boolean
  files: CompareFiles | null
  stops: RebaseStop[]
  notes: string[]
}
export type RebaseOutcome =
  | { status: 'done'; branch: string; previous: string; now: string; pointId: string; count: number }
  /** `reason`: qué ha dicho Git, si no es un conflicto. */
  | { status: 'stopped'; branch: string; previous: string; pointId: string; info: SequenceInfo; reason: string | null }

// ── Seguimiento, nombres y tags ────────────────────────────────────────────
export interface TrackingPlan {
  planId: string | null
  ref: string
  branch: string
  now: { ref: string; name: string; gone: boolean } | null
  next: { ref: string; name: string; ahead: number | null; behind: number | null } | null
  notes: string[]
  stop: string | null
}
export interface TrackingOutcome { branch: string; follows: string | null }
export interface RenamePlan { planId: string | null; ref: string; branch: string; oid: string; active: boolean; follows: { ref: string; name: string; gone: boolean } | null; stop: string | null }
/** `untidy`: se ha renombrado, pero sigue a la remota antigua aunque se pidió que no. */
export interface RenameOutcome { from: string; to: string; follows: string | null; untidy: boolean }
/** `oid` es el objeto del tag; `target`, el commit al que lleva. En uno ligero son el mismo. */
export interface RemoteTag { name: string; oid: string; target: string }
export interface TagDetails extends RemoteTag { targetType: string; annotated: boolean; tagger: string | null; time: number | null; message: string | null; signed: boolean }
export type TagAction = 'publish' | 'fetch' | 'delete-local' | 'delete-remote'
/** `commits`: los que hay que enviar con él. null si no se sabe. */
export interface TagPlan { planId: string; action: TagAction; name: string; remote: string | null; destination: string | null; oid: string; commits: number | null; notes: string[] }
/** `moved`: al traerlo, el remoto ya tenía otro distinto del revisado. */
export interface TagOutcome { name: string; oid: string; pointId?: string; moved?: boolean }

// ── Diagnóstico ────────────────────────────────────────────────────────────
/** `commands`: lo que lo arregla. Trama lo enseña y no lo lanza. `file`: archivo dañado, si lo hay. */
export interface RefIssue { ref: string; problem: BrokenRef['problem']; oid: string | null; target: string | null; title: string; text: string; commands: string[]; serious: boolean; file?: string }
/** `worktree`: carpeta afectada, o null si afecta a todas. */
export interface LockFile { path: string; what: string; worktree: string | null; at: number; size: number }
export interface HealthReport {
  refs: RefIssue[]
  locks: LockFile[]
  /** Trama tiene algo en marcha ahora mismo en este repositorio. */
  busy: boolean
  operations: { worktree: string; operation: OperationKind; here: boolean }[]
  shallow: boolean
  partial: boolean
  at: number
}
export type ConnectionCause =
  | 'dns' | 'proxy' | 'refused' | 'timeout' | 'tls' | 'cut' | 'host-key' | 'auth-ssh' | 'auth-https' | 'forbidden' | 'not-found' | 'protected' | 'hook' | 'no-tool' | 'protocol'
export interface ConnectionCheck {
  remote: string
  what: 'read' | 'write'
  transport: 'https' | 'ssh' | 'other'
  host: string
  ok: boolean
  cause: ConnectionCause | null
  /** Rama principal según el servidor y según este clon. */
  principal: { there: string; here: string | null; same: boolean } | null
  /** Lo que ha contestado, sin nada que identifique a nadie. */
  report: string
  ms: number
}
export interface LostCommit { oid: string; author: string; time: number; subject: string; stash: boolean }
export interface Integrity {
  /** Objetos que están y no se pueden leer, o cuyo contenido no es el que dice su nombre. */
  damaged: string[]
  missing: { oid: string; type: string; from?: string }[]
  refs: string[]
  warnings: string[]
  /** No es un daño: lo que queda al corregir commits, borrar ramas o descartar. */
  loose: { commits: LostCommit[]; more: boolean; others: number }
  limits: string[]
  ms: number
}
export type MoveKind = 'commit' | 'amend' | 'merge' | 'switch' | 'reset' | 'rebase' | 'pull' | 'cherry-pick' | 'revert' | 'branch' | 'other'
/** `only`: ninguna rama, tag ni copia remota lo contiene. null si no se ha podido saber. */
export interface Move { oid: string; at: number; why: string; kind: MoveKind; subject: string; only: boolean | null }
export interface LostBranch { name: string; oid: string; subject: string; at: number; only: boolean | null }
export interface MovesPage { moves: Move[]; truncated: boolean; lost: LostBranch[] }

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
/** Lo que pasará al abortar la fusión o la reversión en curso. */
export interface AbortPlan {
  planId: string
  kind: PendingKind
  branch: string
  oid: string
  /** Lo que se estaba fusionando o revirtiendo: nombre si alguna rama apunta ahí, o el OID abreviado. */
  source: string
  /** Archivos con decisiones o ediciones posteriores al empezar. Se guardan antes en un stash. */
  edited: string[]
  /** Archivos que vuelven a como estaban en la rama. */
  undone: number
  /** Cambios ajenos a la operación. Siguen en el disco. */
  kept: string[]
}
export interface AbortOutcome { branch: string; saved: { oid: string; title: string } | null }

// ── Revertir ───────────────────────────────────────────────────────────────
/** Por qué no se puede revertir ahora. `dirty` y `operation` se arreglan desde Cambios. */
export interface RevertStop { code: 'dirty' | 'operation' | 'ignored' | 'submodule' | 'nothing' | 'outside' | 'first' | 'shallow'; text: string; files?: string[] }
export interface RevertPlan {
  /** null si no se puede confirmar: hay impedimentos o falta elegir el padre que se conserva. */
  planId: string | null
  repository: string
  worktree: string
  /** Rama que recibe el commit nuevo. null con HEAD separado. */
  branch: string | null
  head: string | null
  commit: { oid: string; subject: string; author: string; time: number }
  /** Solo si es un commit de fusión: hay que decir qué línea se conserva. */
  parents: { oid: string; subject: string }[]
  /** Padre elegido, empezando por 1. */
  mainline: number | null
  /** Cómo cambia la rama: de como está ahora a como quedará. */
  files: CompareFiles | null
  conflicts: string[]
  message: string | null
  stops: RevertStop[]
  notes: string[]
}
export type RevertOutcome = { branch: string; reverted: string } & ({ status: 'reverted'; commit: CommitOutcome } | { status: 'conflicts'; conflicts: number })

// ── Corregir y recuperar ───────────────────────────────────────────────────
/** Por qué no se puede sustituir el último commit. `unsure`: podría estar publicado y no se puede descartar. */
export interface RewriteStop { code: 'operation' | 'nothing' | 'protected' | 'merge' | 'shallow' | 'published' | 'tagged' | 'unsure' | 'submodule' | 'empty' | 'first' | 'only-index' | 'sparse'; text: string }
/** El commit que se va a sustituir o a deshacer. */
export interface TipCommit { oid: string; message: string; author: { name: string; email: string; time: number }; signed: boolean }
/** Qué se corrige: solo el texto, o también con lo que está preparado. */
export type AmendContent = 'message' | 'staged'
export interface AmendPlan {
  /** null si no se puede: `stops` dice por qué. */
  planId: string | null
  repository: string
  worktree: string
  branch: string | null
  /** El commit que se sustituye. null si todavía no hay ninguno. */
  commit: TipCommit | null
  stops: RewriteStop[]
  notes: string[]
  /** Última consulta a un remoto que consta en este clon, en milisegundos. */
  lastFetch: number | null
  /** Archivos del commit resultante frente a su padre, según lo que se corrija. */
  files: { message: CompareFiles; staged: CompareFiles | null } | null
  /** Rutas preparadas: cambian el commit si se incluyen, y se quedan como están si no. */
  staged: string[]
  /** Lo preparado no se puede incluir, aunque el mensaje sí se pueda corregir. */
  stagedStop: RewriteStop | null
  unstaged: number
  untracked: number
  /** Hooks que Git ejecutará. */
  hooks: string[]
}
export interface AmendOutcome extends CommitOutcome { previous: string; pointId: string }

/** Dónde se quedan los cambios del commit que se deshace: preparados, o solo en el disco. */
export type UncommitKeep = 'index' | 'disk'
export interface UncommitPlan {
  /** null si no se puede: `stops` dice por qué. */
  planId: string | null
  repository: string
  worktree: string
  branch: string | null
  commit: TipCommit | null
  /** Donde queda la rama. */
  parent: { oid: string; subject: string } | null
  stops: RewriteStop[]
  notes: string[]
  lastFetch: number | null
  files: CompareFiles | null
  /** Rutas que ya estaban preparadas, además de lo que lleva el commit. */
  staged: string[]
  /** Por qué no se pueden quedar sin preparar. Preparados se puede siempre. */
  diskStop: RewriteStop | null
  /** Archivos del commit que, sin preparar, dejarían de verse: un `.gitignore` los oculta. */
  hidden: string[]
}
export interface UncommitOutcome { branch: string; previous: string; now: string; keep: UncommitKeep; pointId: string }

// ── Limpiar ramas ──────────────────────────────────────────────────────────
export interface CleanBranch {
  ref: string
  name: string
  oid: string
  subject: string
  /** Fecha del último commit, en segundos. */
  time: number
  /** Commits que no están en la referencia. Con alguno, no se borra. */
  own: number
  /** Apunta al mismo commit que la referencia. */
  same: boolean
  /** Pista aparte, que no decide nada: seguía a una rama remota que este clon ya no ve. */
  gone: boolean
  /** Sus cambios ya están en la referencia, pero en otros commits: se integró con rebase o con squash. */
  equal: 'rebase' | 'squash' | null
  /** Por qué se queda. null si se puede borrar. */
  keep: { code: 'reference' | 'protected' | 'active' | 'worktree' | 'own'; text: string } | null
}
export interface CleanPlan {
  /** null si ahora no se puede borrar nada. */
  planId: string | null
  reference: { ref: string; label: string; oid: string; remote: boolean } | null
  stop: string | null
  branches: CleanBranch[]
}
/** `untidy`: ramas borradas de las que ha quedado algo en la configuración. */
export interface CleanOutcome { deleted: { name: string; oid: string; pointId: string }[]; untidy: string[] }

/** Un commit que se dejó atrás y que una referencia local conserva. */
export interface RecoveryPoint {
  id: string
  operation: string
  /** Objeto guardado: un commit o, si era un tag anotado, el propio tag. */
  oid: string
  commit: string
  subject: string
  /** Fecha del autor del commit, en segundos. */
  time: number
  /** Cuándo se guardó, en milisegundos. */
  at: number
  /** Rama o tag. null si el registro de este equipo no lo recuerda: se recupera igual. */
  branch: string | null
  after: string | null
  /** Solo si se hizo en otro worktree. */
  worktree: string | null
  /** Nada más lo contiene. Si se quita el punto, Git acabará borrando el commit. */
  only: boolean
}

/** Una fila del historial de operaciones: qué se hizo y qué se puede hacer hoy con ello. */
export type DeedKind = MoveKind | 'uncommit' | 'clean' | 'tag' | 'prune' | 'worktree' | 'move' | 'stash' | 'discard' | 'abort'
/** `undo`: quitarlo de la rama, que nadie más lo tiene. `revert`: con un commit nuevo. Los demás recuperan una copia. */
export type OperationWay = 'undo' | 'revert' | 'branch' | 'tag' | 'stash' | 'files'
export interface Operation {
  id: string
  kind: DeedKind
  at: number
  /** Rama, tag, stash o carpeta. */
  name: string
  subject: string
  before: string | null
  after: string | null
  way: OperationWay | null
  target: string | null
  /** Punto que guarda lo de antes. Sin él, solo consta en el registro de Git. */
  point: string | null
  published: boolean
  note: string | null
}
export interface OperationsPage { items: Operation[]; truncated: boolean }

// ── Archivos sueltos ───────────────────────────────────────────────────────
export interface FileFailure { path: string; reason: string }
/** Resultado de un lote. `failed` nombra los que no se han tocado y dice por qué. */
export interface FileOutcome { done: number; failed: FileFailure[]; /** Copia de lo descartado. */ pointId?: string }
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
  /** Rama predeterminada del repositorio que recibe. Las palabras de cierre solo valen hacia ella. */
  defaultBranch: string | null
  /** Por qué no se puede crear. */
  problem: string | null
}
export interface PrDraft { title: string; body: string; draft: boolean }
export interface PrCreated { planId: string; number: number; url: string; draft: boolean; repo: string; notes: string[] }

// ── Tareas ─────────────────────────────────────────────────────────────────
export type TaskProvider = 'github' | 'azure'
/** De dónde salen las tareas. No depende del remoto: un repositorio de GitHub puede tener las suyas en Azure Boards. */
export interface GithubSource {
  provider: 'github'
  /** `OWNER/REPO`. */
  repo: string
  /** Identificador de GitHub, que no cambia al renombrar. Falta hasta la primera consulta. */
  stableId: string | null
}
export interface AzureSource {
  provider: 'azure'
  org: string
  project: string
  stableId: string | null
  /** Equipo y áreas acotan la lista. No forman parte de la identidad de una tarea. */
  team: string | null
  areas: { path: string; children: boolean }[]
  /** Consulta guardada plana. Sustituye a equipo y áreas. */
  query: { id: string; name: string } | null
}
export type TaskSource = GithubSource | AzureSource
export interface SourceView { id: string; label: string; source: TaskSource }
/** Repositorio de un espacio. `repoId` solo si está abierto en una pestaña. */
export interface SpaceRepo { /** Identifica la carpeta sin enseñar su ruta como argumento. */ id: string; name: string; path: string; repoId: string | null; current: boolean; member: boolean }
export interface TaskSpace {
  /** Null: este repositorio todavía no pertenece a ninguno. */
  id: string | null
  name: string
  repos: SpaceRepo[]
  sources: SourceView[]
}
/** Lo que dicen los remotos. Es una sugerencia: nada se consulta hasta que se elige. */
export interface SourceCandidate { remote: string; source: TaskSource; label: string }
export interface TaskSetup { space: TaskSpace; candidates: SourceCandidate[]; others: { id: string; name: string }[] }
export interface SpaceDraft { id: string | null; name: string; repos: string[]; sources: TaskSource[] }

export type TaskScope = 'mine' | 'space'
export type TaskStateFilter = 'open' | 'closed' | 'all'
export interface TaskQuery { scope: TaskScope; state: TaskStateFilter; /** Páginas de 50 pedidas a cada origen. */ pages: number }
/** Qué hace falta para que un origen conteste. La interfaz explica cada caso con sus palabras. */
export type TaskHint = 'gh-missing' | 'gh-login' | 'az-missing' | 'az-unsafe' | 'az-extension' | 'az-login'
export interface TaskProblem { code: string; message: string; detail?: string; hint: TaskHint | null }
export interface SourceStatus {
  id: string
  label: string
  provider: TaskProvider
  /** `cache`: lo último que se guardó, con su fecha. */
  from: 'remote' | 'cache' | 'none'
  at: number | null
  account: string | null
  count: number
  more: boolean
  note: string | null
  error: TaskProblem | null
}
export interface TaskRow {
  /** Proveedor, organización o repositorio y número: dos organizaciones pueden repetir el número. */
  key: string
  sourceId: string
  provider: TaskProvider
  /** `OWNER/REPO#12` o `AB#4521`. */
  ref: string
  number: number
  title: string
  type: string | null
  /** Estado con las palabras del proveedor. */
  state: string
  /** Null: el proveedor no ha dicho si ese estado es de los terminados. */
  open: boolean | null
  people: string[]
  mine: boolean | null
  /** Repositorio de GitHub o proyecto de Azure. */
  place: string
  updatedAt: string | null
  links: TaskLink[]
}
/**
 * Asociación que guarda Trama en este equipo entre una tarea y una rama. No dice nada de lo que consta en el proveedor:
 * eso es `pull`, y solo tras preguntarlo.
 */
export interface TaskLink {
  id: string
  repo: string
  /** Pestaña que tiene abierto ese repositorio, si la hay. */
  repoId: string | null
  branch: string
  /** Null: no se sabe, porque el repositorio no está abierto. */
  exists: boolean | null
  base: string | null
  createdAt: number
  pull: TaskPull | null
}
export interface TaskPull {
  provider: TaskProvider
  repo: string
  number: number
  title: string
  state: string
  /** Lo que dice el texto de la PR. */
  text: 'none' | 'mention' | 'closes'
  /** Lo que dice el proveedor de las tareas. `unknown`: no se ha podido comprobar, o no lo aclara. */
  relation: 'confirmed' | 'absent' | 'unknown'
  note: string | null
  checkedAt: number
}
export interface TaskList { rows: TaskRow[]; sources: SourceStatus[] }
export interface TaskComment { author: string; at: string | null; text: string }
export interface TaskDetail {
  row: TaskRow
  body: string
  /** El texto tiene formato que Trama no sabe conservar: se edita en el proveedor. */
  richBody: boolean
  comments: TaskComment[]
  commentsTotal: number
  /** Con qué versión se comparará al guardar. */
  revision: string
  /** A qué estados puede pasar ahora mismo. */
  moves: string[]
  can: { edit: boolean; comment: boolean; assign: boolean; move: boolean }
  fields: { name: string; value: string }[]
  notes: string[]
  account: string | null
}
export interface TaskField { id: string; name: string; help: string | null; options: string[] }
/** Qué se puede crear en un origen: tipos con sus campos obligatorios, tal como los define cada proyecto. */
export interface TaskTypes { types: { name: string; required: TaskField[] }[]; account: string | null }
export interface TaskDraft { type: string | null; title: string; body: string; mine: boolean; fields: Record<string, string> }
export type TaskChange =
  | { kind: 'edit'; title: string; body: string | null }
  | { kind: 'assign'; me: boolean }
  | { kind: 'move'; state: string }
export interface TaskWritten { ref: string; sourceId: string; number: number; notes: string[] }
export interface AzureOption { id: string; name: string }

/** Una rama de un repositorio abierto con la que se empieza la tarea. */
export interface StartTarget { repoId: string; mode: 'create' | 'link'; base: string | null; name: string; switchTo: boolean }
export interface StartStep {
  repoId: string
  repo: string
  mode: 'create' | 'link'
  branch: string
  base: string | null
  baseOid: string | null
  switchTo: boolean
  /** Por qué no se puede hacer en este repositorio. Los demás siguen adelante. */
  problem: string | null
  notes: string[]
}
export interface StartPlan { planId: string; key: string; steps: StartStep[] }
export interface BranchIdea { name: string; source: 'rule' | 'model'; note: string | null }
/** Qué añadir a la descripción de una PR para que la tarea conste en ella. */
export interface TaskReference { key: string; ref: string; title: string; mention: string; closes: string | null }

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
/** Qué se le pide que cuente, además de un commit o una PR. */
export type Telling =
  | { kind: 'error'; code: string; message: string; detail: string | null }
  | { kind: 'activity'; days: number; mine: boolean }
  | { kind: 'conflict'; fileId: string; key: string; index: number }
export interface Told {
  /** null: nada de lo que ha escrito se sostiene con lo que ha leído. */
  text: string | null
  seen: string
  notes: string[]
}
/** Cambios que parecen ir juntos. `origins`: nombres anteriores de los renombrados. */
export interface ChangeGroup { title: string; paths: string[]; origins: string[]; why: string[]; lines: number }

export type DigestQuery = { kind: 'range'; /** null: desde el tag anterior. */ from: string | null; to: string } | { kind: 'activity'; days: number; mine: boolean }
/** `text`: el asunto sin su tipo. `breaking`: qué deja de ser compatible. */
export interface DigestCommit { oid: string; author: string; time: number; subject: string; type: string | null; scope: string | null; text: string; breaking: string | null; refs: string[] }
export interface Digest {
  from: CompareEnd | null
  to: CompareEnd | null
  commits: DigestCommit[]
  total: number
  merges: number
  /** Commits que tiene el otro lado y este no. */
  missing: number
  files: number
  additions: number
  deletions: number
  areas: { path: string; files: number; lines: number }[]
  authors: { name: string; count: number }[]
  stop: string | null
}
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
