import type { GithubSource, TaskChange, TaskDraft, TaskTypes } from '../../shared/types'
import { AppError } from '../git/app-error'
import { redactSecrets, safeDetail } from '../git/redact'
import type { ApiResult, GhLauncher, GhMethod, GithubCli } from '../github/cli'
import { sameSlug } from '../github/slug'
import { comment, field, list, num, sameText, str, type ListQuery, type RemoteDetail, type RemoteList, type RemoteRow, type TaskProviderApi, type Written } from './provider'

const COMMENTS = 30
interface Repo { id: string; name: string; canManage: boolean; hasIssues: boolean; archived: boolean }

/** GitHub Issues con la sesión de `gh`. La lista sale de `gh issue list`, que ya deja fuera las pull requests. */
export class GithubTasks implements TaskProviderApi<GithubSource> {
  readonly #repos = new Map<string, { at: number; repo: Repo }>()
  constructor(private readonly cli: GithubCli) {}

  #gh(): GhLauncher {
    const gh = this.cli.find()
    if (!gh) throw new AppError('GH_MISSING', 'No se encuentra GitHub CLI.')
    return gh
  }
  async #api(method: GhMethod, endpoint: string, body?: unknown, signal?: AbortSignal): Promise<ApiResult> {
    const result = await this.cli.api(this.#gh(), method, endpoint, body, signal)
    if (result.status === 401) throw new AppError('GITHUB_AUTH', 'GitHub CLI no tiene una sesión iniciada en github.com.')
    if (result.status >= 500) throw new AppError('NETWORK', `GitHub ha fallado al contestar (HTTP ${result.status}).`)
    return result
  }
  #refused({ status, body }: ApiResult, what: string): AppError {
    const said = [str(body, 'message'), ...list(body, 'errors').map((e) => str(e, 'message') ?? (typeof e === 'string' ? e : null))].filter(Boolean).join('\n')
    const detail = safeDetail(redactSecrets(said))
    if (status === 404 || status === 410) return new AppError('NOT_FOUND', `${what}: GitHub no lo encuentra, o tu cuenta no puede verlo.`)
    return new AppError('GITHUB_REJECTED', status === 403 ? `${what}: tu cuenta no tiene permiso.` : `${what}: GitHub no lo ha aceptado (HTTP ${status}).`, detail ? { detail } : {})
  }

  async account(_source: GithubSource, signal: AbortSignal): Promise<string | null> {
    const { status, body } = await this.#api('GET', 'user', undefined, signal)
    const login = str(body, 'login')
    if (status !== 200 || !login) throw new AppError('GITHUB_AUTH', `GitHub no ha dicho qué cuenta es (HTTP ${status}).`)
    return login
  }
  localAccount(signal: AbortSignal): Promise<string | null> { const gh = this.cli.find(); return gh ? this.cli.localLogin(gh, signal) : Promise.resolve(null) }

  /** Identidad y permisos del repositorio para esta cuenta. Se recuerda unos minutos: no cambia a cada lista. */
  async #repo(source: GithubSource, login: string, signal: AbortSignal): Promise<Repo> {
    const key = `${login}\n${source.repo}`.toLowerCase()
    const known = this.#repos.get(key)
    if (known && Date.now() - known.at < 5 * 60_000) return known.repo
    const result = await this.#api('GET', `repos/${source.repo}`, undefined, signal)
    const id = num(result.body, 'id')
    const name = str(result.body, 'full_name')
    if (result.status !== 200 || id === null || !name) throw this.#refused(result, source.repo)
    // Mismo nombre y otro repositorio: lo asociado aquí no era suyo.
    if (source.stableId !== null && source.stableId !== String(id)) throw new AppError('REPO_REPLACED', `${source.repo} es ahora otro repositorio de GitHub. Vuelve a elegir el origen.`)
    const can = (what: string): boolean => field(result.body, 'permissions', what) === true
    const repo = { id: String(id), name, canManage: can('triage') || can('push') || can('admin') || can('maintain'), hasIssues: field(result.body, 'has_issues') !== false, archived: field(result.body, 'archived') === true }
    this.#repos.set(key, { at: Date.now(), repo })
    return repo
  }

  async list(source: GithubSource, q: ListQuery, signal: AbortSignal): Promise<RemoteList> {
    const login = (await this.account(source, signal))!
    const repo = await this.#repo(source, login, signal)
    const note = sameSlug(repo.name, source.repo) ? null : `${source.repo} se llama ahora ${repo.name}.`
    if (!repo.hasIssues) return { account: login, rows: [], more: false, note: `${repo.name} tiene los Issues desactivados.`, stableId: repo.id }
    const args = ['issue', 'list', '--repo', `github.com/${repo.name}`, ...(q.mine ? ['--assignee', '@me'] : []), '--state', q.state, '--limit', String(q.limit + 1), '--json', 'number,title,state,stateReason,assignees,updatedAt,url']
    const { code, stdout, stderr } = await this.cli.run(this.#gh(), args, undefined, signal)
    if (code !== 0) {
      if (code === 4 || /gh auth login|not logged in/i.test(stderr)) throw new AppError('GITHUB_AUTH', 'GitHub CLI no tiene una sesión iniciada en github.com.')
      const detail = safeDetail(redactSecrets(stderr))
      if (/could not resolve to a repository/i.test(stderr)) throw new AppError('NOT_FOUND', `${repo.name}: GitHub no lo encuentra, o tu cuenta no puede verlo.`)
      throw new AppError('NETWORK', 'No se ha podido leer la lista de GitHub.', detail ? { detail } : {})
    }
    let parsed: unknown
    try { parsed = JSON.parse(stdout) } catch { throw new AppError('NETWORK', 'GitHub CLI ha contestado algo que no se entiende.') }
    if (!Array.isArray(parsed)) throw new AppError('NETWORK', 'GitHub CLI ha contestado algo que no se entiende.')
    const rows = parsed.filter((i) => !/\/pull\/\d+$/.test(str(i, 'url') ?? '')).flatMap((i) => { const row = this.#row(repo, login, i); return row ? [row] : [] })
    return { account: login, rows: rows.slice(0, q.limit), more: rows.length > q.limit, note, stableId: repo.id }
  }
  /** Sirve para lo que da `gh --json` y para lo que da la API: cambian las mayúsculas y los nombres. */
  #row(repo: Repo, login: string, i: unknown): RemoteRow | null {
    const number = num(i, 'number')
    const title = str(i, 'title')
    if (number === null || title === null) return null
    const open = (str(i, 'state') ?? '').toLowerCase() === 'open'
    const reason = (str(i, 'stateReason') ?? str(i, 'state_reason') ?? '').toLowerCase()
    const people = list(i, 'assignees').flatMap((a) => str(a, 'login') ?? [])
    return {
      key: `github:${repo.id}#${number}`, provider: 'github', ref: `${repo.name}#${number}`, number, title, type: null, state: open ? 'Open' : reason === 'not_planned' ? 'Closed as not planned' : reason === 'duplicate' ? 'Closed as duplicate' : 'Closed',
      open, people, mine: people.some((p) => p.toLowerCase() === login.toLowerCase()), place: repo.name, updatedAt: str(i, 'updatedAt') ?? str(i, 'updated_at')
    }
  }

  async #issue(repo: Repo, number: number, signal: AbortSignal): Promise<unknown> {
    const result = await this.#api('GET', `repos/${repo.name}/issues/${number}`, undefined, signal)
    if (result.status !== 200) throw this.#refused(result, `${repo.name}#${number}`)
    // Para la API una pull request también es un issue. Aquí no.
    if (field(result.body, 'pull_request')) throw new AppError('NOT_FOUND', `${repo.name}#${number} es una pull request, no una tarea.`)
    return result.body
  }
  async detail(source: GithubSource, number: number, signal: AbortSignal): Promise<RemoteDetail> {
    const login = (await this.account(source, signal))!
    const repo = await this.#repo(source, login, signal)
    const issue = await this.#issue(repo, number, signal)
    const total = num(issue, 'comments') ?? 0
    // Los últimos: la API los da del más antiguo al más reciente.
    const page = Math.max(1, Math.ceil(total / COMMENTS))
    const answers = total === 0 ? { status: 200, body: [] } : await this.#api('GET', `repos/${repo.name}/issues/${number}/comments?per_page=${COMMENTS}&page=${page}`, undefined, signal)
    const row = this.#row(repo, login, issue)
    if (!row) throw new AppError('NETWORK', 'GitHub ha contestado algo que no se entiende.')
    const own = (str(issue, 'user', 'login') ?? '').toLowerCase() === login.toLowerCase()
    const locked = field(issue, 'locked') === true
    const labels = list(issue, 'labels').flatMap((l) => str(l, 'name') ?? [])
    const milestone = str(issue, 'milestone', 'title')
    return {
      row, body: str(issue, 'body') ?? '', richBody: false, account: login, commentsTotal: total,
      comments: answers.status === 200 && Array.isArray(answers.body) ? answers.body.map((c) => comment(str(c, 'user', 'login'), str(c, 'created_at'), str(c, 'body') ?? '')) : [],
      revision: str(issue, 'updated_at') ?? '', moves: row.open ? ['Closed', 'Closed as not planned'] : ['Open'],
      can: { edit: !repo.archived && (own || repo.canManage), comment: !repo.archived && (!locked || repo.canManage), assign: !repo.archived && repo.canManage, move: !repo.archived && (own || repo.canManage) },
      fields: [{ name: 'Autor', value: str(issue, 'user', 'login') ?? 'Desconocido' }, ...(labels.length ? [{ name: 'Etiquetas', value: labels.join(', ') }] : []), ...(milestone ? [{ name: 'Hito', value: milestone }] : [])],
      notes: [...(repo.archived ? [`${repo.name} está archivado: solo se puede leer.`] : locked ? ['La conversación está bloqueada en GitHub.'] : [])]
    }
  }

  async types(source: GithubSource, signal: AbortSignal): Promise<TaskTypes> { return { types: [], account: await this.account(source, signal) } }

  async create(source: GithubSource, draft: TaskDraft, signal: AbortSignal, sending: () => void): Promise<Written> {
    const login = (await this.account(source, signal))!
    const repo = await this.#repo(source, login, signal)
    sending()
    const result = await this.#api('POST', `repos/${repo.name}/issues`, { title: draft.title, body: draft.body, ...(draft.mine ? { assignees: [login] } : {}) }, signal)
    const number = num(result.body, 'number')
    if (result.status !== 201 || number === null) throw this.#refused(result, 'No se ha creado')
    // Sin permiso, GitHub crea el issue y calla que no lo ha asignado.
    const assigned = list(result.body, 'assignees').some((a) => str(a, 'login')?.toLowerCase() === login.toLowerCase())
    return { number, notes: draft.mine && !assigned ? ['GitHub la ha creado sin asignártela: tu cuenta no puede asignar aquí.'] : [] }
  }
  async comment(source: GithubSource, number: number, text: string, signal: AbortSignal, sending: () => void): Promise<Written> {
    const repo = await this.#repo(source, (await this.account(source, signal))!, signal)
    sending()
    const result = await this.#api('POST', `repos/${repo.name}/issues/${number}/comments`, { body: text }, signal)
    if (result.status !== 201) throw this.#refused(result, 'No se ha comentado')
    return { number, notes: [] }
  }

  /** La API no admite «solo si no ha cambiado»: se vuelve a leer justo antes, y queda un instante sin cubrir. */
  async change(source: GithubSource, number: number, revision: string, change: TaskChange, signal: AbortSignal, sending: () => void): Promise<Written> {
    const login = (await this.account(source, signal))!
    const repo = await this.#repo(source, login, signal)
    const now = await this.#issue(repo, number, signal)
    if (str(now, 'updated_at') !== revision) throw new AppError('TASK_CHANGED', `${repo.name}#${number} ha cambiado en GitHub desde que la abriste. No se ha guardado nada.`)
    sending()
    const at = `repos/${repo.name}/issues/${number}`
    if (change.kind === 'assign') {
      const result = await this.#api(change.me ? 'POST' : 'DELETE', `${at}/assignees`, { assignees: [login] }, signal)
      if (result.status >= 300) throw this.#refused(result, 'No se ha cambiado la asignación')
      if (list(result.body, 'assignees').some((a) => str(a, 'login')?.toLowerCase() === login.toLowerCase()) !== change.me) throw new AppError('GITHUB_REJECTED', 'GitHub ha contestado que sí, pero la asignación no ha cambiado: tu cuenta no puede asignar aquí.')
      return { number, notes: [] }
    }
    const body = change.kind === 'move' ? { state: change.state === 'Open' ? 'open' : 'closed', ...(change.state === 'Open' ? {} : { state_reason: change.state === 'Closed as not planned' ? 'not_planned' : 'completed' }) } : { title: change.title, ...(change.body === null ? {} : { body: change.body }) }
    const result = await this.#api('PATCH', at, body, signal)
    if (result.status !== 200) throw this.#refused(result, 'No se ha guardado')
    return { number, notes: [] }
  }

  async findCreated(source: GithubSource, draft: TaskDraft, since: number, signal: AbortSignal): Promise<number | null> {
    const login = (await this.account(source, signal))!
    const { status, body } = await this.#api('GET', `repos/${source.repo}/issues?state=all&creator=${encodeURIComponent(login)}&sort=created&direction=desc&per_page=10`, undefined, signal)
    if (status !== 200 || !Array.isArray(body)) throw new AppError('NETWORK', 'No se ha podido preguntar a GitHub.')
    const found = body.find((i) => !field(i, 'pull_request') && str(i, 'title') === draft.title && sameText(str(i, 'body') ?? '', draft.body) && Date.parse(str(i, 'created_at') ?? '') >= since - 120_000)
    return num(found, 'number')
  }
  async findComment(source: GithubSource, number: number, text: string, since: number, signal: AbortSignal): Promise<boolean> {
    const login = (await this.account(source, signal))!
    const { status, body } = await this.#api('GET', `repos/${source.repo}/issues/${number}/comments?per_page=100&since=${encodeURIComponent(new Date(since - 120_000).toISOString())}`, undefined, signal)
    if (status !== 200 || !Array.isArray(body)) throw new AppError('NETWORK', 'No se ha podido preguntar a GitHub.')
    return body.some((c) => str(c, 'user', 'login')?.toLowerCase() === login.toLowerCase() && sameText(str(c, 'body') ?? '', text))
  }
  url(source: GithubSource, number: number): string { return `https://github.com/${source.repo}/issues/${number}` }

  // ── Pull requests ────────────────────────────────────────────────────────
  /** La PR más reciente en `repo` de una rama de `from`, con lo que dice su texto. */
  async pull(repo: string, from: string, branch: string, signal: AbortSignal): Promise<{ number: number; title: string; body: string; state: string } | null> {
    const { status, body } = await this.#api('GET', `repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=10&head=${encodeURIComponent(`${from.split('/')[0]!}:${branch}`)}`, undefined, signal)
    if (status !== 200 || !Array.isArray(body)) throw new AppError('GITHUB_REJECTED', `GitHub no ha dejado consultar las PR de ${repo} (HTTP ${status}).`)
    const pr = body.find((p) => str(p, 'head', 'ref') === branch && sameSlug(str(p, 'head', 'repo', 'full_name') ?? '', from))
    const number = num(pr, 'number')
    return number === null ? null : { number, title: str(pr, 'title') ?? '', body: str(pr, 'body') ?? '', state: field(pr, 'merged_at') ? 'fusionada' : str(pr, 'state') === 'open' ? (field(pr, 'draft') === true ? 'borrador' : 'abierta') : 'cerrada' }
  }
  /** Los issues que GitHub cerrará al fusionar esa PR. Es la única relación que GitHub confirma. */
  async closes(repo: string, pull: number, signal: AbortSignal): Promise<string[]> {
    const { code, stdout } = await this.cli.run(this.#gh(), ['pr', 'view', String(pull), '--repo', `github.com/${repo}`, '--json', 'closingIssuesReferences'], undefined, signal)
    if (code !== 0) throw new AppError('NETWORK', 'No se ha podido preguntar a GitHub por la relación.')
    let parsed: unknown
    try { parsed = JSON.parse(stdout) } catch { throw new AppError('NETWORK', 'GitHub CLI ha contestado algo que no se entiende.') }
    return list(parsed, 'closingIssuesReferences').flatMap((i) => { const n = num(i, 'number'); const owner = str(i, 'repository', 'owner', 'login'); const name = str(i, 'repository', 'name'); return n !== null && owner && name ? [`${owner}/${name}#${n}`] : [] })
  }
}
