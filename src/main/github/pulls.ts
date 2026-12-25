import { randomUUID } from 'node:crypto'
import type { Context, GithubSession, PrChoice, PrCompare, PrCreated, PrDraft, PrPlan, PrSide } from '../../shared/types'
import { AppError } from '../git/app-error'
import { compareEnds } from '../git/compare'
import { inspectRemote } from '../git/remotes'
import type { RepoSession } from '../git/session'
import { upstreamOf, type RepoState } from '../git/state'
import type { GhLauncher, GithubCli } from './cli'
import { compareUrl, encodePath, forkBranch, githubSlug, sameSlug } from './slug'

/**
 * Pull requests en GitHub.com. Primero se revisa contra lo que GitHub tiene publicado, no contra la copia local, y se
 * fija todo: repositorio, cuenta, ramas y commits. Crear usa solo lo fijado. Si se pierde la respuesta, se pregunta
 * antes de decir nada; nunca se repite el envío.
 */
export interface PrRecord {
  plan: PrPlan
  repoId: string
  createdAt: number
  base: Target | null
  head: Target | null
  login: string | null
  existing: string | null
  created: string | null
}
interface Target { repo: string; branch: string; sha: string | null }

const TTL = 10 * 60_000
const field = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), value)
const str = (value: unknown, ...path: string[]): string | null => { const v = field(value, ...path); return typeof v === 'string' ? v : null }
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export interface PullOptions { cli: GithubCli; openExternal: (url: string) => void; slugOf?: (url: string) => string | null }

export class PullRequests {
  readonly #records = new Map<string, PrRecord>()
  /** Una creación por par de ramas a la vez, venga de la revisión que venga. */
  readonly #sending = new Set<string>()

  constructor(private readonly options: PullOptions) {}

