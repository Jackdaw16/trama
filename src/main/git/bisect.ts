import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { BisectCommit, BisectPlan, BisectState } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { resolveEnd } from './compare'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { realPath, type Repo } from './repo'
import type { RepoState } from './state'
import { listFolders } from './worktrees'

/**
 * Encontrar el commit que rompió algo probando a mitad de camino. Todo ocurre en una carpeta aparte: lo que hay abierto no se mueve, ni
 * su rama ni sus archivos. Git guarda las marcas en esa carpeta, así que la búsqueda sigue ahí después de cerrar Trama.
 */
const PREFIX = 'trama-bisect-'
const text = (b: Buffer): string => b.toString('utf8')

async function commits(runner: GitRunner, repo: Repo, oids: string[]): Promise<Map<string, BisectCommit>> {
  const out = new Map<string, BisectCommit>()
  if (oids.length === 0) return out
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '--no-walk=unsorted', '--stdin', '-z', '--no-show-signature', '--no-color', '--format=%H%x00%s%x00%an%x00%at'], stdin: `${oids.join('\n')}\n` })
  const f = splitNul(r.stdout).map(text)
  for (let i = 0; i + 3 < f.length; i += 4) out.set(f[i]!, { oid: f[i]!, subject: f[i + 1]!, author: f[i + 2]!, time: Number(f[i + 3]) || 0 })
  return out
}
const folderOf = async (runner: GitRunner, repo: Repo): Promise<{ path: string; missing: boolean } | null> => (await listFolders(runner, repo)).find((w) => basename(w.path).startsWith(PREFIX)) ?? null

