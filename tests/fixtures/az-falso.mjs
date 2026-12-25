/**
 * Azure CLI de mentira, con la extensión azure-devops. Recibe los mismos argumentos que el de verdad y contesta con las
 * mismas formas, pero Azure es un archivo JSON de la prueba. No abre ninguna conexión. Uso: az-falso.mjs <estado.json> …
 * Lo que no conoce lo rechaza: una orden nueva tiene que mirarse antes en la documentación de `az`.
 */
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'

const [file, ...args] = process.argv.slice(2)
const state = JSON.parse(readFileSync(file, 'utf8'))
const save = () => writeFileSync(file, JSON.stringify(state))
const fail = (text) => { process.stderr.write(`ERROR: ${text}\n`); process.exit(1) }
const out = (value) => { if (value !== null && !(Array.isArray(value) && value.length === 0 && emptyIsSilent)) writeFileSync(1, JSON.stringify(value)); process.exit(0) }
let emptyIsSilent = false

const words = []; const opt = {}
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  // El de verdad sustituiría esto por el contenido de un archivo.
  if (/^(?:[^=]*=)?@/.test(a)) fail(`expansión de archivo: ${a}`)
  if (!a.startsWith('--')) { words.push(a); continue }
  const at = a.indexOf('=')
  if (at > 0) { opt[a.slice(2, at)] = a.slice(at + 1); continue }
  const values = []
  while (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) values.push(args[++i])
  opt[a.slice(2)] = values.length > 0 ? values : true
}
const inFile = opt['in-file']
const body = inFile ? JSON.parse(readFileSync(inFile, 'utf8')) : null
appendFileSync(`${file}.log`, `${JSON.stringify({ args, words: words.join(' '), opt, body, inFile: inFile ? { path: inFile, mode: (statSync(inFile).mode & 0o777).toString(8) } : null, cwd: process.cwd(), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(AZURE_|GH_|GITHUB_|GIT_|ANTHROPIC|PYTHON)/.test(k))) })}\n`)

const name = words.join(' ')
const only = (...known) => { for (const k of Object.keys(opt)) if (!['org', 'detect', 'output', ...known].includes(k)) fail(`unrecognized arguments: --${k}`) }
if (opt.output !== 'json') fail('falta --output')
if (name === 'extension list') { only(); out(state.extension === false ? [] : [{ name: 'azure-devops', version: '1.0.13' }]) }
if (name === 'account list') { only('all'); if (opt.all !== true) fail('--all es una opción sin valor'); if (!state.logins?.length) fail("Please run 'az login' to setup account."); out(state.logins.map((user, i) => ({ id: `s${i}`, isDefault: i === 0, user: { name: user, type: 'user' } }))) }

