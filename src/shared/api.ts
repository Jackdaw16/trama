import { z } from 'zod'
import type { Result } from './errors'
import type * as T from './types'

/**
 * Contrato IPC. Cada operación tiene método y esquema propios. No existe ningún canal que
 * acepte un ejecutable, un cwd, argumentos de Git ni una ruta arbitraria. Lo que actúa sobre un
 * repositorio lo nombra siempre: con varias pestañas, «el actual» no significa nada en el proceso principal.
 */
const id = z.string().min(1).max(200)
const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const ref = z.string().min(6).max(1024).regex(/^refs\//)
/** Extremo de una comparación: una ref completa o un OID completo. */
const end = z.union([oid, ref])
const context = z.strictObject({ repoId: id, generation: z.number().int().nonnegative() })
const fileIds = z.array(id).min(1).max(200_000)
const fileKey = z.strictObject({ fileId: id, side: z.enum(['index', 'worktree']) })
const language = z.enum(['es', 'en'])
const text = (max: number) => z.string().max(max)

const preferencesPatch = z.strictObject({
  theme: z.enum(['dark', 'light']).optional(),
  diffStyle: z.enum(['unified', 'split']).optional(),
  wrapLines: z.boolean().optional(),
  layout: z.strictObject({ sidebar: z.number().min(0).max(2000), details: z.number().min(0).max(2000) }).optional(),
  columns: z.strictObject({
    graph: z.number().min(20).max(600).nullable(), author: z.number().min(40).max(600), date: z.number().min(40).max(600), oid: z.number().min(40).max(600),
    hidden: z.array(z.enum(['author', 'date', 'oid'])).max(3)
  }).optional(),
  changes: z.strictObject({ share: z.number().min(0).max(1).nullable(), folded: z.enum(['index', 'worktree']).nullable() }).optional(),
  refsView: z.enum(['tree', 'list']).optional(),
  folds: z.strictObject({ path: text(4096), state: z.record(text(1100), z.boolean()).refine((r) => Object.keys(r).length <= 2000) }).optional()
})

const taskNumber = z.number().int().min(1).max(2_147_483_647)
/** Un origen se describe con nombres. El servidor lo pone el proceso principal. */
const taskSource = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('github'), repo: text(201), stableId: text(64).nullable() }),
  z.strictObject({
    provider: z.literal('azure'), org: text(100), project: text(100), stableId: text(64).nullable(), team: text(100).nullable(),
    areas: z.array(z.strictObject({ path: text(400), children: z.boolean() })).max(100), query: z.strictObject({ id: text(64), name: text(500) }).nullable()
  })
])

const linePicks = z.array(z.strictObject({ hunk: z.number().int().nonnegative(), lines: z.array(z.number().int().nonnegative()).min(1).max(20_000) })).min(1).max(5000)
const copyTarget = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('branch'), ref }), z.strictObject({ kind: z.literal('new'), name: text(250), start: end })])
/** Commits en el orden en que se usan. */
const oids = z.array(oid).min(1).max(500)
const path = z.string().min(1).max(32_768)
const day = z.string().regex(/^(?:\d{4}-\d{2}-\d{2})?$/)
const query = z.strictObject({ message: text(500), author: text(200), since: day, until: day, path: text(4096), content: text(1000), by: z.enum(['text', 'pattern']), exact: z.boolean(), from: end.nullable() })
const remoteName = text(200)
const url = text(4096)
const remoteAction = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('add'), name: remoteName, url }), z.strictObject({ do: z.literal('edit'), name: remoteName, url, pushUrl: url.nullable() }),
  z.strictObject({ do: z.literal('rename'), name: remoteName, to: remoteName }), z.strictObject({ do: z.literal('remove'), name: remoteName }), z.strictObject({ do: z.literal('prune'), name: remoteName })
])
const identityFields = { name: text(200), email: text(320), sign: z.boolean().nullable(), format: z.enum(['openpgp', 'ssh', 'x509']), key: text(1000).nullable() }
const worktreeStart = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('branch'), ref }), z.strictObject({ kind: z.literal('new'), name: text(250), start: end }), z.strictObject({ kind: z.literal('detached'), start: end })])
const hunkList = z.array(z.number().int().nonnegative()).max(100_000)
const rebaseSteps = z.array(z.strictObject({ oid, message: text(50_000).nullable(), absorb: z.array(oid).max(200), parts: z.array(z.strictObject({ message: text(50_000), files: z.array(z.strictObject({ path: z.string().min(1).max(32_768), hunks: hunkList.nullable() })).max(20_000) })).max(20) })).max(200)
const bisectTest = z.strictObject({ tool: z.enum(['maven', 'dotnet']), filter: text(500), folder: text(4096) })
const line = z.number().int().min(1).max(10_000_000)

