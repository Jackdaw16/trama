import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  AbortOutcome, AbortPlan, AmendContent, AmendOutcome, AmendPlan, BisectPlan, BisectState, Blame, CleanOutcome, CleanPlan, CommitDetails, CommitOutcome, CompareFiles, Comparison, ConflictDoc, ConnectionCheck, Context, CopyOutcome,
  CopyPlan, CopyTarget, DiffDoc, FetchOutcome, FileKey, FileLog, FileOutcome, FileRow, HealthReport, HistoryPage, IdentityChange, IdentityReport, IgnoreOutcome, IgnorePlan, IgnoreRequest, IndexChange, Integrity, LfsReport, LineLog, LinePick, LineRange, MergeForecast,
  MergeOutcome, MergePlan, MovesPage, PatchPlan, PatchScope, PendingInfo, PreflightReport, PullOutcome, PushCheck, PushOutcome, PushPlan, RebaseOutcome, RebasePlan, RebaseStep, RecoveryPoint, RemoteAction, RemoteDetails, RemoteOutcome, RemotePlan, RemoteTag, RenameOutcome, RenamePlan,
  AiLanguage, ChangeGroup, Digest, DigestQuery, OperationsPage, RepoSnapshot, RestorePlan, RevertOutcome, RevertPlan, SearchQuery, SequenceInfo, SequenceOutcome, SequencePlan, Series, SeriesDiff, SparsePlan, SparseState, StashPlan, StashScope, StashUse, StashView, SubmoduleInfo, TagAction, TagDetails, TagOutcome, TagPlan, TrackingOutcome,
  TrackingPlan, UncommitKeep, UncommitOutcome, UncommitPlan, WorktreeInfo, WorktreeRemoval, WorktreeStart
} from '../../shared/types'
import { amendDiff, planAmend, runAmend, type AmendRecord } from './amend'
import { AppError } from './app-error'
import { createBranch, switchBranch } from './branches'
import { planClean, runClean, type CleanRecord } from './clean'
import { commit } from './commit'
import { inspectCommit, readParents } from './commits'
import { compareEnds, compareFiles, forecastMerge, resolveEnd } from './compare'
import { readConflict, readPending, resolveConflict, saveConflict } from './conflicts'
import { canSplit, diffCommitFile, diffRow } from './diff'
import { discardChanges, trashFiles } from './discard'
import { checkConnection } from './connection'
import type { GitRunner } from './exec'
import { checkIntegrity } from './fsck'
import { lockPath, readHealth } from './health'
import { HistoryReader } from './history'
import { setProtect } from './guards'
import { applyIdentity, readIdentity } from './identity'
import { listRemotes, planRemote, runRemote, type RemoteRecord } from './remote-admin'
import { createWorktree, listWorktrees, mainFolder, planRemoval, runRemoval, type WorktreeRecord } from './worktrees'
import { planRebase, readSeries, rebaseDiff, runRebase, type RebaseRecord } from './rebase'
import { endBisect, markBisect, planBisect, readBisect, startBisect, unmarkBisect, type BisectRecord } from './bisect'
import { pullLfs, readLfs } from './lfs'
import { planSparse, readSparse, runSparse, sparseFolders, type SparseRecord } from './sparse'
import { listSubmodules, updateSubmodule } from './submodules'
import { compareSeries } from './series'
import { SEARCH_BUDGET, SEARCH_PAGE, searchArgs } from './search'
import { blameFile, fileLog, findFunction, lineLog, trackedFiles } from './trace'
import { planRestore, restoreDiff, runRestore, type RestoreRecord } from './restore-file'
import { tips } from './refs'
import { planIgnore, runIgnore, type IgnoreRecord } from './ignore'
import { IndexDraft, IndexMoved, readBase, stagedDeletions, writeIndexEntries, type IndexEntry } from './index-file'
import { applySelectedHunks, stage, touchedPaths, unstage } from './index-ops'
import { planMerge, runMerge, type MergeRecord } from './merge'
import { planAbort, runAbort, type AbortRecord } from './merge-abort'
import { readMoves } from './moves'
import type { KeyedMutex } from './mutex'
import { ParseError } from './nul-split'
import { NeedsNewline, selectLines, type PatchFile } from './parse-patch'
import { exportChanges, exportCommits, patchDiff, planPatch, runPatch, type PatchRecord } from './patches'
import { copyDiff, planCopy, runCopy, type CopyRecord } from './picks'
import type { StatusEntry } from './parse-status'
import { preflight } from './preflight'
import { readDigest } from './digest'
import { readGroups } from './groups'
import { readOperations } from './operations'
import { MemoryJournal, dropUnused, forgetPoints, listPoints, type RecoveryEntry, type RecoveryJournal } from './recovery'
import { checkPush, countUpdated, fetchRemote, inspectRemote, planPush, pullFF, push, type PushPlanRecord, type PushTarget, transportRequest, type TransportOptions, type TransportPolicy } from './remotes'
import { pathIdentity, type Repo } from './repo'
import { planRevert, revertDiff, runRevert, type RevertRecord } from './revert'
import { continueSequence, planSequence, readSequence, runSequence, type SequenceRecord } from './sequence'
import { applyStash, planStash, saveStash } from './stash'
import { applyStashFiles, branchStash, dropStash, restoreStash, saveDiscarded, saveStashFiles, saveStashHunks, viewStash, type StashRecord } from './stash-parts'
import { blockedReason, entryKey, fingerprintAll, readState, toSnapshot, twinKey, type RepoState } from './state'
import { createTag, planTag, readRemoteTags, readTag, restoreTag, runTag, type TagRecord } from './tags'
import { planRename, planTracking, runRename, runTracking, type RenameRecord, type TrackingRecord } from './tracking'
import { planUncommit, runUncommit, type UncommitRecord } from './uncommit'

const POLL_MS = 5_000
const KEEP_GENERATIONS = 12
const PLAN_TTL = 10 * 60_000

export interface SessionEvents {
  snapshot(snapshot: RepoSnapshot): void
  lost(repoId: string, error: AppError): void
}

interface Guards {
  /** Compara el índice completo con el que veía el usuario. */
  index?: boolean
  /** Compara todas las filas, también el contenido en disco. */
  status?: boolean
  /** Compara solo estos registros, incluida su huella en disco. */
  keys?: string[]
  /** Se ejecuta con el turno ya concedido y antes de leer el estado. */
  first?: () => Promise<void>
  /** El resultado solo se conoce releyendo: si la relectura falla, no se da por hecho. */
  reread?: boolean
  /** Permite escribir con HEAD separado. */
  detached?: boolean
  /** Resolver o terminar la fusión en curso. Todo lo demás sigue bloqueado mientras dure. */
  resolving?: boolean
}

/** Envíos sin resultado conocido, por repositorio: su commit puede estar publicado aunque aquí no conste. Los comparten sus worktrees. */
const doubts = new Map<string, Map<string, string>>()

interface Reading { ticket: number; state: RepoState }
interface UndoRecord { id: string; headKey: string; afterKey: string; entries: IndexEntry[] }

/**
 * Un repositorio abierto. Todas las decisiones de escritura pasan por `#mutate`: cola única por
 * git-common-dir, relectura del estado, comparación con lo que el usuario veía y relectura final.
 */
export class RepoSession {
  readonly id = randomUUID()
  #generation = 0
  #ticket = 0
  #published = 0
  #state: RepoState | null = null
  #snapshot: RepoSnapshot | null = null
  readonly #generations = new Map<number, RepoState>()
  /** Identificador opaco por registro (`entryKey`). Es estable y nunca pasa a designar otro registro. */
  readonly #ids = new Map<string, string>()
  readonly #keys = new Map<string, string>()
  readonly #patches = new Map<string, { entry: string; side: 'index' | 'worktree'; key: string; file: PatchFile }>()
  readonly #plans = new Map<string, PushPlanRecord>()
  readonly #sent = new Map<string, PushPlanRecord>()
  /** Lo último que se ha revisado para fusionar o para abortar. Vale para una confirmación. */
  #merge: MergeRecord | null = null
  #abort: AbortRecord | null = null
  #ignore: IgnoreRecord | null = null
  #amend: AmendRecord | null = null
  #uncommit: UncommitRecord | null = null
  #revert: RevertRecord | null = null
  #clean: CleanRecord | null = null
  /** Lo demás que se revisa antes de hacerlo, por lo que es. Cada revisión vale para una confirmación. */
  readonly #reviews = new Map<string, { planId: string | null; createdAt: number; record: unknown }>()
  readonly #doubtful: Map<string, string>
  readonly #history: HistoryReader
  readonly #search: HistoryReader
  #undo: UndoRecord | null = null
  #lastFetch: number | null = null
  #refreshing: Promise<RepoSnapshot> | null = null
  #queued: Promise<RepoSnapshot> | null = null
  #timer: NodeJS.Timeout | undefined
  #polling = false
  #closed = false
  #lost = false
  #diffAbort: AbortController | null = null
  #commitAbort: AbortController | null = null
  #compareAbort: AbortController | null = null
  #preflightAbort: AbortController | null = null
  #planAbort: AbortController | null = null
  #traceAbort: AbortController | null = null
  #healthAbort: AbortController | null = null

