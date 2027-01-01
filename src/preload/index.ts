import { contextBridge, ipcRenderer } from 'electron'

/**
 * Puente explícito: un método por operación. No expone `ipcRenderer`, ni canales libres, ni el
 * evento interno. La lista se escribe aquí a mano para que el puente no dependa de nada más.
 */
const call = (method: string) => (...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(`trama:${method}`, ...args)

const api = {
  bootstrap: call('bootstrap'), setPreferences: call('setPreferences'), locateGit: call('locateGit'), copyText: call('copyText'),
  operationLog: call('operationLog'), allowClose: call('allowClose'),
  chooseRepository: call('chooseRepository'), openRecent: call('openRecent'), removeRecent: call('removeRecent'),
  confirmTrust: call('confirmTrust'), activateRepository: call('activateRepository'), closeRepository: call('closeRepository'), refresh: call('refresh'),
  chooseCloneParent: call('chooseCloneParent'), clone: call('clone'), cancelOperation: call('cancelOperation'),
  historyStart: call('historyStart'), historyNext: call('historyNext'), historyCancel: call('historyCancel'),
  inspectCommit: call('inspectCommit'), readCommitDiff: call('readCommitDiff'), readDiff: call('readDiff'),
  compare: call('compare'), compareFiles: call('compareFiles'), readCompareDiff: call('readCompareDiff'),
  stage: call('stage'), unstage: call('unstage'), stageHunks: call('stageHunks'), unstageHunks: call('unstageHunks'), stageLines: call('stageLines'), unstageLines: call('unstageLines'),
  undoIndex: call('undoIndex'), preflight: call('preflight'), commit: call('commit'),
  discardFiles: call('discardFiles'), trashFiles: call('trashFiles'), planIgnore: call('planIgnore'), confirmIgnore: call('confirmIgnore'), revealFile: call('revealFile'), copyFilePath: call('copyFilePath'),
  readConflict: call('readConflict'), saveConflict: call('saveConflict'), resolveConflict: call('resolveConflict'), pendingInfo: call('pendingInfo'), finishPending: call('finishPending'),
  planMerge: call('planMerge'), confirmMerge: call('confirmMerge'), planRevert: call('planRevert'), readRevertDiff: call('readRevertDiff'), confirmRevert: call('confirmRevert'), planAbort: call('planAbort'), confirmAbort: call('confirmAbort'),
  operations: call('operations'), planAmend: call('planAmend'), readAmendDiff: call('readAmendDiff'), confirmAmend: call('confirmAmend'), planUncommit: call('planUncommit'), confirmUncommit: call('confirmUncommit'), recoveryPoints: call('recoveryPoints'), forgetRecovery: call('forgetRecovery'),
  createBranch: call('createBranch'), switchBranch: call('switchBranch'), planClean: call('planClean'), confirmClean: call('confirmClean'), forecastMerge: call('forecastMerge'),
  planTracking: call('planTracking'), confirmTracking: call('confirmTracking'), planRename: call('planRename'), confirmRename: call('confirmRename'),
  createTag: call('createTag'), readTag: call('readTag'), remoteTags: call('remoteTags'), planTag: call('planTag'), confirmTag: call('confirmTag'), restoreTag: call('restoreTag'),
  sequenceInfo: call('sequenceInfo'), continueSequence: call('continueSequence'), planSequence: call('planSequence'), confirmSequence: call('confirmSequence'),
  health: call('health'), revealLock: call('revealLock'), checkConnection: call('checkConnection'), checkIntegrity: call('checkIntegrity'), moves: call('moves'),
  saveStash: call('saveStash'), applyStash: call('applyStash'),
  saveStashFiles: call('saveStashFiles'), saveStashHunks: call('saveStashHunks'), viewStash: call('viewStash'), applyStashFiles: call('applyStashFiles'), branchStash: call('branchStash'), dropStash: call('dropStash'), restoreStash: call('restoreStash'),
  exportCommits: call('exportCommits'), exportChanges: call('exportChanges'), openPatch: call('openPatch'), readPatchDiff: call('readPatchDiff'), confirmPatch: call('confirmPatch'), planCopy: call('planCopy'), readCopyDiff: call('readCopyDiff'),
  setProtect: call('setProtect'), identity: call('identity'), applyIdentity: call('applyIdentity'), identityProfiles: call('identityProfiles'), saveIdentityProfile: call('saveIdentityProfile'), removeIdentityProfile: call('removeIdentityProfile'), remotes: call('remotes'), planRemote: call('planRemote'), confirmRemote: call('confirmRemote'),
  worktrees: call('worktrees'), worktreeHome: call('worktreeHome'), chooseWorktreeParent: call('chooseWorktreeParent'), createWorktree: call('createWorktree'), openWorktree: call('openWorktree'), revealWorktree: call('revealWorktree'), planWorktreeRemoval: call('planWorktreeRemoval'), confirmWorktreeRemoval: call('confirmWorktreeRemoval'),
  readSeries: call('readSeries'), planRebase: call('planRebase'), readRebaseDiff: call('readRebaseDiff'), confirmRebase: call('confirmRebase'),
  bisect: call('bisect'), planBisect: call('planBisect'), startBisect: call('startBisect'), markBisect: call('markBisect'), unmarkBisect: call('unmarkBisect'), endBisect: call('endBisect'), revealBisect: call('revealBisect'), bisectCommand: call('bisectCommand'), testBisect: call('testBisect'),
  submodules: call('submodules'), updateSubmodule: call('updateSubmodule'), lfs: call('lfs'), pullLfs: call('pullLfs'), sparse: call('sparse'), sparseFolders: call('sparseFolders'), planSparse: call('planSparse'), confirmSparse: call('confirmSparse'),
  trackedFiles: call('trackedFiles'), fileLog: call('fileLog'), blame: call('blame'), lineLog: call('lineLog'), planRestore: call('planRestore'), readRestoreDiff: call('readRestoreDiff'), confirmRestore: call('confirmRestore'),
  searchStart: call('searchStart'), searchNext: call('searchNext'), searchCancel: call('searchCancel'), compareSeries: call('compareSeries'),
  confirmCopy: call('confirmCopy'),
  fetchRemote: call('fetchRemote'), pullFF: call('pullFF'), planPush: call('planPush'), confirmPush: call('confirmPush'), verifyPush: call('verifyPush'),
  planPr: call('planPr'), createPr: call('createPr'), openGithub: call('openGithub'),
  taskSetup: call('taskSetup'), saveTaskSpace: call('saveTaskSpace'), joinTaskSpace: call('joinTaskSpace'), removeTaskSpace: call('removeTaskSpace'), azureOptions: call('azureOptions'), azureAreas: call('azureAreas'), listTasks: call('listTasks'), clearTaskCache: call('clearTaskCache'),
  taskDetail: call('taskDetail'), taskTypes: call('taskTypes'), createTask: call('createTask'), commentTask: call('commentTask'), changeTask: call('changeTask'), openTask: call('openTask'), openTaskGuide: call('openTaskGuide'), suggestBranch: call('suggestBranch'),
  planStart: call('planStart'), confirmStart: call('confirmStart'), unlinkTask: call('unlinkTask'), checkTaskLink: call('checkTaskLink'), attachTaskPull: call('attachTaskPull'), openTaskPull: call('openTaskPull'), taskReferences: call('taskReferences'),
  aiState: call('aiState'), aiConfigure: call('aiConfigure'), aiSetKey: call('aiSetKey'), aiClearKey: call('aiClearKey'),
  draftCommit: call('draftCommit'), draftPr: call('draftPr'), digest: call('digest'), groups: call('groups'), tell: call('tell'), confirmDraft: call('confirmDraft'), previewMessage: call('previewMessage'), generateMessage: call('generateMessage'), copyMessageRequest: call('copyMessageRequest'),
  cancelMessage: call('cancelMessage'),
  onEvent: (listener: (event: unknown) => void): (() => void) => {
    const forward = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('trama:event', forward)
    return () => { ipcRenderer.removeListener('trama:event', forward) }
  }
}

contextBridge.exposeInMainWorld('trama', api)

export type PreloadApi = typeof api
