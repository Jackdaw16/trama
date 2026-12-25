import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { readHead } from './commit'
import type { GitRunner } from './exec'
import type { Repo } from './repo'
import type { RepoState } from './state'

export const isClean = (state: RepoState): boolean => state.status.entries.length === 0

export function assertClean(state: RepoState, action: string): void {
  if (!isClean(state))
    throw new AppError('DIRTY_TREE', `Para ${action} el árbol tiene que estar limpio, también sin archivos nuevos. Confirma los cambios o guárdalos en un stash.`)
}

export async function validateBranchName(runner: GitRunner, repo: Repo, state: RepoState, name: string): Promise<void> {
  const invalid = (why: string): AppError => new AppError('INVALID_REF_NAME', why)
  if (name === '') throw invalid('Escribe un nombre para la rama.')
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(name)) throw invalid('El nombre no puede contener espacios ni caracteres de control.')
  if (name.startsWith('-') || name.includes('@{') || name === '@') throw invalid('Ese nombre tiene un significado especial para Git.')
  if (/^(HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD)$/i.test(name) || name.startsWith('refs/')) throw invalid('Ese nombre está reservado por Git.')
  if (/^[0-9a-f]{7,64}$/.test(name)) throw invalid('Ese nombre se confundiría con el identificador de un commit.')
  const result = await runner.run({ cwd: repo.root, args: ['check-ref-format', '--branch', name], quiet: true })
  if (result.code !== 0 || result.stdout.toString('utf8') !== `${name}\n`) throw invalid('Git no admite ese nombre de rama.')
  for (const r of state.refs) {
    const lower = r.ref.toLowerCase()
    if (lower === `refs/heads/${name}`.toLowerCase()) throw new AppError('REF_EXISTS', 'Ya existe una rama con ese nombre.')
    if (r.ref === `refs/tags/${name}` || r.ref === `refs/remotes/${name}`)
      throw new AppError('REF_EXISTS', 'Ya existe un tag o una rama remota con ese nombre y la referencia sería ambigua.')
    if (r.ref.startsWith(`refs/heads/${name}/`) || `refs/heads/${name}`.startsWith(`${r.ref}/`))
      throw new AppError('REF_EXISTS', `Choca con la rama ${r.ref.slice(11)}: Git no permite que una sea carpeta de la otra.`)
  }
}

export async function createBranch(runner: GitRunner, repo: Repo, state: RepoState, name: string, start: string | null, switchTo: boolean): Promise<void> {
  const headOid = state.status.oid
  if (headOid === null) throw new AppError('NO_COMMITS', 'Hace falta al menos un commit para crear otra rama.')
  await validateBranchName(runner, repo, state, name)
  const from = start ?? headOid
  if (start !== null) {
    const type = await runner.run({ cwd: repo.root, args: ['cat-file', '-t', start], quiet: true })
    if (type.stdout.toString('utf8').trim() !== 'commit') throw new AppError('NOT_FOUND', 'Ese commit no existe en este clon.')
  }
  // Rescate de HEAD separado: la rama nace en el mismo commit, así que ningún archivo cambia.
  const rescue = state.head.kind === 'detached' && from === headOid
  if (switchTo && !rescue) assertClean(state, 'cambiar a la rama nueva')
  const args = switchTo
    ? ['switch', '--no-guess', '--no-track', '--no-overwrite-ignore', '--no-recurse-submodules', '-c', name, rescue || start === null ? 'HEAD' : from]
    : ['branch', '--no-track', '--', name, from]
  const result = await runner.run({ cwd: repo.root, kind: 'write', args })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido crear la rama.')
  const check = await runner.run({ cwd: repo.root, args: ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], quiet: true })
  if (check.stdout.toString('utf8').trim() !== from) throw new AppError('RESULT_UNKNOWN', 'La rama no apunta al commit esperado. Revísala antes de continuar.')
}

export async function switchBranch(runner: GitRunner, repo: Repo, state: RepoState, ref: string): Promise<string> {
  const branch = state.branches.find((b) => b.ref === ref)
  if (!branch) throw new AppError('NOT_FOUND', 'Esa rama local ya no existe.')
  if (state.head.kind === 'branch' && state.head.ref === ref) return branch.name
  if (branch.busyWorktree) throw new AppError('BRANCH_IN_USE', 'La rama está abierta en otro worktree.')
  if (branch.name.startsWith('-')) throw new AppError('INVALID_REF_NAME', 'El nombre de la rama se confunde con una opción.')
  assertClean(state, 'cambiar de rama')
  const result = await runner.run({
    cwd: repo.root, kind: 'write',
    args: ['switch', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', '--', branch.name]
  })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido cambiar de rama.')
  const head = await readHead(runner, repo)
  const symbolic = await runner.run({ cwd: repo.root, args: ['symbolic-ref', '--quiet', 'HEAD'], quiet: true })
  if (symbolic.stdout.toString('utf8').trim() !== ref || head?.oid !== branch.oid)
    throw new AppError('RESULT_UNKNOWN', 'HEAD no está donde se esperaba tras el cambio. Revisa el estado.')
  return branch.name
}
