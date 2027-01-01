import { createHash, randomUUID } from 'node:crypto'
import type {
  AzureOption, AzureSource, BranchIdea, GithubSource, SourceStatus, SourceView, SpaceDraft, SpaceRepo, StartPlan, StartStep, StartTarget, TaskChange, TaskDetail, TaskDraft, TaskHint, TaskLink, TaskList, TaskProblem, TaskPull,
  TaskQuery, TaskReference, TaskRow, TaskSetup, TaskSource, TaskSpace, TaskTypes, TaskWritten
} from '../../shared/types'
import { closesLine, mentionLine, textRelation } from '../../shared/task-text'
import { AppError } from '../git/app-error'
import { validateBranchName } from '../git/branches'
import { sameIdentity } from '../git/repo'
import type { RepoSession } from '../git/session'
import { upstreamOf } from '../git/state'
import { sameSlug } from '../github/slug'
import type { PreferenceStore, StoredLink, StoredSpace } from '../preferences/store'
import type { AzureCli } from './az'
import { AzureTasks } from './azure'
import { isOrg, isProject } from './azure-remote'
import type { Cached, CacheKey, TaskCache } from './cache'
import type { GithubTasks } from './github'
import { branchFor, slug } from './names'
import type { RemoteRow, TaskProviderApi, Written } from './provider'
import { candidatesFrom, codeRemotes, labelOf, type CodeRemote, type Readers } from './remotes'

export interface TaskOptions {
  store: PreferenceStore
  cache: TaskCache
  github: GithubTasks
  azure: AzureCli
  sessions: () => RepoSession[]
  openExternal: (url: string) => void
  /** Palabras para un nombre de rama según el modelo local. Falla o devuelve null si no hay. */
  words: (title: string, signal: AbortSignal) => Promise<string | null>
  readers?: Readers
}
const PAGE = 50
const PLAN_TTL = 30 * 60_000
const MAX = { spaces: 40, repos: 40, sources: 12, links: 2000 }
const GUIDES: Record<TaskHint, string> = {
  'gh-missing': 'https://cli.github.com/', 'gh-login': 'https://cli.github.com/manual/gh_auth_login',
  'az-missing': 'https://learn.microsoft.com/cli/azure/install-azure-cli', 'az-unsafe': 'https://learn.microsoft.com/cli/azure/install-azure-cli',
  'az-extension': 'https://learn.microsoft.com/azure/devops/cli/', 'az-login': 'https://learn.microsoft.com/azure/devops/cli/#sign-in'
}

type AnyProvider = TaskProviderApi<TaskSource>
type Attempt = { state: 'sending' } | { state: 'unknown'; at: number } | { state: 'done'; at: number; result: TaskWritten }
interface Step { target: StartTarget; ctx: { repoId: string; generation: number } | null; view: StartStep; tried: boolean; link: string | null }

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)
export const folderId = (root: string): string => hash(['carpeta', root])
/** El origen con sus filtros. La identidad de una tarea no los lleva: la misma puede salir por dos caminos. */
export const sourceIdOf = (s: TaskSource): string =>
  hash(s.provider === 'github' ? ['github', s.repo.toLowerCase()] : ['azure', s.org.toLowerCase(), s.project.toLowerCase(), s.query?.id.toLowerCase() ?? null, s.query ? null : s.team, s.query ? [] : s.areas])
const uncertain = (error: unknown): boolean => error instanceof AppError && ['NETWORK', 'TIMEOUT', 'CANCELLED'].includes(error.code)
const offline = (error: unknown): boolean => error instanceof AppError && ['NETWORK', 'TIMEOUT'].includes(error.code)

export function problemOf(error: unknown): TaskProblem {
  if (!(error instanceof AppError)) return { code: 'INTERNAL', message: 'Trama ha fallado al preguntar.', hint: null }
  const hint: TaskHint | null = error.code === 'GH_MISSING' ? 'gh-missing' : error.code === 'GITHUB_AUTH' ? 'gh-login' : error.code === 'AZ_MISSING' ? (error.detail === 'unsafe' ? 'az-unsafe' : 'az-missing') : error.code === 'AZ_EXTENSION' ? 'az-extension' : error.code === 'AZURE_AUTH' ? 'az-login' : null
  return { code: error.code, message: error.message, ...(error.detail && error.code !== 'AZ_MISSING' ? { detail: error.detail } : {}), hint }
}

/**
 * Tareas de los proveedores y su relación con las ramas de este equipo. Separa tres cosas: quién guarda el código (los
 * remotos), de dónde salen las tareas (los orígenes) y qué se mira junto (el espacio). Nada de esto toca Git salvo al
 * empezar una tarea, y ahí pasa por la sesión de cada repositorio, como cualquier otra escritura.
 */
