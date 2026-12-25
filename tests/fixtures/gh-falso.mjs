/**
 * GitHub CLI de mentira. Recibe los mismos argumentos y el mismo JSON que el de verdad y contesta como la API, pero
 * GitHub son repositorios bare de la carpeta de la prueba. No abre ninguna conexión. Uso: gh-falso.mjs <estado.json> api …
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { command, issues } from './gh-tareas.mjs'

const [file, ...args] = process.argv.slice(2)
const state = JSON.parse(readFileSync(file, 'utf8'))
const save = () => writeFileSync(file, JSON.stringify(state))
const input = args.includes('--input') ? readFileSync(0, 'utf8') : ''
appendFileSync(`${file}.log`, `${JSON.stringify({ args, input: input ? JSON.parse(input) : null, cwd: process.cwd(), env: Object.keys(process.env).filter((k) => /^(GH_|GIT_|ANTHROPIC)/.test(k)) })}\n`)

const out = (body, status = 200) => {
  // Escribir y salir a la vez cortaría una respuesta larga.
  writeFileSync(1, JSON.stringify(body))
  if (status < 400) process.exit(0)
  process.stderr.write(`gh: ${body.message} (HTTP ${status})\n`); process.exit(1)
}
const broken = (text) => { process.stderr.write(`${text}\n`); process.exit(1) }
command({ args, state, out, broken })
if (args[0] !== 'api' || args[1] !== '--hostname' || args[2] !== 'github.com' || args[3] !== '--method') broken('argumentos inesperados')
if (!state.login) { process.stderr.write('To get started with GitHub CLI, please run:  gh auth login\n'); process.exit(4) }
if (state.mode === 'sin red') broken('error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com')

const [method, endpoint] = [args[4], args[5]]
const { pathname, searchParams } = new URL(`https://api.github.com/${endpoint}`)
const parts = pathname.slice(1).split('/').map(decodeURIComponent)
if (endpoint === 'user') out({ login: state.login })
const slug = Object.keys(state.repos).find((k) => [k, state.repos[k].name].some((n) => n?.toLowerCase() === `${parts[1]}/${parts[2]}`.toLowerCase()))
const repo = state.repos[slug]
if (!repo) out({ message: 'Not Found' }, 404)
const full = repo.name ?? slug
const git = (...a) => execFileSync('git', a, { cwd: repo.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const sha = (r, branch) => { try { return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: r.dir, encoding: 'utf8' }).trim() } catch { return null } }
const rest = parts.slice(3)

if (method === 'GET' && rest.length === 0) out({ full_name: full, fork: Boolean(repo.source), ...(repo.source ? { source: { full_name: repo.source } } : {}), archived: Boolean(repo.archived), id: repo.id ?? 1, default_branch: repo.main ?? 'main', has_issues: !repo.sinIssues, permissions: repo.permissions ?? { push: true, triage: true, pull: true } })
if (rest[0] === 'issues') await issues({ method, rest, repo, full, state, save, out, broken, searchParams, input: input ? JSON.parse(input) : null })
if (method === 'GET' && rest[0] === 'git') {
  const branch = rest.slice(3).join('/')
  const oid = sha(repo, branch)
  if (!oid) out({ message: 'Not Found' }, 404)
  out({ ref: `refs/heads/${branch}`, object: { sha: oid, type: 'commit' } })
}
if (method === 'GET' && rest[0] === 'compare') {
  const [a, b] = rest.slice(1).join('/').split('...')
  const rows = git('log', '--reverse', '--format=%H%x00%B%x01', `${a}..${b}`).split('\x01').map((l) => l.trim()).filter(Boolean).map((l) => { const [oid, message] = l.split('\0'); return { sha: oid, commit: { message } } })
  out({ ahead_by: rows.length, commits: rows })
}
if (method === 'GET' && rest[0] === 'pulls') {
  if (state.mode === 'lista prohibida') out({ message: 'Resource not accessible by personal access token' }, 403)
  if (searchParams.get('state') === 'all') out(state.pulls.filter((p) => p.base.repo.full_name === full && `${p.head.repo.full_name.split('/')[0]}:${p.head.ref}` === searchParams.get('head')).toReversed())
  // La API de verdad filtra por dueño y rama, no por repositorio: el resto le toca a Trama.
  out(state.pulls.filter((p) => p.state === 'open' && p.base.repo.full_name === full && `${p.head.repo.full_name.split('/')[0]}:${p.head.ref}` === searchParams.get('head') && p.base.ref === searchParams.get('base')))
}
if (method === 'POST' && rest[0] === 'pulls') {
  const body = JSON.parse(input)
  if (state.mode === 'sin permiso') out({ message: 'Resource not accessible by personal access token' }, 403)
  if (state.mode === 'borradores no') out({ message: 'Validation Failed', errors: [{ resource: 'PullRequest', message: 'Draft pull requests are not supported in this repository.' }] }, 422)
  if (state.mode === 'se pierde sin crear') broken('Post "https://api.github.com/repos": unexpected EOF')
  const [owner, branch] = body.head.includes(':') ? body.head.split(':') : [full.split('/')[0], body.head]
  const from = owner === full.split('/')[0] && !body.head_repo ? slug : Object.keys(state.repos).find((k) => k.startsWith(`${owner}/`) && (!body.head_repo || k.endsWith(`/${body.head_repo}`)))
  const pull = {
    number: state.next++, state: 'open', title: body.title, body: body.body, draft: body.draft,
    head: { ref: branch, sha: state.mode === 'se mueve' ? 'f'.repeat(40) : sha(state.repos[from], branch), repo: { full_name: state.repos[from].name ?? from } }, base: { ref: body.base, sha: sha(repo, body.base), repo: { full_name: full } }
  }
  pull.html_url = `${state.mode === 'enlace ajeno' ? 'https://github.example' : 'https://github.com'}/${full}/pull/${pull.number}`
  state.pulls.push(pull); save()
  if (state.mode === 'se pierde') broken('Post "https://api.github.com/repos": unexpected EOF')
  if (state.mode === 'error 502') out({ message: 'Server Error' }, 502)
  if (state.mode === 'tarda') await new Promise((r) => setTimeout(r, 20_000))
  out(pull, 201)
}
broken(`sin respuesta para ${method} ${endpoint}`)
