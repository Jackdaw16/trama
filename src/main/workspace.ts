import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AppEvent, BisectCommand, BisectRun, BisectState, BisectTest, CloneRequest, Context, GitStatus, OpenOutcome, OperationRecord } from '../shared/types'
import { Assistant } from './ai/assistant'
import type { LocalModel } from './ai/local/draft'
import { DEFAULT_MODEL, type AiTransport } from './ai/request'
import { buildCommand, readVerdict, type TestVerdict } from './cli/build'
import { runTool } from './cli/run'
import { AppError } from './git/app-error'
import { cloneRepository } from './git/clone'
import { buildGitEnv } from './git/env'
import { GitRunner } from './git/exec'
import { locateGit } from './git/locate'
import { KeyedMutex } from './git/mutex'
import { unsafePath } from './git/patches'
import type { RecoveryJournal } from './git/recovery'
import type { TransportOptions, TransportPolicy } from './git/remotes'
import { openRepo, pathIdentity, probableRoot, realPath, sameIdentity } from './git/repo'
import { RepoSession } from './git/session'
import { GithubCli, type GhLauncher } from './github/cli'
import { PullRequests } from './github/pulls'
import type { PreferenceStore } from './preferences/store'
import { AzureCli, type AzLocation } from './tasks/az'
import type { AzureRepo } from './tasks/azure-remote'
import { TaskCache } from './tasks/cache'
import { GithubTasks } from './tasks/github'
import { Tasks } from './tasks/service'

export interface WorkspaceOptions {
  store: PreferenceStore
  env: NodeJS.ProcessEnv
  neutralDir: string
  policy: TransportPolicy
  allowProtocol?: string
  aiTransport: AiTransport
  /** Null si esta copia no lleva el modelo. */
  localModel?: LocalModel | null
  openExternal: (url: string) => void
  /** Solo en pruebas: un `gh` de mentira y remotos locales que hacen de repositorios de GitHub. */
  github?: { locate: () => GhLauncher | null; slugOf?: (url: string) => string | null }
  /** Lo mismo con `az`. */
  azure?: { locate: () => AzLocation; repoOf?: (url: string) => AzureRepo | null }
  /** Carpeta donde se crean las de las búsquedas. Sin ella, dentro de la neutra. */
  workDir?: string
  /** Carpeta de la última lista de tareas de cada origen. */
  taskCacheDir: string
  /** Qué pasó en cada punto de recuperación. */
  recovery: RecoveryJournal
  emit: (event: AppEvent) => void
}

interface TrustRequest { path: string; root: string; identity: string; recentId: string | null }
const LOG_SIZE = 300

/**
 * Estado de la aplicación en el proceso principal: Git localizado, repositorios abiertos y permisos. Hay una
 * sesión por raíz física de worktree. Solo sondea la que está a la vista; las escrituras se ordenan por git-common-dir.
 */
export class Workspace {
  readonly #options: WorkspaceOptions
  readonly #mutex = new KeyedMutex()
  readonly #trust = new Map<string, TrustRequest>()
  readonly #parents = new Map<string, string>()
  readonly #operations = new Map<string, AbortController>()
  readonly #log: OperationRecord[] = []
  readonly assistant: Assistant
  readonly pulls: PullRequests
  readonly tasks: Tasks
  #logId = 0
  #git: GitStatus = { available: false, reason: 'Git todavía no se ha comprobado.', searched: [] }
  #runner: GitRunner | null = null
  readonly #sessions = new Map<string, RepoSession>()
  #approved: { id: string; session: string; test: BisectTest; cwd: string; root: string } | null = null
  #current: string | null = null
  #focused = true

