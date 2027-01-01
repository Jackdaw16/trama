import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { DiffDoc, RestorePlan } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { withScratch } from './compare'
import { diffSimulated } from './diff'
import type { GitRunner } from './exec'
import { readBase } from './index-file'
import { preserve } from './merge-abort'
import { unsafePath } from './patches'
import { isInside, type Repo } from './repo'
import { blockedReason, readState, type RepoState } from './state'

/**
 * Recuperar una versión de un archivo sin cambiar de rama y sin tocar los demás. Solo escribe en el disco. Si lo que hay en él no
 * está guardado en ningún sitio, antes se guarda en un stash; si no se puede guardar, no se escribe.
 */
export interface RestoreRecord { plan: RestorePlan; createdAt: number; headKey: string; statusKey: string; mode: string; blob: string; seen: string }
const MODES = new Set(['100644', '100755', '120000'])
const line = (b: Buffer): string => b.toString('utf8').trim()
/** Lo bastante para saber si el archivo es el mismo que se revisó, aunque Git no lo siga. */
const look = async (repo: Repo, path: string): Promise<string> => lstat(join(repo.root, path), { bigint: true }).then((s) => `${s.ino}:${s.size}:${s.mtimeNs}:${s.mode}`, () => '')

async function entryAt(runner: GitRunner, repo: Repo, oid: string, path: string): Promise<{ mode: string; blob: string } | null> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-tree', '-z', '--full-tree', oid, '--', path] })
  const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t/.exec(r.stdout.toString('latin1'))
  return r.code === 0 && m ? { mode: m[1]!, blob: m[3]! } : null
}

/** `from`: cómo se llamaba en esa versión. `to`: dónde se escribe. */
export async function planRestore(runner: GitRunner, repo: Repo, state: RepoState, oid: string, from: string, to: string, planId: string): Promise<RestoreRecord> {
  if (unsafePath(to)) throw new AppError('BAD_REQUEST', 'Esa ruta no es de este repositorio.')
  const found = await entryAt(runner, repo, oid, from)
  const seen = await look(repo, to)
  const entry = state.status.entries.find((e) => e.path === to)
  const plan: RestorePlan = { planId: null, oid, from, to, exists: seen !== '', same: false, backup: null, stop: null }
  const record: RestoreRecord = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, mode: found?.mode ?? '', blob: found?.blob ?? '', seen }
  const stop = (text: string): RestoreRecord => { plan.stop = text; return record }
  const blocked = blockedReason(state)
  if (blocked) return stop(blocked)
  if (!found) return stop('El archivo no existe en esa versión: ahí es donde se eliminó.')
  if (!MODES.has(found.mode)) return stop('En esa versión es un submódulo. Gestiónalo con Git.')
  if (seen !== '') {
    const now = await lstat(join(repo.root, to))
    if (now.isDirectory()) return stop('Ahora hay una carpeta con ese nombre.')
    if (entry?.type === 'unmerged') return stop('El archivo está en conflicto. Resuélvelo antes.')
    if (!entry && !(await tracked(runner, repo, to))) return stop('Git ignora el archivo que hay ahora, así que no se puede guardar una copia antes de sustituirlo. Muévelo tú y repite.')
    if (entry && (entry.type === 'untracked' || entry.y !== '.')) {
      if (!entry.exact || state.status.oid === null) return stop('No se puede guardar una copia de lo que hay ahora, así que no se sustituye.')
      plan.backup = `Antes de recuperar ${to.split('/').at(-1)!}`
    }
  }
  const same = await withTrees(runner, repo, record, (before, after) => Promise.resolve(before === after))
  if (same) { plan.same = true; return record }
  plan.planId = planId
  return record
}
async function tracked(runner: GitRunner, repo: Repo, path: string): Promise<boolean> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-files', '-z', '--cached', '--', path] })
  return r.code === 0 && r.stdout.length > 0
}

/** Lo que hay y lo que habría, como dos árboles con ese único archivo. En un almacén y con un índice aparte. */
async function withTrees<T>(runner: GitRunner, repo: Repo, { plan, mode, blob, seen }: RestoreRecord, read: (before: string, after: string, env: Record<string, string>) => Promise<T>): Promise<T> {
  return withScratch(repo, async (scratch) => {
    const env = { ...scratch, GIT_INDEX_FILE: join(scratch['GIT_OBJECT_DIRECTORY']!, 'indice') }
    const run = async (args: string[], stdin?: string): Promise<string> => {
      const r = await runner.run({ cwd: repo.root, quiet: true, env, args, ...(stdin === undefined ? {} : { stdin }) })
      if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido comparar las dos versiones.')
      return line(r.stdout)
    }
    await run(['read-tree', '--empty'])
    if (seen !== '') await run(['update-index', '-z', '--add', '--stdin'], `${plan.to}\0`)
    const before = await run(['write-tree'])
    await run(['update-index', '--add', '--cacheinfo', `${mode},${blob},${plan.to}`])
    return read(before, await run(['write-tree']), env)
  })
}
export const restoreDiff = (runner: GitRunner, repo: Repo, record: RestoreRecord, signal: AbortSignal): Promise<DiffDoc> =>
  withTrees(runner, repo, record, (before, after, env) => diffSimulated(runner, repo, before, after, env, record.plan.oid.slice(0, 8), record.plan.to, signal)).then((doc) => ({ ...doc, from: 'disco' }))

export async function runRestore(runner: GitRunner, repo: Repo, record: RestoreRecord): Promise<{ path: string; saved: { oid: string; title: string } | null }> {
  const { plan } = record
  const base = await readBase(repo)
  const state = await readState(runner, repo)
  if (state.headKey !== record.headKey || state.statusKey !== record.statusKey || (await look(repo, plan.to)) !== record.seen)
    throw new AppError('STALE_STATE', 'El archivo ha cambiado desde que lo miraste. No se ha escrito nada: míralo otra vez.')
  // Una carpeta del camino puede ser un enlace hacia fuera: Git lo comprueba al escribir, y aquí también.
  const folder = await realpath(dirname(join(repo.root, plan.to))).catch(() => null)
  if (folder !== null && folder !== repo.root && !isInside(repo.root, folder)) throw new AppError('PERMISSION_DENIED', 'La ruta sale del repositorio a través de un enlace. No se ha escrito nada.')
  const entry = state.status.entries.find((e) => e.path === plan.to)
  const saved = plan.backup && entry ? await preserve(runner, repo, state, base, [entry], plan.backup) : null
  const scratch = await mkdtemp(join(tmpdir(), 'trama-version-'))
  try {
    const env = { GIT_INDEX_FILE: join(scratch, 'indice') }
    const index = await runner.run({ cwd: repo.root, quiet: true, kind: 'write', env, args: ['update-index', '--add', '--cacheinfo', `${record.mode},${record.blob},${plan.to}`] })
    if (index.code !== 0) throw classifyFailure(index, 'Git no ha podido preparar esa versión.')
    // Lo escribe Git, con los filtros y los finales de línea que le tocan a esa ruta.
    const r = await runner.run({ cwd: repo.root, kind: 'write', env, args: ['checkout-index', '--force', '--', plan.to] })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido escribir el archivo.')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  if ((await look(repo, plan.to)) === '') throw new AppError('RESULT_UNKNOWN', 'Git dice que lo ha escrito, pero el archivo no está.')
  return { path: plan.to, saved }
}
