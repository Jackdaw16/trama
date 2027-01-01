import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { WorktreeInfo, WorktreeRemoval, WorktreeStart } from '../../shared/types'
import { AppError } from './app-error'
import { validateBranchName } from './branches'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { dropUnused, savePoint, unreachable, type RecoveryJournal } from './recovery'
import { validateFolderName } from './remote-url'
import { realPath, type Repo } from './repo'
import { OPERATION_LABEL, readOperation, readState, type RepoState } from './state'

/**
 * Otras carpetas del mismo repositorio. Cada una tiene su rama, su índice y su operación en curso; los commits, las ramas, los
 * stashes y la configuración son de todas. Retirar una borra su carpeta: por eso se mira antes todo lo que solo estaba allí.
 */
interface Listed { path: string; oid: string | null; branch: string | null; locked: string | null; missing: boolean; bare: boolean }
const LIST = 200
const text = (b: Buffer): string => b.toString('utf8')

async function listed(runner: GitRunner, repo: Repo): Promise<Listed[]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['worktree', 'list', '--porcelain', '-z'] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido listar los worktrees.')
  const out: Listed[] = []
  for (const record of splitNul(r.stdout)) {
    const line = text(record)
    const at = line.indexOf(' ')
    const [key, value] = at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 1)]
    const last = out.at(-1)
    if (key === 'worktree') out.push({ path: value, oid: null, branch: null, locked: null, missing: false, bare: false })
    else if (!last) continue
    else if (key === 'HEAD') last.oid = /^0+$/.test(value) ? null : value
    else if (key === 'branch') last.branch = value
    else if (key === 'locked') last.locked = value
    else if (key === 'prunable') last.missing = true
    else if (key === 'bare') last.bare = true
  }
  return out
}
/** Solo qué carpetas hay, sin mirar dentro. */
export const listFolders = async (runner: GitRunner, repo: Repo): Promise<{ path: string; missing: boolean }[]> => (await listed(runner, repo)).map((w) => ({ path: real(w.path), missing: w.missing }))
/**
 * Git escribe las rutas a su manera: en Windows, con `/`. Si la carpeta ya no está no se puede preguntar por ella, pero sí por la
 * que la contenía: así una ruta se escribe igual antes y después de borrar la carpeta, y se sigue reconociendo.
 */
const real = (path: string): string => { try { return realPath(path) } catch { const up = dirname(path); return up === path ? path : join(real(up), basename(path)) } }
/** Lo justo de otra carpeta para preguntar por su operación en curso. */
async function elsewhere(runner: GitRunner, repo: Repo, root: string): Promise<Repo | null> {
  const r = await runner.run({ cwd: root, quiet: true, args: ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'] }).catch(() => null)
  const [gitDir, common] = text(r?.stdout ?? Buffer.alloc(0)).split(/\r?\n/)
  // Si en esa carpeta hay ahora otro repositorio, no es un worktree de este.
  return r?.code === 0 && gitDir && common && real(common) === repo.commonDir ? { ...repo, root, gitDir, linkedWorktree: gitDir !== common } : null
}

export async function listWorktrees(runner: GitRunner, repo: Repo): Promise<WorktreeInfo[]> {
  const list = (await listed(runner, repo)).filter((w) => !w.bare)
  return Promise.all(list.map(async (w, i): Promise<WorktreeInfo> => {
    const root = real(w.path)
    const info: WorktreeInfo = { path: root, name: root.split(/[\\/]/).at(-1)!, branch: w.branch, oid: w.oid, current: root === repo.root, main: i === 0, locked: w.locked, missing: w.missing || !existsSync(root), changes: null, operation: null }
    if (info.missing) return info
    const there = await elsewhere(runner, repo, root)
    if (!there) return { ...info, missing: true }
    const [status, operation] = await Promise.all([runner.run({ cwd: root, quiet: true, timeoutMs: 20_000, args: ['status', '--porcelain', '-z', '--no-renames'] }).catch(() => null), readOperation(runner, there).catch(() => null)])
    return { ...info, operation, changes: status?.code === 0 ? splitNul(status.stdout).length : null }
  }))
}
export async function mainFolder(runner: GitRunner, repo: Repo): Promise<string> {
  const [first] = await listed(runner, repo)
  return first ? real(first.path) : repo.root
}

/** Una carpeta nueva junto a las que ya hay. No toca la que está abierta. */
export async function createWorktree(runner: GitRunner, repo: Repo, state: RepoState, parent: string, folder: string, start: WorktreeStart): Promise<string> {
  validateFolderName(folder)
  const target = join(parent, folder)
  if (existsSync(target)) throw new AppError('INVALID_FOLDER', `Ya existe ${folder} en esa carpeta. Elige otro nombre.`)
  const from = (at: string): string => { const oid = at.startsWith('refs/') ? state.refs.find((r) => r.ref === at)?.peeled || state.refs.find((r) => r.ref === at)?.oid : at; if (!oid) throw new AppError('NOT_FOUND', 'El punto de partida ya no existe.'); return oid }
  let args: string[]
  if (start.kind === 'branch') {
    const branch = state.branches.find((b) => b.ref === start.ref)
    if (!branch) throw new AppError('NOT_FOUND', 'Esa rama ya no existe.')
    if (branch.busyWorktree || (state.head.kind !== 'detached' && state.head.ref === branch.ref)) throw new AppError('BRANCH_IN_USE', `${branch.name} ya está abierta en otra carpeta. Git solo deja tenerla en una a la vez: crea una rama nueva a partir de ella.`)
    args = [target, branch.name]
  } else if (start.kind === 'new') {
    await validateBranchName(runner, repo, state, start.name)
    args = ['--no-track', '-b', start.name, target, from(start.start)]
  } else args = ['--detach', target, from(start.start)]
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['worktree', 'add', '--no-guess-remote', ...args] })
  if (r.code !== 0) {
    // Un hook post-checkout que falla deja la carpeta hecha: eso no es no haberla creado.
    if (existsSync(join(target, '.git'))) return realPath(target)
    throw classifyFailure(r, 'Git no ha podido crear la carpeta.')
  }
  return realPath(target)
}