  constructor(options: WorkspaceOptions) {
    this.#options = options
    const store = options.store
    this.assistant = new Assistant({
      usesAnthropic: (repo) => store.get().ai.repositories.some((r) => r.root === repo.root && sameIdentity(r.identity, repo.identity)),
      model: () => store.get().ai.model || DEFAULT_MODEL,
      language: () => store.get().ai.language
    }, options.aiTransport, options.localModel ?? null)
    const { env, neutralDir, openExternal, github, azure } = options
    const onRecord = (r: Omit<OperationRecord, 'id'>): void => this.#record(r)
    const gh = new GithubCli({ env, neutralDir, onRecord, ...(github ? { locate: github.locate } : {}) })
    this.pulls = new PullRequests({ cli: gh, openExternal, ...(github?.slugOf ? { slugOf: github.slugOf } : {}) })
    this.tasks = new Tasks({
      store, openExternal, cache: new TaskCache(options.taskCacheDir), github: new GithubTasks(gh), azure: new AzureCli({ env, neutralDir, onRecord, locate: azure?.locate }),
      sessions: () => [...this.#sessions.values()], words: (title, signal) => this.assistant.nameWords(title, signal), readers: { slugOf: github?.slugOf, azureOf: azure?.repoOf }
    })
  }
  #record(record: Omit<OperationRecord, 'id'>): void {
    this.#log.push({ id: ++this.#logId, ...record })
    if (this.#log.length > LOG_SIZE) this.#log.shift()
  }

  get git(): GitStatus { return this.#git }
  get log(): OperationRecord[] { return [...this.#log] }
  /** Cada petición nombra su repositorio. No existe un «repositorio actual» al que una escritura pueda ir a parar. */
  session(repoId: string): RepoSession {
    const session = this.#sessions.get(repoId)
    if (!session) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    return session
  }
  get openCount(): number { return this.#sessions.size }

  async locate(preferred?: string): Promise<GitStatus> {
    const { store, env, neutralDir, allowProtocol } = this.#options
    const chosen = preferred ?? store.get().gitPath ?? undefined
    this.#git = await locateGit({ env, neutralDir, preferred: chosen })
    if (this.#git.available && this.#git.info.supported) {
      this.#runner = new GitRunner({
        executable: this.#git.info.path,
        env: buildGitEnv(env, allowProtocol ? { allowProtocol } : {}),
        onRecord: (record) => this.#record(record)
      })
      if (preferred && this.#git.info.path === preferred) store.update((d) => ({ ...d, gitPath: preferred }))
    } else this.#runner = null
    return this.#git
  }

  #requireRunner(): GitRunner {
    if (this.#runner) return this.#runner
    if (this.#git.available) throw new AppError('GIT_TOO_OLD', `Trama necesita Git 2.50 o posterior y ha encontrado ${this.#git.info.version}.`)
    throw new AppError('GIT_NOT_FOUND', 'No se ha encontrado Git en este equipo.')
  }

  // ── Apertura y confianza ─────────────────────────────────────────────────

  /** Decide, sin ejecutar Git, si hace falta pedir confianza para esta carpeta. */
  async request(folder: string, recentId: string | null = null): Promise<OpenOutcome> {
    this.#requireRunner()
    const path = realPath(folder)
    if (!statSync(path).isDirectory()) throw new AppError('ACCESS_LOST', 'Eso no es una carpeta.')
    const root = probableRoot(path) ?? path
    const identity = pathIdentity(root)
    const known = this.#options.store.get().recents.find((r) => r.path === root)
    const recent = recentId ? this.#options.store.get().recents.find((r) => r.id === recentId) : undefined
    if (known && sameIdentity(known.trust, identity)) return this.#open(root, identity)
    const requestId = randomUUID()
    this.#trust.clear()
    this.#trust.set(requestId, { path, root, identity, recentId: recent?.id ?? known?.id ?? null })
    return { status: 'trust', requestId, path, root, widened: root !== path, reason: known?.trust || recent ? 'moved' : 'new' }
  }

  openRecent(id: string): Promise<OpenOutcome> {
    const recent = this.#options.store.get().recents.find((r) => r.id === id)
    if (!recent) throw new AppError('NOT_FOUND', 'Ese repositorio ya no está en la lista.')
    return this.request(recent.path, id)
  }

  async confirmTrust(requestId: string): Promise<OpenOutcome> {
    const request = this.#trust.get(requestId)
    this.#trust.delete(requestId)
    if (!request) throw new AppError('STALE_STATE', 'Esa petición ya no está vigente. Vuelve a elegir la carpeta.')
    // Lo que se abre tiene que seguir siendo exactamente lo que se enseñó.
    if (realPath(request.path) !== request.path || pathIdentity(request.root) !== request.identity)
      throw new AppError('STALE_STATE', 'La carpeta ha cambiado desde que la elegiste. Vuelve a elegirla.')
    return this.#open(request.root, request.identity)
  }

  #find(root: string, identity: string): RepoSession | undefined {
    return [...this.#sessions.values()].find((s) => s.repo.root === root && s.repo.identity === identity)
  }

  async #open(root: string, identity: string, commonDir: string | null = null): Promise<OpenOutcome> {
    const runner = this.#requireRunner()
    // Misma raíz física, misma pestaña: da igual si se llega por recientes, una subcarpeta o un alias.
    const existing = this.#find(root, identity)
    if (existing) return { status: 'open', snapshot: await existing.refresh() }
    const repo = await openRepo(runner, root)
    if (repo.root === root && repo.identity !== identity)
      throw new AppError('STALE_STATE', 'La carpeta ha cambiado mientras se abría. Vuelve a elegirla.')
    if (commonDir !== null && (repo.root !== root || repo.commonDir !== commonDir)) throw new AppError('STALE_STATE', 'En esa carpeta ya no está este repositorio.')
    if (repo.root !== root) {
      // La raíz que dice Git no es la que se confirmó: hay que volver a preguntar.
      const requestId = randomUUID()
      this.#trust.set(requestId, { path: repo.root, root: repo.root, identity: pathIdentity(repo.root), recentId: null })
      return { status: 'trust', requestId, path: root, root: repo.root, widened: true, reason: 'new' }
    }
    const session = new RepoSession(runner, repo, this.#mutex, this.#options.policy, {
      snapshot: (snapshot) => this.#options.emit({ type: 'snapshot', snapshot }),
      lost: (repoId, error) => this.#options.emit({ type: 'repo-lost', repoId, error: { code: error.code, message: error.message } })
    }, this.#options.recovery)
    let snapshot
    try {
      snapshot = await session.refresh()
    } catch (error) {
      session.close()
      throw error
    }
    // Dos aperturas simultáneas de la misma carpeta terminan en una sola sesión.
    const twin = this.#find(root, repo.identity)
    if (twin) {
      session.close()
      return { status: 'open', snapshot: twin.snapshot }
    }
    this.#sessions.set(session.id, session)
    const { store } = this.#options
    const previous = store.get().recents.find((r) => r.path === root)
    store.remember({ id: previous?.id ?? randomUUID(), name: basename(root) || root, path: root, lastOpened: Date.now(), trust: repo.identity })
    return { status: 'open', snapshot }
  }

  /** La pestaña a la vista. Las demás dejan de sondear y sueltan sus lecturas; esta se vuelve a leer enseguida. */
  activate(repoId: string | null): void {
    if (repoId !== null) this.session(repoId)
    this.#current = repoId
    for (const s of this.#sessions.values()) if (s.id !== repoId) s.suspend()
    if (repoId !== null) this.session(repoId).setActive(this.#focused)
  }

  closeSession(repoId: string): void {
    const session = this.#sessions.get(repoId)
    if (!session) return
    this.assistant.cancelFor(session)
    this.pulls.forget(repoId)
    session.close()
    this.#sessions.delete(repoId)
    if (this.#current === repoId) this.#current = null
  }

  setActive(focused: boolean): void {
    this.#focused = focused
    if (this.#current) this.#sessions.get(this.#current)?.setActive(focused)
  }

  // ── Clonar ───────────────────────────────────────────────────────────────

  registerCloneParent(path: string): { token: string; path: string } {
    const token = randomUUID()
    const real = realPath(path)
    this.#parents.clear()
    this.#parents.set(token, real)
    return { token, path: real }
  }

  cloneParent(token: string): string {
    const parent = this.#parents.get(token)
    if (!parent) throw new AppError('INVALID_FOLDER', 'Elige la carpeta donde crearla.')
    return parent
  }
  /** Carpetas abiertas en alguna pestaña. */
  get roots(): ReadonlySet<string> { return new Set([...this.#sessions.values()].map((s) => s.repo.root)) }
  /**
   * Otra carpeta del mismo repositorio. No se vuelve a pedir confianza: comparte configuración y hooks con el que ya está abierto,
   * y Git es quien dice que es suya.
   */
  async openWorktree(session: RepoSession, ctx: Context, path: string): Promise<OpenOutcome> {
    const root = await session.worktreeFolder(ctx, path)
    return this.#open(root, pathIdentity(root), session.repo.commonDir)
  }

  /** Dónde crea Trama sus carpetas de trabajo. */
  get workDir(): string { return this.#options.workDir ?? join(this.#options.neutralDir, 'busquedas') }
  /** Compone la orden y la deja aprobada para esa carpeta exacta. Lo que después se lanza es justo lo que se ha enseñado. */
  async bisectCommand(session: RepoSession, ctx: Context, test: BisectTest): Promise<BisectCommand> {
    const { path } = await session.bisect(ctx)
    if (!path) throw new AppError('NOT_FOUND', 'No hay ninguna búsqueda en curso.')
    const inner = test.folder.trim().replaceAll('\\', '/').replace(/\/+$/, '')
    if (inner !== '' && unsafePath(inner)) throw new AppError('BAD_REQUEST', 'La carpeta es relativa a la raíz del repositorio, como servicios/precios.')
    const cwd = join(path, inner)
    const command = buildCommand(test, this.#toolEnv())
    this.#approved = command.missing ? null : { id: randomUUID(), session: session.id, test, cwd, root: path }
    return { shown: command.shown, folder: cwd, approval: this.#approved?.id ?? null, missing: command.missing }
  }
  async testBisect(session: RepoSession, ctx: Context, approval: string, { signal }: TransportOptions): Promise<{ state: BisectState; run: BisectRun }> {
    const ok = this.#approved
    if (ok?.id !== approval || ok.session !== session.id) throw new AppError('STALE_STATE', 'Esa orden ya no está aprobada. Revísala otra vez.')
    const before = await session.bisect(ctx)
    if (before.path !== ok.root || !before.current) throw new AppError('STALE_STATE', 'La búsqueda ha terminado o es otra.')
    const { oid, subject } = before.current
    const at = Date.now()
    const done = (v: TestVerdict, output: string, state = before): { state: BisectState; run: BisectRun } => ({ state, run: { oid, subject, ...v, tail: output.trimEnd().split('\n').slice(-60).join('\n').slice(-12_000), ms: Date.now() - at } })
    if (!existsSync(ok.cwd)) { const v: TestVerdict = { verdict: 'skip', reason: 'En esta versión no existe esa carpeta.' }; return done(v, '', await session.markBisect(ctx, 'skip', oid)) }
    const command = buildCommand(ok.test, this.#toolEnv())
    if (command.missing) throw new AppError('TOOL_MISSING', command.missing)
    const r = await runTool({
      launcher: command.launcher, args: command.args, shown: command.shown, where: basename(ok.cwd), cwd: ok.cwd, env: this.#toolEnv(), timeout: 30 * 60_000, signal, onRecord: (record) => this.#record(record),
      words: { slow: 'Las pruebas llevan más de media hora. Se han detenido, y el commit se queda sin marcar.', big: 'Las pruebas escriben demasiado. Se han detenido, y el commit se queda sin marcar.', missing: 'No se ha podido lanzar la orden.', code: 'TOOL_MISSING' }
    })
    const output = `${r.stdout}\n${r.stderr}`
    const v = readVerdict(ok.test.tool, r.code, output, ok.test.filter.trim() !== '')
    return done(v, output, v.verdict === 'stop' ? before : await session.markBisect(ctx, v.verdict, oid))
  }
  /** El entorno de quien usa Trama, sin claves de servicios de IA ni nada que apunte a otro repositorio. */
  #toolEnv(): NodeJS.ProcessEnv {
    return { ...Object.fromEntries(Object.entries(buildGitEnv(this.#options.env)).filter(([k]) => !/^GIT_/i.test(k))), DOTNET_CLI_UI_LANGUAGE: 'en', DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' }
  }

  async clone(request: CloneRequest): Promise<OpenOutcome> {
    const parent = this.cloneParent(request.parentToken)
    const target = await this.operation(request.operationId, (options) =>
      cloneRepository(this.#requireRunner(), this.#options.policy, { url: request.url, parent, folder: request.folder }, options))
    if (target !== join(parent, request.folder) && target !== realPath(join(parent, request.folder)))
      throw new AppError('RESULT_UNKNOWN', 'La carpeta clonada no está donde se esperaba.')
    // El usuario acaba de confirmar origen y destino: eso equivale a confiar en esta carpeta nueva.
    return this.#open(target, pathIdentity(target))
  }

  // ── Operaciones con progreso ─────────────────────────────────────────────

  async operation<T>(operationId: string, task: (options: TransportOptions) => Promise<T>): Promise<T> {
    if (this.#operations.has(operationId)) throw new AppError('BUSY', 'Esa operación ya está en marcha.')
    const controller = new AbortController()
    this.#operations.set(operationId, controller)
    let last = ''
    try {
      return await task({
        signal: controller.signal,
        onProgress: (phase, percent) => {
          const key = `${phase}:${percent}`
          if (key === last) return
          last = key
          this.#options.emit({ type: 'progress', operationId, phase, percent })
        }
      })
    } finally {
      this.#operations.delete(operationId)
    }
  }

  cancelOperation(operationId: string): void {
    this.#operations.get(operationId)?.abort()
  }

  dispose(): void {
    this.assistant.dispose()
    for (const id of [...this.#sessions.keys()]) this.closeSession(id)
    for (const c of this.#operations.values()) c.abort()
    this.#options.store.flushSync()
  }
}
