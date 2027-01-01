import type { SeriesDiff, SeriesPair } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { resolveEnd } from './compare'
import { decodeText } from './diff'
import type { GitRunner } from './exec'
import type { Repo } from './repo'
import type { RepoState } from './state'

/** Emparejar dos series de commits: la misma rama antes y después de reordenarla, corregirla o llevarla a otra base. */
const MOST = 250
const line = (b: Buffer): string => b.toString('utf8').trim()
const SIGN: Record<string, SeriesPair['kind']> = { '=': 'same', '!': 'changed', '<': 'removed', '>': 'added' }

export async function compareSeries(runner: GitRunner, repo: Repo, state: RepoState, before: string, after: string, signal: AbortSignal): Promise<SeriesDiff> {
  const [a, b] = await Promise.all([resolveEnd(runner, repo, state, before), resolveEnd(runner, repo, state, after)])
  const run = (args: string[]) => runner.run({ cwd: repo.root, quiet: true, signal, args })
  const count = async (range: string): Promise<number> => Number(line((await run(['rev-list', '--count', '--no-merges', range, '--'])).stdout)) || 0
  // Lo de cada serie es lo que no está en la rama principal. Sin una, o si ya las tiene, lo que no comparten.
  const main = mainOf(state, [a.oid, b.oid])
  let ranges: [string, string] | null = null
  let base: SeriesDiff['base'] = null
  if (main) {
    const own: [string, string] = [`${main.oid}..${a.oid}`, `${main.oid}..${b.oid}`]
    if ((await count(own[0])) > 0 && (await count(own[1])) > 0) { ranges = own; base = main.name }
  }
  if (!ranges) {
    const common = await run(['merge-base', a.oid, b.oid])
    if (common.code !== 0) throw new AppError('BAD_REQUEST', 'No tienen ningún commit en común: no son dos versiones de la misma serie.')
    ranges = [`${line(common.stdout)}..${a.oid}`, `${line(common.stdout)}..${b.oid}`]
  }
  const [left, right] = await Promise.all(ranges.map(count)) as [number, number]
  const out: SeriesDiff = { before: a, after: b, base, counts: [left, right], pairs: [], stop: null }
  // Git compara cada uno con todos los del otro lado: crece muy deprisa.
  if (left > MOST || right > MOST) return { ...out, stop: `Son ${left} y ${right} commits. Emparejarlos solo tiene sentido en series cortas, de hasta ${MOST}.` }
  const r = await runner.run({ cwd: repo.root, signal, timeoutMs: 120_000, limits: { maxBytes: 12 * 1024 * 1024 }, args: ['range-diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-notes', '--abbrev=64', ...ranges] })
  if (r.limit) return { ...out, stop: 'Las diferencias son demasiado grandes para enseñarlas aquí.' }
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido emparejar las dos series.')
  return { ...out, pairs: parseRangeDiff(decodeText(r.stdout).text) }
}
function mainOf(state: RepoState, not: string[]): { name: string; oid: string } | null {
  const named = (ref: string): { name: string; oid: string } | null => { const b = [...state.branches, ...state.remoteBranches].find((x) => x.ref === ref); return b && !not.includes(b.oid) ? { name: ref.replace(/^refs\/(heads|remotes)\//, ''), oid: b.oid } : null }
  return named('refs/remotes/origin/main') ?? named('refs/remotes/origin/master') ?? named('refs/heads/main') ?? named('refs/heads/master')
}

/** ` 1:  abc ! 2:  def Asunto`, y debajo, con sangría, la diferencia entre los dos parches. */
export function parseRangeDiff(text: string): SeriesPair[] {
  const pairs: SeriesPair[] = []
  let body: string[] = []
  const close = (): void => { const last = pairs.at(-1); if (last && body.length > 0) last.diff = body.join('\n'); body = [] }
  for (const row of text.split('\n')) {
    // El número va alineado a la derecha, con tres espacios como mucho: la sangría del cuerpo son cuatro.
    const m = /^ {0,3}(-|\d+): +(-+|[0-9a-f]{40,64}) ([=!<>]) +(-|\d+): +(-+|[0-9a-f]{40,64})(?: (.*))?$/.exec(row)
    if (!m) { if (pairs.length > 0 && row.startsWith('    ')) body.push(row.slice(4)); continue }
    close()
    const side = (n: string, oid: string): SeriesPair['before'] => (n === '-' ? null : { n: Number(n), oid })
    pairs.push({ kind: SIGN[m[3]!]!, before: side(m[1]!, m[2]!), after: side(m[4]!, m[5]!), subject: m[6] ?? '', diff: null })
  }
  close()
  return pairs
}