  forget(repoId: string): void { for (const [id, r] of this.#records) if (r.repoId === repoId) this.#records.delete(id) }

  // ── Revisar ──────────────────────────────────────────────────────────────

  async plan(session: RepoSession, ctx: Context, targetRef: string, sourceRef: string, chosen: { base: string | null; head: string | null }, signal: AbortSignal): Promise<PrPlan> {
    if (ctx.repoId !== session.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    if (targetRef === sourceRef) throw new AppError('BAD_REQUEST', 'El origen y el destino son la misma rama.')
    const state = await session.peek()
    for (const ref of [targetRef, sourceRef]) if (!/^refs\/(heads|remotes)\//.test(ref) || !state.refs.some((r) => r.ref === ref)) throw new AppError('NOT_FOUND', 'Esa rama ya no existe.')

    const remotes = await this.#remotes(session, state)
    const plan: PrPlan = {
      planId: randomUUID(), session: { state: 'ready', login: '' }, base: null, head: null, choices: { base: [], head: [] }, fork: false,
      existing: null, compare: null, publish: null, notes: [], defaultBranch: null, problem: null
    }
    const record: PrRecord = { plan, repoId: session.id, createdAt: Date.now(), base: null, head: null, login: null, existing: null, created: null }
    for (const [id, r] of this.#records) if (r.repoId === session.id && !r.created) this.#records.delete(id)
    this.#records.set(plan.planId, record)
    if (remotes.length === 0) return this.#stop(plan, state.remotes.length === 0 ? 'Este repositorio no tiene remotos.' : 'Ningún remoto apunta a GitHub.com con una dirección que Trama reconozca. Puedes seguir comparando y copiar el texto.')

    const base = pickBase(state, remotes, targetRef, chosen.base)
    const head = pickHead(state, remotes, sourceRef, chosen.head, base.side)
    plan.choices = { base: base.choices, head: head.choices }
    plan.base = base.side
    plan.head = head.side
    if (!base.side || !head.side) return this.#stop(plan, `Hay varios repositorios posibles para ${!base.side ? 'recibir la PR' : 'el origen'}. Elige cuál.`)
    if (sameSlug(base.side.repo, head.side.repo) && base.side.branch === head.side.branch) return this.#stop(plan, `Las dos son la rama ${base.side.branch} de ${base.side.repo}: no hay nada que proponer.`)
    plan.fork = !sameSlug(base.side.repo, head.side.repo)
    record.base = { repo: base.side.repo, branch: base.side.branch, sha: null }
    record.head = { repo: head.side.repo, branch: head.side.branch, sha: null }

    const gh = this.options.cli.find()
    plan.session = gh ? await this.#session(gh, signal) : { state: 'no-cli' }
    if (!gh || plan.session.state !== 'ready') {
      // Sin sesión no se sabe qué hay publicado: se compara con la última copia local y se dice.
      plan.compare = await this.#localCompare(session, state, base.side.copy ?? base.side.local, head.side.copy ?? head.side.local, signal)
      this.#publication(plan, head.side.copy)
      return plan
    }
    record.login = plan.session.login
    await this.#remote(gh, session, state, record, signal)
    return plan
  }

  #stop(plan: PrPlan, problem: string): PrPlan { plan.problem = problem; return plan }

  /** Remotos que son de GitHub.com sin lugar a dudas, por la dirección que Git usaría de verdad. */
  async #remotes(session: RepoSession, state: RepoState): Promise<PrChoice[]> {
    const slugOf = this.options.slugOf ?? githubSlug
    const out: PrChoice[] = []
    for (const { name } of state.remotes) {
      const config = await inspectRemote(session.runner, session.repo, session.policy, name).catch(() => null)
      const repo = config && slugOf(config.fetchUrl)
      // Si lee de un sitio y escribe en otro, no hay una respuesta única a «qué repositorio es».
      if (repo && config.pushUrl !== null && slugOf(config.pushUrl) !== null && sameSlug(slugOf(config.pushUrl)!, repo)) out.push({ remote: name, repo })
    }
    return out
  }

  async #session(gh: GhLauncher, signal: AbortSignal): Promise<GithubSession> {
    try {
      const { status, body } = await this.options.cli.api(gh, 'GET', 'user', undefined, signal)
      const login = str(body, 'login')
      if (status === 200 && login) return { state: 'ready', login }
      if (status === 401) return { state: 'no-session' }
      return { state: 'error', reason: `GitHub no ha dicho qué cuenta es (HTTP ${status}).` }
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') throw error
      return error instanceof AppError && error.code === 'GH_MISSING' ? { state: 'no-cli' } : { state: 'error', reason: error instanceof AppError ? error.message : 'GitHub CLI no ha respondido.' }
    }
  }

  /** Todo lo que sale de GitHub: permisos, puntas publicadas, PR abierta y la comparación entre lo publicado. */
  async #remote(gh: GhLauncher, session: RepoSession, state: RepoState, record: PrRecord, signal: AbortSignal): Promise<void> {
    const { plan } = record
    const [base, head] = [plan.base!, plan.head!]
    const get = (endpoint: string): Promise<{ status: number; body: unknown }> => this.options.cli.api(gh, 'GET', endpoint, undefined, signal)
    const [to, from] = await Promise.all([get(`repos/${base.repo}`), plan.fork ? get(`repos/${head.repo}`) : null])
    for (const [side, r] of [[base, to], [head, from ?? to]] as const) {
      const name = str(r.body, 'full_name')
      if (r.status !== 200 || !name) { plan.problem = `${record.login} no puede ver ${side.repo} en GitHub, o no existe.`; return }
      // Un repositorio renombrado contesta con su nombre nuevo. Se usa ese, y se enseña.
      if (!sameSlug(name, side.repo)) plan.notes.push(`${side.repo} se llama ahora ${name}.`)
      side.repo = name
    }
    record.base!.repo = base.repo; record.head!.repo = head.repo
    plan.fork = !sameSlug(base.repo, head.repo)
    if (plan.fork && from && network(to.body) !== network(from.body)) { plan.problem = `${head.repo} no es un fork de ${base.repo} ni al revés: GitHub no admite una PR entre ellos.`; return }
    plan.defaultBranch = str(to.body, 'default_branch')
    if (field(to.body, 'archived') === true) { plan.problem = `${base.repo} está archivado y no admite PR.`; return }

    const [baseSha, headSha] = await Promise.all([tip(get, base), tip(get, head)])
    base.published = baseSha; head.published = headSha
    record.base!.sha = baseSha; record.head!.sha = headSha
    if (baseSha === null) { plan.problem = `${base.branch} no existe en ${base.repo}. Publícala antes o elige otro destino.`; return }
    if (base.local !== baseSha) plan.notes.push(await this.#drift(session, base, baseSha))
    this.#publication(plan, headSha)
    if (headSha === null) return
    await this.#relate(session, plan, headSha)

    const open = await this.#existing(gh, record, signal)
    if (open) { plan.existing = { number: open.number, draft: open.draft, title: open.title }; record.existing = open.url }
    plan.compare = await this.#localCompare(session, state, baseSha, headSha, signal) ?? await remoteCompare(get, base, head, plan.fork)
    if (plan.compare?.total === 0) plan.problem = `${base.branch} ya contiene todo lo publicado de ${head.branch}. GitHub no crea una PR sin commits.`
  }

  /** ¿Hace falta publicar? Solo se ofrece para una rama local, a su propio nombre, y nunca a la rama que recibe la PR. */
  #publication(plan: PrPlan, published: string | null): void {
    const head = plan.head!
    if (!head.ref.startsWith('refs/heads/') || published === head.local) return
    plan.publish = { status: published === null ? 'absent' : 'different', commits: null, remote: head.remote, branch: head.ref.slice(11), destination: head.branch }
  }
  async #relate(session: RepoSession, plan: PrPlan, published: string): Promise<void> {
    const { publish } = plan
    if (!publish) return
    const { local, branch, repo } = plan.head!
    const counts = await count(session, published, local)
    if (!counts) { plan.publish = null; plan.notes.push(`${branch} tiene en ${repo} commits que este clon no conoce. Haz Fetch para ver qué son; la PR llevará lo que hay en GitHub.`); return }
    const [behind, ahead] = counts
    publish.commits = ahead
    if (behind > 0) {
      plan.publish = null
      plan.notes.push(ahead > 0 ? `${branch} ha divergido: tienes ${ahead} sin publicar y GitHub ${behind} que no tienes. La PR llevará lo que hay en GitHub.` : `GitHub tiene ${behind === 1 ? 'un commit' : `${behind} commits`} de ${branch} que tu copia no tiene. La PR los llevará.`)
    }
  }
  async #drift(session: RepoSession, base: PrSide, sha: string): Promise<string> {
    const counts = await count(session, base.local, sha)
    const short = sha.slice(0, 8)
    if (!counts) return `${base.branch} está en GitHub en ${short}, un commit que este clon todavía no tiene. La comparación usa lo publicado.`
    const [mine, theirs] = counts
    const has = theirs > 0 && `tiene ${theirs === 1 ? 'un commit' : `${theirs} commits`} que tu copia no tiene`
    const lacks = mine > 0 && `no tiene ${mine === 1 ? 'uno' : `${mine}`} de los tuyos`
    return `${base.branch} no es igual en GitHub (${short}) que aquí (${base.local.slice(0, 8)}): ${[has, lacks].filter(Boolean).join(' y ')}. La comparación usa lo publicado.`
  }