/** `listed`: la ruta tal como la escribe Git, para nombrársela igual. */
export interface WorktreeRecord { plan: WorktreeRemoval; createdAt: number; oid: string | null; key: string; listed: string }
/** Qué hay en esa carpeta que no esté en ningún otro sitio. `open`: las que Trama tiene en una pestaña. */
export async function planRemoval(runner: GitRunner, repo: Repo, state: RepoState, path: string, open: ReadonlySet<string>, planId: string): Promise<WorktreeRecord> {
  const list = await listed(runner, repo)
  const at = list.findIndex((w) => real(w.path) === path || w.path === path)
  const w = list[at]
  if (!w) throw new AppError('NOT_FOUND', 'Ese worktree ya no está en la lista.')
  const plan: WorktreeRemoval = { planId: null, path, branch: w.branch, missing: w.missing || !existsSync(path), stop: null, notes: [], ignored: [], alone: null }
  const record: WorktreeRecord = { plan, createdAt: Date.now(), oid: w.oid, key: '', listed: w.path }
  const stop = (why: string): WorktreeRecord => { plan.stop = why; return record }
  if (at === 0) return stop('Es la carpeta original del repositorio. Git no deja retirarla.')
  if (path === repo.root) return stop('Es la carpeta de esta pestaña. Ábrelo desde otra para retirarla.')
  if (open.has(path)) return stop('Está abierta en otra pestaña de Trama. Ciérrala antes.')
  if (w.locked !== null) return stop(`Está bloqueado para que no se retire${w.locked ? `: «${w.locked}»` : ''}. Si ya no hace falta, desbloquéalo con git worktree unlock.`)
  if (!plan.missing) {
    const there = await elsewhere(runner, repo, path)
    if (!there) return stop('En esa carpeta ya no está este repositorio. Mírala antes de tocar nada.')
    const operation = await readOperation(runner, there)
    if (operation) return stop(`Tiene a medias ${OPERATION_LABEL[operation]}. Ábrelo y termínalo o abórtalo.`)
    const r = await runner.run({ cwd: path, quiet: true, args: ['status', '--porcelain', '-z', '--no-renames', '--ignored', '--ignore-submodules=none'] })
    if (r.code !== 0) return stop('Git no ha podido mirar qué hay en esa carpeta, así que no se retira.')
    const rows = splitNul(r.stdout).map(text)
    const dirty = rows.filter((l) => !l.startsWith('!!'))
    if (dirty.length > 0) return stop(`Tiene ${dirty.length === 1 ? 'un archivo' : `${dirty.length} archivos`} sin confirmar. Ábrelo y confírmalos, guárdalos en un stash o descártalos.`)
    plan.ignored = rows.filter((l) => l.startsWith('!!')).map((l) => l.slice(3)).slice(0, LIST)
    record.key = r.stdout.toString('latin1')
  } else plan.notes.push('La carpeta ya no está. Solo se olvida que existió.')
  // Con HEAD separado puede haber commits que no están en ninguna rama.
  if (w.branch === null && w.oid) {
    const alone = await unreachable(runner, repo, [w.oid], state.broken)
    if (alone === null || alone.has(w.oid)) plan.alone = w.oid
  }
  if (w.branch) plan.notes.push(`La rama ${w.branch.slice(11)} se queda: solo se retira la carpeta.`)
  plan.planId = planId
  return record
}

export async function runRemoval(runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: WorktreeRecord, open: ReadonlySet<string>): Promise<{ path: string; saved: string | null }> {
  const { plan } = record
  const state = await readState(runner, repo)
  const now = await planRemoval(runner, repo, state, plan.path, open, 'otra vez')
  if (now.plan.stop) throw new AppError('STALE_STATE', now.plan.stop)
  if (now.oid !== record.oid || now.plan.branch !== plan.branch || now.key !== record.key) throw new AppError('STALE_STATE', 'Esa carpeta ha cambiado desde que lo revisaste. No se ha retirado: míralo otra vez.')
  const point = plan.alone ? await savePoint(runner, repo, journal, { operation: 'worktree', branch: plan.path.split(/[\\/]/).at(-1)!, before: plan.alone }) : null
  // Sin `--force`: si en este momento aparece algo sin guardar, Git se niega.
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['worktree', 'remove', '--', now.listed] })
  if (r.code !== 0) {
    if (point) await dropUnused(runner, repo, journal, point).catch(() => undefined)
    throw classifyFailure(r, existsSync(join(plan.path, '.git')) ? 'Git no ha podido retirar la carpeta. Sigue donde estaba.' : 'Git ha olvidado el worktree, pero no ha podido borrar todos sus archivos. Mira qué queda en la carpeta.')
  }
  return { path: plan.path, saved: plan.alone }
}
