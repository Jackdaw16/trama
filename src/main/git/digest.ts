import type { CompareEnd, Digest, DigestCommit, DigestQuery } from '../../shared/types'
import { classifyFailure } from './classify'
import { resolveEnd } from './compare'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Los hechos de un tramo de historia o de unos días de trabajo, para contarlos: qué commits, de qué tipo, en qué partes y de quién.
 * Solo lee. El texto sale de aquí y cada línea suya lleva el commit del que sale.
 */
const LIMIT = 1000
const text = (b: Buffer): string => b.toString('utf8')
const FORMAT = '--format=%H%x00%an%x00%at%x00%s%x00%b'

export function parseCommit(oid: string, author: string, time: number, subject: string, body: string): DigestCommit {
  const m = /^([a-z]+)(?:\(([^)]{1,60})\))?(!)?:\s+(.+)$/i.exec(subject.trim())
  const known = m !== null && /^(feat|fix|perf|refactor|docs|test|build|ci|style|chore|revert)$/i.test(m[1]!)
  const note = /^BREAKING[ -]CHANGE:\s*(.+)$/m.exec(body)?.[1]?.trim()
  const said = (known ? m[4]! : subject.trim()) || oid.slice(0, 8)
  const refs = [...new Set([...`${subject}\n${body}`.matchAll(/(?<![\w/])(?:AB#\d{1,9}|#\d{1,9}|[A-Z][A-Z0-9]{1,9}-\d{1,7})\b/g)].map((r) => r[0]))].filter((r) => !/^(?:UTF|ISO|SHA|RFC|CVE)-/.test(r)).slice(0, 6)
  return { oid, author, time, subject, type: known ? m[1]!.toLowerCase() : null, scope: known ? (m[2] ?? null) : null, text: said, breaking: note ?? (known && m[3] ? said : null), refs }
}

async function previousTag(runner: GitRunner, repo: Repo, to: string): Promise<string | null> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['describe', '--tags', '--abbrev=0', '--end-of-options', `${to}^`] })
  return r.code === 0 ? `refs/tags/${text(r.stdout).trim()}` : null
}

/** Líneas y archivos por zona: las dos primeras carpetas, que es como se reparte casi cualquier proyecto. */
function count(numstat: string): Pick<Digest, 'files' | 'additions' | 'deletions' | 'areas'> {
  const files = new Map<string, number>()
  let [additions, deletions] = [0, 0]
  for (const line of numstat.split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    if (!m) continue
    const [plus, less] = [Number(m[1]) || 0, Number(m[2]) || 0]
    additions += plus; deletions += less
    files.set(m[3]!, (files.get(m[3]!) ?? 0) + plus + less)
  }
  const areas = new Map<string, { files: number; lines: number }>()
  for (const [path, lines] of files) {
    const folder = path.split('/').slice(0, -1).slice(0, 2).join('/') || '.'
    const a = areas.get(folder) ?? { files: 0, lines: 0 }
    areas.set(folder, { files: a.files + 1, lines: a.lines + lines })
  }
  return { files: files.size, additions, deletions, areas: [...areas].map(([path, a]) => ({ path, ...a })).sort((a, b) => b.lines - a.lines || b.files - a.files).slice(0, 6) }
}

export async function readDigest(runner: GitRunner, repo: Repo, state: RepoState, query: DigestQuery): Promise<Digest> {
  const empty: Digest = { from: null, to: null, commits: [], total: 0, merges: 0, missing: 0, files: 0, additions: 0, deletions: 0, areas: [], authors: [], stop: null }
  const run = async (args: string[], what: string): Promise<Buffer> => {
    const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 128 * 1024 * 1024 }, args })
    if (r.code !== 0) throw classifyFailure(r, what)
    return r.stdout
  }
  let [from, to]: [CompareEnd | null, CompareEnd | null] = [null, null]
  let range: string[]
  let missing = 0
  if (query.kind === 'range') {
    to = await resolveEnd(runner, repo, state, query.to)
    const start = query.from ?? await previousTag(runner, repo, to.oid)
    from = start ? await resolveEnd(runner, repo, state, start) : null
    if (from?.oid === to.oid) return { ...empty, from, to, stop: 'Los dos apuntan al mismo commit: no hay nada que contar.' }
    range = [...(from ? [`${from.oid}..${to.oid}`] : [to.oid])]
    if (from) missing = Number(text(await run(['rev-list', '--count', `${to.oid}..${from.oid}`, '--'], 'Git no ha podido comparar los dos.')).trim()) || 0
  } else {
    const email = query.mine ? text((await runner.run({ cwd: repo.root, quiet: true, args: ['config', 'user.email'] })).stdout).trim() : ''
    if (query.mine && !email) return { ...empty, stop: 'Git no sabe quién eres en este repositorio: configura tu correo para buscar lo tuyo.' }
    range = ['--branches', '--remotes', `--since=${Math.floor(Date.now() / 1000) - query.days * 86_400}`, ...(email ? ['--fixed-strings', `--author=<${email}>`] : [])]
  }
  const log = ['log', '--no-show-signature', '--no-color', '--no-decorate', '--no-mailmap']
  const [list, plain, all] = await Promise.all([
    run([...log, '-z', '--no-merges', `--max-count=${LIMIT}`, FORMAT, ...range, '--'], 'Git no ha podido leer los commits.'),
    query.kind === 'range' && from ? run(['-c', 'core.quotePath=false', 'diff', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', '--merge-base', from.oid, to!.oid, '--'], 'Git no ha podido contar los cambios.').catch(() => Buffer.alloc(0))
      : run(['-c', 'core.quotePath=false', ...log, '--no-merges', `--max-count=${LIMIT}`, '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', '--format=', ...range, '--'], 'Git no ha podido contar los cambios.'),
    Promise.all(['--no-merges', '--merges'].map((kind) => run(['rev-list', '--count', kind, ...range, '--'], 'Git no ha podido contar los commits.')))
  ])
  const f = splitNul(list).map(text)
  const commits: DigestCommit[] = []
  for (let i = 0; i + 4 < f.length; i += 5) commits.push(parseCommit(f[i]!, f[i + 1]!, Number(f[i + 2]) || 0, f[i + 3]!, f[i + 4]!))
  const authors = new Map<string, number>()
  for (const c of commits) authors.set(c.author, (authors.get(c.author) ?? 0) + 1)
  const [total = 0, merges = 0] = all.map((b) => Number(text(b).trim()) || 0)
  return { from, to, commits, total, merges, missing, ...count(text(plain)), authors: [...authors].map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count).slice(0, 10), stop: total === 0 ? (query.kind === 'range' ? 'No hay ningún commit entre los dos.' : 'No hay ningún commit en esos días.') : null }
}
