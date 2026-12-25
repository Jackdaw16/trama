/** Lo que `gh` de mentira sabe de Issues: las órdenes sueltas (`issue list`, `pr view`, `config get`) y la API. */
const NOW = () => new Date().toISOString()
const slugOf = (state, given) => Object.keys(state.repos).find((k) => [k, state.repos[k].name].some((n) => n?.toLowerCase() === given.replace(/^github\.com\//, '').toLowerCase()))
/** Opciones con valor aparte, como las escribe Trama. Una que no conozca es un fallo de la prueba. */
function options(args, known) {
  const found = {}
  for (let i = 0; i < args.length; i += 2) { if (!known.includes(args[i]) || args[i + 1] === undefined) return null; found[args[i].slice(2)] = args[i + 1] }
  return found
}
const wait = (ms) => { if (ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

export function command({ args, state, out, broken }) {
  const [a, b] = args
  if (a === 'config') {
    if (args.join(' ') !== 'config get --host github.com user') broken('argumentos inesperados')
    if (!state.login) broken('could not find key "user"')
    process.stdout.write(`${state.login}\n`); process.exit(0)
  }
  if (a === 'api') return
  if (!state.login) { process.stderr.write('To get started with GitHub CLI, please run:  gh auth login\n'); process.exit(4) }
  if (state.mode === 'sin red') broken('error connecting to api.github.com')
  if (a === 'issue' && b === 'list') {
    const o = options(args.slice(2), ['--repo', '--assignee', '--state', '--limit', '--json'])
    if (!o || o.json !== 'number,title,state,stateReason,assignees,updatedAt,url') broken('argumentos inesperados')
    const slug = slugOf(state, o.repo)
    if (!slug) broken(`GraphQL: Could not resolve to a Repository with the name '${o.repo}'. (repository)`)
    wait(state.repos[slug].tarda)
    const full = state.repos[slug].name ?? slug
    const rows = (state.issues ?? []).filter((i) => i.repo === slug && !i.pull_request && (o.state === 'all' || i.state === o.state) && (!o.assignee || (i.assignees ?? []).includes(state.login)))
    out(rows.sort((x, y) => y.number - x.number).slice(0, Number(o.limit)).map((i) => ({ number: i.number, title: i.title, state: i.state.toUpperCase(), stateReason: (i.state_reason ?? '').toUpperCase(), assignees: (i.assignees ?? []).map((login) => ({ login })), updatedAt: i.updated_at ?? '2026-12-20T10:00:00Z', url: `https://github.com/${full}/issues/${i.number}` })))
  }
  if (a === 'pr' && b === 'view') {
    const o = options(args.slice(3), ['--repo', '--json'])
    const slug = o && slugOf(state, o.repo)
    const pull = state.pulls.find((p) => p.number === Number(args[2]) && p.base.repo.full_name === (state.repos[slug]?.name ?? slug))
    if (!pull) broken('GraphQL: Could not resolve to a PullRequest')
    // Como GitHub: las palabras de cierre solo valen hacia la rama predeterminada.
    const found = pull.base.ref === (state.repos[slug].main ?? 'main') ? [...pull.body.matchAll(/\b(?:closes|fixes|resolves) (?:([\w-]+\/[\w.-]+))?#(\d+)/gi)] : []
    out({ closingIssuesReferences: found.map((m) => { const [login, name] = (m[1] ?? slug).split('/'); return { number: Number(m[2]), repository: { name, owner: { login } } } }) })
  }
  broken('argumentos inesperados')
}

export async function issues({ method, rest, repo, full, state, save, out, broken, searchParams, input }) {
  state.issues ??= []
  const slug = Object.keys(state.repos).find((k) => state.repos[k] === repo)
  const can = repo.permissions ?? { push: true, triage: true }
  const view = (i) => ({
    number: i.number, title: i.title, body: i.body ?? null, state: i.state, state_reason: i.state_reason ?? null, user: { login: i.user ?? 'grace' }, assignees: (i.assignees ?? []).map((login) => ({ login })), labels: (i.labels ?? []).map((name) => ({ name })),
    milestone: i.milestone ? { title: i.milestone } : null, comments: (i.comments ?? []).length, locked: Boolean(i.locked), created_at: i.created_at ?? '2026-12-01T10:00:00Z', updated_at: i.updated_at ?? '2026-12-20T10:00:00Z',
    html_url: `https://github.com/${full}/issues/${i.number}`, ...(i.pull_request ? { pull_request: {} } : {})
  })
  const mode = state.mode
  if (method === 'GET' && rest.length === 1) out(state.issues.filter((i) => i.repo === slug && (!searchParams.get('creator') || (i.user ?? 'grace') === searchParams.get('creator'))).toSorted((a, b) => b.number - a.number).slice(0, Number(searchParams.get('per_page') ?? 30)).map(view))
  if (method === 'POST' && rest.length === 1) {
    if (repo.sinIssues) out({ message: 'Issues has been disabled in this repository.' }, 410)
    if (mode === 'tarea sin crear') broken('Post "https://api.github.com/repos": unexpected EOF')
    const issue = { repo: slug, number: state.next++, title: input.title, body: input.body, state: 'open', user: state.login, assignees: can.push || can.triage ? (input.assignees ?? []) : [], comments: [], created_at: NOW(), updated_at: NOW() }
    state.issues.push(issue); save()
    if (mode === 'tarea se pierde') broken('Post "https://api.github.com/repos": unexpected EOF')
    out(view(issue), 201)
  }
  const issue = state.issues.find((i) => i.repo === slug && i.number === Number(rest[1]))
  if (!issue) out({ message: 'Not Found' }, 404)
  const touch = () => { issue.updated_at = new Date(Math.max(Date.now(), Date.parse(issue.updated_at ?? '2026-12-20T10:00:00Z') + 1000)).toISOString(); save() }
  if (rest.length === 2 && method === 'GET') { wait(issue.tarda); out(view(issue)) }
  if (rest.length === 2 && method === 'PATCH') {
    if (!can.push && !can.triage && issue.user !== state.login) out({ message: 'Must have admin rights to Repository.' }, 403)
    for (const k of ['title', 'body', 'state', 'state_reason']) if (input[k] !== undefined) issue[k] = input[k]
    touch(); out(view(issue))
  }
  if (rest[2] === 'assignees') {
    if (can.push || can.triage) { issue.assignees = method === 'POST' ? [...new Set([...(issue.assignees ?? []), ...input.assignees])] : (issue.assignees ?? []).filter((a) => !input.assignees.includes(a)); touch() }
    out(view(issue), method === 'POST' ? 201 : 200)
  }
  if (rest[2] === 'comments' && method === 'GET') {
    const [size, page] = [Number(searchParams.get('per_page')), Number(searchParams.get('page') ?? 1)]
    out((issue.comments ?? []).filter((c) => !searchParams.get('since') || c.created_at >= searchParams.get('since')).slice((page - 1) * size, page * size).map((c) => ({ body: c.body, user: { login: c.user }, created_at: c.created_at })))
  }
  if (rest[2] === 'comments' && method === 'POST') {
    if (issue.locked && !can.push) out({ message: 'Unable to create comment because issue is locked.' }, 403)
    if (mode === 'comentario sin llegar') broken('Post "https://api.github.com/repos": unexpected EOF')
    issue.comments = [...(issue.comments ?? []), { user: state.login, body: input.body, created_at: NOW() }]; touch()
    if (mode === 'comentario se pierde') broken('Post "https://api.github.com/repos": unexpected EOF')
    out({ id: 1, body: input.body }, 201)
  }
  broken(`sin respuesta para ${method} ${rest.join('/')}`)
}