  async #localCompare(session: RepoSession, state: RepoState, base: string, head: string, signal: AbortSignal): Promise<PrCompare | null> {
    try {
      const c = await compareEnds(session.runner, session.repo, state, base, head, signal)
      return { total: c.sourceOnly.total, commits: c.sourceOnly.rows.slice(0, 100).map(({ oid, subject }) => ({ oid, subject })), from: 'clone', base, head }
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') throw error
      return null
    }
  }

  async #existing(gh: GhLauncher, { base, head }: Pick<PrRecord, 'base' | 'head'>, signal?: AbortSignal): Promise<Found | null> {
    const owner = head!.repo.split('/')[0]!
    const query = `state=open&per_page=50&head=${encodeURIComponent(`${owner}:${head!.branch}`)}&base=${encodeURIComponent(base!.branch)}`
    const { status, body } = await this.options.cli.api(gh, 'GET', `repos/${base!.repo}/pulls?${query}`, undefined, signal)
    if (status !== 200 || !Array.isArray(body)) throw new AppError('GITHUB_REJECTED', `GitHub no ha dejado consultar las PR de ${base!.repo} (HTTP ${status}).`)
    for (const item of body) {
      const pr = readPull(item, base!.repo)
      // El filtro de la API no basta: se exige el par exacto, también el repositorio de origen.
      if (pr && pr.head === head!.branch && pr.base === base!.branch && pr.headRepo !== null && sameSlug(pr.headRepo, head!.repo)) return pr
    }
    return null
  }

  // ── Crear ────────────────────────────────────────────────────────────────

  async create(repoId: string, planId: string, draft: PrDraft, signal?: AbortSignal): Promise<PrCreated> {
    const record = this.#records.get(planId)
    if (record?.repoId !== repoId || record.created || Date.now() - record.createdAt > TTL) throw new AppError('STALE_STATE', 'La revisión ha caducado o ya se ha usado. Mírala otra vez.')
    const { base, head, login, plan } = record
    if (!base?.sha || !head?.sha || !login || plan.problem || plan.existing) throw new AppError('BAD_REQUEST', plan.problem ?? 'Todavía no se puede crear esta PR.')
    if (draft.title.trim() === '') throw new AppError('EMPTY_MESSAGE', 'Escribe un título.')
    const pair = `${base.repo}\n${base.branch}\n${head.repo}\n${head.branch}`.toLowerCase()
    if (this.#sending.has(pair)) throw new AppError('BUSY', 'Esta PR ya se está creando.')
    const gh = this.options.cli.find()
    if (!gh) throw new AppError('GH_MISSING', 'No se encuentra GitHub CLI.')
    this.#sending.add(pair)
    try {
      await this.#unchanged(gh, record, signal)
      // Desde aquí la revisión está gastada: ni un doble clic ni un reintento la vuelven a enviar.
      record.createdAt = 0
      return await this.#send(gh, record, draft, signal)
    } finally {
      this.#sending.delete(pair)
    }
  }

  /** Cuenta, puntas y PR abiertas siguen siendo las que se han enseñado. */
  async #unchanged(gh: GhLauncher, record: PrRecord, signal?: AbortSignal): Promise<void> {
    const get = (endpoint: string): Promise<{ status: number; body: unknown }> => this.options.cli.api(gh, 'GET', endpoint, undefined, signal)
    const [session, base, head, open] = await Promise.all([this.#session(gh, signal ?? new AbortController().signal), tip(get, record.base!), tip(get, record.head!), this.#existing(gh, record, signal)])
    if (session.state !== 'ready' || session.login !== record.login) throw new AppError('STALE_STATE', `La sesión de GitHub CLI ya no es la de ${record.login}. No se ha creado nada: revísalo otra vez.`)
    if (open) throw new AppError('STALE_STATE', `Ya hay una PR abierta para estas ramas: #${open.number}. No se ha creado otra.`)
    if (base !== record.base!.sha || head !== record.head!.sha) throw new AppError('STALE_STATE', `${base !== record.base!.sha ? record.base!.branch : record.head!.branch} ha cambiado en GitHub desde que lo revisaste. No se ha creado nada: míralo otra vez.`)
  }

  async #send(gh: GhLauncher, record: PrRecord, draft: PrDraft, signal?: AbortSignal): Promise<PrCreated> {
    const [base, head] = [record.base!, record.head!]
    const [owner, name] = head.repo.split('/') as [string, string]
    const cross = !sameSlug(base.repo, head.repo)
    const body = {
      title: draft.title.trim(), body: draft.body, head: cross ? `${owner}:${head.branch}` : head.branch, base: base.branch, draft: draft.draft,
      // Dos repositorios de la misma organización no se distinguen solo por el dueño.
      ...(cross && owner.toLowerCase() === base.repo.split('/')[0]!.toLowerCase() ? { head_repo: name } : {})
    }
    let pull: Found | null
    try {
      const { status, body: answer } = await this.options.cli.api(gh, 'POST', `repos/${base.repo}/pulls`, body, signal)
      if (status >= 500) throw new AppError('NETWORK', `GitHub ha fallado al contestar (HTTP ${status}).`)
      if (status !== 201) throw rejected(status, answer, record)
      pull = readPull(answer, base.repo)
      if (!pull) throw new AppError('NETWORK', 'GitHub ha contestado algo que no se entiende.')
    } catch (error) {
      if (!(error instanceof AppError) || !['NETWORK', 'TIMEOUT', 'CANCELLED'].includes(error.code)) throw error
      // Puede haberse creado. Se pregunta una vez, sin la señal ya cancelada, y no se vuelve a enviar.
      pull = await this.#existing(gh, record).catch(() => null)
      if (!pull) throw new AppError('RESULT_UNKNOWN', `${error.code === 'CANCELLED' ? 'Has cancelado mientras se creaba' : 'Se ha perdido la respuesta de GitHub'}. Al preguntar, no consta ninguna PR abierta de ${head.branch} a ${base.branch}, pero puede tardar en aparecer. Compruébalo antes de repetir.`, { cause: error, ...(error.detail ? { detail: error.detail } : {}) })
    }
    record.created = pull.url
    const notes: string[] = []
    if (pull.headSha !== head.sha) notes.push(`${head.branch} se ha movido mientras se creaba: la PR está en ${pull.headSha?.slice(0, 8) ?? 'otro commit'}, no en ${head.sha!.slice(0, 8)}.`)
    if (pull.baseSha !== base.sha) notes.push(`${base.branch} se ha movido mientras se creaba: ahora está en ${pull.baseSha?.slice(0, 8) ?? 'otro commit'}.`)
    if (pull.draft !== draft.draft) notes.push(pull.draft ? 'GitHub la ha dejado como borrador.' : 'GitHub no la ha dejado como borrador.')
    if (pull.head !== head.branch || pull.base !== base.branch) notes.push(`GitHub dice que va de ${pull.head} a ${pull.base}. Revísala.`)
    return { planId: record.plan.planId, number: pull.number, url: pull.url, draft: pull.draft, repo: base.repo, notes }
  }

  /** La interfaz elige qué abrir, no la dirección. Todas empiezan por https://github.com/ y se montan aquí. */
  open(repoId: string, planId: string, what: 'pr' | 'compare' | 'cli'): null {
    if (what === 'cli') { this.options.openExternal('https://cli.github.com/'); return null }
    const record = this.#records.get(planId)
    if (record?.repoId !== repoId) throw new AppError('STALE_STATE', 'La revisión ha caducado. Mírala otra vez.')
    const url = what === 'pr' ? (record.created ?? record.existing) : record.base && record.head ? compareUrl(record.base, record.head) : null
    if (!url?.startsWith('https://github.com/')) throw new AppError('NOT_FOUND', 'No hay ninguna página que abrir.')
    this.options.openExternal(url)
    return null
  }
}