export class Tasks {
  readonly azure: AzureTasks
  /** Tareas que se han enseñado. Una acción nombra la tarea por su clave y lo demás sale de aquí. */
  readonly #seen = new Map<string, { row: RemoteRow; sourceId: string }>()
  readonly #attempts = new Map<string, Attempt>()
  readonly #plans = new Map<string, { at: number; key: string; steps: Step[] }>()
  readonly #pulls = new Map<string, TaskPull>()

  constructor(private readonly options: TaskOptions) { this.azure = new AzureTasks(options.azure) }

  // ── Espacios ─────────────────────────────────────────────────────────────

  get #spaces(): StoredSpace[] { return this.options.store.get().tasks.spaces }
  get #links(): StoredLink[] { return this.options.store.get().tasks.links }
  #save(change: (t: { spaces: StoredSpace[]; links: StoredLink[] }) => { spaces: StoredSpace[]; links: StoredLink[] }): void { this.options.store.update((d) => ({ ...d, tasks: change(d.tasks) })) }
  #session(repoId: string): RepoSession {
    const found = this.options.sessions().find((s) => s.id === repoId)
    if (!found) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    return found
  }
  /** La carpeta y su identidad física: si en esa ruta hay ahora otra cosa, no hereda nada. */
  #at(place: { root: string; identity: string }): RepoSession | undefined { return this.options.sessions().find((s) => s.repo.root === place.root && sameIdentity(place.identity, s.repo.identity)) }
  #spaceOf(session: RepoSession): StoredSpace | undefined { return this.#spaces.find((s) => s.repos.some((r) => r.root === session.repo.root && sameIdentity(r.identity, session.repo.identity))) }

  #view(session: RepoSession, space: StoredSpace | undefined): TaskSpace {
    const { recents } = this.options.store.get()
    const known = new Map<string, { name: string; root: string; identity: string }>()
    for (const r of [...(space?.repos ?? []), ...this.options.sessions().map((s) => ({ name: s.repo.name, root: s.repo.root, identity: s.repo.identity })), ...recents.flatMap((r) => (r.trust ? [{ name: r.name, root: r.path, identity: r.trust }] : []))]) if (!known.has(r.root)) known.set(r.root, r)
    const repos = [...known.values()].map((r): SpaceRepo => ({
      id: folderId(r.root), name: r.name, path: r.root, repoId: this.#at(r)?.id ?? null, current: r.root === session.repo.root,
      member: space ? space.repos.some((m) => m.root === r.root) : r.root === session.repo.root
    }))
    return { id: space?.id ?? null, name: space?.name ?? session.repo.name, repos, sources: (space?.sources ?? []).map(sourceView) }
  }

  async setup(repoId: string): Promise<TaskSetup> {
    const session = this.#session(repoId)
    const space = this.#spaceOf(session)
    const remotes = await codeRemotes(session, await session.peek(), this.options.readers)
    return { space: this.#view(session, space), candidates: candidatesFrom(remotes), others: this.#spaces.filter((s) => s.id !== space?.id).map((s) => ({ id: s.id, name: s.name })) }
  }

  saveSpace(repoId: string, draft: SpaceDraft): Promise<TaskSetup> {
    const session = this.#session(repoId)
    const space = draft.id === null ? undefined : this.#spaces.find((s) => s.id === draft.id)
    if (draft.id !== null && !space) throw new AppError('STALE_STATE', 'Ese espacio ya no existe.')
    const name = draft.name.trim()
    if (!name || name.length > 60) throw new AppError('BAD_REQUEST', 'Pon un nombre al espacio, de 60 caracteres como mucho.')
    const sources = draft.sources.map(checkSource).filter((s, i, all) => all.findIndex((o) => sourceIdOf(o) === sourceIdOf(s)) === i)
    if (sources.length > MAX.sources) throw new AppError('BAD_REQUEST', `Un espacio admite ${MAX.sources} orígenes como mucho.`)
    const known = this.#view(session, space).repos
    const places = [...(space?.repos ?? []), ...this.options.sessions().map((s) => ({ name: s.repo.name, root: s.repo.root, identity: s.repo.identity })), ...this.options.store.get().recents.flatMap((r) => (r.trust ? [{ name: r.name, root: r.path, identity: r.trust }] : []))]
    const repos = [...new Set(draft.repos)].flatMap((id) => {
      const path = known.find((r) => r.id === id)?.path
      // Abierto manda: es la identidad de ahora, no la de cuando se guardó.
      const place = places.findLast((p) => p.root === path && this.#at(p)) ?? places.find((p) => p.root === path)
      return place ? [{ name: place.name, root: place.root, identity: place.identity }] : []
    }).slice(0, MAX.repos)
    if (repos.length === 0) throw new AppError('BAD_REQUEST', 'Elige al menos un repositorio.')
    const next: StoredSpace = { id: space?.id ?? randomUUID(), name, repos, sources }
    this.#save((t) => {
      // Un repositorio está en un espacio como mucho: así «Espacio actual» quiere decir una sola cosa.
      const others = t.spaces.filter((s) => s.id !== next.id).map((s) => ({ ...s, repos: s.repos.filter((r) => !repos.some((m) => m.root === r.root)) })).filter((s) => s.repos.length > 0)
      return { ...t, spaces: [...others, next].slice(-MAX.spaces) }
    })
    return this.setup(repoId)
  }
  joinSpace(repoId: string, spaceId: string): Promise<TaskSetup> {
    const { repo } = this.#session(repoId)
    if (!this.#spaces.some((s) => s.id === spaceId)) throw new AppError('STALE_STATE', 'Ese espacio ya no existe.')
    this.#save((t) => ({ ...t, spaces: t.spaces.map((s) => ({ ...s, repos: [...s.repos.filter((r) => r.root !== repo.root), ...(s.id === spaceId ? [{ name: repo.name, root: repo.root, identity: repo.identity }] : [])] })).filter((s) => s.repos.length > 0) }))
    return this.setup(repoId)
  }
  removeSpace(repoId: string, spaceId: string): Promise<TaskSetup> {
    this.#save((t) => ({ ...t, spaces: t.spaces.filter((s) => s.id !== spaceId) }))
    return this.setup(repoId)
  }
  /** El identificador del proveedor se apunta la primera vez que contesta. Después tiene que seguir siendo ese. */
  #pin(sourceId: string, stableId: string | null): void {
    if (!stableId || !this.#spaces.some((s) => s.sources.some((o) => sourceIdOf(o) === sourceId && o.stableId === null))) return
    this.#save((t) => ({ ...t, spaces: t.spaces.map((s) => ({ ...s, sources: s.sources.map((o) => (sourceIdOf(o) === sourceId && o.stableId === null ? { ...o, stableId } : o)) })) }))
  }

  // ── Elegir en Azure ──────────────────────────────────────────────────────

  azureOptions(kind: 'projects' | 'teams' | 'queries', org: string, project: string | null, signal: AbortSignal): Promise<AzureOption[]> {
    if (!isOrg(org)) throw new AppError('BAD_REQUEST', 'El nombre de la organización es lo que va detrás de dev.azure.com/: letras, números y guiones.')
    if (kind === 'projects') return this.azure.projects(org, signal)
    if (!project || !isProject(project)) throw new AppError('BAD_REQUEST', 'Elige el proyecto.')
    return kind === 'teams' ? this.azure.teams(org, project, signal) : this.azure.queries(org, project, signal)
  }
  azureAreas(org: string, project: string, team: string, signal: AbortSignal): Promise<AzureSource['areas']> {
    if (!isOrg(org) || !isProject(project) || !isProject(team)) throw new AppError('BAD_REQUEST', 'La organización, el proyecto o el equipo no son válidos.')
    return this.azure.areas(org, project, team, signal)
  }

  // ── Listas ───────────────────────────────────────────────────────────────

  #provider(source: TaskSource): AnyProvider { return (source.provider === 'github' ? this.options.github : this.azure) as unknown as AnyProvider }
  #source(sourceId: string): TaskSource {
    const found = this.#spaces.flatMap((s) => s.sources).find((s) => sourceIdOf(s) === sourceId)
    if (!found) throw new AppError('STALE_STATE', 'Ese origen de tareas ya no está configurado.')
    return found
  }
  #sources(session: RepoSession, query: TaskQuery): SourceView[] {
    const own = this.#spaceOf(session)
    const all = query.scope === 'space' ? (own?.sources ?? []) : [...(own?.sources ?? []), ...this.#spaces.flatMap((s) => (s === own ? [] : s.sources))]
    // Tres repositorios con el mismo tablero son una pregunta, no tres.
    return all.map(sourceView).filter((v, i, views) => views.findIndex((o) => o.id === v.id) === i)
  }
  #cacheKey(source: TaskSource, account: string, q: TaskQuery): CacheKey {
    return { provider: source.provider, host: source.provider === 'github' ? 'github.com' : `dev.azure.com/${source.org.toLowerCase()}`, account, source: sourceIdOf(source), scope: q.scope, state: q.state }
  }

  /** `cache`: lo guardado, sin conexión. `remote`: una consulta por origen; el fallo de uno no toca a los demás. */
  async list(repoId: string, query: TaskQuery, from: 'cache' | 'remote', signal: AbortSignal): Promise<TaskList> {
    const views = this.#sources(this.#session(repoId), query)
    const answers = await Promise.all(views.map((v) => (from === 'cache' ? this.#cached(v, query, null, signal) : this.#ask(v, query, signal))))
    if (signal.aborted) throw new AppError('CANCELLED', 'Operación cancelada.')
    const rows: TaskRow[] = []
    for (const [i, answer] of answers.entries()) for (const row of answer.rows) {
      // La misma tarea puede llegar por dos orígenes del mismo tablero.
      if (rows.some((r) => r.key === row.key)) continue
      this.#seen.set(row.key, { row, sourceId: views[i]!.id })
      rows.push(this.#row(row, views[i]!.id))
    }
    rows.sort((a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0))
    return { rows, sources: answers.map((a) => a.status) }
  }
  #status(view: SourceView, given: Partial<SourceStatus>): SourceStatus { return { id: view.id, label: view.label, provider: view.source.provider, from: 'none', at: null, account: null, count: 0, more: false, note: null, error: null, ...given } }

  async #ask(view: SourceView, query: TaskQuery, signal: AbortSignal): Promise<{ rows: RemoteRow[]; status: SourceStatus }> {
    try {
      const { account, rows, more, note, stableId } = await this.#provider(view.source).list(view.source, { mine: query.scope === 'mine', state: query.state, limit: PAGE * query.pages }, signal)
      const at = Date.now()
      this.#pin(view.id, stableId)
      // Sin saber de quién es, no se guarda: otra persona podría abrirlo mañana.
      if (account) this.options.cache.write(this.#cacheKey(view.source, account, query), { at, more, note, rows })
      return { rows, status: this.#status(view, { from: 'remote', at, account, count: rows.length, more, note }) }
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') throw error
      // Solo sin conexión. Con la sesión caducada o sin permiso, lo guardado puede ser algo que ya no deba verse.
      return offline(error) ? this.#cached(view, query, problemOf(error), signal) : { rows: [], status: this.#status(view, { error: problemOf(error) }) }
    }
  }
  async #cached(view: SourceView, query: TaskQuery, error: TaskProblem | null, signal: AbortSignal): Promise<{ rows: RemoteRow[]; status: SourceStatus }> {
    const account = await this.#provider(view.source).localAccount(signal).catch((e: unknown) => { if (e instanceof AppError && e.code === 'CANCELLED') throw e; return null })
    const kept: Cached | null = account ? this.options.cache.read(this.#cacheKey(view.source, account, query)) : null
    if (!kept) return { rows: [], status: this.#status(view, { account, error }) }
    return { rows: kept.rows, status: this.#status(view, { from: 'cache', at: kept.at, account, count: kept.rows.length, more: kept.more, note: kept.note, error }) }
  }
  clearCache(): null { this.options.cache.clear(); return null }

  #row(row: RemoteRow, sourceId: string): TaskRow { return { ...row, sourceId, links: this.#links.filter((l) => l.key === row.key).map((l) => this.#link(l)) } }
  #link(l: StoredLink): TaskLink {
    const session = this.#at(l)
    return { id: l.id, repo: l.repo, repoId: session?.id ?? null, branch: l.branch, exists: session ? session.snapshot.branches.some((b) => b.name === l.branch) : null, base: l.base, createdAt: l.createdAt, pull: this.#pulls.get(l.id) ?? null }
  }

  // ── Una tarea ────────────────────────────────────────────────────────────

  async detail(sourceId: string, number: number, signal: AbortSignal): Promise<TaskDetail> {
    const source = this.#source(sourceId)
    const found = await this.#provider(source).detail(source, number, signal)
    this.#seen.set(found.row.key, { row: found.row, sourceId })
    return { ...found, row: this.#row(found.row, sourceId) }
  }
  types(sourceId: string, signal: AbortSignal): Promise<TaskTypes> { const source = this.#source(sourceId); return this.#provider(source).types(source, signal) }

  /** Una escritura que no se puede repetir a ciegas. `attemptId` es del diálogo: reintentar en él es el mismo intento. */
  async #once(attemptId: string, send: (sending: () => void) => Promise<TaskWritten>, find: (since: number) => Promise<TaskWritten | null>): Promise<TaskWritten> {
    const before = this.#attempts.get(attemptId)
    if (before?.state === 'done') return before.result
    if (before?.state === 'sending') throw new AppError('BUSY', 'Ya se está enviando.')
    this.#attempts.set(attemptId, { state: 'sending' })
    if (this.#attempts.size > 200) this.#attempts.delete(this.#attempts.keys().next().value!)
    const finish = (result: TaskWritten): TaskWritten => { this.#attempts.set(attemptId, { state: 'done', at: Date.now(), result }); return result }
    const lost = (at: number, cause: unknown): AppError => {
      this.#attempts.set(attemptId, { state: 'unknown', at })
      return new AppError('RESULT_UNKNOWN', 'Se ha perdido la respuesta y no se sabe si ha llegado. Tu texto sigue aquí. Al reintentar, Trama mira primero si ya consta.', { cause })
    }
    if (before) {
      let known: TaskWritten | null
      try { known = await find(before.at) } catch (error) { throw lost(before.at, error) }
      if (known) return finish(known)
    }
    const at = Date.now()
    let sent = false
    try { return finish(await send(() => { sent = true })) } catch (error) {
      if (!sent || !uncertain(error)) { this.#attempts.delete(attemptId); throw error }
      // Se pregunta una vez, sin la señal ya cancelada. No se vuelve a enviar.
      const known = await find(at).catch(() => null)
      if (known) return finish(known)
      throw lost(at, error)
    }
  }
  #written(source: TaskSource, { number, notes }: Written, sourceId: string): TaskWritten {
    const ref = source.provider === 'github' ? `${source.repo}#${number}` : `AB#${number}`
    return { ref, number, sourceId, notes }
  }
  create(sourceId: string, draft: TaskDraft, attemptId: string, signal: AbortSignal): Promise<TaskWritten> {
    const source = this.#source(sourceId)
    const title = draft.title.trim()
    if (!title) throw new AppError('EMPTY_MESSAGE', 'Escribe un título.')
    const given = { ...draft, title }
    const p = this.#provider(source)
    return this.#once(attemptId, async (sending) => this.#written(source, await p.create(source, given, signal, sending), sourceId), async (since) => {
      const number = await p.findCreated(source, given, since, new AbortController().signal)
      return number === null ? null : this.#written(source, { number, notes: [`Se había perdido la respuesta, pero consta creada una sola vez.${source.provider === 'azure' && draft.mine ? ' Puede que no esté a tu nombre.' : ''}`] }, sourceId)
    })
  }
  comment(sourceId: string, number: number, text: string, attemptId: string, signal: AbortSignal): Promise<TaskWritten> {
    const source = this.#source(sourceId)
    if (!text.trim()) throw new AppError('EMPTY_MESSAGE', 'Escribe el comentario.')
    const p = this.#provider(source)
    return this.#once(attemptId, async (sending) => this.#written(source, await p.comment(source, number, text, signal, sending), sourceId), async (since) =>
      (await p.findComment(source, number, text, since, new AbortController().signal)) ? this.#written(source, { number, notes: ['Se había perdido la respuesta, pero el comentario consta.'] }, sourceId) : null)
  }
  async change(sourceId: string, number: number, revision: string, change: TaskChange, signal: AbortSignal): Promise<TaskWritten> {
    const source = this.#source(sourceId)
    if (change.kind === 'edit' && !change.title.trim()) throw new AppError('EMPTY_MESSAGE', 'Escribe un título.')
    let sent = false
    try {
      return this.#written(source, await this.#provider(source).change(source, number, revision, change.kind === 'edit' ? { ...change, title: change.title.trim() } : change, signal, () => { sent = true }), sourceId)
    } catch (error) {
      // Repetirlo no duplica nada, y con la revisión anterior el proveedor lo rechazaría si ya se guardó.
      if (sent && uncertain(error)) throw new AppError('RESULT_UNKNOWN', 'Se ha perdido la respuesta y no se sabe si se ha guardado. Vuelve a cargar la tarea antes de repetir.', { cause: error })
      throw error
    }
  }
  open(sourceId: string, number: number): null { const source = this.#source(sourceId); this.options.openExternal(this.#provider(source).url(source, number)); return null }
  guide(hint: TaskHint): null { this.options.openExternal(GUIDES[hint]); return null }

  // ── Empezar ──────────────────────────────────────────────────────────────

  #task(key: string): { row: RemoteRow; sourceId: string } {
    const task = this.#seen.get(key)
    if (!task) throw new AppError('STALE_STATE', 'Esa tarea ya no está en la lista. Actualízala.')
    return task
  }
  async idea(key: string, model: boolean, signal: AbortSignal): Promise<BranchIdea> {
    const { row } = this.#task(key)
    const rule: BranchIdea = { name: branchFor(row), source: 'rule', note: null }
    if (!model) return rule
    const words = await this.options.words(row.title, signal)
    if (!words) return { ...rule, note: 'El modelo no ha propuesto nada que salga del título. Es el nombre de siempre.' }
    // El modelo elige palabras. El prefijo, el número y la forma los pone la regla.
    return { name: branchFor(row, slug(words.replaceAll('-', ' '))), source: 'model', note: null }
  }

  /** Mira cada repositorio por su cuenta: su base, su nombre y si se puede. No escribe nada. */
  async plan(key: string, targets: StartTarget[]): Promise<StartPlan> {
    this.#task(key)
    const steps: Step[] = []
    for (const target of targets.filter((t, i) => targets.findIndex((o) => o.repoId === t.repoId) === i)) steps.push(await this.#step(key, target))
    const planId = randomUUID()
    for (const [id, p] of this.#plans) if (Date.now() - p.at > PLAN_TTL) this.#plans.delete(id)
    this.#plans.set(planId, { at: Date.now(), key, steps })
    return { planId, key, steps: steps.map((s) => s.view) }
  }
  async #step(key: string, target: StartTarget): Promise<Step> {
    const session = this.options.sessions().find((s) => s.id === target.repoId)
    const view: StartStep = { repoId: target.repoId, repo: session?.repo.name ?? '', mode: target.mode, branch: target.name, base: target.base, baseOid: null, switchTo: target.mode === 'create' && target.switchTo, problem: null, notes: [] }
    const step: Step = { target, ctx: null, view, tried: false, link: null }
    if (!session) { view.problem = 'Ese repositorio ya no está abierto.'; return step }
    try {
      const snapshot = await session.refresh()
      const state = await session.peek()
      step.ctx = { repoId: session.id, generation: snapshot.generation }
      const branch = snapshot.branches.find((b) => b.name === target.name)
      if (target.mode === 'link') {
        if (!branch) view.problem = 'Esa rama ya no existe.'
        else if (this.#links.some((l) => l.key === key && l.root === session.repo.root && l.branch === branch.name)) view.problem = 'Ya está vinculada a esta tarea.'
        else { view.base = null; if (branch.busyWorktree) view.notes.push('Está abierta en otro worktree.') }
        return step
      }
      if (snapshot.blocked) { view.problem = snapshot.blocked; return step }
      const base = [...snapshot.branches, ...snapshot.remoteBranches].find((b) => b.ref === target.base)
      if (!base) { view.problem = target.base ? 'La rama base ya no existe.' : 'Elige la rama base.'; return step }
      view.base = base.name; view.baseOid = base.oid
      await validateBranchName(session.runner, session.repo, state, target.name)
      if (snapshot.files.length > 0) {
        if (view.switchTo) view.problem = `Hay ${snapshot.counts.paths === 1 ? 'un archivo' : `${snapshot.counts.paths} archivos`} con cambios. Crea la rama sin cambiar a ella, o confirma antes esos cambios.`
        else view.notes.push('Tus cambios sin confirmar se quedan donde están.')
      }
      const follows = upstreamOf(state.refs.find((r) => r.ref === base.ref), () => true)
      const published = follows && state.refs.find((r) => r.ref === follows.ref)
      if (published && published.oid !== base.oid) view.notes.push(`${base.name} no está en el mismo commit que ${follows.name}. La rama sale de ${base.name} tal como está aquí.`)
      if (snapshot.linkedWorktree) view.notes.push('Es un worktree enlazado: la rama será visible también en los demás.')
    } catch (error) { view.problem = error instanceof AppError ? error.message : 'No se ha podido leer el repositorio.' }
    return step
  }

  /** Un repositorio cada vez. Lo hecho en uno no depende del siguiente, y repetir lo ya hecho no hace nada. */
  async confirm(planId: string, repoId: string): Promise<TaskLink> {
    const plan = this.#plans.get(planId)
    const step = plan?.steps.find((s) => s.target.repoId === repoId)
    if (!plan || !step || Date.now() - plan.at > PLAN_TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez.')
    const done = step.link !== null && this.#links.find((l) => l.id === step.link)
    if (done) return this.#link(done)
    if (step.view.problem || !step.ctx) throw new AppError('BAD_REQUEST', step.view.problem ?? 'Todavía no se puede.')
    const session = this.#session(repoId)
    const { branch, baseOid, switchTo, mode } = step.view
    if (mode === 'create') {
      // Un intento anterior pudo crearla y perder la respuesta. En el mismo commit, es la misma.
      const already = step.tried && (await session.peek()).branches.some((b) => b.name === branch && b.oid === baseOid)
      if (!already) {
        const ctx = step.tried ? { repoId, generation: (await session.refresh()).generation } : step.ctx
        step.tried = true
        await session.createBranch(ctx, branch, baseOid, switchTo)
      }
    } else if (!(await session.refresh()).branches.some((b) => b.name === branch)) throw new AppError('NOT_FOUND', 'Esa rama ya no existe.')
    const link = this.#attach(plan.key, session, branch, mode === 'create' ? step.view.base : null)
    step.link = link.id
    return this.#link(link)
  }
  #attach(key: string, session: RepoSession, branch: string, base: string | null): StoredLink {
    const known = this.#links.find((l) => l.key === key && l.root === session.repo.root && l.branch === branch)
    if (known) return known
    const { row, sourceId } = this.#task(key)
    const link: StoredLink = { id: randomUUID(), key, ref: row.ref, title: row.title.slice(0, 300), sourceId, number: row.number, root: session.repo.root, identity: session.repo.identity, repo: session.repo.name, branch, base, createdAt: Date.now() }
    this.#save((t) => ({ ...t, links: [...t.links, link].slice(-MAX.links) }))
    return link
  }
  /** La rama se ha renombrado desde Trama: las tareas que la tenían siguen con ella. */
  renamed(repo: RepoSession['repo'], from: string, to: string): void {
    const mine = (l: StoredLink): boolean => l.root === repo.root && sameIdentity(l.identity, repo.identity) && l.branch === from
    if (this.#links.some(mine)) this.#save((t) => ({ ...t, links: t.links.map((l) => (mine(l) ? { ...l, branch: to } : l)) }))
  }
  /** Quita la asociación de este equipo. No toca la rama, la PR ni la tarea. */
  unlink(linkId: string): null { this.#pulls.delete(linkId); this.#save((t) => ({ ...t, links: t.links.filter((l) => l.id !== linkId) })); return null }

  // ── Pull requests ────────────────────────────────────────────────────────

  #stored(linkId: string): { link: StoredLink; session: RepoSession } {
    const link = this.#links.find((l) => l.id === linkId)
    if (!link) throw new AppError('STALE_STATE', 'Esa asociación ya no existe.')
    const session = this.#at(link)
    if (!session) throw new AppError('BAD_REQUEST', `Abre ${link.repo} para comprobarlo: hacen falta sus remotos.`)
    return { link, session }
  }
  /** Pregunta por la PR de la rama y por lo que el proveedor de la tarea sabe de ella. Son tres cosas distintas y se dicen aparte. */
  async check(linkId: string, signal: AbortSignal): Promise<TaskLink> {
    const { link, session } = this.#stored(linkId)
    const state = await session.peek()
    const remotes = await codeRemotes(session, state, this.options.readers)
    if (remotes.length === 0) throw new AppError('BAD_REQUEST', 'Ningún remoto de este repositorio es de GitHub ni de Azure Repos.')
    const follows = upstreamOf(state.refs.find((r) => r.ref === `refs/heads/${link.branch}`), () => true)
    const published = follows?.remoteRef.startsWith('refs/heads/') ? { remote: follows.remote, branch: follows.remoteRef.slice(11) } : null
    const found = await this.#pullOf(remotes, published && !remotes.some((r) => r.remote === published.remote) ? null : published, link.branch, signal)
    if (!found) { this.#pulls.delete(link.id); return this.#link(link) }
    const pull = await this.#relate(link, found, signal)
    this.#pulls.set(link.id, pull)
    return this.#link(link)
  }
  async #pullOf(remotes: CodeRemote[], published: { remote: string; branch: string } | null, branch: string, signal: AbortSignal): Promise<FoundPull | null> {
    const heads = published ? remotes.filter((r) => r.remote === published.remote) : remotes
    const names = [...new Set([published?.branch, branch].filter((b): b is string => Boolean(b)))]
    for (const head of heads) for (const name of names) {
      if (head.azure) {
        const pr = await this.azure.pull(head.azure.org, head.azure.project, head.azure.repo, name, signal)
        if (pr) return { ...pr, provider: 'azure', repo: `${head.azure.org}/${head.azure.project}/${head.azure.repo}` }
        continue
      }
      // La PR de un fork está en el repositorio que la recibe.
      const bases = [head.github!, ...remotes.flatMap((r) => (r.github && !sameSlug(r.github, head.github!) ? [r.github] : []))]
      for (const base of [...new Set(bases)].slice(0, 4)) { const pr = await this.options.github.pull(base, head.github!, name, signal); if (pr) return { ...pr, provider: 'github', repo: base } }
    }
    return null
  }
  async #relate(link: StoredLink, { body, ...pr }: FoundPull, signal: AbortSignal): Promise<TaskPull> {
    const github = link.key.startsWith('github:')
    const text = textRelation(body, link.ref, pr.provider === 'github' ? pr.repo : null)
    const answer = { ...pr, text, checkedAt: Date.now() }
    const say = (relation: TaskPull['relation'], note: string | null): TaskPull => ({ ...answer, relation, note })
    try {
      if (github && pr.provider === 'github') {
        const closes = await this.options.github.closes(pr.repo, pr.number, signal)
        if (closes.some((r) => r.toLowerCase() === link.ref.toLowerCase())) return say('confirmed', 'GitHub la cerrará al fusionar esta PR.')
        return say('absent', text === 'closes' ? 'El texto dice que la cierra, pero GitHub no lo tiene en cuenta: la PR no va a la rama predeterminada o la cuenta no llega a ese repositorio.' : text === 'mention' ? 'Mencionarla deja un enlace en su historial. GitHub solo la vincula si la PR la cierra.' : null)
      }
      if (github) return say('absent', 'Una PR de Azure Repos no se puede vincular a un issue de GitHub. Solo puede nombrarlo.')
      const source = this.#source(link.sourceId) as AzureSource
      if (pr.provider === 'azure') {
        if (pr.repo.split('/')[0]!.toLowerCase() !== source.org.toLowerCase()) return say('absent', 'La PR y la tarea están en organizaciones distintas.')
        return (await this.azure.linked(source.org, pr.number, signal)).includes(link.number) ? say('confirmed', null) : say('absent', null)
      }
      if (!(await this.azure.githubPulls(source, link.number, signal)).includes(pr.number)) return say('absent', text === 'none' ? null : 'El texto la nombra, pero en Azure no consta. Hace falta que un administrador haya conectado este repositorio con el proyecto, y puede tardar unos segundos.')
      return say('unknown', `En Azure consta la PR n.º ${pr.number} de un repositorio de GitHub, pero la respuesta no dice de cuál. Ábrela allí para comprobarlo.`)
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') throw error
      return say('unknown', `No se ha podido comprobar. ${problemOf(error).message}`)
    }
  }
  /** Solo Azure Repos tiene una orden para vincular una PR que ya existe. Después se vuelve a preguntar. */
  async attachPull(linkId: string, signal: AbortSignal): Promise<TaskLink> {
    const { link } = this.#stored(linkId)
    const pull = this.#pulls.get(linkId)
    if (pull?.provider !== 'azure' || !link.key.startsWith('azure:')) throw new AppError('BAD_REQUEST', 'Eso solo se puede hacer entre Azure Repos y Azure Boards.')
    const source = this.#source(link.sourceId) as AzureSource
    if (pull.repo.split('/')[0]!.toLowerCase() !== source.org.toLowerCase()) throw new AppError('BAD_REQUEST', 'La PR y la tarea están en organizaciones distintas.')
    await this.azure.link(source.org, pull.number, link.number, signal)
    const after = await this.check(linkId, signal)
    if (after.pull?.relation !== 'confirmed') throw new AppError('RESULT_UNKNOWN', 'Azure ha contestado que sí, pero al preguntar no consta. Ábrela en Azure para comprobarlo.')
    return after
  }
  openPull(linkId: string): null {
    const pull = this.#pulls.get(linkId)
    if (!pull) throw new AppError('NOT_FOUND', 'No hay ninguna PR que abrir.')
    const [org, project, repo] = pull.repo.split('/')
    this.options.openExternal(pull.provider === 'github' ? `https://github.com/${pull.repo}/pull/${pull.number}` : `https://dev.azure.com/${org!}/${encodeURIComponent(project!)}/_git/${encodeURIComponent(repo!)}/pullrequest/${pull.number}`)
    return null
  }
  /** Tareas vinculadas a una rama, para ofrecerlas al crear su PR. */
  references(repoId: string, ref: string): TaskReference[] {
    const { repo, snapshot } = this.#session(repoId)
    const name = ref.startsWith('refs/heads/') ? ref.slice(11) : snapshot.remoteBranches.find((b) => b.ref === ref)?.name.replace(/^[^/]+\//, '')
    return this.#links.filter((l) => l.root === repo.root && sameIdentity(l.identity, repo.identity) && l.branch === name).map((l) => ({ key: l.key, ref: l.ref, title: l.title, mention: mentionLine(l.ref), closes: l.key.startsWith('github:') ? closesLine(l.ref) : null }))
  }
}
type FoundPull = Omit<TaskPull, 'text' | 'relation' | 'note' | 'checkedAt'> & { body: string }

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const sourceView = (source: TaskSource): SourceView => ({ id: sourceIdOf(source), label: labelOf(source), source })
/** Lo que llega de la interfaz se vuelve a mirar: acaba en argumentos y en consultas. */
function checkSource(s: TaskSource): TaskSource {
  if (s.provider === 'github') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9._-]{1,100}$/.test(s.repo) || /\/\.{1,2}$/.test(s.repo)) throw new AppError('BAD_REQUEST', 'Escribe el repositorio de GitHub como dueño/nombre.')
    return { provider: 'github', repo: s.repo, stableId: s.stableId && /^\d{1,20}$/.test(s.stableId) ? s.stableId : null } satisfies GithubSource
  }
  if (!isOrg(s.org) || !isProject(s.project)) throw new AppError('BAD_REQUEST', 'La organización o el proyecto de Azure no son válidos.')
  if (s.query && !GUID.test(s.query.id)) throw new AppError('BAD_REQUEST', 'La consulta guardada no es válida.')
  // eslint-disable-next-line no-control-regex
  if (s.areas.some((a) => !a.path || /[\u0000-\u001f\u007f]/.test(a.path))) throw new AppError('BAD_REQUEST', 'Hay un área que no es válida.')
  const stableId = s.stableId && GUID.test(s.stableId) ? s.stableId : null
  return s.query ? { ...s, stableId, team: null, areas: [] } : { ...s, stableId }
}
