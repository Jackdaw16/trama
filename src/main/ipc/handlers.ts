import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MethodArgs, MethodName, MethodResults } from '../../shared/api'
import type { Context } from '../../shared/types'
import type { RepoSession } from '../git/session'
import type { Workspace } from '../workspace'
import type { PreferenceStore } from '../preferences/store'
import { AppError } from '../git/app-error'

export type Handlers = { [M in MethodName]: (...args: MethodArgs<M>) => Promise<MethodResults[M]> | MethodResults[M] }

/** Lo que depende de Electron, separado para poder probar el resto sin ventana. */
export interface Desktop {
  chooseFolder(title: string, button: string): Promise<string | null>
  chooseExecutable(): Promise<string | null>
  copy(text: string): void
  /** Pregunta dónde y lo escribe. Devuelve el nombre del archivo, o null si se cancela. */
  savePatch(data: Buffer, name: string): Promise<string | null>
  openPatch(): Promise<{ name: string; data: Buffer } | null>
  /** Papelera del sistema. Falla si no hay: nunca borra. */
  trash(path: string): Promise<void>
  /** Abre la carpeta del archivo y lo deja señalado. No ejecuta ni abre el archivo. */
  reveal(path: string): void
  applyTheme(theme: 'dark' | 'light'): void
  allowClose(): void
  version: string
  platform: string
}

