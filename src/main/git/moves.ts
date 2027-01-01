import type { LostBranch, Move, MoveKind, MovesPage } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { unreachable } from './recovery'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Por dónde ha pasado cada rama, según el registro que guarda Git en este clon. Solo lee. Lo que aquí aparece y ninguna
 * rama contiene se puede recuperar en una rama nueva, hasta que Git lo borre.
 */
const LIMIT = 1000
const KINDS: [RegExp, MoveKind][] = [
  [/^commit \(amend\)/, 'amend'], [/^(commit \(merge\)|merge)/, 'merge'], [/^commit/, 'commit'], [/^checkout/, 'switch'], [/^reset/, 'reset'], [/^(rebase|pull.*rebase|pull.*\((?:start|pick|finish|continue|abort))/, 'rebase'],
  [/^pull/, 'pull'], [/^cherry-pick/, 'cherry-pick'], [/^revert/, 'revert'], [/^(branch|clone)/i, 'branch']
]
export const kindOf = (why: string): MoveKind => KINDS.find(([re]) => re.test(why))?.[1] ?? 'other'

async function read(runner: GitRunner, repo: Repo, ref: string): Promise<Omit<Move, 'only'>[]> {
  const r = await runner.run({
    cwd: repo.root, quiet: true,
    args: ['log', '--walk-reflogs', `--max-count=${LIMIT + 1}`, '-z', '--date=unix', '--no-show-signature', '--no-color', '--no-decorate', '--format=%H%x00%gd%x00%gs%x00%s', ref, '--']
  })
  // Una referencia sin registro no es un fallo: no hay nada que contar.
  if (r.code !== 0) { if (/reflog|unknown revision|bad revision|does not have any commits/i.test(r.stderr)) return []; throw classifyFailure(r, 'Git no ha podido leer los movimientos.') }
  const f = splitNul(r.stdout).map((b) => b.toString('utf8'))
  const moves: Omit<Move, 'only'>[] = []
  for (let i = 0; i + 3 < f.length; i += 4) moves.push({ oid: f[i]!, at: Number(/\{(\d+)\}$/.exec(f[i + 1]!)?.[1]) || 0, why: f[i + 2]!, kind: kindOf(f[i + 2]!), subject: f[i + 3]! })
  return moves
}

export async function readMoves(runner: GitRunner, repo: Repo, state: RepoState, ref: string): Promise<MovesPage> {
  if (ref !== 'HEAD' && !state.refs.some((r) => r.ref === ref)) throw new AppError('NOT_FOUND', 'Esa rama ya no existe.')
  const [moves, head] = await Promise.all([read(runner, repo, ref), ref === 'HEAD' ? null : read(runner, repo, 'HEAD')])
  const shown = moves.slice(0, LIMIT)
  const lost = lostBranches(state, head ?? moves)
  const only = await unreachable(runner, repo, [...new Set([...shown.map((m) => m.oid), ...lost.map((b) => b.oid)])], state.broken)
  return { moves: shown.map((m) => ({ ...m, only: only === null ? null : only.has(m.oid) })), truncated: moves.length > LIMIT, lost: lost.map((b) => ({ ...b, only: only === null ? null : only.has(b.oid) })) }
}

/**
 * Ramas que ya no existen. Al salir de una, Git anota su nombre, y el movimiento anterior dice dónde estaba. Es lo
 * último que consta desde esta carpeta: lo que se hiciera en ella después, desde otra, no aparece.
 */
function lostBranches(state: RepoState, moves: Omit<Move, 'only'>[]): Omit<LostBranch, 'only'>[] {
  const taken = new Set(state.refs.map((r) => r.ref))
  const renamed = new Set(moves.map((m) => /^Branch: renamed refs\/heads\/(\S+) to /.exec(m.why)?.[1]))
  const found = new Map<string, Omit<LostBranch, 'only'>>()
  moves.forEach((m, i) => {
    const name = /^checkout: moving from (\S+) to /.exec(m.why)?.[1]
    const before = moves[i + 1]
    if (!name || !before || found.has(name) || renamed.has(name) || /^[0-9a-f]{40,64}$/.test(name)) return
    if (['heads', 'tags', 'remotes'].some((space) => taken.has(`refs/${space}/${name}`)) || taken.has(name)) return
    found.set(name, { name, oid: before.oid, subject: before.subject, at: m.at })
  })
  return [...found.values()]
}