// ── Qué remoto y qué rama ──────────────────────────────────────────────────

interface Picked { side: PrSide | null; choices: PrChoice[] }
const oidOf = (state: RepoState, ref: string): string | null => state.refs.find((r) => r.ref === ref)?.oid ?? null
function side(state: RepoState, ref: string, choice: PrChoice, branch: string): PrSide {
  return { ref, label: ref.replace(/^refs\/(heads|remotes)\//, ''), remote: choice.remote, repo: choice.repo, branch, local: oidOf(state, ref)!, copy: oidOf(state, `refs/remotes/${choice.remote}/${branch}`) }
}
/** Una rama remota ya dice su remoto. Se busca el más largo: un remoto puede llevar barras en el nombre. */
function ofRemote(remotes: PrChoice[], ref: string): { choice: PrChoice; branch: string } | null {
  const choice = remotes.filter((r) => ref.startsWith(`refs/remotes/${r.remote}/`)).sort((a, b) => b.remote.length - a.remote.length)[0]
  return choice ? { choice, branch: ref.slice(`refs/remotes/${choice.remote}/`.length) } : null
}
function pickBase(state: RepoState, remotes: PrChoice[], ref: string, chosen: string | null): Picked {
  if (ref.startsWith('refs/remotes/')) { const own = ofRemote(remotes, ref); return { side: own && side(state, ref, own.choice, own.branch), choices: own ? [own.choice] : remotes } }
  const follows = upstreamOf(state.refs.find((r) => r.ref === ref), () => true)
  const name = ref.slice(11)
  const branchOn = (c: PrChoice): string => (follows?.remote === c.remote && follows.remoteRef.startsWith('refs/heads/') ? follows.remoteRef.slice(11) : name)
  const choice = remotes.find((r) => r.remote === chosen) ?? remotes.find((r) => r.remote === follows?.remote) ?? (remotes.length === 1 ? remotes[0] : undefined)
  return { side: choice ? side(state, ref, choice, branchOn(choice)) : null, choices: remotes }
}
function pickHead(state: RepoState, remotes: PrChoice[], ref: string, chosen: string | null, base: PrSide | null): Picked {
  if (ref.startsWith('refs/remotes/')) { const own = ofRemote(remotes, ref); return { side: own && side(state, ref, own.choice, own.branch), choices: own ? [own.choice] : remotes } }
  const follows = upstreamOf(state.refs.find((r) => r.ref === ref), () => true)
  const name = ref.slice(11)
  const branchOn = (c: PrChoice): string => {
    const followed = follows?.remote === c.remote && follows.remoteRef.startsWith('refs/heads/') ? follows.remoteRef.slice(11) : null
    // `git switch -c nueva origin/main` deja a la rama siguiendo main. Publicarla ahí la metería en el destino sin revisar.
    return followed === null || (base && sameSlug(c.repo, base.repo) && followed === base.branch) ? name : followed
  }
  const published = remotes.filter((r) => oidOf(state, `refs/remotes/${r.remote}/${name}`) !== null)
  const followed = remotes.find((r) => r.remote === follows?.remote)
  const choice = remotes.find((r) => r.remote === chosen) ?? (followed && branchOn(followed) !== name ? followed : undefined) ?? (published.length === 1 ? published[0] : undefined) ?? (published.length === 0 ? followed : undefined) ?? (remotes.length === 1 ? remotes[0] : undefined)
  return { side: choice ? side(state, ref, choice, branchOn(choice)) : null, choices: remotes }
}

// ── Leer lo que contesta GitHub ────────────────────────────────────────────

type Get = (endpoint: string) => Promise<{ status: number; body: unknown }>
/** Repositorio del que cuelgan todos los forks de una red. */
const network = (repo: unknown): string => (str(repo, 'source', 'full_name') ?? str(repo, 'full_name') ?? '').toLowerCase()

async function tip(get: Get, { repo, branch }: { repo: string; branch: string }): Promise<string | null> {
  const { status, body } = await get(`repos/${repo}/git/ref/heads/${encodePath(branch)}`)
  if (status === 404 || status === 409) return null
  const sha = str(body, 'object', 'sha')
  if (status !== 200 || !sha || !SHA.test(sha) || str(body, 'ref') !== `refs/heads/${branch}`) throw new AppError('GITHUB_REJECTED', `GitHub no ha dicho dónde está ${branch} en ${repo} (HTTP ${status}).`)
  return sha
}
async function remoteCompare(get: Get, base: PrSide, head: PrSide, fork: boolean): Promise<PrCompare | null> {
  const from = fork ? encodeURIComponent(forkBranch(base.repo, head)) : head.published!
  const { status, body } = await get(`repos/${base.repo}/compare/${base.published!}...${from}?per_page=100`)
  const total = field(body, 'ahead_by')
  const rows = field(body, 'commits')
  if (status !== 200 || typeof total !== 'number' || !Array.isArray(rows)) return null
  return { total, commits: rows.map((c: unknown) => ({ oid: str(c, 'sha') ?? '', subject: (str(c, 'commit', 'message') ?? '').split('\n')[0]! })).reverse(), from: 'github', base: base.published!, head: head.published! }
}

interface Found { number: number; url: string; draft: boolean; title: string; head: string | null; headRepo: string | null; headSha: string | null; base: string | null; baseSha: string | null }
/** El enlace no se copia de la respuesta: se monta con el repositorio revisado y el número, y tiene que coincidir. */
function readPull(item: unknown, repo: string): Found | null {
  const number = field(item, 'number')
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return null
  const url = `https://github.com/${repo}/pull/${number}`
  if (str(item, 'html_url')?.toLowerCase() !== url.toLowerCase()) return null
  return {
    number, url, draft: field(item, 'draft') === true, title: str(item, 'title') ?? '', head: str(item, 'head', 'ref'), headRepo: str(item, 'head', 'repo', 'full_name'), headSha: str(item, 'head', 'sha'),
    base: str(item, 'base', 'ref'), baseSha: str(item, 'base', 'sha')
  }
}
function rejected(status: number, body: unknown, { base, login }: PrRecord): AppError {
  const errors = field(body, 'errors')
  const said = [str(body, 'message'), ...(Array.isArray(errors) ? errors.map((e: unknown) => (typeof e === 'string' ? e : str(e, 'message'))) : [])].filter((m): m is string => Boolean(m)).join('\n').slice(0, 2000)
  const detail = said === '' ? {} : { detail: said }
  if (status === 401) return new AppError('GITHUB_AUTH', 'GitHub no acepta la sesión de GitHub CLI. Vuelve a iniciarla.', detail)
  if (/already exists/i.test(said)) return new AppError('STALE_STATE', 'GitHub dice que ya hay una PR abierta para estas ramas. No se ha creado otra.', detail)
  if (status === 403 || status === 404) return new AppError('GITHUB_REJECTED', `${login} no tiene permiso para crear PR en ${base!.repo}, o la sesión no lo incluye. No se ha creado nada.`, detail)
  return new AppError('GITHUB_REJECTED', 'GitHub no ha aceptado la PR. No se ha creado nada.', detail)
}
/** Commits que solo tiene cada uno, o null si alguno no está en este clon. */
async function count(session: RepoSession, a: string, b: string): Promise<[number, number] | null> {
  const r = await session.runner.run({ cwd: session.repo.root, quiet: true, args: ['rev-list', '--left-right', '--count', `${a}...${b}`, '--'] })
  return r.code === 0 ? (r.stdout.toString('utf8').trim().split('\t').map(Number) as [number, number]) : null
}