export const requestSchemas = {
  bootstrap: z.tuple([]),
  setPreferences: z.tuple([preferencesPatch]),
  locateGit: z.tuple([]),
  copyText: z.tuple([text(200_000)]),
  operationLog: z.tuple([]),
  allowClose: z.tuple([]),

  chooseRepository: z.tuple([]),
  openRecent: z.tuple([id]),
  removeRecent: z.tuple([id]),
  confirmTrust: z.tuple([id]),
  activateRepository: z.tuple([id.nullable()]),
  closeRepository: z.tuple([id]),
  refresh: z.tuple([id]),
  chooseCloneParent: z.tuple([]),
  clone: z.tuple([z.strictObject({ url: text(2048), parentToken: id, folder: text(255), operationId: id })]),
  cancelOperation: z.tuple([id]),

  historyStart: z.tuple([context]),
  historyNext: z.tuple([id, id]),
  historyCancel: z.tuple([id, id]),
  inspectCommit: z.tuple([context, oid, z.number().int().min(0).max(1024)]),
  readCommitDiff: z.tuple([context, oid, z.number().int().min(0).max(1024), text(32_768)]),
  readDiff: z.tuple([context, fileKey]),

  compare: z.tuple([context, end, end]),
  compareFiles: z.tuple([context, oid, oid]),
  readCompareDiff: z.tuple([context, oid, oid, text(32_768)]),
  forecastMerge: z.tuple([context, end, end]),

  stage: z.tuple([context, fileIds, z.boolean()]),
  unstage: z.tuple([context, fileIds, z.boolean()]),
  stageHunks: z.tuple([context, id, z.array(z.number().int().nonnegative()).min(1).max(5000)]),
  unstageHunks: z.tuple([context, id, z.array(z.number().int().nonnegative()).min(1).max(5000)]),
  stageLines: z.tuple([context, id, linePicks]),
  unstageLines: z.tuple([context, id, linePicks]),
  undoIndex: z.tuple([context, id]),
  preflight: z.tuple([context]),
  commit: z.tuple([context, text(100_000)]),

  discardFiles: z.tuple([context, fileIds, z.boolean()]),
  trashFiles: z.tuple([context, fileIds]),
  planIgnore: z.tuple([context, fileIds, z.union([z.strictObject({ scope: z.enum(['file', 'folder', 'extension']) }), z.strictObject({ rules: text(20_000) })])]),
  confirmIgnore: z.tuple([id, id]),
  revealFile: z.tuple([context, id]),
  copyFilePath: z.tuple([context, id]),

  readConflict: z.tuple([context, id]),
  saveConflict: z.tuple([context, id, id, z.array(z.array(text(100_000)).max(50_000).nullable()).max(5000)]),
  resolveConflict: z.tuple([context, id, id]),
  pendingInfo: z.tuple([context]),
  finishPending: z.tuple([context, text(100_000)]),
  planMerge: z.tuple([context, ref, ref]),
  confirmMerge: z.tuple([id, id, text(20_000).nullable()]),
  planRevert: z.tuple([context, oid, z.number().int().min(1).max(1024).nullable()]),
  readRevertDiff: z.tuple([context, oid, text(32_768)]),
  confirmRevert: z.tuple([id, id, text(100_000)]),
  planAbort: z.tuple([context]),
  confirmAbort: z.tuple([id, id]),

  planAmend: z.tuple([context]),
  readAmendDiff: z.tuple([context, id, z.enum(['message', 'staged']), text(32_768)]),
  confirmAmend: z.tuple([id, id, z.enum(['message', 'staged']), text(100_000)]),
  planUncommit: z.tuple([context]),
  confirmUncommit: z.tuple([id, id, z.enum(['index', 'disk'])]),
  recoveryPoints: z.tuple([context]),
  operations: z.tuple([context]),
  forgetRecovery: z.tuple([context, z.array(z.strictObject({ id: text(80), oid })).min(1).max(500)]),

  createBranch: z.tuple([context, text(250), oid.nullable(), z.boolean()]),
  switchBranch: z.tuple([context, ref]),
  planClean: z.tuple([context, ref.nullable()]),
  confirmClean: z.tuple([id, id, z.array(ref).min(1).max(5000)]),
  planTracking: z.tuple([context, ref, ref.nullable()]),
  confirmTracking: z.tuple([id, id]),
  planRename: z.tuple([context, ref]),
  confirmRename: z.tuple([id, id, text(250), z.boolean()]),
  createTag: z.tuple([context, text(250), oid, text(100_000).nullable()]),
  readTag: z.tuple([context, text(1024)]),
  remoteTags: z.tuple([context, id, id]),
  planTag: z.tuple([context, z.enum(['publish', 'fetch', 'delete-local', 'delete-remote']), text(1024), id.nullable(), id]),
  confirmTag: z.tuple([id, id, id]),
  restoreTag: z.tuple([context, text(250), oid]),
  sequenceInfo: z.tuple([context]),
  continueSequence: z.tuple([context]),
  planSequence: z.tuple([context, z.enum(['skip', 'abort'])]),
  confirmSequence: z.tuple([id, id]),
  health: z.tuple([context]),
  revealLock: z.tuple([context, text(32_768)]),
  checkConnection: z.tuple([context, id, z.enum(['read', 'write']), id]),
  checkIntegrity: z.tuple([context, id]),
  moves: z.tuple([context, z.union([z.literal('HEAD'), ref])]),
  saveStash: z.tuple([context, text(200)]),
  applyStash: z.tuple([context, oid]),
  saveStashFiles: z.tuple([context, fileIds, z.enum(['all', 'disk']), text(200)]),
  saveStashHunks: z.tuple([context, id, z.array(z.number().int().nonnegative()).min(1).max(5000), linePicks.nullable(), text(200)]),
  viewStash: z.tuple([context, oid, z.enum(['all', 'disk']).nullable()]),
  applyStashFiles: z.tuple([id, id, z.array(text(32_768)).min(1).max(20_000)]),
  branchStash: z.tuple([context, oid, text(250)]),
  dropStash: z.tuple([context, oid]),
  restoreStash: z.tuple([context, oid, text(1000)]),
  exportCommits: z.tuple([context, oids]),
  exportChanges: z.tuple([context, fileIds, z.enum(['index', 'worktree'])]),
  openPatch: z.tuple([context]),
  readPatchDiff: z.tuple([context, id, text(32_768)]),
  confirmPatch: z.tuple([id, id]),
  planCopy: z.tuple([context, oids, copyTarget, z.boolean()]),
  readCopyDiff: z.tuple([context, text(32_768)]),
  setProtect: z.tuple([context, text(250), z.boolean()]),
  identity: z.tuple([context]),
  applyIdentity: z.tuple([context, z.strictObject(identityFields).nullable()]),
  identityProfiles: z.tuple([]),
  saveIdentityProfile: z.tuple([z.strictObject({ id: text(200), label: z.string().trim().min(1).max(80), ...identityFields })]),
  removeIdentityProfile: z.tuple([id]),
  remotes: z.tuple([context]),
  planRemote: z.tuple([context, remoteAction, id]),
  confirmRemote: z.tuple([id, id]),
  worktrees: z.tuple([context]),
  worktreeHome: z.tuple([context]),
  chooseWorktreeParent: z.tuple([]),
  createWorktree: z.tuple([context, id, text(200), worktreeStart]),
  openWorktree: z.tuple([context, path]),
  revealWorktree: z.tuple([context, path]),
  planWorktreeRemoval: z.tuple([context, path]),
  confirmWorktreeRemoval: z.tuple([id, id]),
  readSeries: z.tuple([context, end.nullable(), oid.nullable()]),
  planRebase: z.tuple([context, end.nullable(), rebaseSteps]),
  readRebaseDiff: z.tuple([context, path]),
  confirmRebase: z.tuple([id, id]),
  bisect: z.tuple([context]),
  planBisect: z.tuple([context, end, end]),
  startBisect: z.tuple([id, id]),
  markBisect: z.tuple([context, z.enum(['good', 'bad', 'skip']), oid]),
  unmarkBisect: z.tuple([context]),
  endBisect: z.tuple([context, z.boolean()]),
  revealBisect: z.tuple([context]),
  bisectCommand: z.tuple([context, bisectTest]),
  testBisect: z.tuple([context, id, id]),
  submodules: z.tuple([context]),
  updateSubmodule: z.tuple([context, path, id]),
  lfs: z.tuple([context]),
  pullLfs: z.tuple([context, z.array(path).max(2000), id]),
  sparse: z.tuple([context]),
  sparseFolders: z.tuple([context, text(4096)]),
  planSparse: z.tuple([context, z.array(text(4096)).max(2000).nullable()]),
  confirmSparse: z.tuple([id, id, z.boolean()]),
  trackedFiles: z.tuple([context]),
  fileLog: z.tuple([context, oid, path, z.number().int().min(1).max(5000)]),
  blame: z.tuple([context, oid, path]),
  lineLog: z.tuple([context, oid, path, z.union([z.strictObject({ start: line, end: line }), z.strictObject({ name: z.string().min(1).max(200) })])]),
  planRestore: z.tuple([context, oid, path, path]),
  readRestoreDiff: z.tuple([context]),
  confirmRestore: z.tuple([id, id]),
  searchStart: z.tuple([context, query]),
  searchNext: z.tuple([id, id]),
  searchCancel: z.tuple([id]),
  compareSeries: z.tuple([context, end, end]),
  confirmCopy: z.tuple([id, id, z.boolean()]),

  fetchRemote: z.tuple([context, id, id]),
  pullFF: z.tuple([context, id]),
  planPush: z.tuple([context, id.nullable(), z.strictObject({ ref, destinationRef: ref }).nullable()]),
  confirmPush: z.tuple([id, id, id]),
  verifyPush: z.tuple([id, id, id]),

  planPr: z.tuple([context, ref, ref, z.strictObject({ base: id.nullable(), head: id.nullable() }), id]),
  createPr: z.tuple([id, id, z.strictObject({ title: text(1000), body: text(65_536), draft: z.boolean() }), id]),
  openGithub: z.tuple([id, id, z.enum(['pr', 'compare', 'cli'])]),

  taskSetup: z.tuple([id]),
  saveTaskSpace: z.tuple([id, z.strictObject({ id: id.nullable(), name: text(200), repos: z.array(id).max(200), sources: z.array(taskSource).max(50) })]),
  joinTaskSpace: z.tuple([id, id]),
  removeTaskSpace: z.tuple([id, id]),
  azureOptions: z.tuple([z.enum(['projects', 'teams', 'queries']), text(100), text(100).nullable(), id]),
  azureAreas: z.tuple([text(100), text(100), text(100), id]),
  listTasks: z.tuple([id, z.strictObject({ scope: z.enum(['mine', 'space']), state: z.enum(['open', 'closed', 'all']), pages: z.number().int().min(1).max(20) }), z.enum(['cache', 'remote']), id]),
  clearTaskCache: z.tuple([]),
  taskDetail: z.tuple([id, taskNumber, id]),
  taskTypes: z.tuple([id, id]),
  createTask: z.tuple([id, z.strictObject({ type: text(128).nullable(), title: text(255), body: text(60_000), mine: z.boolean(), fields: z.record(text(200), text(4000)).refine((r) => Object.keys(r).length <= 40) }), id, id]),
  commentTask: z.tuple([id, taskNumber, text(60_000), id, id]),
  changeTask: z.tuple([id, taskNumber, text(100), z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('edit'), title: text(255), body: text(60_000).nullable() }), z.strictObject({ kind: z.literal('assign'), me: z.boolean() }), z.strictObject({ kind: z.literal('move'), state: text(128) })
  ]), id]),
  openTask: z.tuple([id, taskNumber]),
  openTaskGuide: z.tuple([z.enum(['gh-missing', 'gh-login', 'az-missing', 'az-unsafe', 'az-extension', 'az-login'])]),
  suggestBranch: z.tuple([id, z.boolean(), id]),
  planStart: z.tuple([id, z.array(z.strictObject({ repoId: id, mode: z.enum(['create', 'link']), base: ref.nullable(), name: text(250), switchTo: z.boolean() })).min(1).max(40)]),
  confirmStart: z.tuple([id, id]),
  unlinkTask: z.tuple([id]),
  checkTaskLink: z.tuple([id, id]),
  attachTaskPull: z.tuple([id, id]),
  openTaskPull: z.tuple([id]),
  taskReferences: z.tuple([id, ref]),

  aiState: z.tuple([id.nullable()]),
  aiConfigure: z.tuple([id.nullable(), z.strictObject({ engine: z.enum(['local', 'anthropic']).optional(), model: text(120).optional(), language: language.optional() })]),
  aiSetKey: z.tuple([id.nullable(), text(400)]),
  aiClearKey: z.tuple([id.nullable()]),
  draftCommit: z.tuple([context, language, id]),
  draftPr: z.tuple([context, end, end, language, id]),
  digest: z.tuple([context, z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('range'), from: end.nullable(), to: end }), z.strictObject({ kind: z.literal('activity'), days: z.number().int().min(1).max(366), mine: z.boolean() })])]),
  groups: z.tuple([context, z.union([z.enum(['index', 'all']), oid]), language]),
  tell: z.tuple([context, z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('error'), code: text(60), message: text(2000), detail: text(20_000).nullable() }),
    z.strictObject({ kind: z.literal('activity'), days: z.number().int().min(1).max(366), mine: z.boolean() }),
    z.strictObject({ kind: z.literal('conflict'), fileId: id, key: text(200), index: z.number().int().min(0).max(10_000) })
  ]), language, id]),
  confirmDraft: z.tuple([id, id]),
  previewMessage: z.tuple([context, language]),
  generateMessage: z.tuple([id]),
  copyMessageRequest: z.tuple([id]),
  cancelMessage: z.tuple([id])
} as const

