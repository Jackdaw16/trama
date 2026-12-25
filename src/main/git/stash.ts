import type { StashPlan } from '../../shared/types'
import { AppError } from './app-error'
import { assertClean } from './branches'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { STASH_FORMAT, parseStashes } from './parse-refs'
import type { Repo } from './repo'
import { entryKey, twinKey, type RepoState } from './state'

export function planStash(state: RepoState): StashPlan {
  if (state.status.oid === null) throw new AppError('NO_COMMITS', 'Hace falta al menos un commit para guardar un stash.')
  const tracked = state.status.entries.filter((e) => e.type === 'ordinary' || e.type === 'renamed')
  const untracked = state.status.entries.filter((e) => e.type === 'untracked')
  // Un archivo recreado sobre una baja preparada sigue existiendo en HEAD: Git sí guarda su contenido.
  const recreated = untracked.filter((e) => state.entries.get(twinKey(entryKey(e)))?.x === 'D')
  const plan = {
    staged: tracked.filter((e) => e.x !== '.').map((e) => e.path),
    unstaged: [...tracked.filter((e) => e.y !== '.'), ...recreated].map((e) => e.path),
    excludedUntracked: untracked.length - recreated.length
  }
  if (plan.staged.length + plan.unstaged.length === 0)
    throw new AppError('NOTHING_TO_STASH', 'No hay cambios en archivos con seguimiento. Los archivos nuevos no entran en el stash.')
  return plan
}

async function list(runner: GitRunner, repo: Repo): Promise<string[]> {
  const r = await runner.run({ cwd: repo.root, args: ['stash', 'list', '-z', STASH_FORMAT], quiet: true })
  return r.code === 0 ? parseStashes(r.stdout).map((s) => s.oid) : []
}

export async function saveStash(runner: GitRunner, repo: Repo, state: RepoState, title: string): Promise<string> {
  planStash(state)
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(title)) throw new AppError('BAD_REQUEST', 'El título tiene que caber en una línea.')
  const before = await list(runner, repo)
  const clean = title.trim()
  const result = await runner.run({
    cwd: repo.root, kind: 'write',
    args: ['stash', 'push', '--no-include-untracked', '--no-keep-index', ...(clean ? ['-m', clean] : [])]
  })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido guardar el stash.')
  const after = await list(runner, repo)
  // `stash push` devuelve 0 aunque no guarde nada: se comprueba que la entrada existe.
  if (after.length !== before.length + 1 || !after[0]) throw new AppError('RESULT_UNKNOWN', 'Git no ha creado la entrada de stash. Revisa el estado.')
  return after[0]
}

export async function applyStash(runner: GitRunner, repo: Repo, state: RepoState, oid: string): Promise<void> {
  const entry = state.stashes.find((s) => s.oid === oid)
  if (!entry) throw new AppError('NOT_FOUND', 'Ese stash ya no está en la lista.')
  if (entry.hasUntracked) throw new AppError('STASH_UNSUPPORTED', 'Este stash incluye archivos sin seguimiento. Aplícalo con Git para decidir qué ocurre con ellos.')
  assertClean(state, 'aplicar un stash')
  const result = await runner.run({ cwd: repo.root, kind: 'write', args: ['stash', 'apply', '--index', oid] })
  if (result.code !== 0) {
    const error = classifyFailure(result, 'Git no ha podido aplicar el stash.')
    const output = `${result.stderr}\n${result.stdout.toString('utf8')}`
    if (/conflict/i.test(output))
      throw new AppError('STASH_CONFLICT', 'El stash choca con la versión actual. La entrada se conserva y Trama no intenta limpiar nada; revisa el estado.', { detail: output.trim().slice(0, 4000) })
    throw error
  }
}
