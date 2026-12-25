import type { AzureOption, AzureSource, TaskChange, TaskDraft, TaskField, TaskTypes } from '../../shared/types'
import { AppError } from '../git/app-error'
import { safeDetail } from '../git/redact'
import type { AzureCli } from './az'
import { isOrg, isProject } from './azure-remote'
import { comment, field, list, num, sameText, str, type ListQuery, type RemoteDetail, type RemoteList, type RemoteRow, type TaskProviderApi, type Written } from './provider'
import { htmlToText, isRich, textToHtml } from './text'

const FIELDS = ['System.Id', 'System.Title', 'System.State', 'System.WorkItemType', 'System.AssignedTo', 'System.ChangedDate', 'System.TeamProject', 'System.AreaPath']
const MAX_QUERY = 1000
const API = '7.1'
const PATCH = 'application/json-patch+json'
/** Los pone Azure o los pone Trama: no se preguntan al crear. */
const GIVEN = /^System\.(Id|Rev|Title|State|Reason|WorkItemType|TeamProject|NodeName|Area(Id|Path|Level\d)|Iteration(Id|Path|Level\d)|CreatedBy|CreatedDate|ChangedBy|ChangedDate|AuthorizedAs|AuthorizedDate|RevisedDate|PersonId|Watermark|CommentCount|IsDeleted|Parent|BoardColumn|BoardColumnDone|BoardLane|HasDone)$/i

interface Kinds { types: TypeInfo[]; projectId: string | null }
interface TypeInfo { name: string; states: { name: string; closed: boolean }[]; moves: Map<string, string[]>; required: TaskField[] }

/** Un literal de WIQL. Es un lenguaje de consulta: lo único que hay que escapar es la comilla. */
export const wiql = (text: string): string => {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError('BAD_REQUEST', 'Hay un carácter que Azure no admite en una consulta.')
  return `'${text.replaceAll("'", "''")}'`
}

/**
 * Azure Boards con la sesión de `az`. El proyecto manda: tipos, estados y campos obligatorios se preguntan, porque cada
 * proceso tiene los suyos. Lo que Trama sabe hacer aquí es lo que `az` permite; lo que no, se dice.
 */
export class AzureTasks implements TaskProviderApi<AzureSource> {
  readonly #types = new Map<string, { at: number; kinds: Kinds }>()
  constructor(private readonly az: AzureCli) {}

  #check(source: AzureSource): void { if (!isOrg(source.org) || !isProject(source.project)) throw new AppError('BAD_REQUEST', 'La organización o el proyecto de Azure no son válidos.') }
  localAccount(): Promise<string | null> { return this.az.find().state === 'ready' ? this.az.localAccount() : Promise.resolve(null) }
  /** `az` no tiene una orden para «quién soy» en Azure DevOps. Se usa la cuenta de `az login`; con un token personal no se sabe. */
  account(): Promise<string | null> { return this.localAccount() }