export type MethodName = keyof typeof requestSchemas
export type MethodArgs<M extends MethodName> = z.infer<(typeof requestSchemas)[M]>

export interface MethodResults {
  bootstrap: T.Bootstrap
  setPreferences: T.Preferences
  locateGit: T.GitStatus
  copyText: null
  operationLog: T.OperationRecord[]
  allowClose: null
  chooseRepository: T.OpenOutcome
  openRecent: T.OpenOutcome
  removeRecent: T.RecentRepo[]
  confirmTrust: T.OpenOutcome
  activateRepository: null
  closeRepository: null
  refresh: T.RepoSnapshot
  chooseCloneParent: { token: string; path: string } | null
  clone: T.OpenOutcome
  cancelOperation: null
  historyStart: T.HistoryPage
  historyNext: T.HistoryPage
  historyCancel: null
  inspectCommit: T.CommitDetails
  readCommitDiff: T.DiffDoc
  readDiff: T.DiffDoc
  compare: T.Comparison
  compareFiles: T.CompareFiles
  readCompareDiff: T.DiffDoc
  forecastMerge: T.MergeForecast
  stage: T.IndexChange
  unstage: T.IndexChange
  stageHunks: T.IndexChange
  unstageHunks: T.IndexChange
  stageLines: T.IndexChange
  unstageLines: T.IndexChange
  undoIndex: { review: string[] }
  preflight: T.PreflightReport
  commit: T.CommitOutcome
  discardFiles: T.FileOutcome
  trashFiles: T.FileOutcome
  planIgnore: T.IgnorePlan
  confirmIgnore: T.IgnoreOutcome
  revealFile: null
  copyFilePath: null
  readConflict: T.ConflictDoc
  saveConflict: null
  resolveConflict: { review: string[] }
  pendingInfo: T.PendingInfo
  finishPending: T.CommitOutcome
  planMerge: T.MergePlan
  confirmMerge: T.MergeOutcome
  planRevert: T.RevertPlan
  readRevertDiff: T.DiffDoc
  confirmRevert: T.RevertOutcome
  planAbort: T.AbortPlan
  confirmAbort: T.AbortOutcome
  planAmend: T.AmendPlan
  readAmendDiff: T.DiffDoc
  confirmAmend: T.AmendOutcome
  planUncommit: T.UncommitPlan
  confirmUncommit: T.UncommitOutcome
  recoveryPoints: T.RecoveryPoint[]
  operations: T.OperationsPage
  forgetRecovery: { count: number }
  createBranch: { name: string }
  switchBranch: { name: string }
  planClean: T.CleanPlan
  confirmClean: T.CleanOutcome
  planTracking: T.TrackingPlan
  confirmTracking: T.TrackingOutcome
  planRename: T.RenamePlan
  confirmRename: T.RenameOutcome
  createTag: T.TagOutcome
  readTag: T.TagDetails
  remoteTags: T.RemoteTag[]
  planTag: T.TagPlan
  confirmTag: T.TagOutcome
  restoreTag: T.TagOutcome
  sequenceInfo: T.SequenceInfo
  continueSequence: T.SequenceOutcome
  planSequence: T.SequencePlan
  confirmSequence: T.SequenceOutcome
  health: T.HealthReport
  revealLock: null
  checkConnection: T.ConnectionCheck
  checkIntegrity: T.Integrity
  moves: T.MovesPage
  saveStash: { oid: string }
  applyStash: null
  saveStashFiles: { oid: string }
  saveStashHunks: { oid: string }
  viewStash: T.StashView
  applyStashFiles: { count: number }
  branchStash: { name: string }
  dropStash: { pointId: string }
  restoreStash: null
  /** Nombre del archivo escrito, o null si se ha cancelado. */
  exportCommits: string | null
  exportChanges: string | null
  openPatch: T.PatchPlan | null
  readPatchDiff: T.DiffDoc
  confirmPatch: { count: number }
  planCopy: T.CopyPlan
  readCopyDiff: T.DiffDoc
  setProtect: null
  identity: T.IdentityReport
  applyIdentity: T.IdentityReport
  identityProfiles: T.IdentityProfile[]
  saveIdentityProfile: T.IdentityProfile[]
  removeIdentityProfile: T.IdentityProfile[]
  remotes: T.RemoteDetails[]
  planRemote: T.RemotePlan
  confirmRemote: T.RemoteOutcome
  worktrees: T.WorktreeInfo[]
  worktreeHome: { token: string; path: string }
  chooseWorktreeParent: { token: string; path: string } | null
  createWorktree: { path: string }
  openWorktree: T.OpenOutcome
  revealWorktree: null
  planWorktreeRemoval: T.WorktreeRemoval
  confirmWorktreeRemoval: { path: string; saved: string | null }
  readSeries: T.Series
  planRebase: T.RebasePlan
  readRebaseDiff: T.DiffDoc
  confirmRebase: T.RebaseOutcome
  bisect: T.BisectState
  planBisect: T.BisectPlan
  startBisect: T.BisectState
  markBisect: T.BisectState
  unmarkBisect: T.BisectState
  endBisect: null
  revealBisect: null
  bisectCommand: T.BisectCommand
  testBisect: { state: T.BisectState; run: T.BisectRun }
  submodules: T.SubmoduleInfo[]
  updateSubmodule: T.SubmoduleInfo
  lfs: T.LfsReport
  pullLfs: T.LfsReport
  sparse: T.SparseState
  sparseFolders: string[]
  planSparse: T.SparsePlan
  confirmSparse: T.SparseState
  trackedFiles: string[]
  fileLog: T.FileLog
  blame: T.Blame
  lineLog: T.LineLog
  planRestore: T.RestorePlan
  readRestoreDiff: T.DiffDoc
  confirmRestore: { path: string; saved: { oid: string; title: string } | null }
  searchStart: T.HistoryPage
  searchNext: T.HistoryPage
  searchCancel: null
  compareSeries: T.SeriesDiff
  confirmCopy: T.CopyOutcome
  fetchRemote: T.FetchOutcome
  pullFF: T.PullOutcome
  planPush: T.PushPlan
  confirmPush: T.PushOutcome
  verifyPush: T.PushCheck
  planPr: T.PrPlan
  createPr: T.PrCreated
  openGithub: null
  taskSetup: T.TaskSetup
  saveTaskSpace: T.TaskSetup
  joinTaskSpace: T.TaskSetup
  removeTaskSpace: T.TaskSetup
  azureOptions: T.AzureOption[]
  azureAreas: T.AzureSource['areas']
  listTasks: T.TaskList
  clearTaskCache: null
  taskDetail: T.TaskDetail
  taskTypes: T.TaskTypes
  createTask: T.TaskWritten
  commentTask: T.TaskWritten
  changeTask: T.TaskWritten
  openTask: null
  openTaskGuide: null
  suggestBranch: T.BranchIdea
  planStart: T.StartPlan
  confirmStart: T.TaskLink
  unlinkTask: null
  checkTaskLink: T.TaskLink
  attachTaskPull: T.TaskLink
  openTaskPull: null
  taskReferences: T.TaskReference[]
  aiState: T.AiState
  aiConfigure: T.AiState
  aiSetKey: T.AiState
  aiClearKey: T.AiState
  draftCommit: T.AiDraft
  draftPr: T.AiDraft
  digest: T.Digest
  groups: T.ChangeGroup[]
  tell: T.Told
  confirmDraft: null
  previewMessage: T.AiPreview
  generateMessage: T.AiSuggestion
  copyMessageRequest: null
  cancelMessage: null
}

export type TramaApi = {
  [M in MethodName]: (...args: MethodArgs<M>) => Promise<Result<MethodResults[M]>>
} & { onEvent: (listener: (event: T.AppEvent) => void) => () => void }

export const METHOD_NAMES = Object.keys(requestSchemas) as MethodName[]
export const CHANNEL_PREFIX = 'trama:'
export const EVENT_CHANNEL = 'trama:event'
/** Tamaño máximo aproximado de una petición del renderer. */
export const MAX_REQUEST_BYTES = 12 * 1024 * 1024