  constructor(
    readonly runner: GitRunner,
    readonly repo: Repo,
    private readonly mutex: KeyedMutex,
    readonly policy: TransportPolicy,
    private readonly events: SessionEvents,
    private readonly journal: RecoveryJournal = new MemoryJournal()
  ) {
    this.#history = new HistoryReader(runner, repo)
    this.#search = new HistoryReader(runner, repo)
    this.#doubtful = doubts.get(repo.commonDir) ?? new Map<string, string>()
    doubts.set(repo.commonDir, this.#doubtful)
  }

  // ── Estado ───────────────────────────────────────────────────────────────

  get snapshot(): RepoSnapshot {
    if (!this.#snapshot) throw new AppError('INTERNAL', 'El repositorio todavía no se ha leído.')
    return this.#snapshot
  }

  /** Lee el estado. Las peticiones simultáneas se agrupan, pero nunca se devuelve una lectura anterior a la petición. */
  refresh(): Promise<RepoSnapshot> {
    if (!this.#refreshing) return this.#startRefresh()
    this.#queued ??= this.#refreshing.catch(() => undefined).then(() => {
      this.#queued = null
      return this.#refreshing ?? this.#startRefresh()
    })
    return this.#queued
  }

  #startRefresh(): Promise<RepoSnapshot> {
    const task = this.#read().finally(() => {
      if (this.#refreshing === task) this.#refreshing = null
    })
    this.#refreshing = task
    return task
  }

  async #read(): Promise<RepoSnapshot> {
    this.#assertOpen()
    return this.#publish(await this.#take())
  }

  /** Numera cada lectura al empezar: una lectura lenta y anterior nunca pisa a otra más reciente. */
  async #take(): Promise<Reading> {
    const ticket = ++this.#ticket
    this.#assertSamePlace()
    return { ticket, state: await readState(this.runner, this.repo) }
  }

  #publish({ ticket, state }: Reading): RepoSnapshot {
    if (ticket < this.#published && this.#snapshot) return this.#snapshot
    this.#published = ticket
    const recovered = this.#lost
    this.#lost = false
    if (this.#state?.digest === state.digest && this.#snapshot && this.#snapshot.lastFetch === this.#lastFetch) {
      if (recovered && !this.#closed) this.events.snapshot(this.#snapshot)
      return this.#snapshot
    }
    const refsChanged = this.#state !== null && this.#state.refsKey !== state.refsKey
    this.#generation++
    this.#state = state
    this.#generations.set(this.#generation, state)
    this.#generations.delete(this.#generation - KEEP_GENERATIONS)
    if (refsChanged) this.#history.closeAll()
    this.#snapshot = toSnapshot(this.repo, this.id, this.#generation, state, (key) => this.#idFor(key), this.#lastFetch)
    if (!this.#closed) this.events.snapshot(this.#snapshot)
    return this.#snapshot
  }

  /** Lectura sin publicar, para comprobar si algo ha cambiado. */
  peek(): Promise<RepoState> {
    this.#assertOpen()
    return readState(this.runner, this.repo)
  }

  #idFor(key: string): string {
    let id = this.#ids.get(key)
    if (!id) {
      id = `f${this.#ids.size + 1}`
      this.#ids.set(key, id)
      this.#keys.set(id, key)
    }
    return id
  }

  #assertOpen(): void {
    if (this.#closed) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
  }

  /** Si han sustituido la carpeta por otra, esta sesión ya no tiene permiso ni sentido sobre ella. */
  #assertSamePlace(): void {
    let now: string
    try {
      now = pathIdentity(this.repo.root)
    } catch (error) {
      throw new AppError('ACCESS_LOST', 'La carpeta del repositorio ya no está disponible.', { cause: error })
    }
    if (now !== this.repo.identity)
      throw new AppError('REPO_REPLACED', 'En esta ruta hay ahora otra carpeta u otro repositorio. Trama no hereda la confianza ni los permisos: vuelve a abrirlo para revisarlo.')
  }

  #seen(ctx: Context): RepoState {
    this.#assertOpen()
    const state = ctx.repoId === this.id ? this.#generations.get(ctx.generation) : undefined
    if (!state) throw new AppError('STALE_STATE', 'La vista era antigua y se ha actualizado. Revisa el estado y repite la acción.')
    return state
  }

  #row(fileId: string): FileRow {
    const row = this.snapshot.files.find((f) => f.id === fileId)
    if (!row) throw new AppError('NOT_FOUND', 'Ese archivo ya no tiene cambios.')
    return row
  }

  #entries(state: RepoState, keys: string[]): StatusEntry[] {
    return keys.map((k) => state.entries.get(k)).filter((e): e is StatusEntry => e !== undefined)
  }

  // ── Sondeo ───────────────────────────────────────────────────────────────

  /** Solo se sondea con la ventana activa. El intervalo crece si leer el estado es lento. */
  setActive(active: boolean): void {
    clearTimeout(this.#timer)
    this.#polling = active && !this.#closed
    if (this.#polling) void this.#poll()
  }

  /** Pestaña en segundo plano: ni sondeo, ni lecturas pesadas, ni procesos abiertos. Las escrituras terminan. */
  suspend(): void {
    this.setActive(false)
    this.#diffAbort?.abort()
    this.#commitAbort?.abort()
    this.#preflightAbort?.abort()
    this.#compareAbort?.abort()
    this.#compareAbort = null
    this.#history.pauseAll()
    this.#search.pauseAll()
    for (const generation of this.#generations.keys()) if (generation !== this.#generation) this.#generations.delete(generation)
  }

  async #poll(): Promise<void> {
    let delay = POLL_MS
    if (!this.mutex.busy(this.repo.commonDir)) {
      const t0 = performance.now()
      try {
        await this.refresh()
      } catch (error) {
        // Se sigue sondeando: una unidad de red o un disco externo pueden volver.
        if (error instanceof AppError && (error.code === 'ACCESS_LOST' || error.code === 'REPO_REPLACED') && !this.#closed && !this.#lost) {
          this.#lost = true
          this.events.lost(this.id, error)
        }
      }
      delay = Math.max(POLL_MS, Math.min(60_000, (performance.now() - t0) * 20))
    }
    if (!this.#polling || this.#closed) return
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.#poll(), delay)
    this.#timer.unref?.()
  }

  close(): void {
    this.#closed = true
    this.#polling = false
    clearTimeout(this.#timer)
    this.#diffAbort?.abort()
    this.#commitAbort?.abort()
    this.#preflightAbort?.abort()
    this.#compareAbort?.abort()
    this.#planAbort?.abort()
    this.#healthAbort?.abort()
    this.#reviews.clear()
    this.#traceAbort?.abort()
    this.#search.closeAll()
    this.#history.closeAll()
    this.#patches.clear()
    this.#plans.clear()
    this.#sent.clear()
  }

  // ── Lecturas ─────────────────────────────────────────────────────────────

  async historyStart(ctx: Context): Promise<HistoryPage> {
    if (ctx.repoId !== this.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    const state = this.#state!
    const hasHead = state.status.oid !== null
    const hasTips = hasHead || state.branches.length + state.remoteBranches.length + state.tags.length > 0
    return this.#history.start({ hasTips, hasHead, refsKey: state.refsKey, shallow: state.shallow, broken: state.broken })
  }
  historyNext(cursor: string): Promise<HistoryPage> {
    this.#assertOpen()
    return this.#history.next(cursor)
  }
  historyCancel(cursor: string): void {
    this.#history.cancel(cursor)
  }

  inspectCommit(ctx: Context, oid: string, parentIndex: number): Promise<CommitDetails> {
    if (ctx.repoId !== this.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    this.#commitAbort?.abort()
    this.#commitAbort = new AbortController()
    return inspectCommit(this.runner, this.repo, oid, parentIndex, this.#commitAbort.signal)
  }

  async readCommitDiff(ctx: Context, oid: string, parentIndex: number, path: string): Promise<DiffDoc> {
    if (ctx.repoId !== this.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    const signal = this.#nextDiff()
    const { parents, missing } = await readParents(this.runner, this.repo, oid)
    if (missing.length > 0) throw new AppError('NOT_FOUND', 'El padre de este commit no está en este clon poco profundo.')
    if (parents.length > 0 && parentIndex >= parents.length) throw new AppError('BAD_REQUEST', 'El commit no tiene ese padre.')
    return diffCommitFile(this.runner, this.repo, oid, parents[parentIndex] ?? null, path, signal)
  }

  // ── De dónde viene cada cosa ─────────────────────────────────────────────

  #nextTrace(ctx: Context): AbortSignal {
    this.#seen(ctx)
    this.#traceAbort?.abort()
    this.#traceAbort = new AbortController()
    return this.#traceAbort.signal
  }
  // ── Buscar dónde se rompió, y lo que hay dentro ──────────────────────────

  bisect(ctx: Context): Promise<BisectState> {
    this.#seen(ctx)
    return readBisect(this.runner, this.repo)
  }
  planBisect(ctx: Context, good: string, bad: string): Promise<BisectPlan> {
    return this.#review(ctx, 'bisect', (state, id) => planBisect(this.runner, this.repo, state, good, bad, id))
  }
  async startBisect(planId: string, home: string): Promise<BisectState> {
    const record = this.#reviewed<BisectRecord>('bisect', planId)
    return this.#exclusive(() => startBisect(this.runner, this.repo, record, home))
  }
  markBisect(ctx: Context, verdict: 'good' | 'bad' | 'skip', oid: string): Promise<BisectState> {
    this.#seen(ctx)
    return this.#exclusive(() => markBisect(this.runner, this.repo, verdict, oid))
  }
  unmarkBisect(ctx: Context): Promise<BisectState> {
    this.#seen(ctx)
    return this.#exclusive(() => unmarkBisect(this.runner, this.repo))
  }
  endBisect(ctx: Context, force: boolean): Promise<null> {
    this.#seen(ctx)
    return this.#exclusive(() => endBisect(this.runner, this.repo, force))
  }
  submodules(ctx: Context): Promise<SubmoduleInfo[]> {
    this.#seen(ctx)
    return listSubmodules(this.runner, this.repo)
  }
  updateSubmodule(ctx: Context, path: string, options: TransportOptions): Promise<SubmoduleInfo> {
    return this.#mutate(ctx, { detached: true }, (state) => updateSubmodule(this.runner, this.repo, state, path, options))
  }
  lfs(ctx: Context): Promise<LfsReport> {
    this.#seen(ctx)
    return readLfs(this.runner, this.repo)
  }
  pullLfs(ctx: Context, paths: string[], options: TransportOptions): Promise<LfsReport> {
    return this.#mutate(ctx, { detached: true }, () => pullLfs(this.runner, this.repo, paths, options))
  }
  sparse(ctx: Context): Promise<SparseState> {
    this.#seen(ctx)
    return readSparse(this.runner, this.repo)
  }
  sparseFolders(ctx: Context, under: string): Promise<string[]> {
    this.#seen(ctx)
    return sparseFolders(this.runner, this.repo, under)
  }
  planSparse(ctx: Context, dirs: string[] | null): Promise<SparsePlan> {
    return this.#review(ctx, 'sparse', (state, id) => planSparse(this.runner, this.repo, state, dirs, id))
  }
  async confirmSparse(planId: string, lose = false): Promise<SparseState> {
    const record = this.#reviewed<SparseRecord>('sparse', planId)
    return this.#exclusive(() => runSparse(this.runner, this.repo, record, lose))
  }

  // ── Ordenar commits ──────────────────────────────────────────────────────

  readSeries(ctx: Context, onto: string | null, from: string | null): Promise<Series> {
    return readSeries(this.runner, this.repo, this.#seen(ctx), { onto, from })
  }
  planRebase(ctx: Context, onto: string | null, steps: RebaseStep[]): Promise<RebasePlan> {
    return this.#review(ctx, 'rebase', (state, id) => planRebase(this.runner, this.repo, state, { onto, steps }, [...this.#doubtful.values()], id, this.#nextPlan()))
  }
  readRebaseDiff(ctx: Context, path: string): Promise<DiffDoc> {
    this.#seen(ctx)
    const review = this.#reviews.get('rebase')
    if (!review) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez.')
    return rebaseDiff(this.runner, this.repo, review.record as RebaseRecord, path, this.#nextDiff())
  }
  async confirmRebase(planId: string): Promise<RebaseOutcome> {
    const record = this.#reviewed<RebaseRecord>('rebase', planId)
    const outcome = await this.#exclusive(() => runRebase(this.runner, this.repo, this.journal, record))
    this.#undo = null
    return outcome
  }

  // ── Espacio de trabajo ───────────────────────────────────────────────────

  async setProtect(ctx: Context, pattern: string, on: boolean): Promise<null> {
    await this.#mutate(ctx, { detached: true }, (state) => setProtect(this.runner, this.repo, state, pattern, on))
    return null
  }
  identity(ctx: Context): Promise<IdentityReport> {
    this.#seen(ctx)
    return readIdentity(this.runner, this.repo)
  }
  async applyIdentity(ctx: Context, change: IdentityChange | null): Promise<IdentityReport> {
    await this.#mutate(ctx, { detached: true }, () => applyIdentity(this.runner, this.repo, change))
    return readIdentity(this.runner, this.repo)
  }
  remotes(ctx: Context): Promise<RemoteDetails[]> {
    return listRemotes(this.runner, this.repo, this.policy, this.#seen(ctx))
  }
  planRemote(ctx: Context, action: RemoteAction, options?: TransportOptions): Promise<RemotePlan> {
    return this.#review(ctx, 'remote', (state, id) => planRemote(this.runner, this.repo, this.policy, state, action, id, options))
  }
  async confirmRemote(planId: string): Promise<RemoteOutcome> {
    const record = this.#reviewed<RemoteRecord>('remote', planId)
    return this.#exclusive(() => runRemote(this.runner, this.repo, this.journal, record))
  }
  worktrees(ctx: Context): Promise<WorktreeInfo[]> {
    this.#seen(ctx)
    return listWorktrees(this.runner, this.repo)
  }
  mainFolder(ctx: Context): Promise<string> {
    this.#seen(ctx)
    return mainFolder(this.runner, this.repo)
  }
  /** Solo carpetas que Git reconoce como suyas: la interfaz no puede pedir otra cualquiera. */
  async worktreeFolder(ctx: Context, path: string): Promise<string> {
    const found = (await this.worktrees(ctx)).find((w) => w.path === path)
    if (!found || found.missing) throw new AppError('NOT_FOUND', 'Esa carpeta ya no está, o ya no es de este repositorio.')
    return found.path
  }
  async createWorktree(ctx: Context, parent: string, folder: string, start: WorktreeStart): Promise<string> {
    return this.#mutate(ctx, { detached: true, reread: true }, (state) => createWorktree(this.runner, this.repo, state, parent, folder, start))
  }
  planWorktreeRemoval(ctx: Context, path: string, open: ReadonlySet<string>): Promise<WorktreeRemoval> {
    return this.#review(ctx, 'worktree', (state, id) => planRemoval(this.runner, this.repo, state, path, open, id))
  }
  async confirmWorktreeRemoval(planId: string, open: ReadonlySet<string>): Promise<{ path: string; saved: string | null }> {
    const record = this.#reviewed<WorktreeRecord>('worktree', planId)
    return this.#exclusive(() => runRemoval(this.runner, this.repo, this.journal, record, open))
  }

  trackedFiles(ctx: Context): Promise<string[]> {
    const state = this.#seen(ctx)
    return state.status.oid === null ? Promise.resolve([]) : trackedFiles(this.runner, this.repo, state.status.oid)
  }
  fileLog(ctx: Context, rev: string, path: string, limit: number): Promise<FileLog> {
    return fileLog(this.runner, this.repo, rev, path, limit, this.#nextTrace(ctx))
  }
  blame(ctx: Context, rev: string, path: string): Promise<Blame> {
    this.#seen(ctx)
    return blameFile(this.runner, this.repo, rev, path, this.#nextDiff())
  }
  async lineLog(ctx: Context, rev: string, path: string, what: LineRange | { name: string }): Promise<LineLog> {
    const signal = this.#nextTrace(ctx)
    const range = 'name' in what ? await findFunction(this.runner, this.repo, rev, path, what.name, signal) : what
    return lineLog(this.runner, this.repo, rev, path, range, signal)
  }
  planRestore(ctx: Context, oid: string, from: string, to: string): Promise<RestorePlan> {
    return this.#review(ctx, 'restore', (state, id) => planRestore(this.runner, this.repo, state, oid, from, to, id))
  }
  readRestoreDiff(ctx: Context): Promise<DiffDoc> {
    this.#seen(ctx)
    const review = this.#reviews.get('restore')
    if (!review) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez.')
    return restoreDiff(this.runner, this.repo, review.record as RestoreRecord, this.#nextDiff())
  }
  async confirmRestore(planId: string): Promise<{ path: string; saved: { oid: string; title: string } | null }> {
    const record = this.#reviewed<RestoreRecord>('restore', planId)
    return this.#exclusive(() => runRestore(this.runner, this.repo, record))
  }
  async searchStart(ctx: Context, query: SearchQuery): Promise<HistoryPage> {
    const state = this.#seen(ctx)
    const hasHead = state.status.oid !== null
    const from = query.from === null ? null : (await resolveEnd(this.runner, this.repo, state, query.from)).oid
    const args = searchArgs(query, from ? [from] : [...tips(state.broken), ...(hasHead ? ['HEAD'] : [])])
    return this.#search.start({ hasTips: hasHead || state.refs.length > 0, hasHead, refsKey: state.refsKey, shallow: state.shallow, search: { args, budgetMs: SEARCH_BUDGET, size: SEARCH_PAGE } })
  }
  searchNext(cursor: string): Promise<HistoryPage> {
    this.#assertOpen()
    return this.#search.next(cursor)
  }
  searchCancel(): void {
    this.#search.closeAll()
  }
  compareSeries(ctx: Context, before: string, after: string): Promise<SeriesDiff> {
    const state = this.#seen(ctx)
    return compareSeries(this.runner, this.repo, state, before, after, this.#nextTrace(ctx))
  }

  #nextDiff(): AbortSignal {
    this.#diffAbort?.abort()
    this.#diffAbort = new AbortController()
    return this.#diffAbort.signal
  }

  async readDiff(ctx: Context, key: FileKey): Promise<DiffDoc> {
    if (ctx.repoId !== this.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    const row = this.#row(key.fileId)
    const signal = this.#nextDiff()
    const { doc, file } = await diffRow(this.runner, this.repo, row, key.side, this.#state!.head.kind === 'unborn', signal)
    if (doc.kind !== 'patch' || !file || !canSplit(file, row, key.side)) return doc
    const patchId = randomUUID()
    if (this.#patches.size >= 8) this.#patches.delete(this.#patches.keys().next().value!)
    this.#patches.set(patchId, { entry: this.#keys.get(row.id)!, side: key.side, key: doc.key, file })
    return { ...doc, patchId }
  }

  preflight(ctx: Context): Promise<PreflightReport> {
    this.#seen(ctx)
    this.#preflightAbort?.abort()
    this.#preflightAbort = new AbortController()
    return preflight(this.runner, this.repo, this.snapshot.files, this.#preflightAbort.signal)
  }

  // Comparar solo lee objetos. No usa la vista de Cambios, así que no caduca cuando cambia el disco.
  #nextCompare(ctx: Context): AbortSignal {
    this.#assertOpen()
    if (ctx.repoId !== this.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    return (this.#compareAbort ??= new AbortController()).signal
  }
  async compare(ctx: Context, target: string, source: string): Promise<Comparison> {
    // Una comparación nueva deja sin interés las lecturas de la anterior.
    this.#compareAbort?.abort()
    this.#compareAbort = null
    const signal = this.#nextCompare(ctx)
    return compareEnds(this.runner, this.repo, this.#state!, target, source, signal)
  }
  compareFiles(ctx: Context, from: string, to: string): Promise<CompareFiles> {
    return compareFiles(this.runner, this.repo, from, to, this.#nextCompare(ctx))
  }
  readCompareDiff(ctx: Context, from: string, to: string, path: string): Promise<DiffDoc> {
    this.#nextCompare(ctx)
    return diffCommitFile(this.runner, this.repo, to, from, path, this.#nextDiff())
  }
  async forecastMerge(ctx: Context, target: string, source: string): Promise<MergeForecast> {
    const signal = this.#nextCompare(ctx)
    const [a, b] = await Promise.all([resolveEnd(this.runner, this.repo, this.#state!, target), resolveEnd(this.runner, this.repo, this.#state!, source)])
    return forecastMerge(this.runner, this.repo, a, b, signal)
  }

  planStash(ctx: Context): StashPlan {
    const state = this.#seen(ctx)
    const blocked = blockedReason(state)
    if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
    return planStash(state)
  }

  /** Comprueba que HEAD, rama e índice siguen siendo los de `ctx`. */
  async verifyIndex(ctx: Context): Promise<RepoState> {
    const seen = this.#seen(ctx)
    const reading = await this.#take()
    const now = reading.state
    if (now.headKey !== seen.headKey || now.indexKey !== seen.indexKey) {
      this.#publish(reading)
      throw new AppError('STALE_STATE', 'Los cambios preparados son otros. Revísalos y repite la acción.')
    }
    return now
  }

  // ── Escrituras ───────────────────────────────────────────────────────────

  #mutate<T>(ctx: Context, guards: Guards, task: (state: RepoState) => Promise<T>): Promise<T> {
    const seen = this.#seen(ctx)
    return this.mutex.run(this.repo.commonDir, async () => {
      this.#assertOpen()
      await guards.first?.()
      const reading = await this.#take()
      const fresh = reading.state
      const sameKeys = (guards.keys ?? []).every((k) => sameEntry(seen, fresh, k))
      if (
        fresh.headKey !== seen.headKey || (guards.index && fresh.indexKey !== seen.indexKey) ||
        (guards.status && fresh.statusKey !== seen.statusKey) || !sameKeys
      ) {
        this.#publish(reading)
        throw new AppError('STALE_STATE', 'El repositorio ha cambiado desde que lo estabas viendo. No se ha hecho nada; revisa el estado y repite.')
      }
      const blocked = guards.resolving ? null : blockedReason(fresh)
      if (blocked) throw new AppError(fresh.operation ? 'OPERATION_IN_PROGRESS' : 'CONFLICTS', blocked)
      if (fresh.head.kind === 'detached' && !guards.detached && !guards.resolving)
        throw new AppError('OPERATION_IN_PROGRESS', 'HEAD está separado de cualquier rama. Crea una rama aquí antes de escribir.')
      let done = false
      let result: T | undefined
      try {
        result = await task(fresh)
        done = true
        return result
      } finally {
        // Se relee siempre, también tras un fallo: Git es la única autoridad sobre lo que ha pasado.
        const reread = await this.#read().then(() => true, () => false)
        if (!reread && !this.#closed) {
          this.#unread()
          // eslint-disable-next-line no-unsafe-finally
          if (done && guards.reread) throw new AppError('RESULT_UNKNOWN', 'Git ha terminado, pero Trama no ha podido releer el repositorio y no sabe cómo ha quedado. Actualiza y compruébalo antes de repetir.')
        }
      }
    })
  }

  /** Lo que se ve puede ser anterior a la última escritura. Se avisa y el sondeo lo sigue intentando. */
  #unread(): void {
    if (this.#lost) return
    this.#lost = true
    this.events.lost(this.id, new AppError('ACCESS_LOST', 'No se ha podido releer el repositorio después de escribir. Lo que ves puede ser anterior: actualiza antes de seguir.'))
  }

  /** Los identificadores tienen que existir en la vista desde la que se pide la acción. */
  #keysOf(ctx: Context, fileIds: string[]): string[] {
    const seen = this.#seen(ctx)
    return [...new Set(fileIds)].map((id) => {
      const key = this.#keys.get(id)
      if (key === undefined || !seen.entries.has(key)) throw new AppError('STALE_STATE', 'La selección ya no existe. Revisa la lista.')
      return key
    })
  }

  /**
   * Todo cambio del índice pasa por aquí. Se trabaja sobre un borrador y solo se instala si, con el bloqueo
   * de Git en la mano, el índice real sigue siendo el que se leyó. Si otro cliente escribe entre medias, su
   * versión se queda: se vuelve a comparar con lo que veía el usuario y, si difiere, no se hace nada.
   */
  async #indexChange(
    ctx: Context, keys: string[], label: (n: number) => string,
    task: (draft: IndexDraft, state: RepoState, entries: StatusEntry[]) => Promise<void>, guard?: (state: RepoState) => void, extra: Guards = {}, own?: Buffer[]
  ): Promise<IndexChange> {
    for (let attempt = 0; ; attempt++) {
      let draft: IndexDraft | undefined
      try {
        let base: Awaited<ReturnType<typeof readBase>>
        let count = 0
        let prior: IndexEntry[] = []
        let priorKey = ''
        let replaced: string[] = []
        let undoable = true
        // La fotografía va antes que la lectura del estado: así el bloqueo cubre todo lo que se decide después.
        const first = async (): Promise<void> => { base = await readBase(this.repo) }
        await this.#mutate(ctx, { index: true, keys, first, reread: true, ...extra }, async (state) => {
          guard?.(state)
          draft = await IndexDraft.open(this.runner, this.repo, base)
          const selected = this.#entries(state, keys)
          count = selected.length
          priorKey = state.indexKey
          // Tampoco las tres versiones de un conflicto. Una marca intent-to-add no se puede reconstruir con update-index: sin deshacer fiable, no se ofrece.
          undoable = !selected.some((e) => (e.x === '.' && e.y === 'A') || e.type === 'unmerged')
          const paths = own ?? touchedPaths(selected)
          prior = await draft.entries(paths)
          replaced = selected.filter((e) => e.type === 'untracked' && state.entries.get(twinKey(entryKey(e)))?.x === 'D').map((e) => e.path)
          await task(draft, state, selected)
          // Git acaba de leer el disco. Si un editor guardó justo antes, no es lo que el usuario había revisado.
          const pending = selected.filter((e) => e.y !== '.')
          const now = await fingerprintAll(this.repo.root, pending)
          if (pending.some((e) => now.get(entryKey(e)) !== state.fingerprints.get(entryKey(e))))
            throw new AppError('STALE_STATE', 'Un archivo ha cambiado en el disco mientras se preparaba. No se ha hecho nada; revísalo y repite.')
          const strays = await draft.strays(paths)
          if (strays.length > 0)
            throw new AppError('UNSUPPORTED_FILE', `Git también cambiaría ${strays.length === 1 ? strays[0]! : `${strays.length} archivos`} en el índice, y no lo has elegido. No se ha hecho nada: elígelo todo junto.`, { detail: strays.slice(0, 200).join('\n') })
          await draft.install()
        })
        const review = await draft!.drifted()
        const gone = [...(await stagedDeletions(this.runner, this.repo, review).catch(() => []))]
        const after = this.#state!
        // El deshacer anterior solo sirve sobre el índice que dejó. Este lo sustituye aunque no haya cambiado nada.
        this.#undo = null
        if (review.length > 0 || !undoable || prior.length === 0 || after.indexKey === priorKey) return { count, undo: null, replaced, review, ...(gone.length > 0 ? { gone } : {}) }
        this.#undo = { id: randomUUID(), headKey: after.headKey, afterKey: after.indexKey, entries: prior }
        return { count, undo: { id: this.#undo.id, label: label(count) }, replaced, review }
      } catch (error) {
        if (!(error instanceof IndexMoved)) throw error
        if (attempt >= 3) throw new AppError('INDEX_LOCKED', 'Otro programa está cambiando el índice sin parar. No se ha escrito nada; espera a que termine y repite.')
      } finally {
        await (draft as IndexDraft | undefined)?.dispose()
      }
    }
  }

  stage(ctx: Context, fileIds: string[], confirmed: boolean): Promise<IndexChange> {
    return this.#indexChange(ctx, this.#keysOf(ctx, fileIds), (n) => (n === 1 ? 'Archivo preparado' : `${n} archivos preparados`),
      (draft, state, entries) => stage(this.runner, this.repo, state, draft, entries, confirmed))
  }

  unstage(ctx: Context, fileIds: string[], confirmed: boolean): Promise<IndexChange> {
    return this.#indexChange(ctx, this.#keysOf(ctx, fileIds), (n) => (n === 1 ? 'Archivo retirado del índice' : `${n} archivos retirados del índice`),
      (draft, state, entries) => unstage(this.runner, this.repo, state, draft, entries, confirmed))
  }

  /** `lines`: dentro de cada bloque, solo esas líneas. Sin él, los bloques enteros. */
  hunks(ctx: Context, patchId: string, selected: number[], side: 'index' | 'worktree', lines?: LinePick[]): Promise<IndexChange> {
    const record = this.#patches.get(patchId)
    if (!record || record.side !== side) throw new AppError('STALE_STATE', 'Esa diferencia ya no está vigente. Revísala y repite.')
    const verb = side === 'worktree' ? 'preparado' : 'retirado del índice'
    const count = lines?.reduce((n, l) => n + l.lines.length, 0) ?? 0
    const plural = verb.replace(/^(\w+)/, '$1s')
    const label = lines ? (count === 1 ? `Línea ${verb.replace(/^(\w+)o/, '$1a')}` : `${count} líneas ${plural.replace(/^(\w+)os/, '$1as')}`) : selected.length === 1 ? `Bloque ${verb}` : `${selected.length} bloques ${plural}`
    const direction = side === 'worktree' ? 'forward' : 'reverse'
    return this.#indexChange(ctx, [record.entry], () => label, async (draft, state, entries) => {
      const id = this.#idFor(record.entry)
      const row = toSnapshot(this.repo, this.id, 0, state, (k) => this.#idFor(k), null).files.find((f) => f.id === id)
      const entry = entries[0]
      if (!row || !entry || (side === 'index' ? row.indexKey : row.worktreeKey) !== record.key)
        throw new AppError('STALE_STATE', 'El archivo ha cambiado desde que se calculó esa diferencia. Revísala y repite.')
      await applySelectedHunks(this.runner, this.repo, draft, entry, narrow(record.file, lines, direction), [...new Set(selected)], direction)
    })
  }

  // ── Stash por partes ─────────────────────────────────────────────────────

  async saveStashFiles(ctx: Context, fileIds: string[], scope: StashScope, title: string): Promise<{ oid: string }> {
    const keys = this.#keysOf(ctx, fileIds)
    const oid = await this.#mutate(ctx, { index: true, keys, reread: true, detached: true }, (state) => saveStashFiles(this.runner, this.repo, state, this.#entries(state, keys), scope, title))
    this.#undo = null
    return { oid }
  }
  /** Bloques o líneas de la diferencia entre el índice y el disco que se está viendo. */
  async saveStashHunks(ctx: Context, patchId: string, selected: number[], lines: LinePick[] | null, title: string): Promise<{ oid: string }> {
    const record = this.#patches.get(patchId)
    if (!record || record.side !== 'worktree') throw new AppError('STALE_STATE', 'Esa diferencia ya no está vigente. Revísala y repite.')
    const oid = await this.#mutate(ctx, { index: true, keys: [record.entry], reread: true, detached: true }, (state) => {
      const [entry] = this.#entries(state, [record.entry])
      const file = record.file
      return saveStashHunks(this.runner, this.repo, state, entry!, file, narrow(file, lines ?? undefined, 'forward'), [...new Set(selected)], narrow(file, lines ?? undefined, 'reverse'), title)
    })
    this.#undo = null
    return { oid }
  }
  viewStash(ctx: Context, oid: string, use: StashUse | null): Promise<StashView> {
    return this.#review(ctx, 'stash', (state, id) => viewStash(this.runner, this.repo, state, oid, use, id, this.#nextPlan()))
  }
  async applyStashFiles(planId: string, paths: string[]): Promise<{ count: number }> {
    const record = this.#reviewed<StashRecord>('stash', planId)
    return this.#exclusive(() => applyStashFiles(this.runner, this.repo, record, paths))
  }
  async branchStash(ctx: Context, oid: string, name: string): Promise<{ name: string }> {
    await this.#mutate(ctx, { status: true, detached: true, reread: true }, (state) => branchStash(this.runner, this.repo, state, oid, name))
    return { name }
  }
  dropStash(ctx: Context, oid: string): Promise<{ pointId: string }> {
    return this.#mutate(ctx, { detached: true, reread: true }, (state) => dropStash(this.runner, this.repo, this.journal, state, oid))
  }
  async restoreStash(ctx: Context, oid: string, title: string): Promise<null> {
    await this.#mutate(ctx, { detached: true }, (state) => restoreStash(this.runner, this.repo, state, oid, title))
    return null
  }
  #nextPlan(): AbortSignal {
    this.#planAbort?.abort()
    this.#planAbort = new AbortController()
    return this.#planAbort.signal
  }

  // ── Parches ──────────────────────────────────────────────────────────────

  exportCommits(ctx: Context, oids: string[]): Promise<Buffer> {
    this.#seen(ctx)
    return exportCommits(this.runner, this.repo, oids)
  }
  exportChanges(ctx: Context, fileIds: string[], scope: PatchScope): Promise<Buffer> {
    const keys = this.#keysOf(ctx, fileIds)
    return exportChanges(this.runner, this.repo, this.#entries(this.#seen(ctx), keys), scope)
  }
  planPatch(ctx: Context, data: Buffer, file: string): Promise<PatchPlan> {
    return this.#review(ctx, 'patch', (state, id) => planPatch(this.runner, this.repo, state, data, file, id, this.#nextPlan()))
  }
  readPatchDiff(ctx: Context, planId: string, path: string): Promise<DiffDoc> {
    this.#seen(ctx)
    const review = this.#reviews.get('patch')
    if (review?.planId !== planId) throw new AppError('STALE_STATE', 'La revisión ha caducado. Abre el parche otra vez.')
    return patchDiff(this.runner, this.repo, this.#state!, review.record as PatchRecord, path, this.#nextDiff())
  }
  async confirmPatch(planId: string): Promise<{ count: number }> {
    const record = this.#reviewed<PatchRecord>('patch', planId)
    return this.#exclusive(() => runPatch(this.runner, this.repo, record))
  }

  // ── Llevar commits ───────────────────────────────────────────────────────

  planCopy(ctx: Context, oids: string[], target: CopyTarget, move: boolean): Promise<CopyPlan> {
    return this.#review(ctx, 'copy', (state, id) => planCopy(this.runner, this.repo, state, oids, target, move, [...this.#doubtful.values()], id, this.#nextPlan()))
  }
  readCopyDiff(ctx: Context, path: string): Promise<DiffDoc> {
    this.#seen(ctx)
    const review = this.#reviews.get('copy')
    if (!review) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez.')
    return copyDiff(this.runner, this.repo, review.record as CopyRecord, path, this.#nextDiff())
  }
  async confirmCopy(planId: string, note: boolean): Promise<CopyOutcome> {
    const record = this.#reviewed<CopyRecord>('copy', planId)
    try {
      const outcome = await this.#exclusive(() => runCopy(this.runner, this.repo, this.journal, record, note))
      this.#undo = null
      return outcome
    } catch (error) {
      if (error instanceof AppError && (error.code === 'INVALID_REF_NAME' || error.code === 'REF_EXISTS')) this.#reviews.set('copy', { planId, createdAt: record.createdAt, record })
      throw error
    }
  }

  /** Devuelve al índice la versión anterior de las rutas tocadas. Nunca escribe en el disco de trabajo. */
  async undoIndex(ctx: Context, undoId: string): Promise<{ review: string[] }> {
    const expired = (): AppError => new AppError('UNDO_EXPIRED', 'Ya no se puede deshacer: ha habido cambios posteriores.')
    const undo = this.#undo
    if (!undo || undo.id !== undoId) throw expired()
    this.#undo = null
    const { review } = await this.#indexChange(ctx, [], () => '', (draft) => writeIndexEntries(this.runner, this.repo, draft, undo.entries), (state) => {
      if (state.indexKey !== undo.afterKey || state.headKey !== undo.headKey) throw expired()
    }, {}, undo.entries.map((e) => e.pathBytes))
    this.#undo = null
    return { review }
  }

  async commit(ctx: Context, message: string): Promise<CommitOutcome> {
    return this.#confirm(ctx, { index: true }, (state, draft) => commit(this.runner, this.repo, state, draft, message))
  }
  /** Igual que un cambio del índice: la fotografía va antes que el estado, y Git trabaja sobre su copia. */
  async #confirm(ctx: Context, guards: Guards, task: (state: RepoState, draft: IndexDraft) => Promise<CommitOutcome>): Promise<CommitOutcome> {
    let base: Awaited<ReturnType<typeof readBase>>
    let draft: IndexDraft | undefined
    try {
      const outcome = await this.#mutate(ctx, { ...guards, first: async () => { base = await readBase(this.repo) } }, async (state) => {
        draft = await IndexDraft.open(this.runner, this.repo, base)
        return task(state, draft)
      })
      this.#undo = null
      return outcome
    } finally {
      await draft?.dispose()
    }
  }

  // ── Corregir y recuperar ─────────────────────────────────────────────────

  /** Revisión para corregir el último commit. Solo lee. */
  async planAmend(ctx: Context): Promise<AmendPlan> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    this.#amend = await planAmend(this.runner, this.repo, reading.state, [...this.#doubtful.values()], randomUUID())
    return this.#amend.plan
  }
  #amendOf(planId: string): AmendRecord {
    const record = this.#amend
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez antes de corregir el commit.')
    return record
  }
  readAmendDiff(ctx: Context, planId: string, content: AmendContent, path: string): Promise<DiffDoc> {
    this.#seen(ctx)
    return amendDiff(this.runner, this.repo, this.#amendOf(planId), content, path, this.#nextDiff())
  }
  async confirmAmend(planId: string, content: AmendContent, message: string): Promise<AmendOutcome> {
    const record = this.#amendOf(planId)
    // Un mensaje vacío se arregla escribiendo: no gasta la revisión.
    if (message.trim() === '') throw new AppError('EMPTY_MESSAGE', 'Escribe un asunto antes de corregir el commit.')
    this.#amend = null
    const outcome = await this.#exclusive(() => runAmend(this.runner, this.repo, this.journal, { ...record, doubtful: [...this.#doubtful.values()] }, content, message, () => readState(this.runner, this.repo)))
    this.#undo = null
    return outcome
  }

  /** Revisión para deshacer el último commit. Solo lee. */
  async planUncommit(ctx: Context): Promise<UncommitPlan> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    this.#uncommit = await planUncommit(this.runner, this.repo, reading.state, [...this.#doubtful.values()], randomUUID())
    return this.#uncommit.plan
  }
  async confirmUncommit(planId: string, keep: UncommitKeep): Promise<UncommitOutcome> {
    const record = this.#uncommit
    this.#uncommit = null
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez antes de deshacer el commit.')
    const run = (): Promise<UncommitOutcome> => runUncommit(this.runner, this.repo, this.journal, { ...record, doubtful: [...this.#doubtful.values()] }, keep, () => readState(this.runner, this.repo))
    const outcome = await this.#exclusive(run).catch((error: unknown) => { throw error instanceof IndexMoved ? new AppError('STALE_STATE', 'Otro programa ha cambiado lo preparado a la vez. No se ha deshecho nada; revísalo y repite.') : error })
    this.#undo = null
    return outcome
  }

  /** Los hechos de un tramo de historia o de unos días, para contarlos. Solo lee. */
  digest(ctx: Context, query: DigestQuery): Promise<Digest> {
    this.#seen(ctx)
    return readDigest(this.runner, this.repo, this.#state!, query)
  }
  /** Qué cambios parecen ir juntos. Solo lee. */
  groups(ctx: Context, from: string, language: AiLanguage): Promise<ChangeGroup[]> {
    this.#seen(ctx)
    return readGroups(this.runner, this.repo, this.#state!, from, language)
  }
  /** Lo hecho en este clon y cómo volver atrás. Solo lee. */
  operations(ctx: Context): Promise<OperationsPage> {
    this.#seen(ctx)
    return readOperations(this.runner, this.repo, this.#state!, this.journal)
  }
  recoveryPoints(ctx: Context): Promise<RecoveryPoint[]> {
    this.#seen(ctx)
    return listPoints(this.runner, this.repo, this.journal, this.#state!.broken)
  }
  /** Quita puntos que se han elegido y confirmado. Nunca se quita ninguno solo. */
  forgetRecovery(ctx: Context, points: { id: string; oid: string }[]): Promise<{ count: number }> {
    this.#seen(ctx)
    return this.#exclusive(async () => ({ count: await forgetPoints(this.runner, this.repo, this.journal, points) }))
  }

  // ── Conflictos ───────────────────────────────────────────────────────────

  #conflicted(state: RepoState, key: string): StatusEntry {
    const entry = state.entries.get(key)
    if (entry?.type !== 'unmerged') throw new AppError('STALE_STATE', 'Ese archivo ya no está en conflicto.')
    return entry
  }
  async readConflict(ctx: Context, fileId: string): Promise<ConflictDoc> {
    this.#seen(ctx)
    const key = this.#keys.get(fileId)
    if (key === undefined) throw new AppError('STALE_STATE', 'La selección ya no existe. Revisa la lista.')
    return readConflict(this.runner, this.repo, this.#state!, this.#conflicted(this.#state!, key))
  }
  /** Solo escribe el archivo en el disco. El índice sigue en conflicto hasta que se marque aparte. */
  async saveConflict(ctx: Context, fileId: string, key: string, decisions: (string[] | null)[]): Promise<null> {
    const [entry] = this.#keysOf(ctx, [fileId])
    await this.#mutate(ctx, { resolving: true }, (state) => saveConflict(this.runner, this.repo, state, this.#conflicted(state, entry!), key, decisions))
    return null
  }
  async resolveConflict(ctx: Context, fileId: string, key: string): Promise<{ review: string[] }> {
    const [entry] = this.#keysOf(ctx, [fileId])
    const { review } = await this.#indexChange(ctx, [entry!], () => '', (draft, state) => resolveConflict(this.runner, this.repo, state, draft, this.#conflicted(state, entry!), key), undefined, { resolving: true })
    return { review }
  }
  pendingInfo(ctx: Context): Promise<PendingInfo> {
    this.#seen(ctx)
    return readPending(this.runner, this.repo, this.#state!)
  }
  /** Crea el commit de la fusión o de la reversión con lo ya resuelto. Nunca ocurre solo al resolver el último archivo. */
  async finishPending(ctx: Context, message: string): Promise<CommitOutcome> {
    return this.#confirm(ctx, { index: true, resolving: true }, async (state, draft) => {
      const info = await readPending(this.runner, this.repo, state)
      if (info.remaining > 0) throw new AppError('CONFLICTS', `Quedan ${info.remaining === 1 ? 'un archivo' : `${info.remaining} archivos`} por resolver.`)
      if (state.head.kind !== 'branch') throw new AppError('OPERATION_IN_PROGRESS', 'HEAD está separado de cualquier rama. Termínalo con Git.')
      const unchanged = async (): Promise<boolean> => (await readPending(this.runner, this.repo, state)).heads.join() === info.heads.join()
      // Al revertir, el commit que se deshace no es padre del nuevo.
      return commit(this.runner, this.repo, state, draft, message, { pending: { kind: info.kind, heads: info.kind === 'merge' ? info.heads : [], unchanged } })
    })
  }

  // ── Archivos sueltos ─────────────────────────────────────────────────────

  /** `ctx` es la vista que se enseñó al pedir confirmación: si el archivo, su índice o su ruta son otros, no se toca. */
  discard(ctx: Context, fileIds: string[], copy = true): Promise<FileOutcome> {
    const keys = this.#keysOf(ctx, fileIds)
    return this.#mutate(ctx, { keys, reread: true }, async (state) => {
      let point: RecoveryEntry | null = null
      try {
        const out = await discardChanges(this.runner, this.repo, state, this.#entries(state, keys), copy ? async (ready) => { point = await saveDiscarded(this.runner, this.repo, this.journal, state, ready) } : undefined)
        return { ...out, ...(point ? { pointId: (point as RecoveryEntry).id } : {}) }
      } catch (error) {
        // Un editor ha guardado justo ahora y no se ha tocado nada: la copia sobra. Con la duda, se queda.
        if (point && error instanceof AppError && error.code === 'STALE_STATE') await dropUnused(this.runner, this.repo, this.journal, point).catch(() => undefined)
        throw error
      }
    })
  }
  trash(ctx: Context, fileIds: string[], move: (path: string) => Promise<void>): Promise<FileOutcome> {
    const keys = this.#keysOf(ctx, fileIds)
    return this.#mutate(ctx, { keys, reread: true }, (state) => trashFiles(this.runner, this.repo, state, this.#entries(state, keys), move))
  }
  async planIgnore(ctx: Context, fileIds: string[], request: IgnoreRequest): Promise<IgnorePlan> {
    const keys = this.#keysOf(ctx, fileIds)
    this.#ignore = await planIgnore(this.runner, this.repo, this.#state!, this.#entries(this.#state!, keys), request, randomUUID())
    return this.#ignore.plan
  }
  confirmIgnore(planId: string): Promise<IgnoreOutcome> {
    const record = this.#ignore
    this.#ignore = null
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mira la regla otra vez.')
    return this.#exclusive(() => runIgnore(this.runner, this.repo, record))
  }
  /** Ruta completa de una fila que se está viendo. La interfaz nombra la fila, nunca la ruta. */
  pathOf(ctx: Context, fileId: string): string {
    const [key] = this.#keysOf(ctx, [fileId])
    return join(this.repo.root, this.#seen(ctx).entries.get(key!)!.path)
  }

  // ── Fusionar ─────────────────────────────────────────────────────────────

  /** Revisión de una fusión. Solo lee: ni cambia de rama ni reserva nada. */
  async planMerge(ctx: Context, target: string, source: string): Promise<MergePlan> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    this.#planAbort?.abort()
    this.#planAbort = new AbortController()
    const record = await planMerge(this.runner, this.repo, reading.state, target, source, randomUUID(), this.#planAbort.signal)
    this.#merge = record
    return record.plan
  }
  confirmMerge(planId: string, message: string | null): Promise<MergeOutcome> {
    const record = this.#merge
    this.#merge = null
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez antes de fusionar.')
    return this.#exclusive(() => runMerge(this.runner, this.repo, record, message))
  }
  /** Revisión para revertir un commit. En uno de fusión, `mainline` dice qué padre se conserva. */
  async planRevert(ctx: Context, oid: string, mainline: number | null): Promise<RevertPlan> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    this.#planAbort?.abort()
    this.#planAbort = new AbortController()
    this.#revert = await planRevert(this.runner, this.repo, reading.state, oid, mainline, randomUUID(), this.#planAbort.signal)
    return this.#revert.plan
  }
  #revertOf(planId: string): RevertRecord {
    const record = this.#revert
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez antes de revertir.')
    return record
  }
  /** Con el árbol sucio no se puede confirmar, pero sí mirar qué cambiaría. */
  readRevertDiff(ctx: Context, oid: string, path: string): Promise<DiffDoc> {
    this.#seen(ctx)
    if (this.#revert?.plan.commit.oid !== oid) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez.')
    return revertDiff(this.runner, this.repo, this.#revert, path, this.#nextDiff())
  }
  confirmRevert(planId: string, message: string): Promise<RevertOutcome> {
    const record = this.#revertOf(planId)
    if (message.trim() === '') throw new AppError('EMPTY_MESSAGE', 'Escribe el mensaje del commit.')
    this.#revert = null
    return this.#exclusive(() => runRevert(this.runner, this.repo, record, message))
  }
  async planAbort(ctx: Context): Promise<AbortPlan> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    this.#abort = await planAbort(this.runner, this.repo, reading.state, randomUUID())
    return this.#abort.plan
  }
  confirmAbort(planId: string): Promise<AbortOutcome> {
    const record = this.#abort
    this.#abort = null
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez antes de abortar.')
    return this.#exclusive(() => runAbort(this.runner, this.repo, record))
  }

  // ── Revisiones ───────────────────────────────────────────────────────────

  /** Relee el repositorio, prepara la revisión con `make` y la guarda hasta que se confirme o se pida otra. */
  async #review<R extends { plan: { planId: string | null }; createdAt: number }>(ctx: Context, what: string, make: (state: RepoState, planId: string) => R | Promise<R>): Promise<R['plan']> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    const record = await make(reading.state, randomUUID())
    this.#reviews.set(what, { planId: record.plan.planId, createdAt: record.createdAt, record })
    return record.plan
  }
  #reviewed<R>(what: string, planId: string): R {
    const review = this.#reviews.get(what)
    this.#reviews.delete(what)
    if (!review || review.planId !== planId || Date.now() - review.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez antes de seguir.')
    return review.record as R
  }
  readonly #now = (): Promise<RepoState> => readState(this.runner, this.repo)

  // ── Seguimiento y nombres ────────────────────────────────────────────────

  planTracking(ctx: Context, ref: string, next: string | null): Promise<TrackingPlan> {
    return this.#review(ctx, 'tracking', (state, id) => planTracking(this.runner, this.repo, state, ref, next, id))
  }
  async confirmTracking(planId: string): Promise<TrackingOutcome> {
    const record = this.#reviewed<TrackingRecord>('tracking', planId)
    return this.#exclusive(() => runTracking(this.runner, this.repo, record, this.#now))
  }
  planRename(ctx: Context, ref: string): Promise<RenamePlan> {
    return this.#review(ctx, 'rename', (state, id) => planRename(state, ref, id))
  }
  /** Un nombre que no vale se corrige escribiendo: no gasta la revisión. */
  async confirmRename(planId: string, name: string, detach: boolean): Promise<RenameOutcome> {
    const record = this.#reviewed<RenameRecord>('rename', planId)
    try {
      return await this.#exclusive(() => runRename(this.runner, this.repo, record, name, detach, this.#now))
    } catch (error) {
      if (error instanceof AppError && (error.code === 'INVALID_REF_NAME' || error.code === 'REF_EXISTS')) this.#reviews.set('rename', { planId, createdAt: record.createdAt, record })
      throw error
    }
  }

  // ── Tags ─────────────────────────────────────────────────────────────────

  createTag(ctx: Context, name: string, oid: string, message: string | null): Promise<TagOutcome> {
    return this.#mutate(ctx, { detached: true, reread: true }, (state) => createTag(this.runner, this.repo, state, name, oid, message))
  }
  readTag(ctx: Context, name: string): Promise<TagDetails> {
    this.#seen(ctx)
    return readTag(this.runner, this.repo, name)
  }
  remoteTags(ctx: Context, remote: string, options: TransportOptions): Promise<RemoteTag[]> {
    this.#seen(ctx)
    return readRemoteTags(this.runner, this.repo, this.policy, remote, options)
  }
  planTag(ctx: Context, action: TagAction, name: string, remote: string | null, options: TransportOptions): Promise<TagPlan> {
    return this.#review(ctx, 'tag', (_state, id) => planTag(this.runner, this.repo, this.policy, action, name, remote, id, options)) as Promise<TagPlan>
  }
  async confirmTag(planId: string, options: TransportOptions): Promise<TagOutcome> {
    const record = this.#reviewed<TagRecord>('tag', planId)
    return this.#exclusive(() => runTag(this.runner, this.repo, this.policy, this.journal, record, options))
  }
  restoreTag(ctx: Context, name: string, oid: string): Promise<TagOutcome> {
    return this.#mutate(ctx, { detached: true }, (state) => restoreTag(this.runner, this.repo, state, name, oid))
  }

  // ── Series a medias ──────────────────────────────────────────────────────

  sequenceInfo(ctx: Context): Promise<SequenceInfo> {
    this.#seen(ctx)
    return readSequence(this.runner, this.repo, this.#state!)
  }
  /** Lo que se confirma es lo preparado que se está viendo. */
  async continueSequence(ctx: Context): Promise<SequenceOutcome> {
    const outcome = await this.#mutate(ctx, { index: true, status: true, resolving: true, reread: true }, (state) => continueSequence(this.runner, this.repo, state))
    this.#undo = null
    return outcome
  }
  planSequence(ctx: Context, action: 'skip' | 'abort'): Promise<SequencePlan> {
    return this.#review(ctx, 'sequence', (state, id) => planSequence(this.runner, this.repo, state, action, id))
  }
  async confirmSequence(planId: string): Promise<SequenceOutcome> {
    const record = this.#reviewed<SequenceRecord>('sequence', planId)
    const outcome = await this.#exclusive(() => runSequence(this.runner, this.repo, this.journal, record))
    this.#undo = null
    return outcome
  }

  // ── Diagnóstico ──────────────────────────────────────────────────────────

  async health(ctx: Context): Promise<HealthReport> {
    this.#seen(ctx)
    const busy = this.mutex.busy(this.repo.commonDir)
    return readHealth(this.runner, this.repo, await readState(this.runner, this.repo), busy)
  }
  lockPath(ctx: Context, path: string): Promise<string> {
    this.#seen(ctx)
    return lockPath(this.runner, this.repo, path)
  }
  async checkConnection(ctx: Context, remote: string, what: 'read' | 'write', options: TransportOptions): Promise<ConnectionCheck> {
    this.#seen(ctx)
    const state = this.#state!
    const config = await inspectRemote(this.runner, this.repo, this.policy, remote)
    return checkConnection(this.runner, this.repo, state, config, what, transportRequest({}), options)
  }
  checkIntegrity(ctx: Context, options: TransportOptions): Promise<Integrity> {
    this.#seen(ctx)
    this.#healthAbort?.abort()
    this.#healthAbort = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, this.#healthAbort.signal]) : this.#healthAbort.signal
    return checkIntegrity(this.runner, this.repo, this.#state!, signal, options.onProgress ?? (() => undefined))
  }
  moves(ctx: Context, ref: string): Promise<MovesPage> {
    this.#seen(ctx)
    return readMoves(this.runner, this.repo, this.#state!, ref)
  }

  /** Para lo que se confirma con un plan propio, que ya sabe contra qué compararse. Relee siempre al acabar. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.mutex.run(this.repo.commonDir, async () => {
      this.#assertOpen()
      this.#assertSamePlace()
      try {
        return await task()
      } finally {
        const reread = await this.#read().then(() => true, () => false)
        if (!reread && !this.#closed) this.#unread()
      }
    })
  }

  async createBranch(ctx: Context, name: string, start: string | null, switchTo: boolean): Promise<{ name: string }> {
    await this.#mutate(ctx, { detached: true, ...(switchTo ? { status: true } : {}) }, (state) => createBranch(this.runner, this.repo, state, name, start, switchTo))
    return { name }
  }

  /** Qué ramas locales están ya enteras en otra. Solo lee. */
  async planClean(ctx: Context, reference: string | null): Promise<CleanPlan> {
    this.#seen(ctx)
    const reading = await this.#take()
    this.#publish(reading)
    this.#clean = await planClean(this.runner, this.repo, reading.state, reference, randomUUID())
    return this.#clean.plan
  }
  confirmClean(planId: string, refs: string[]): Promise<CleanOutcome> {
    const record = this.#clean
    this.#clean = null
    if (record?.plan.planId !== planId || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mira la lista otra vez.')
    return this.#exclusive(() => runClean(this.runner, this.repo, this.journal, record, refs, () => readState(this.runner, this.repo)))
  }

  async switchBranch(ctx: Context, ref: string): Promise<{ name: string }> {
    const target = this.#seen(ctx).branches.find((b) => b.ref === ref)?.oid
    const name = await this.#mutate(ctx, { status: true, detached: true }, (state) => {
      if (state.branches.find((b) => b.ref === ref)?.oid !== target) throw new AppError('STALE_STATE', 'La rama ha cambiado. Revisa la lista y repite.')
      return switchBranch(this.runner, this.repo, state, ref)
    })
    return { name }
  }

  async saveStash(ctx: Context, title: string): Promise<{ oid: string }> {
    return { oid: await this.#mutate(ctx, { status: true }, (state) => saveStash(this.runner, this.repo, state, title)) }
  }

  async applyStash(ctx: Context, oid: string): Promise<null> {
    await this.#mutate(ctx, { status: true }, (state) => applyStash(this.runner, this.repo, state, oid))
    return null
  }

  async fetch(ctx: Context, remote: string, options: TransportOptions): Promise<FetchOutcome> {
    this.#seen(ctx)
    return this.mutex.run(this.repo.commonDir, async () => {
      this.#assertOpen()
      const before = await readState(this.runner, this.repo)
      try {
        await fetchRemote(this.runner, this.repo, this.policy, remote, options)
        this.#lastFetch = Date.now()
      } finally {
        await this.#read().catch(() => undefined)
      }
      return countUpdated(before, this.#state!, remote)
    })
  }

  pullFF(ctx: Context, options: TransportOptions): Promise<PullOutcome> {
    return this.#mutate(ctx, { status: true }, async (state) => {
      const outcome = await pullFF(this.runner, this.repo, this.policy, state, options)
      this.#lastFetch = Date.now()
      return outcome
    })
  }

  async planPush(ctx: Context, remote: string | null, target: PushTarget | null = null): Promise<PushPlan> {
    const seen = this.#seen(ctx)
    const reading = await this.#take()
    const state = reading.state
    if (!target && state.headKey !== seen.headKey) {
      this.#publish(reading)
      throw new AppError('STALE_STATE', 'La rama ha cambiado. Revisa el estado y repite.')
    }
    const blocked = blockedReason(state)
    if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
    const record = await planPush(this.runner, this.repo, this.policy, state, remote, randomUUID(), target)
    this.#plans.clear()
    this.#plans.set(record.plan.planId, record)
    return record.plan
  }

  /** Cada confirmación vale para un envío: el plan se consume al empezar, también ante un doble clic. */
  confirmPush(planId: string, options: TransportOptions): Promise<PushOutcome> {
    const record = this.#plans.get(planId)
    this.#plans.delete(planId)
    if (!record && this.#sent.has(planId)) throw new AppError('STALE_STATE', 'Ese envío ya se ha lanzado. Trama no lo repite; revisa su resultado.')
    if (!record || Date.now() - record.createdAt > PLAN_TTL) throw new AppError('STALE_STATE', 'La confirmación ha caducado. Revisa el envío de nuevo.')
    return this.#exclusive(async () => {
      const state = await readState(this.runner, this.repo)
      const blocked = blockedReason(state)
      if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
      // Lo necesario para comprobar un resultado incierto se guarda aparte y no permite volver a enviar.
      return push(this.runner, this.repo, this.policy, state, record, options, () => {
        if (this.#sent.size >= 20) this.#sent.delete(this.#sent.keys().next().value!)
        this.#sent.set(planId, record)
      }).catch((error: unknown) => {
        if (error instanceof AppError && error.code === 'RESULT_UNKNOWN') this.#doubtful.set(planId, record.plan.oid)
        throw error
      })
    })
  }

  /** Tras un resultado incierto, pregunta al destino de escritura aprobado. Nunca repite el envío. */
  async verifyPush(planId: string, options: TransportOptions = {}): Promise<PushCheck> {
    this.#assertOpen()
    const record = this.#sent.get(planId)
    if (!record) throw new AppError('NOT_FOUND', 'Ese envío no llegó a lanzarse o ya no está pendiente de comprobar.')
    const check = await checkPush(this.runner, this.repo, this.policy, record, options)
    // Solo «no está allí» quita la duda. Si llegó, este clon no lo sabrá hasta el próximo fetch.
    if (check.published === false) this.#doubtful.delete(planId)
    return check
  }
}

/** Deja en cada bloque solo las líneas elegidas. */
function narrow(file: PatchFile, lines: LinePick[] | undefined, direction: 'forward' | 'reverse'): PatchFile {
  if (!lines) return file
  try {
    return selectLines(file, new Map(lines.map((l) => [l.hunk, new Set(l.lines)])), direction)
  } catch (error) {
    if (error instanceof NeedsNewline) throw new AppError('PATCH_REJECTED', 'La última línea no termina en salto y lo elegido va detrás. Elige también el cambio de esa línea: si no, habría que tocarla sin que lo hayas pedido.')
    throw error instanceof ParseError ? new AppError('BAD_REQUEST', 'Esas líneas no son cambios de ese bloque.', { cause: error }) : error
  }
}

function sameEntry(a: RepoState, b: RepoState, key: string): boolean {
  const x = a.entries.get(key)
  const y = b.entries.get(key)
  if (!x || !y) return false
  return (
    x.type === y.type && x.x === y.x && x.y === y.y && x.oidIndex === y.oidIndex && x.modeIndex === y.modeIndex && x.modeWorktree === y.modeWorktree &&
    x.origPath === y.origPath && a.fingerprints.get(key) === b.fingerprints.get(key)
  )
}