if (state.extension === false) fail(`'${words[0]}' is misspelled or not recognized by the system.`)
if (opt.detect !== 'false') fail('falta --detect=false')
if (!state.logins?.length) fail('Before you can run Azure DevOps commands, you need to run the login command(az login if using AAD/MSA identity else az devops login if using PAT token) to setup credentials.')
if (state.mode === 'sin red') fail("HTTPSConnectionPool(host='dev.azure.com', port=443): Max retries exceeded with url: /_apis (Caused by NameResolutionError(\"Failed to resolve 'dev.azure.com'\"))")
const orgName = /^https:\/\/dev\.azure\.com\/([^/]+)$/.exec(opt.org ?? '')?.[1]
const org = Object.entries(state.orgs).find(([k]) => k.toLowerCase() === orgName?.toLowerCase())?.[1]
if (!org) fail('The resource cannot be found. Operation returned a 404 status code.')
if (org.tarda) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, org.tarda)
const me = org.yo ?? state.logins[0]
if (org.veto?.includes(me)) fail('TF400813: The user is not authorized to access this resource.')
const project = (given) => { const p = org.projects.find((x) => x.name.toLowerCase() === String(given).toLowerCase()); if (!p) fail(`TF200016: The following project does not exist: ${given}. Verify that the name of the project is correct and that the project exists on the specified Azure DevOps Server.`); return p }
const person = (who) => (who ? { displayName: org.people?.[who] ?? who, uniqueName: who } : undefined)
const item = (i, all = true) => ({
  id: i.id, rev: i.rev ?? 1, url: `https://dev.azure.com/${orgName}/_apis/wit/workItems/${i.id}`, ...(i.markdown ? { multilineFieldsFormat: { 'System.Description': 'markdown' } } : {}),
  fields: { 'System.Id': i.id, 'System.Title': i.title, 'System.State': i.state, 'System.WorkItemType': i.type, 'System.TeamProject': i.project, 'System.AreaPath': i.area ?? i.project, 'System.ChangedDate': i.changed ?? '2026-12-20T10:00:00Z', ...(i.who ? { 'System.AssignedTo': person(i.who) } : {}), ...(all ? { ...(i.description ? { 'System.Description': i.description } : {}), 'System.IterationPath': i.project, 'System.CommentCount': (i.comments ?? []).length, ...i.fields } : {}) },
  ...(all && i.relations ? { relations: i.relations } : {})
})
const find = (id) => org.items.find((i) => i.id === Number(id)) ?? fail(`TF401232: Work item ${id} does not exist, or you do not have permissions to read it.`)
const readable = (i) => !(org.oculto ?? []).includes(i.project)
const writable = (i) => { if (state.mode === 'sin permiso') fail('TF237111: The current user does not have permissions to save work items under the specified area path.'); return i }