  async #typeInfo(source: AzureSource, signal: AbortSignal): Promise<TypeInfo[]> {
    const { types, projectId } = await this.#kinds(source, signal)
    // Mismo nombre y otro proyecto: lo asociado aquí no era suyo.
    if (source.stableId && projectId && projectId !== source.stableId.toLowerCase()) throw new AppError('REPO_REPLACED', `${source.project} es ahora otro proyecto de ${source.org}. Vuelve a elegir el origen.`)
    return types
  }
  async #kinds(source: AzureSource, signal: AbortSignal): Promise<Kinds> {
    const key = `${source.org}/${source.project}`.toLowerCase()
    const known = this.#types.get(key)
    if (known && Date.now() - known.at < 10 * 60_000) return known.kinds
    const answer = await this.az.invoke(source.org, { area: 'wit', resource: 'workItemTypes', route: { project: source.project }, version: API }, signal)
    const types = list(answer, 'value').filter((t) => field(t, 'isDisabled') !== true).flatMap((t): TypeInfo[] => {
      const name = str(t, 'name')
      if (!name) return []
      const states = list(t, 'states').flatMap((s) => { const n = str(s, 'name'); return n ? [{ name: n, closed: /^(completed|removed)$/i.test(str(s, 'category') ?? '') }] : [] })
      const moves = new Map(Object.entries((field(t, 'transitions') ?? {}) as Record<string, unknown>).map(([from, to]) => [from, (Array.isArray(to) ? to : []).flatMap((x) => str(x, 'to') ?? [])]))
      const required = [...list(t, 'fields'), ...list(t, 'fieldInstances')].flatMap((f): TaskField[] => {
        const id = str(f, 'referenceName')
        return id && field(f, 'alwaysRequired') === true && !GIVEN.test(id) && !str(f, 'defaultValue') ? [{ id, name: str(f, 'name') ?? id, help: str(f, 'helpText'), options: list(f, 'allowedValues').filter((v): v is string => typeof v === 'string') }] : []
      })
      return [{ name, states, moves, required: required.filter((f, i) => required.findIndex((o) => o.id === f.id) === i) }]
    })
    // El identificador del proyecto solo aparece en la dirección de cada tipo.
    const projectId = list(answer, 'value').map((t) => /\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/_apis\/wit\//i.exec(str(t, 'url') ?? '')?.[1]?.toLowerCase()).find(Boolean) ?? null
    const kinds = { types, projectId }
    this.#types.set(key, { at: Date.now(), kinds })
    return kinds
  }

  async list(source: AzureSource, q: ListQuery, signal: AbortSignal): Promise<RemoteList> {
    this.#check(source)
    let note: string | null = null
    // Sin los tipos se puede listar igual. Lo que no se sabe es qué estados son de los terminados.
    const [local, types] = await Promise.all([this.localAccount(), this.#typeInfo(source, signal).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'AZURE_REJECTED') { note = 'Azure no ha dicho qué estados son de tareas terminadas: se enseñan todas.'; return [] as TypeInfo[] }
      throw error
    })])
    const items = source.query ? await this.#saved(source, signal) : await this.#wiql(source, q, types, signal)
    // Lo que Azure entiende por «yo» manda. Si no es la cuenta de `az login`, hay un token personal de otra persona.
    const mine = q.mine && !source.query ? [...new Set(items.flatMap((i) => str(i, 'fields', 'System.AssignedTo', 'uniqueName')?.toLowerCase() ?? []))] : []
    const account = mine.length === 1 ? (local === null || local === mine[0] ? local : null) : local
    const rows = items.flatMap((i) => { const row = this.#row(source, i, types, account); return row ? [row] : [] })
      .filter((r) => q.state === 'all' || r.open === null || r.open === (q.state === 'open'))
      .map((r) => (q.mine && !source.query ? { ...r, mine: true } : r))
      // Una consulta guardada no se puede reescribir con «mías»: se filtra aquí, y sin saber la cuenta no se puede.
      .filter((r) => !q.mine || r.mine === true)
    if (source.query && q.mine && account === null) note = 'Azure CLI no dice qué cuenta es la tuya, así que no se sabe cuáles de esta consulta son tuyas.'
    const cut = items.length >= MAX_QUERY
    if (cut) note = `Azure CLI devuelve ${MAX_QUERY} como mucho. Acota por equipo o por área para verlas todas.`
    return { account, rows: rows.slice(0, q.limit), more: rows.length > q.limit, note, stableId: this.#types.get(`${source.org}/${source.project}`.toLowerCase())?.kinds.projectId ?? source.stableId }
  }
  #scope(source: AzureSource): string {
    // El nombre y no `@project`: `az boards query` no pasa el proyecto a la consulta, y Azure rechazaría la macro.
    const areas = source.areas.map((a) => `[System.AreaPath] ${a.children ? 'UNDER' : '='} ${wiql(a.path)}`)
    return `[System.TeamProject] = ${wiql(source.project)}${areas.length > 0 ? ` AND (${areas.join(' OR ')})` : ''}`
  }
  async #wiql(source: AzureSource, q: ListQuery, types: TypeInfo[], signal: AbortSignal): Promise<unknown[]> {
    // Un mismo nombre puede ser final en un tipo y no en otro: solo se descarta aquí lo que no deja dudas, y después se mira fila a fila.
    const all = types.flatMap((t) => t.states)
    const closed = [...new Set(all.filter((s) => s.closed).map((s) => s.name))]
    const surely = closed.filter((name) => all.every((s) => s.name !== name || s.closed))
    const pick = (names: string[], not = ''): string => (names.length > 0 ? ` AND [System.State] ${not}IN (${names.map(wiql).join(', ')})` : '')
    const state = q.state === 'open' ? pick(surely, 'NOT ') : q.state === 'closed' ? pick(closed) : ''
    const text = `SELECT ${FIELDS.map((f) => `[${f}]`).join(', ')} FROM WorkItems WHERE ${this.#scope(source)}${q.mine ? ' AND [System.AssignedTo] = @Me' : ''}${state} ORDER BY [System.ChangedDate] DESC`
    return this.#query(source, [['wiql', text]], signal)
  }
  async #saved(source: AzureSource, signal: AbortSignal): Promise<unknown[]> {
    const items = await this.#query(source, [['id', source.query!.id]], signal)
    // La consulta trae las columnas que alguien eligió. Si faltan las que hacen falta, se piden por identificador.
    if (items.every((i) => FIELDS.slice(1, 4).every((f) => str(i, 'fields', f) !== null))) return items
    const ids = items.flatMap((i) => num(i, 'id') ?? []).slice(0, MAX_QUERY)
    const order = new Map(ids.map((id, i) => [id, i]))
    const full = await this.#query(source, [['wiql', `SELECT ${FIELDS.map((f) => `[${f}]`).join(', ')} FROM WorkItems WHERE [System.Id] IN (${ids.join(', ')})`, 'hide']], signal)
    return full.sort((a, b) => (order.get(num(a, 'id') ?? -1) ?? 0) - (order.get(num(b, 'id') ?? -1) ?? 0))
  }
  async #query(source: AzureSource, options: [string, string, 'hide'?][], signal: AbortSignal): Promise<unknown[]> {
    const answer = await this.az.ask(source.org, ['boards', 'query'], [...options, ['project', source.project]], signal)
    if (answer === null) return []
    if (!Array.isArray(answer)) throw new AppError('NETWORK', 'Azure ha contestado algo que no se entiende.')
    return answer
  }

  #row(source: AzureSource, item: unknown, types: TypeInfo[], account: string | null): RemoteRow | null {
    const number = num(item, 'id') ?? num(item, 'fields', 'System.Id')
    if (number === null) return null
    const f = (name: string): string | null => str(item, 'fields', name)
    const who = field(item, 'fields', 'System.AssignedTo')
    const unique = str(who, 'uniqueName') ?? (typeof who === 'string' ? (/<([^>]+)>/.exec(who)?.[1] ?? null) : null)
    const person = str(who, 'displayName') ?? (typeof who === 'string' ? who.replace(/\s*<[^>]+>$/, '') : null)
    const [type, state] = [f('System.WorkItemType'), f('System.State') ?? '']
    const closed = types.find((t) => t.name === type)?.states.find((s) => s.name === state)?.closed
    return {
      key: azureKey(source.org, number), provider: 'azure', ref: `AB#${number}`, number, title: f('System.Title') ?? '(sin título)', type, state: state || 'Sin estado', open: closed === undefined ? null : !closed,
      people: person ? [person] : [], mine: !who ? false : account && unique ? unique.toLowerCase() === account.toLowerCase() : null, place: f('System.TeamProject') ?? source.project, updatedAt: f('System.ChangedDate')
    }
  }

  async #show(source: AzureSource, number: number, signal: AbortSignal): Promise<unknown> {
    const item = await this.az.ask(source.org, ['boards', 'work-item', 'show'], [['id', String(number)], ['expand', 'all']], signal)
    if (num(item, 'id') !== number || num(item, 'rev') === null) throw new AppError('NETWORK', 'Azure ha contestado algo que no se entiende.')
    return item
  }
  async detail(source: AzureSource, number: number, signal: AbortSignal): Promise<RemoteDetail> {
    this.#check(source)
    const notes: string[] = []
    const [account, item, types] = await Promise.all([this.localAccount(), this.#show(source, number, signal), this.#typeInfo(source, signal).catch(() => [] as TypeInfo[])])
    const project = str(item, 'fields', 'System.TeamProject') ?? source.project
    const answers = isProject(project) ? await this.#comments(source.org, project, number, signal).catch((error: unknown) => { if (error instanceof AppError && error.code === 'CANCELLED') throw error; notes.push('No se han podido leer los comentarios.'); return null }) : null
    const row = this.#row(source, item, types, account)!
    const info = types.find((t) => t.name === row.type)
    const steps = str(item, 'fields', 'Microsoft.VSTS.TCM.ReproSteps')
    const description = str(item, 'fields', 'System.Description')
    const body = description ?? steps ?? ''
    // Azure guarda cada campo en HTML o en Markdown y lo dice aparte.
    const markdown = str(item, 'multilineFieldsFormat', 'System.Description')?.toLowerCase() === 'markdown'
    const all = info?.states.map((s) => s.name) ?? []
    const value = (name: string, id: string): { name: string; value: string }[] => { const v = field(item, 'fields', id); return typeof v === 'string' || typeof v === 'number' ? [{ name, value: String(v) }] : [] }
    return {
      row, body: markdown ? body : htmlToText(body), richBody: (description === null && steps !== null) || (!markdown && isRich(body)), account, revision: String(num(item, 'rev')),
      comments: answers?.rows ?? [], commentsTotal: answers?.total ?? num(item, 'fields', 'System.CommentCount') ?? 0,
      moves: (info?.moves.get(row.state) ?? all).filter((s) => s !== row.state && (all.length === 0 || all.includes(s))),
      // Azure no dice por adelantado qué te deja hacer. Se intenta, y si no, lo cuenta él.
      can: { edit: true, comment: true, assign: true, move: all.length > 1 },
      fields: [...value('Área', 'System.AreaPath'), ...value('Iteración', 'System.IterationPath'), ...value('Prioridad', 'Microsoft.VSTS.Common.Priority'), ...value('Etiquetas', 'System.Tags')],
      notes: [...notes, ...(types.length === 0 ? ['Azure no ha dicho qué estados admite este tipo: desde Trama no se puede cambiar.'] : [])]
    }
  }
  async #comments(org: string, project: string, number: number, signal: AbortSignal): Promise<{ rows: ReturnType<typeof comment>[]; total: number }> {
    const answer = await this.az.invoke(org, { area: 'wit', resource: 'comments', route: { project, workItemId: String(number) }, query: { '$top': '30', order: 'desc' }, version: `${API}-preview` }, signal)
    const rows = list(answer, 'comments').map((c) => comment(str(c, 'createdBy', 'displayName'), str(c, 'createdDate'), str(c, 'format')?.toLowerCase() === 'markdown' ? (str(c, 'text') ?? '') : htmlToText(str(c, 'text') ?? '')))
    return { rows: rows.reverse(), total: num(answer, 'totalCount') ?? rows.length }
  }

  async types(source: AzureSource, signal: AbortSignal): Promise<TaskTypes> {
    this.#check(source)
    const [account, types] = await Promise.all([this.localAccount(), this.#typeInfo(source, signal)])
    // Los tipos internos de pruebas y revisiones no son tareas que se creen a mano.
    return { account, types: types.filter((t) => !/^(Test |Shared |Code Review|Feedback)/.test(t.name)).map(({ name, required }) => ({ name, required })) }
  }

  async create(source: AzureSource, draft: TaskDraft, signal: AbortSignal, sending: () => void): Promise<Written> {
    this.#check(source)
    if (!draft.type || !isProject(draft.type)) throw new AppError('BAD_REQUEST', 'Elige el tipo de tarea.')
    const set = (name: string, value: string): unknown => ({ op: 'add', path: `/fields/${name}`, value })
    for (const id of Object.keys(draft.fields)) if (!/^[A-Za-z][\w-]*(\.[\w-]+)+$/.test(id)) throw new AppError('BAD_REQUEST', 'Hay un campo que no es de Azure.')
    // Con un área elegida, nace en ella: si no, no saldría en esta misma lista.
    const area = source.query === null && source.areas.length === 1 ? [set('System.AreaPath', source.areas[0]!.path)] : []
    sending()
    const item = await this.az.invoke(source.org, {
      area: 'wit', resource: 'workItems', route: { project: source.project, type: draft.type }, method: 'POST', version: API, media: PATCH,
      body: [set('System.Title', draft.title), ...(draft.body.trim() ? [set('System.Description', textToHtml(draft.body))] : []), ...area, ...Object.entries(draft.fields).filter(([, v]) => v.trim()).map(([k, v]) => set(k, v))]
    }, signal)
    const number = num(item, 'id')
    if (number === null) throw new AppError('NETWORK', 'Azure ha contestado algo que no se entiende.')
    if (!draft.mine) return { number, notes: [] }
    try { await this.#assign(source.org, number, true, signal); return { number, notes: [] } } catch (error) {
      return { number, notes: [`Está creada, pero no se ha podido asignar: ${error instanceof AppError ? error.message : 'Azure no ha contestado.'}`] }
    }
  }
  async comment(source: AzureSource, number: number, text: string, signal: AbortSignal, sending: () => void): Promise<Written> {
    this.#check(source)
    const project = str(await this.#show(source, number, signal), 'fields', 'System.TeamProject') ?? source.project
    if (!isProject(project)) throw new AppError('BAD_REQUEST', 'El proyecto de esa tarea tiene un nombre que Trama no sabe usar.')
    sending()
    const answer = await this.az.invoke(source.org, { area: 'wit', resource: 'comments', route: { project, workItemId: String(number) }, method: 'POST', version: `${API}-preview`, body: { text: textToHtml(text) } }, signal)
    if (num(answer, 'id') === null && num(answer, 'workItemId') === null) throw new AppError('NETWORK', 'Azure ha contestado algo que no se entiende.')
    return { number, notes: [] }
  }

  async #assign(org: string, number: number, me: boolean, signal: AbortSignal): Promise<unknown> {
    return this.az.ask(org, ['boards', 'work-item', 'update'], [['id', String(number)], ['assigned-to', me ? 'me' : '']], signal)
  }
  async change(source: AzureSource, number: number, revision: string, change: TaskChange, signal: AbortSignal, sending: () => void): Promise<Written> {
    this.#check(source)
    const changed = (): AppError => new AppError('TASK_CHANGED', `AB#${number} ha cambiado en Azure desde que la abriste. No se ha guardado nada.`)
    const rev = Number(revision)
    if (!Number.isInteger(rev) || rev < 1) throw new AppError('BAD_REQUEST', 'Falta la revisión.')
    if (change.kind === 'assign') {
      // Solo toca un campo, y `me` lo resuelve Azure. La orden no admite revisión: se compara antes y después.
      if (num(await this.#show(source, number, signal), 'rev') !== rev) throw changed()
      sending()
      const after = await this.#assign(source.org, number, change.me, signal)
      return { number, notes: (num(after, 'rev') ?? rev + 1) > rev + 1 ? ['Alguien más la ha cambiado a la vez. Revísala.'] : [] }
    }
    const set = (name: string, value: string): unknown => ({ op: 'add', path: `/fields/${name}`, value })
    const operations = change.kind === 'move' ? [set('System.State', change.state)] : [set('System.Title', change.title), ...(change.body === null ? [] : [set('System.Description', await this.#asStored(source, number, change.body, signal))])]
    // `az devops invoke` no llega a la ruta de una tarea por su número, y `work-item update` no sabe comprobar la revisión. La
    // edición por lotes sí se puede invocar y admite `test`: Azure compara y escribe en un solo paso.
    sending()
    const answer = await this.az.invoke(source.org, {
      area: 'wit', resource: 'batch', method: 'PATCH', version: API,
      body: [{ method: 'PATCH', uri: `/_apis/wit/workitems/${number}?api-version=${API}`, headers: { 'Content-Type': PATCH }, body: [{ op: 'test', path: '/rev', value: rev }, ...operations] }]
    }, signal)
    const [first] = list(answer, 'value')
    const code = num(first, 'code')
    if (code === 200) return { number, notes: [] }
    if (code === 412 || code === 409) throw changed()
    const said = field(first, 'body')
    let message: string | null = str(said, 'message') ?? str(said, 'value', 'Message')
    if (typeof said === 'string') { try { const inner = JSON.parse(said) as unknown; message = str(inner, 'message') ?? str(inner, 'value', 'Message') ?? said } catch { message = said } }
    if (code === null) throw new AppError('NETWORK', 'Azure ha contestado algo que no se entiende.')
    if (message && /TF26071|changed by someone else|precondition|test operation/i.test(message)) throw changed()
    const detail = message ? safeDetail(message) : undefined
    throw new AppError('AZURE_REJECTED', 'Azure no lo ha aceptado.', detail ? { detail } : {})
  }
  /** El campo se reescribe en el formato que ya tenía. */
  async #asStored(source: AzureSource, number: number, text: string, signal: AbortSignal): Promise<string> {
    const item = await this.#show(source, number, signal)
    return str(item, 'multilineFieldsFormat', 'System.Description')?.toLowerCase() === 'markdown' ? text : textToHtml(text)
  }

  async findCreated(source: AzureSource, draft: TaskDraft, _since: number, signal: AbortSignal): Promise<number | null> {
    const items = await this.#query(source, [['wiql', `SELECT [System.Id], [System.Title] FROM WorkItems WHERE [System.TeamProject] = ${wiql(source.project)} AND [System.CreatedBy] = @Me AND [System.CreatedDate] >= @Today AND [System.Title] = ${wiql(draft.title)} ORDER BY [System.Id] DESC`, 'hide']], signal)
    return num(items[0], 'id')
  }
  async findComment(source: AzureSource, number: number, text: string, since: number, signal: AbortSignal): Promise<boolean> {
    const { rows } = await this.#comments(source.org, source.project, number, signal)
    return rows.some((c) => sameText(c.text, text) && Date.parse(c.at ?? '') >= since - 120_000)
  }
  url(source: AzureSource, number: number): string { return `https://dev.azure.com/${source.org}/${encodeURIComponent(source.project)}/_workitems/edit/${number}` }

  // ── Elegir origen ────────────────────────────────────────────────────────
  async projects(org: string, signal: AbortSignal): Promise<AzureOption[]> {
    return named(list(await this.az.ask(org, ['devops', 'project', 'list'], [['top', '500']], signal), 'value')).filter((p) => isProject(p.name))
  }
  async teams(org: string, project: string, signal: AbortSignal): Promise<AzureOption[]> {
    const answer = await this.az.ask(org, ['devops', 'team', 'list'], [['project', project], ['top', '500']], signal)
    return named(Array.isArray(answer) ? answer : []).filter((t) => isProject(t.name))
  }
  /** Las áreas que ese equipo tiene como suyas. */
  async areas(org: string, project: string, team: string, signal: AbortSignal): Promise<AzureSource['areas']> {
    const answer = await this.az.invoke(org, { area: 'work', resource: 'teamfieldvalues', route: { project, team }, version: API }, signal)
    if (str(answer, 'field', 'referenceName') !== 'System.AreaPath') throw new AppError('AZURE_REJECTED', 'Ese equipo no se organiza por áreas, y Trama no sabe acotar su tablero. Elige una consulta guardada.')
    return list(answer, 'values').flatMap((v) => { const path = str(v, 'value'); return path ? [{ path, children: field(v, 'includeChildren') === true }] : [] })
  }
  /** Consultas guardadas que se pueden usar: solo las planas. `az` no sabe leer las de árbol ni las de vínculos. */
  async queries(org: string, project: string, signal: AbortSignal): Promise<AzureOption[]> {
    const answer = await this.az.invoke(org, { area: 'wit', resource: 'queries', route: { project }, query: { '$depth': '2' }, version: API }, signal)
    const out: AzureOption[] = []
    const walk = (nodes: unknown[]): void => { for (const n of nodes) { const id = str(n, 'id'); const path = str(n, 'path'); if (field(n, 'isFolder') !== true && str(n, 'queryType') === 'flat' && id && /^[0-9a-f-]{36}$/i.test(id) && path) out.push({ id, name: path }); walk(list(n, 'children')) } }
    walk(list(answer, 'value'))
    return out
  }

  // ── Pull requests de Azure Repos ─────────────────────────────────────────
  async pull(org: string, project: string, repo: string, branch: string, signal: AbortSignal): Promise<{ number: number; title: string; body: string; state: string } | null> {
    const answer = await this.az.ask(org, ['repos', 'pr', 'list'], [['project', project], ['repository', repo], ['source-branch', branch], ['status', 'all'], ['top', '10']], signal)
    const pr = (Array.isArray(answer) ? answer : []).find((p) => str(p, 'sourceRefName') === `refs/heads/${branch}`)
    const number = num(pr, 'pullRequestId')
    return number === null ? null : { number, title: str(pr, 'title') ?? '', body: str(pr, 'description') ?? '', state: ({ active: field(pr, 'isDraft') === true ? 'borrador' : 'abierta', completed: 'fusionada', abandoned: 'cerrada' } as Record<string, string>)[str(pr, 'status') ?? ''] ?? 'desconocido' }
  }
  async linked(org: string, pull: number, signal: AbortSignal): Promise<number[]> {
    const answer = await this.az.ask(org, ['repos', 'pr', 'work-item', 'list'], [['id', String(pull)]], signal)
    return (Array.isArray(answer) ? answer : []).flatMap((i) => num(i, 'id') ?? (Number(str(i, 'id')) || []))
  }
  async link(org: string, pull: number, number: number, signal: AbortSignal): Promise<void> {
    await this.az.ask(org, ['repos', 'pr', 'work-item', 'add'], [['id', String(pull)], ['work-items', String(number)]], signal)
  }
  /** Las PR de GitHub que Azure enseña en la tarea. El vínculo lleva el número, pero no el nombre del repositorio. */
  async githubPulls(source: AzureSource, number: number, signal: AbortSignal): Promise<number[]> {
    return list(await this.#show(source, number, signal), 'relations').flatMap((r) => { const m = /^vstfs:\/\/\/GitHub\/PullRequest\/[^%/]+(?:%2F|\/)(\d+)$/i.exec(str(r, 'url') ?? ''); return m ? [Number(m[1])] : [] })
  }
}
const named = (items: unknown[]): AzureOption[] => items.flatMap((i) => { const id = str(i, 'id'); const name = str(i, 'name'); return id && name ? [{ id, name }] : [] }).sort((a, b) => a.name.localeCompare(b.name, 'es'))
export const azureKey = (org: string, number: number): string => `azure:${org.toLowerCase()}#${number}`