export function createHandlers(workspace: Workspace, store: PreferenceStore, desktop: Desktop): Handlers {
  const at = (ctx: Context): RepoSession => workspace.session(ctx.repoId)
  const ai = (repoId: string | null) => workspace.assistant.state(repoId === null ? null : workspace.session(repoId))
  return {
    bootstrap: () => ({
      appVersion: desktop.version, platform: desktop.platform, git: workspace.git, recents: store.recents(),
      preferences: store.view(), preferencesRecovered: store.recovered
    }),
    setPreferences: (patch) => {
      store.update((d) => ({
        ...d,
        ...(patch.theme ? { theme: patch.theme } : {}),
        ...(patch.diffStyle ? { diffStyle: patch.diffStyle } : {}),
        ...(patch.wrapLines === undefined ? {} : { wrapLines: patch.wrapLines }),
        ...(patch.layout ? { layout: patch.layout } : {}),
        ...(patch.columns ? { columns: patch.columns } : {}),
        ...(patch.changes ? { changes: patch.changes } : {}),
        ...(patch.refsView ? { refsView: patch.refsView } : {}),
        // Solo de repositorios de la lista: al olvidar uno se olvidan también sus carpetas.
        ...(patch.folds && d.recents.some((r) => r.path === patch.folds!.path) ? { folds: { ...d.folds, [patch.folds.path]: patch.folds.state } } : {})
      }))
      if (patch.theme) desktop.applyTheme(patch.theme)
      return store.view()
    },
    locateGit: async () => {
      const path = await desktop.chooseExecutable()
      return path === null ? workspace.git : workspace.locate(path)
    },
    copyText: (text) => {
      desktop.copy(text)
      return null
    },
    operationLog: () => workspace.log,
    allowClose: () => {
      desktop.allowClose()
      return null
    },

    chooseRepository: async () => {
      const folder = await desktop.chooseFolder('Abrir repositorio', 'Abrir')
      return folder === null ? { status: 'cancelled' } : workspace.request(folder)
    },
    openRecent: (id) => workspace.openRecent(id),
    removeRecent: (id) => {
      store.forget(id)
      return store.recents()
    },
    confirmTrust: (id) => workspace.confirmTrust(id),
    activateRepository: (repoId) => {
      workspace.activate(repoId)
      return null
    },
    closeRepository: (repoId) => {
      workspace.closeSession(repoId)
      return null
    },
    refresh: (repoId) => workspace.session(repoId).refresh(),
    chooseCloneParent: async () => {
      const folder = await desktop.chooseFolder('Elegir dónde clonar', 'Elegir carpeta')
      return folder === null ? null : workspace.registerCloneParent(folder)
    },
    clone: (request) => workspace.clone(request),
    cancelOperation: (id) => {
      workspace.cancelOperation(id)
      return null
    },

    historyStart: (ctx) => at(ctx).historyStart(ctx),
    historyNext: (repoId, cursor) => workspace.session(repoId).historyNext(cursor),
    historyCancel: (repoId, cursor) => {
      workspace.session(repoId).historyCancel(cursor)
      return null
    },
    inspectCommit: (ctx, oid, parent) => at(ctx).inspectCommit(ctx, oid, parent),
    readCommitDiff: (ctx, oid, parent, path) => at(ctx).readCommitDiff(ctx, oid, parent, path),
    readDiff: (ctx, key) => at(ctx).readDiff(ctx, key),
    compare: (ctx, target, source) => at(ctx).compare(ctx, target, source),
    compareFiles: (ctx, from, to) => at(ctx).compareFiles(ctx, from, to),
    readCompareDiff: (ctx, from, to, path) => at(ctx).readCompareDiff(ctx, from, to, path),
    forecastMerge: (ctx, target, source) => at(ctx).forecastMerge(ctx, target, source),

    stage: (ctx, ids, confirmed) => at(ctx).stage(ctx, ids, confirmed),
    unstage: (ctx, ids, confirmed) => at(ctx).unstage(ctx, ids, confirmed),
    stageHunks: (ctx, patchId, hunks) => at(ctx).hunks(ctx, patchId, hunks, 'worktree'),
    unstageHunks: (ctx, patchId, hunks) => at(ctx).hunks(ctx, patchId, hunks, 'index'),
    stageLines: (ctx, patchId, lines) => at(ctx).hunks(ctx, patchId, lines.map((l) => l.hunk), 'worktree', lines),
    unstageLines: (ctx, patchId, lines) => at(ctx).hunks(ctx, patchId, lines.map((l) => l.hunk), 'index', lines),
    undoIndex: (ctx, id) => at(ctx).undoIndex(ctx, id),
    preflight: (ctx) => at(ctx).preflight(ctx),
    commit: (ctx, message) => at(ctx).commit(ctx, message),

    discardFiles: (ctx, ids, copy) => at(ctx).discard(ctx, ids, copy),
    trashFiles: (ctx, ids) => at(ctx).trash(ctx, ids, (path) => desktop.trash(path)),
    planIgnore: (ctx, ids, request) => at(ctx).planIgnore(ctx, ids, request),
    confirmIgnore: (repoId, planId) => workspace.session(repoId).confirmIgnore(planId),
    revealFile: (ctx, id) => {
      const path = at(ctx).pathOf(ctx, id)
      if (!existsSync(path)) throw new AppError('NOT_FOUND', 'Ese archivo ya no está en el disco.')
      desktop.reveal(path)
      return null
    },
    copyFilePath: (ctx, id) => {
      desktop.copy(at(ctx).pathOf(ctx, id))
      return null
    },

    readConflict: (ctx, id) => at(ctx).readConflict(ctx, id),
    saveConflict: (ctx, id, key, decisions) => at(ctx).saveConflict(ctx, id, key, decisions),
    resolveConflict: (ctx, id, key) => at(ctx).resolveConflict(ctx, id, key),
    pendingInfo: (ctx) => at(ctx).pendingInfo(ctx),
    finishPending: (ctx, message) => at(ctx).finishPending(ctx, message),
    planMerge: (ctx, target, source) => at(ctx).planMerge(ctx, target, source),
    confirmMerge: (repoId, planId, message) => workspace.session(repoId).confirmMerge(planId, message),
    planRevert: (ctx, oid, mainline) => at(ctx).planRevert(ctx, oid, mainline),
    readRevertDiff: (ctx, oid, path) => at(ctx).readRevertDiff(ctx, oid, path),
    confirmRevert: (repoId, planId, message) => workspace.session(repoId).confirmRevert(planId, message),
    planAbort: (ctx) => at(ctx).planAbort(ctx),
    confirmAbort: (repoId, planId) => workspace.session(repoId).confirmAbort(planId),

    planAmend: (ctx) => at(ctx).planAmend(ctx),
    readAmendDiff: (ctx, planId, content, path) => at(ctx).readAmendDiff(ctx, planId, content, path),
    confirmAmend: (repoId, planId, content, message) => workspace.session(repoId).confirmAmend(planId, content, message),
    planUncommit: (ctx) => at(ctx).planUncommit(ctx),
    confirmUncommit: (repoId, planId, keep) => workspace.session(repoId).confirmUncommit(planId, keep),
    recoveryPoints: (ctx) => at(ctx).recoveryPoints(ctx),
    operations: (ctx) => at(ctx).operations(ctx),
    forgetRecovery: (ctx, points) => at(ctx).forgetRecovery(ctx, points),

    createBranch: (ctx, name, start, switchTo) => at(ctx).createBranch(ctx, name, start, switchTo),
    switchBranch: (ctx, ref) => at(ctx).switchBranch(ctx, ref),
    planClean: (ctx, reference) => at(ctx).planClean(ctx, reference),
    confirmClean: (repoId, planId, refs) => workspace.session(repoId).confirmClean(planId, refs),
    planTracking: (ctx, ref, next) => at(ctx).planTracking(ctx, ref, next),
    confirmTracking: (repoId, planId) => workspace.session(repoId).confirmTracking(planId),
    planRename: (ctx, ref) => at(ctx).planRename(ctx, ref),
    confirmRename: async (repoId, planId, name, detach) => {
      const session = workspace.session(repoId)
      const outcome = await session.confirmRename(planId, name, detach)
      workspace.tasks.renamed(session.repo, outcome.from, outcome.to)
      return outcome
    },
    createTag: (ctx, name, oid, message) => at(ctx).createTag(ctx, name, oid, message),
    readTag: (ctx, name) => at(ctx).readTag(ctx, name),
    remoteTags: (ctx, remote, operationId) => workspace.operation(operationId, (o) => at(ctx).remoteTags(ctx, remote, o)),
    planTag: (ctx, action, name, remote, operationId) => workspace.operation(operationId, (o) => at(ctx).planTag(ctx, action, name, remote, o)),
    confirmTag: (repoId, planId, operationId) => workspace.operation(operationId, (o) => workspace.session(repoId).confirmTag(planId, o)),
    restoreTag: (ctx, name, oid) => at(ctx).restoreTag(ctx, name, oid),
    sequenceInfo: (ctx) => at(ctx).sequenceInfo(ctx),
    continueSequence: (ctx) => at(ctx).continueSequence(ctx),
    planSequence: (ctx, action) => at(ctx).planSequence(ctx, action),
    confirmSequence: (repoId, planId) => workspace.session(repoId).confirmSequence(planId),
    health: (ctx) => at(ctx).health(ctx),
    revealLock: async (ctx, path) => {
      desktop.reveal(await at(ctx).lockPath(ctx, path))
      return null
    },
    checkConnection: (ctx, remote, what, operationId) => workspace.operation(operationId, (o) => at(ctx).checkConnection(ctx, remote, what, o)),
    checkIntegrity: (ctx, operationId) => workspace.operation(operationId, (o) => at(ctx).checkIntegrity(ctx, o)),
    moves: (ctx, ref) => at(ctx).moves(ctx, ref),
    saveStash: (ctx, title) => at(ctx).saveStash(ctx, title),
    applyStash: (ctx, oid) => at(ctx).applyStash(ctx, oid),
    saveStashFiles: (ctx, ids, scope, title) => at(ctx).saveStashFiles(ctx, ids, scope, title),
    saveStashHunks: (ctx, patchId, hunks, lines, title) => at(ctx).saveStashHunks(ctx, patchId, hunks, lines, title),
    viewStash: (ctx, oid, use) => at(ctx).viewStash(ctx, oid, use),
    applyStashFiles: (repoId, planId, paths) => workspace.session(repoId).applyStashFiles(planId, paths),
    branchStash: (ctx, oid, name) => at(ctx).branchStash(ctx, oid, name),
    dropStash: (ctx, oid) => at(ctx).dropStash(ctx, oid),
    restoreStash: (ctx, oid, title) => at(ctx).restoreStash(ctx, oid, title),
    exportCommits: async (ctx, oids) => desktop.savePatch(await at(ctx).exportCommits(ctx, oids), `${at(ctx).repo.name}-${oids.at(-1)!.slice(0, 8)}.patch`),
    exportChanges: async (ctx, ids, scope) => desktop.savePatch(await at(ctx).exportChanges(ctx, ids, scope), `${at(ctx).repo.name}-${scope === 'index' ? 'preparado' : 'sin-preparar'}.patch`),
    openPatch: async (ctx) => {
      const chosen = await desktop.openPatch()
      return chosen && at(ctx).planPatch(ctx, chosen.data, chosen.name)
    },
    readPatchDiff: (ctx, planId, path) => at(ctx).readPatchDiff(ctx, planId, path),
    confirmPatch: (repoId, planId) => workspace.session(repoId).confirmPatch(planId),
    planCopy: (ctx, oids, target, move) => at(ctx).planCopy(ctx, oids, target, move),
    readCopyDiff: (ctx, path) => at(ctx).readCopyDiff(ctx, path),
    setProtect: (ctx, pattern, on) => at(ctx).setProtect(ctx, pattern, on),
    identity: (ctx) => at(ctx).identity(ctx),
    applyIdentity: (ctx, change) => at(ctx).applyIdentity(ctx, change),
    identityProfiles: () => store.get().identities,
    saveIdentityProfile: (profile) => {
      store.update((d) => {
        const own = { ...profile, id: d.identities.some((p) => p.id === profile.id) ? profile.id : randomUUID() }
        return { ...d, identities: [...d.identities.filter((p) => p.id !== own.id), own].slice(-20) }
      })
      return store.get().identities
    },
    removeIdentityProfile: (id) => {
      store.update((d) => ({ ...d, identities: d.identities.filter((p) => p.id !== id) }))
      return store.get().identities
    },
    remotes: (ctx) => at(ctx).remotes(ctx),
    planRemote: (ctx, action, operationId) => action.do === 'prune' ? workspace.operation(operationId, (options) => at(ctx).planRemote(ctx, action, options)) : at(ctx).planRemote(ctx, action),
    confirmRemote: (repoId, planId) => workspace.session(repoId).confirmRemote(planId),
    worktrees: (ctx) => at(ctx).worktrees(ctx),
    worktreeHome: async (ctx) => workspace.registerCloneParent(dirname(await at(ctx).mainFolder(ctx))),
    chooseWorktreeParent: async () => {
      const folder = await desktop.chooseFolder('Elegir dónde crear la carpeta', 'Elegir carpeta')
      return folder === null ? null : workspace.registerCloneParent(folder)
    },
    createWorktree: async (ctx, token, folder, start) => ({ path: await at(ctx).createWorktree(ctx, workspace.cloneParent(token), folder, start) }),
    openWorktree: (ctx, path) => workspace.openWorktree(at(ctx), ctx, path),
    revealWorktree: async (ctx, path) => {
      desktop.reveal(await at(ctx).worktreeFolder(ctx, path))
      return null
    },
    planWorktreeRemoval: (ctx, path) => at(ctx).planWorktreeRemoval(ctx, path, workspace.roots),
    confirmWorktreeRemoval: (repoId, planId) => workspace.session(repoId).confirmWorktreeRemoval(planId, workspace.roots),
    readSeries: (ctx, onto, from) => at(ctx).readSeries(ctx, onto, from),
    planRebase: (ctx, onto, steps) => at(ctx).planRebase(ctx, onto, steps),
    readRebaseDiff: (ctx, path) => at(ctx).readRebaseDiff(ctx, path),
    confirmRebase: (repoId, planId) => workspace.session(repoId).confirmRebase(planId),
    bisect: (ctx) => at(ctx).bisect(ctx),
    planBisect: (ctx, good, bad) => at(ctx).planBisect(ctx, good, bad),
    startBisect: (repoId, planId) => workspace.session(repoId).startBisect(planId, workspace.workDir),
    markBisect: (ctx, verdict, oid) => at(ctx).markBisect(ctx, verdict, oid),
    unmarkBisect: (ctx) => at(ctx).unmarkBisect(ctx),
    endBisect: async (ctx, force) => {
      const { path } = await at(ctx).bisect(ctx)
      if (path && workspace.roots.has(path)) throw new AppError('BRANCH_IN_USE', 'La carpeta de la búsqueda está abierta en una pestaña. Ciérrala antes de borrarla.')
      return at(ctx).endBisect(ctx, force)
    },
    revealBisect: async (ctx) => {
      const { path } = await at(ctx).bisect(ctx)
      if (path) desktop.reveal(path)
      return null
    },
    bisectCommand: (ctx, test) => workspace.bisectCommand(at(ctx), ctx, test),
    testBisect: (ctx, approval, operationId) => workspace.operation(operationId, (options) => workspace.testBisect(at(ctx), ctx, approval, options)),
    submodules: (ctx) => at(ctx).submodules(ctx),
    updateSubmodule: (ctx, path, operationId) => workspace.operation(operationId, (options) => at(ctx).updateSubmodule(ctx, path, options)),
    lfs: (ctx) => at(ctx).lfs(ctx),
    pullLfs: (ctx, paths, operationId) => workspace.operation(operationId, (options) => at(ctx).pullLfs(ctx, paths, options)),
    sparse: (ctx) => at(ctx).sparse(ctx),
    sparseFolders: (ctx, under) => at(ctx).sparseFolders(ctx, under),
    planSparse: (ctx, dirs) => at(ctx).planSparse(ctx, dirs),
    confirmSparse: (repoId, planId, lose) => workspace.session(repoId).confirmSparse(planId, lose),
    trackedFiles: (ctx) => at(ctx).trackedFiles(ctx),
    fileLog: (ctx, rev, path, limit) => at(ctx).fileLog(ctx, rev, path, limit),
    blame: (ctx, rev, path) => at(ctx).blame(ctx, rev, path),
    lineLog: (ctx, rev, path, what) => at(ctx).lineLog(ctx, rev, path, what),
    planRestore: (ctx, oid, from, to) => at(ctx).planRestore(ctx, oid, from, to),
    readRestoreDiff: (ctx) => at(ctx).readRestoreDiff(ctx),
    confirmRestore: (repoId, planId) => workspace.session(repoId).confirmRestore(planId),
    searchStart: (ctx, query) => at(ctx).searchStart(ctx, query),
    searchNext: (repoId, cursor) => workspace.session(repoId).searchNext(cursor),
    searchCancel: (repoId) => {
      workspace.session(repoId).searchCancel()
      return null
    },
    compareSeries: (ctx, before, after) => at(ctx).compareSeries(ctx, before, after),
    confirmCopy: (repoId, planId, note) => workspace.session(repoId).confirmCopy(planId, note),

    fetchRemote: (ctx, remote, operationId) => workspace.operation(operationId, (o) => at(ctx).fetch(ctx, remote, o)),
    pullFF: (ctx, operationId) => workspace.operation(operationId, (o) => at(ctx).pullFF(ctx, o)),
    planPush: (ctx, remote, target) => {
      if (target && !target.destinationRef.startsWith('refs/heads/')) throw new AppError('BAD_REQUEST', 'El destino de un envío tiene que ser una rama.')
      return at(ctx).planPush(ctx, remote, target)
    },
    confirmPush: (repoId, planId, operationId) => workspace.operation(operationId, (o) => workspace.session(repoId).confirmPush(planId, o)),
    verifyPush: (repoId, planId, operationId) => workspace.operation(operationId, (o) => workspace.session(repoId).verifyPush(planId, o)),

    planPr: (ctx, target, source, chosen, operationId) => workspace.operation(operationId, (o) => workspace.pulls.plan(at(ctx), ctx, target, source, chosen, o.signal!)),
    createPr: (repoId, planId, draft, operationId) => workspace.operation(operationId, (o) => {
      workspace.session(repoId)
      return workspace.pulls.create(repoId, planId, draft, o.signal)
    }),
    openGithub: (repoId, planId, what) => workspace.pulls.open(repoId, planId, what),

    taskSetup: (repoId) => workspace.tasks.setup(repoId),
    saveTaskSpace: (repoId, draft) => workspace.tasks.saveSpace(repoId, draft),
    joinTaskSpace: (repoId, spaceId) => workspace.tasks.joinSpace(repoId, spaceId),
    removeTaskSpace: (repoId, spaceId) => workspace.tasks.removeSpace(repoId, spaceId),
    azureOptions: (kind, org, project, operationId) => workspace.operation(operationId, (o) => workspace.tasks.azureOptions(kind, org, project, o.signal!)),
    azureAreas: (org, project, team, operationId) => workspace.operation(operationId, (o) => workspace.tasks.azureAreas(org, project, team, o.signal!)),
    listTasks: (repoId, query, from, operationId) => workspace.operation(operationId, (o) => workspace.tasks.list(repoId, query, from, o.signal!)),
    clearTaskCache: () => workspace.tasks.clearCache(),
    taskDetail: (sourceId, number, operationId) => workspace.operation(operationId, (o) => workspace.tasks.detail(sourceId, number, o.signal!)),
    taskTypes: (sourceId, operationId) => workspace.operation(operationId, (o) => workspace.tasks.types(sourceId, o.signal!)),
    createTask: (sourceId, draft, attemptId, operationId) => workspace.operation(operationId, (o) => workspace.tasks.create(sourceId, draft, attemptId, o.signal!)),
    commentTask: (sourceId, number, text, attemptId, operationId) => workspace.operation(operationId, (o) => workspace.tasks.comment(sourceId, number, text, attemptId, o.signal!)),
    changeTask: (sourceId, number, revision, change, operationId) => workspace.operation(operationId, (o) => workspace.tasks.change(sourceId, number, revision, change, o.signal!)),
    openTask: (sourceId, number) => workspace.tasks.open(sourceId, number),
    openTaskGuide: (hint) => workspace.tasks.guide(hint),
    suggestBranch: (key, model, operationId) => workspace.operation(operationId, (o) => workspace.tasks.idea(key, model, o.signal!)),
    planStart: (key, targets) => workspace.tasks.plan(key, targets),
    confirmStart: (planId, repoId) => workspace.tasks.confirm(planId, repoId),
    unlinkTask: (linkId) => workspace.tasks.unlink(linkId),
    checkTaskLink: (linkId, operationId) => workspace.operation(operationId, (o) => workspace.tasks.check(linkId, o.signal!)),
    attachTaskPull: (linkId, operationId) => workspace.operation(operationId, (o) => workspace.tasks.attachPull(linkId, o.signal!)),
    openTaskPull: (linkId) => workspace.tasks.openPull(linkId),
    taskReferences: (repoId, ref) => workspace.tasks.references(repoId, ref),

    aiState: (repoId) => ai(repoId),
    aiConfigure: (repoId, change) => {
      if (change.engine !== undefined && repoId === null) throw new AppError('BAD_REQUEST', 'Falta el repositorio.')
      const repo = change.engine === undefined || repoId === null ? null : workspace.session(repoId).repo
      if (change.model !== undefined && !/^[a-z0-9][a-z0-9.-]{2,100}$/i.test(change.model)) throw new AppError('BAD_REQUEST', 'El identificador del modelo no es válido.')
      store.update((d) => ({
        ...d,
        ai: {
          model: change.model ?? d.ai.model,
          language: change.language ?? d.ai.language,
          repositories: repo === null ? d.ai.repositories
            : [...d.ai.repositories.filter((r) => r.root !== repo.root), ...(change.engine === 'anthropic' ? [{ root: repo.root, identity: repo.identity }] : [])]
        }
      }))
      if (change.engine === 'local' && repoId !== null) workspace.assistant.cancelFor(workspace.session(repoId))
      return ai(repoId)
    },
    aiSetKey: (repoId, key) => {
      workspace.assistant.setKey(key)
      return ai(repoId)
    },
    aiClearKey: (repoId) => {
      workspace.assistant.clearKey()
      return ai(repoId)
    },
    draftCommit: (ctx, language, operationId) => workspace.operation(operationId, (o) => workspace.assistant.draft(at(ctx), { kind: 'commit', ctx }, language, o.signal!, (phase) => o.onProgress!(phase, null))),
    draftPr: (ctx, target, source, language, operationId) => workspace.operation(operationId, (o) => workspace.assistant.draft(at(ctx), { kind: 'pr', ctx, target, source }, language, o.signal!, (phase) => o.onProgress!(phase, null))),
    digest: (ctx, query) => at(ctx).digest(ctx, query),
    groups: (ctx, from, language) => at(ctx).groups(ctx, from, language),
    tell: (ctx, what, language, operationId) => workspace.operation(operationId, (o) => workspace.assistant.tell(at(ctx), ctx, what, language, o.signal!, (phase) => o.onProgress!(phase, null))),
    confirmDraft: (repoId, draftId) => workspace.assistant.confirmDraft(workspace.session(repoId), draftId),
    previewMessage: (ctx, language) => workspace.assistant.preview(at(ctx), ctx, language),
    generateMessage: (id) => workspace.assistant.generate(id),
    copyMessageRequest: async (id) => {
      desktop.copy(await workspace.assistant.requestText(id))
      return null
    },
    cancelMessage: (id) => {
      workspace.assistant.cancel(id)
      return null
    }
  }
}