if (name === 'boards query') {
  only('wiql', 'id', 'project'); project(opt.project); emptyIsSilent = true
  const top = 1000
  if (opt.id) {
    const q = org.queries.find((x) => x.id === opt.id) ?? fail('TF401243: The query does not exist, or you do not have permission to read it.')
    out(org.items.filter((i) => q.items.includes(i.id)).slice(0, top).map((i) => { const v = item(i, false); return q.columns ? { ...v, fields: Object.fromEntries(Object.entries(v.fields).filter(([k]) => q.columns.includes(k))) } : v }))
  }
  const w = opt.wiql
  if (/@project/i.test(w)) fail("TF51005: The query references a field that does not exist. The error is caused by «@project».")
  const literal = (s) => s.slice(1, -1).replaceAll("''", "'")
  const one = (re) => { const m = re.exec(w); return m ? literal(m[1]) : null }
  const many = (re) => { const m = re.exec(w); return m ? [...m[1].matchAll(/'(?:[^']|'')*'/g)].map((x) => literal(x[0])) : null }
  const [team, title, yes, no] = [one(/\[System\.TeamProject\] = ('(?:[^']|'')*')/), one(/\[System\.Title\] = ('(?:[^']|'')*')/), many(/\[System\.State\] IN \(([^)]*)\)/), many(/\[System\.State\] NOT IN \(([^)]*)\)/)]
  const areas = [...w.matchAll(/\[System\.AreaPath\] (UNDER|=) ('(?:[^']|'')*')/g)].map((m) => [m[1], literal(m[2])])
  const ids = /\[System\.Id\] IN \(([\d, ]+)\)/.exec(w)?.[1].split(',').map(Number)
  out(org.items.filter((i) => readable(i) && (team === null || i.project.toLowerCase() === team.toLowerCase()) && (title === null || i.title === title) && (!ids || ids.includes(i.id)) && (!yes || yes.includes(i.state)) && (!no || !no.includes(i.state)) &&
    (areas.length === 0 || areas.some(([op, path]) => { const a = i.area ?? i.project; return a === path || (op === 'UNDER' && a.startsWith(`${path}\\`)) })) && (!w.includes('[System.AssignedTo] = @Me') || i.who === me) && (!w.includes('[System.CreatedBy] = @Me') || i.creator === me))
    .toSorted((a, b) => (b.changed ?? '').localeCompare(a.changed ?? '') || b.id - a.id).slice(0, top).map((i) => item(i, false)))
}
if (name === 'boards work-item show') { only('id', 'expand'); const i = find(opt.id); if (!readable(i)) fail(`TF401232: Work item ${opt.id} does not exist, or you do not have permissions to read it.`); out(item(i)) }
if (name === 'boards work-item update') {
  only('id', 'assigned-to')
  const i = writable(find(opt.id)); i.who = opt['assigned-to'] === 'me' ? me : opt['assigned-to'] || undefined; i.rev = (i.rev ?? 1) + (state.mode === 'cambia a la vez' ? 2 : 1); save(); out(item(i))
}
if (name === 'devops project list') { only('top'); out({ value: org.projects.map((p) => ({ id: p.id, name: p.name })), continuationToken: null }) }
if (name === 'devops team list') { only('project', 'top'); out((project(opt.project).teams ?? []).map((t) => ({ id: t.id, name: t.name }))) }
if (name === 'repos pr list') { only('project', 'repository', 'source-branch', 'status', 'top'); project(opt.project); out((org.pulls ?? []).filter((p) => p.repo === opt.repository && p.branch === opt['source-branch']).map((p) => ({ pullRequestId: p.id, title: p.title, description: p.description ?? '', status: p.status ?? 'active', isDraft: Boolean(p.draft), sourceRefName: `refs/heads/${p.branch}` }))) }
if (name === 'repos pr work-item list' || name === 'repos pr work-item add') {
  only('id', 'work-items')
  const pr = (org.pulls ?? []).find((p) => p.id === Number(opt.id)) ?? fail('TF401180: The requested pull request was not found.')
  pr.linked ??= []
  if (words[3] === 'add' && state.mode !== 'no se asocia') { pr.linked = [...new Set([...pr.linked, Number(opt['work-items'])])]; save() }
  out(pr.linked.map((id) => item(find(id), false)))
}
if (name === 'devops invoke') {
  only('area', 'resource', 'route-parameters', 'query-parameters', 'http-method', 'api-version', 'in-file', 'media-type')
  const pairs = (list) => Object.fromEntries((Array.isArray(list) ? list : []).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]))
  const [route, method, resource] = [pairs(opt['route-parameters']), opt['http-method'], `${opt.area}/${opt.resource}`]
  if (body && opt['media-type'] === undefined) fail('falta --media-type')
  if (resource === 'wit/workItemTypes' && method === 'GET') {
    const p = project(route.project)
    if (state.mode === 'sin tipos') fail('VS403403: permission denied')
    out({ count: p.types.length, value: p.types.map((t) => ({ name: t.name, url: `https://dev.azure.com/${orgName}/${p.id}/_apis/wit/workItemTypes/${encodeURIComponent(t.name)}`, states: t.states.map(([n, category]) => ({ name: n, category })), ...(t.transitions ? { transitions: Object.fromEntries(Object.entries(t.transitions).map(([k, v]) => [k, v.map((to) => ({ to }))])) } : {}), fields: [{ referenceName: 'System.Title', name: 'Title', alwaysRequired: true }, { referenceName: 'System.AreaId', name: 'Area ID', alwaysRequired: true }, ...(t.required ?? []).map((f) => ({ alwaysRequired: true, ...f }))] })) })
  }
  const patch = (i, operations) => {
    for (const o of operations) {
      if (o.op === 'test') { if (o.path !== '/rev' || o.value !== (i.rev ?? 1)) return false; continue }
      const f = o.path.replace('/fields/', '')
      if (f === 'System.Title') i.title = o.value; else if (f === 'System.State') i.state = o.value; else if (f === 'System.Description') i.description = o.value; else if (f === 'System.AreaPath') i.area = o.value; else i.fields = { ...i.fields, [f]: o.value }
    }
    i.rev = (i.rev ?? 1) + 1; i.changed = new Date().toISOString()
    return true
  }
  if (resource === 'wit/workItems' && method === 'POST') {
    if (opt['media-type'] !== 'application/json-patch+json') fail('VS403357: Work items in the request must be sent as json-patch')
    const p = project(route.project)
    const type = p.types.find((t) => t.name === route.type) ?? fail('VS402323: Work item type does not exist')
    if (state.mode === 'sin permiso') fail('TF237111: The current user does not have permissions to save work items under the specified area path.')
    const missing = (type.required ?? []).find((f) => !body.some((o) => o.path === `/fields/${f.referenceName}`))
    if (missing) fail(`TF401320: Rule Error for field ${missing.name}. Error code: Required, HasValues, LimitedToValues, AllowsOldValue, InvalidEmpty.`)
    if (state.mode === 'tarea sin crear') fail("('Connection aborted.', ConnectionResetError(104, 'Connection reset by peer'))")
    const i = { id: org.next++, rev: 0, type: type.name, project: p.name, state: type.states[0][0], creator: me, comments: [] }
    patch(i, body); org.items.push(i); save()
    if (state.mode === 'tarea se pierde') fail("('Connection aborted.', ConnectionResetError(104, 'Connection reset by peer'))")
    out(item(i))
  }
  if (resource === 'wit/batch' && method === 'PATCH') {
    const answers = body.map((r) => {
      const id = /^\/_apis\/wit\/workitems\/(\d+)\?api-version=7\.1$/.exec(r.uri)?.[1]
      const i = org.items.find((x) => x.id === Number(id))
      const code = !i ? 404 : state.mode === 'sin permiso' ? 403 : patch(i, r.body) ? 200 : 412
      return { code, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(code === 200 ? item(i) : { message: code === 403 ? 'TF237111: The current user does not have permissions to save work items under the specified area path.' : 'VS403208: The precondition failed: test operation' }) }
    })
    save()
    if (state.mode === 'cambio se pierde') fail("('Connection aborted.', ConnectionResetError(104, 'Connection reset by peer'))")
    out({ count: answers.length, value: answers })
  }
  if (resource === 'wit/comments') {
    const i = find(route.workItemId); project(route.project); i.comments ??= []
    if (method === 'GET') out({ totalCount: i.comments.length, count: i.comments.length, comments: i.comments.toReversed().slice(0, 30).map((c, n) => ({ id: n + 1, text: c.text, format: 'html', createdBy: person(c.who), createdDate: c.at })) })
    if (state.mode === 'comentario sin llegar') fail("('Connection aborted.', ConnectionResetError(104, 'Connection reset by peer'))")
    writable(i).comments.push({ who: me, text: body.text, at: new Date().toISOString() }); i.rev = (i.rev ?? 1) + 1; save()
    if (state.mode === 'comentario se pierde') fail("('Connection aborted.', ConnectionResetError(104, 'Connection reset by peer'))")
    out({ id: i.comments.length, workItemId: i.id, text: body.text })
  }
  if (resource === 'wit/queries' && method === 'GET') out({ count: 1, value: [{ id: 'f0', name: 'Shared Queries', path: 'Shared Queries', isFolder: true, children: (org.queries ?? []).map((q) => ({ id: q.id, name: q.name, path: `Shared Queries/${q.name}`, queryType: q.tree ? 'tree' : 'flat' })) }] })
  if (resource === 'work/teamfieldvalues' && method === 'GET') {
    const team = project(route.project).teams?.find((t) => t.name === route.team) ?? fail('TF400499: The team does not exist')
    out({ field: { referenceName: team.field ?? 'System.AreaPath' }, defaultValue: team.areas[0][0], values: team.areas.map(([value, includeChildren]) => ({ value, includeChildren })) })
  }
}
if (!existsSync(file)) fail('sin estado')
fail(`sin respuesta para ${name}`)
