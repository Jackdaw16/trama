import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import type { HealthReport, LockFile, RefIssue } from '../../shared/types'
import { AppError } from './app-error'
import type { GitRunner } from './exec'
import { parseWorktrees } from './parse-refs'
import type { Repo } from './repo'
import { readOperation, type RepoState } from './state'

/**
 * Diagnóstico. Solo mira: ni arregla referencias ni borra bloqueos. Dice qué ha encontrado, en qué se basa y qué orden lo
 * arregla, para que la lance quien sabe si puede. `refs/remotes/` no la escribe nunca Trama, tampoco para repararla.
 */
const short = (ref: string): string => ref.replace(/^refs\/(heads|remotes|tags)\//, '')
const quote = (text: string): string => (/^[\w./@+-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`)

export async function readHealth(runner: GitRunner, repo: Repo, state: RepoState, busy: boolean): Promise<HealthReport> {
  const refs: RefIssue[] = state.broken.map((b) => describe(repo, state, b.ref, b.problem, b.oid, null))
  for (const { name } of state.remotes) {
    const ref = `refs/remotes/${name}/HEAD`
    if (refs.some((r) => r.ref === ref)) continue
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['symbolic-ref', '--quiet', ref] })
    const target = r.code === 0 ? r.stdout.toString('utf8').trim() : ''
    if (target !== '' && !state.refs.some((x) => x.ref === target) && !state.broken.some((b) => b.ref === target)) refs.push(describe(repo, state, ref, 'dangling', null, target))
  }
  return { refs, locks: await readLocks(runner, repo), busy, operations: await elsewhere(runner, repo, state), shallow: state.shallow.length > 0, partial: repo.partialClone, at: Date.now() }
}

function describe(repo: Repo, state: RepoState, ref: string, problem: RefIssue['problem'], oid: string | null, target: string | null): RefIssue {
  const remote = state.remotes.map((r) => r.name).find((n) => ref.startsWith(`refs/remotes/${n}/`))
  const head = remote !== undefined && ref === `refs/remotes/${remote}/HEAD`
  const auto = `git remote set-head ${quote(remote ?? '')} --auto`
  const file = repo.refFormat === 'files' ? relative(repo.root, join(repo.commonDir, ref)).replaceAll('\\', '/') : null
  const harm = ref.startsWith('refs/heads/') ? 'El historial se enseña sin ella.' : 'El historial se enseña sin ella, pero Fetch y Pull fallarán mientras siga así.'
  const base = { ref, problem, oid, target }
  if (problem === 'dangling') return {
    ...base, title: `${short(ref)} lleva a ${short(target!)}, que ya no está`, commands: [auto], serious: false,
    text: `Dice cuál es la rama principal de ${remote}. Seguramente allí le han cambiado el nombre o la han borrado. No impide trabajar: solo que Trama y Git no saben cuál es ahora. La orden se lo pregunta al servidor.`
  }
  if (problem === 'unreadable') return {
    ...base, title: `${short(ref)} está dañada`, serious: true,
    text: `Su archivo no contiene un identificador de commit, algo típico de un apagado o un disco lleno a mitad de escritura. ${harm} ${file ? `Ninguna orden de Git la arregla: hay que cerrar los programas que usen el repositorio, borrar a mano ese archivo y nada más, ${file}, y volver a pedirla.` : 'Git guarda aquí las referencias en un formato que no se puede corregir a mano: clona el repositorio de nuevo.'}`,
    commands: !file ? [] : head ? [auto] : remote !== undefined ? [`git fetch ${quote(remote)}`] : [], ...(file ? { file } : {})
  }
  if (head) return { ...base, title: `${short(ref)} apunta a un commit que no está`, serious: true, commands: [auto], text: `Debería llevar a la rama principal de ${remote} y lleva a un objeto que este clon no tiene. ${harm} La orden vuelve a preguntarle al servidor cuál es.` }
  if (remote !== undefined) return { ...base, title: `${short(ref)} apunta a un commit que no está`, serious: true, commands: [`git branch -d -r ${quote(short(ref))}`, `git fetch ${quote(remote)}`], text: `Es la copia local de una rama de ${remote}. ${harm} La primera orden quita la copia rota y la segunda la vuelve a traer. La rama del servidor no se toca.` }
  return { ...base, title: `${short(ref)} apunta a un commit que no está`, serious: true, commands: [], text: `Es ${ref.startsWith('refs/tags/') ? 'un tag' : 'una rama'} de este clon y su commit ha desaparecido. ${harm} No la borres todavía: comprueba la integridad, mira si otro clon o el servidor lo tienen, y busca en Movimientos dónde estuvo antes.` }
}

/** Bloqueos que hay en el disco ahora mismo. No se puede saber desde fuera si alguien los está usando. */
async function readLocks(runner: GitRunner, repo: Repo): Promise<LockFile[]> {
  const listed = await runner.run({ cwd: repo.root, quiet: true, args: ['worktree', 'list', '--porcelain', '-z'] })
  const roots = listed.code === 0 ? parseWorktrees(listed.stdout).map((w) => w.path) : []
  const trees = await readdir(join(repo.commonDir, 'worktrees')).catch(() => [])
  const out: LockFile[] = []
  const look = async (dir: string, names: string[], worktree: string | null): Promise<void> => {
    for (const name of names) {
      const path = join(dir, name)
      const s = await stat(path).catch(() => null)
      if (s?.isFile()) out.push({ path, what: WHAT[name.replaceAll('\\', '/')] ?? `la referencia ${name.replaceAll('\\', '/').replace(/\.lock$/, '')}`, worktree, at: s.mtimeMs, size: s.size })
    }
  }
  await look(repo.commonDir, ['index.lock', 'HEAD.lock'], roots[0] ?? null)
  for (const name of trees) {
    const dir = join(repo.commonDir, 'worktrees', name)
    const root = await worktreeOf(dir)
    await look(dir, ['index.lock', 'HEAD.lock'], root ?? name)
  }
  await look(repo.commonDir, ['config.lock', 'packed-refs.lock', 'shallow.lock', join('reftable', 'tables.list.lock'), ...(await refLocks(repo))], null)
  return out.sort((a, b) => a.at - b.at)
}
const WHAT: Record<string, string> = {
  'index.lock': 'lo preparado (el índice)', 'HEAD.lock': 'la rama activa', 'config.lock': 'la configuración del repositorio', 'packed-refs.lock': 'las ramas y los tags', 'shallow.lock': 'el límite del clon poco profundo', 'reftable/tables.list.lock': 'las ramas y los tags'
}
/** Cada worktree guarda dónde está su `.git`, a veces con una ruta relativa. */
const worktreeOf = (dir: string): Promise<string | null> => readFile(join(dir, 'gitdir'), 'utf8').then((text) => dirname(resolve(dir, text.trim())), () => null)
async function refLocks(repo: Repo): Promise<string[]> {
  if (repo.refFormat !== 'files') return []
  const found: string[] = []
  const pending = ['refs']
  for (let seen = 0; pending.length > 0 && seen < 5000; seen++) {
    const at = pending.pop()!
    for (const e of await readdir(join(repo.commonDir, at), { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) pending.push(join(at, e.name))
      else if (e.name.endsWith('.lock')) found.push(join(at, e.name))
    }
  }
  return found
}

/** Operaciones a medias en otras carpetas del mismo repositorio. La de esta ya se ve en Cambios. */
async function elsewhere(runner: GitRunner, repo: Repo, state: RepoState): Promise<HealthReport['operations']> {
  const out: HealthReport['operations'] = state.operation ? [{ worktree: repo.root, operation: state.operation, here: true }] : []
  const dirs = [repo.commonDir, ...(await readdir(join(repo.commonDir, 'worktrees')).catch(() => [])).map((n) => join(repo.commonDir, 'worktrees', n))]
  for (const dir of dirs) {
    if (dir === repo.gitDir) continue
    const root = dir === repo.commonDir ? join(repo.commonDir, '..') : await worktreeOf(dir)
    if (!root) continue
    const operation = await readOperation(runner, { ...repo, gitDir: dir, root }).catch(() => null)
    if (operation) out.push({ worktree: root, operation, here: false })
  }
  return out
}

/** Para abrir en el explorador el archivo que se ha enseñado. Solo vale uno que esté en el diagnóstico. */
export async function lockPath(runner: GitRunner, repo: Repo, path: string): Promise<string> {
  if (!(await readLocks(runner, repo)).some((l) => l.path === path)) throw new AppError('NOT_FOUND', 'Ese bloqueo ya no está: quien lo tenía ha terminado.')
  return path
}