export interface BisectRecord { plan: BisectPlan; createdAt: number; good: string; bad: string }
export async function planBisect(runner: GitRunner, repo: Repo, state: RepoState, good: string, bad: string, planId: string): Promise<BisectRecord> {
  const [from, to] = await Promise.all([resolveEnd(runner, repo, state, good), resolveEnd(runner, repo, state, bad)])
  const names = await commits(runner, repo, [from.oid, to.oid])
  const plan: BisectPlan = { planId: null, good: names.get(from.oid)!, bad: names.get(to.oid)!, commits: 0, steps: 0, stop: null }
  const record: BisectRecord = { plan, createdAt: Date.now(), good: from.oid, bad: to.oid }
  const stop = (why: string): BisectRecord => { plan.stop = why; return record }
  if (await folderOf(runner, repo)) return stop('Ya hay una búsqueda en curso en este repositorio. Termínala antes de empezar otra.')
  if (from.oid === to.oid) return stop('Son el mismo commit: elige uno en el que funcionaba.')
  const before = await runner.run({ cwd: repo.root, quiet: true, args: ['merge-base', '--is-ancestor', from.oid, to.oid] })
  if (before.code !== 0) return stop('El que funcionaba tiene que ser anterior al que falla, en la misma historia.')
  plan.commits = Number(text((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--count', `${from.oid}..${to.oid}`, '--'] })).stdout).trim()) || 0
  plan.steps = Math.ceil(Math.log2(Math.max(1, plan.commits)))
  plan.planId = planId
  return record
}

/** `home`: carpeta de datos de Trama, donde se crea la de trabajo. */
export async function startBisect(runner: GitRunner, repo: Repo, { good, bad }: BisectRecord, home: string): Promise<BisectState> {
  if (await folderOf(runner, repo)) throw new AppError('OPERATION_IN_PROGRESS', 'Ya hay una búsqueda en curso en este repositorio.')
  await mkdir(home, { recursive: true })
  const path = join(realPath(home), `${PREFIX}${randomBytes(4).toString('hex')}`)
  const add = await runner.run({ cwd: repo.root, kind: 'write', args: ['worktree', 'add', '--detach', '--no-guess-remote', path, bad] })
  if (add.code !== 0 && !existsSync(join(path, '.git'))) throw classifyFailure(add, 'Git no ha podido crear la carpeta de la búsqueda.')
  const start = await runner.run({ cwd: path, kind: 'write', args: ['bisect', 'start', bad, good] })
  if (start.code !== 0) {
    await runner.run({ cwd: repo.root, kind: 'write', args: ['worktree', 'remove', '--force', '--', path] })
    throw classifyFailure(start, 'Git no ha podido empezar la búsqueda.')
  }
  return readBisect(runner, repo)
}

export async function readBisect(runner: GitRunner, repo: Repo): Promise<BisectState> {
  const none: BisectState = { path: null, missing: false, good: null, bad: null, current: null, left: 0, steps: 0, log: [], culprit: null, suspects: [], tools: [], edited: 0 }
  const folder = await folderOf(runner, repo)
  if (!folder) return none
  const out: BisectState = { ...none, path: folder.path, missing: folder.missing || !existsSync(folder.path) }
  if (out.missing) return out
  const run = (args: string[]) => runner.run({ cwd: folder.path, quiet: true, args })
  const [log, head, vars, status] = await Promise.all([run(['bisect', 'log']), run(['rev-parse', 'HEAD']), run(['rev-list', '--bisect-vars', 'refs/bisect/bad', '--not', '--glob=refs/bisect/good-*', '--']), run(['status', '--porcelain', '-z', '--untracked-files=no', '--no-renames'])])
  const marks: { oid: string; verdict: 'good' | 'bad' | 'skip' }[] = []
  const suspects: string[] = []
  let culprit: string | null = null
  for (const line of text(log.stdout).split('\n')) {
    // Desde 2.5x Git escribe `first 'bad' commit`, con comillas; antes, sin ellas.
    const m = /^# (good|bad|skip|first bad commit|possible first bad commit): \[([0-9a-f]{40,64})\]/.exec(line.replace(/^(# (?:possible )?first )'bad'/, '$1bad'))
    if (!m) continue
    if (m[1] === 'first bad commit') culprit = m[2]!
    else if (m[1] === 'possible first bad commit') suspects.push(m[2]!)
    else marks.push({ oid: m[2]!, verdict: m[1] as 'good' | 'bad' | 'skip' })
  }
  const names = await commits(runner, repo, [...new Set([...marks.map((m) => m.oid), ...suspects, ...(culprit ? [culprit] : []), text(head.stdout).trim()].filter(Boolean))])
  const first = (v: 'good' | 'bad'): number => marks.findIndex((m) => m.verdict === v)
  const ends = [first('bad'), first('good')]
  const value = (key: string): number => Number(new RegExp(`^${key}='?(\\d+)`, 'm').exec(text(vars.stdout))?.[1] ?? 0)
  const left = culprit ? 0 : value('bisect_all')
  return {
    ...out, bad: names.get(marks[ends[0]!]?.oid ?? '') ?? null, good: names.get(marks[ends[1]!]?.oid ?? '') ?? null, current: culprit ? null : (names.get(text(head.stdout).trim()) ?? null),
    left, steps: Math.ceil(Math.log2(Math.max(1, left))), log: marks.filter((_, i) => !ends.includes(i)).flatMap((m) => { const c = names.get(m.oid); return c ? [{ ...c, verdict: m.verdict }] : [] }),
    culprit: culprit ? (names.get(culprit) ?? null) : null, suspects: culprit ? [] : suspects.flatMap((o) => names.get(o) ?? []), tools: await toolsIn(folder.path), edited: status.code === 0 ? splitNul(status.stdout).length : 0
  }
}
/** Con qué se construye lo que hay en la carpeta, mirando solo sus dos primeros niveles. */
async function toolsIn(path: string): Promise<BisectState['tools']> {
  const names = await readdir(path).catch(() => [])
  const inner = (await Promise.all(names.filter((n) => !n.startsWith('.') && !n.includes('.')).slice(0, 60).map((n) => readdir(join(path, n)).catch(() => [])))).flat()
  const all = [...names, ...inner]
  return [...(all.includes('pom.xml') ? ['maven' as const] : []), ...(all.some((n) => /\.(?:sln|slnx|csproj|fsproj)$/i.test(n)) ? ['dotnet' as const] : [])]
}

async function inFolder(runner: GitRunner, repo: Repo): Promise<BisectState & { path: string }> {
  const state = await readBisect(runner, repo)
  if (!state.path || state.missing) throw new AppError('NOT_FOUND', 'La carpeta de la búsqueda ya no está.')
  return state as BisectState & { path: string }
}
/** `expected`: el commit que se estaba mirando. Si es otro, no se marca. */
export async function markBisect(runner: GitRunner, repo: Repo, verdict: 'good' | 'bad' | 'skip', expected: string): Promise<BisectState> {
  const state = await inFolder(runner, repo)
  if (state.culprit) throw new AppError('BAD_REQUEST', 'La búsqueda ya ha terminado.')
  if (state.current?.oid !== expected) throw new AppError('STALE_STATE', 'La carpeta de la búsqueda está ahora en otro commit. No se ha marcado nada.')
  if (state.edited > 0) throw new AppError('DIRTY_TREE', 'Has cambiado archivos en la carpeta de la búsqueda, y Git no puede pasar al siguiente commit. Descártalos allí y repite.')
  const r = await runner.run({ cwd: state.path, kind: 'write', args: ['bisect', verdict] })
  const now = await readBisect(runner, repo)
  // Cuando solo quedan commits saltados, Git termina con error, pero la respuesta está en su registro.
  if (r.code !== 0 && now.suspects.length === 0 && !now.culprit) throw classifyFailure(r, 'Git no ha podido seguir la búsqueda.')
  return now
}
/** Quita la última marca y vuelve a donde se estaba. */
export async function unmarkBisect(runner: GitRunner, repo: Repo): Promise<BisectState> {
  const state = await inFolder(runner, repo)
  if (state.log.length === 0) throw new AppError('BAD_REQUEST', 'No hay ninguna marca que quitar.')
  if (state.edited > 0) throw new AppError('DIRTY_TREE', 'Has cambiado archivos en la carpeta de la búsqueda. Descártalos allí y repite.')
  const log = text((await runner.run({ cwd: state.path, quiet: true, args: ['bisect', 'log'] })).stdout).split('\n')
  const last = log.findLastIndex((l) => /^git bisect (?:good|bad|skip) /.test(l))
  const dir = await mkdtemp(join(tmpdir(), 'trama-marcas-'))
  try {
    const file = join(dir, randomUUID())
    await writeFile(file, `${log.slice(0, last).filter((l) => l.startsWith('git bisect ')).join('\n')}\n`)
    const r = await runner.run({ cwd: state.path, kind: 'write', args: ['bisect', 'replay', file] })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido volver a la marca anterior.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  return readBisect(runner, repo)
}
/** Borra la carpeta de la búsqueda, que es de Trama. Lo que se haya compilado en ella se va; lo editado a mano, solo con `force`. */
export async function endBisect(runner: GitRunner, repo: Repo, force: boolean): Promise<null> {
  const folder = await folderOf(runner, repo)
  if (!folder) return null
  const state = await readBisect(runner, repo)
  if (state.edited > 0 && !force) throw new AppError('DIRTY_TREE', `Hay ${state.edited === 1 ? 'un archivo cambiado' : `${state.edited} archivos cambiados`} a mano en la carpeta de la búsqueda.`)
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['worktree', 'remove', '--force', '--', folder.path] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido borrar la carpeta de la búsqueda. Cierra lo que la tenga abierta y repite.')
  return null
}
