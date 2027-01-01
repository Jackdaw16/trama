import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SparsePlan, SparseState } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { unsafePath } from './patches'
import type { Repo } from './repo'
import { blockedReason, readState, type RepoState } from './state'

/** Tener en el disco solo algunas carpetas de un repositorio grande. No borra nada del historial: lo demás sigue en Git y vuelve cuando se pide. */
const LIST = 300
const text = (b: Buffer): string => b.toString('utf8')
export interface SparseRecord { plan: SparsePlan; createdAt: number; headKey: string; statusKey: string; dirs: string[] | null; key: string; lost: string }

async function tracked(runner: GitRunner, repo: Repo): Promise<{ path: string; out: boolean }[]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 256 * 1024 * 1024 }, args: ['ls-files', '-z', '-t', '--stage'] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido listar los archivos.')
  // Un submódulo no es un archivo: el que ya está traído se queda aunque su carpeta salga.
  return splitNul(r.stdout).map(text).flatMap((l) => { const m = /^(\S) (\d+) [0-9a-f]+ \d\t(.+)$/s.exec(l); return m && m[2] !== '160000' ? [{ path: m[3]!, out: m[1] === 'S' }] : [] })
}
async function keptBy(runner: GitRunner, repo: Repo, dirs: string[], paths: string[]): Promise<Set<string>> {
  const folder = await mkdtemp(join(tmpdir(), 'trama-carpetas-'))
  try {
    const rules = join(folder, 'reglas')
    await writeFile(rules, `${dirs.join('\n')}\n`)
    const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 256 * 1024 * 1024 }, args: ['sparse-checkout', 'check-rules', '-z', '--cone', '--rules-file', rules], stdin: paths.map((p) => `${p}\0`).join('') })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido calcular qué archivos quedarían.')
    return new Set(splitNul(r.stdout).map(text))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
/**
 * Al sacar una carpeta, Git borra también lo que ignora en ella: un `.env` que solo existe aquí se pierde. No avisa, así que se mira antes.
 */
async function ignoredOutside(runner: GitRunner, repo: Repo, dirs: string[] | null): Promise<string[]> {
  if (!dirs) return []
  const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 64 * 1024 * 1024 }, args: ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido mirar los archivos ignorados.')
  const found = splitNul(r.stdout).map(text)
  if (found.length === 0) return []
  // Una carpeta entera se comprueba con un nombre cualquiera de dentro.
  const probe = (p: string): string => (p.endsWith('/') ? `${p}x` : p)
  const kept = await keptBy(runner, repo, dirs, found.map(probe))
  return found.filter((p) => !kept.has(probe(p))).sort()
}
export async function readSparse(runner: GitRunner, repo: Repo): Promise<SparseState> {
  const get = async (key: string): Promise<boolean> => text((await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--type=bool', '--get', key] })).stdout).trim() === 'true'
  const [on, cone, files] = await Promise.all([get('core.sparseCheckout'), get('core.sparseCheckoutCone'), tracked(runner, repo)])
  const list = on ? await runner.run({ cwd: repo.root, quiet: true, args: ['sparse-checkout', 'list'] }) : null
  return { on, cone: !on || cone, dirs: on && cone ? text(list!.stdout).split('\n').map((l) => l.trim()).filter(Boolean) : [], total: files.length, present: files.filter((f) => !f.out).length }
}
/** Subcarpetas directas, tal como están en la versión en la que se está. */
export async function sparseFolders(runner: GitRunner, repo: Repo, under: string): Promise<string[]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-tree', '-d', '-z', '--full-tree', '--name-only', 'HEAD', ...(under ? ['--', `${under}/`] : [])] })
  return r.code === 0 ? splitNul(r.stdout).map(text) : []
}

/** `dirs: null`: volver a tenerlo todo. */
export async function planSparse(runner: GitRunner, repo: Repo, state: RepoState, dirs: string[] | null, planId: string): Promise<SparseRecord> {
  const now = await readSparse(runner, repo)
  const files = await tracked(runner, repo)
  const plan: SparsePlan = { planId: null, dirs, leaving: { total: 0, paths: [] }, lost: { total: 0, paths: [] }, arriving: 0, present: 0, stop: blockedReason(state) }
  const record: SparseRecord = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, dirs, key: JSON.stringify(now), lost: '' }
  const stop = (why: string): SparseRecord => { plan.stop = why; return record }
  if (plan.stop) return record
  if (dirs?.length === 0) return stop('Elige al menos una carpeta. Los archivos sueltos de la raíz se quedan siempre.')
  // eslint-disable-next-line no-control-regex
  if (dirs?.some((d) => unsafePath(d) || d.startsWith('-') || /[\u0000-\u001f"\\]/.test(d))) return stop('Alguna de esas carpetas tiene un nombre que sparse-checkout no admite.')
  if (now.on && !now.cone && dirs) return stop('Este clon ya usa patrones propios en sparse-checkout. Vuelve antes al árbol completo, o cámbialos con Git.')
  const [keep, lost] = await Promise.all([dirs ? keptBy(runner, repo, dirs, files.map((f) => f.path)) : null, ignoredOutside(runner, repo, dirs)])
  plan.lost = { total: lost.length, paths: lost.slice(0, LIST) }
  record.lost = lost.join('\0')
  const stays = (path: string): boolean => keep === null || keep.has(path)
  const leaving = files.filter((f) => !f.out && !stays(f.path)).map((f) => f.path)
  plan.leaving = { total: leaving.length, paths: leaving.slice(0, LIST) }
  plan.arriving = files.filter((f) => f.out && stays(f.path)).length
  plan.present = files.filter((f) => stays(f.path)).length
  const gone = new Set(leaving)
  const dirty = state.status.entries.filter((e) => e.type !== 'untracked' && gone.has(e.path)).map((e) => e.path)
  if (dirty.length > 0) return stop(`Hay cambios sin confirmar en ${dirty.length === 1 ? dirty[0]! : `${dirty.length} archivos`} que dejarían de estar en el disco. Confírmalos o guárdalos antes.`)
  const same = dirs === null ? !now.on : now.on && now.cone && [...dirs].sort().join('\n') === [...now.dirs].sort().join('\n')
  if (!same) plan.planId = planId
  return record
}

/** `lose`: se ha visto lo ignorado que Git borraría y se ha dicho que sí. */
export async function runSparse(runner: GitRunner, repo: Repo, record: SparseRecord, lose: boolean): Promise<SparseState> {
  if (record.lost && !lose) throw new AppError('BAD_REQUEST', 'Git borraría archivos ignorados que solo existen en esa carpeta. Cópialos a otro sitio o confirma que no los necesitas.')
  const state = await readState(runner, repo)
  if (state.headKey !== record.headKey || state.statusKey !== record.statusKey || JSON.stringify(await readSparse(runner, repo)) !== record.key || (await ignoredOutside(runner, repo, record.dirs)).join('\0') !== record.lost) throw new AppError('STALE_STATE', 'Algo ha cambiado desde que lo revisaste. No se ha tocado la carpeta: míralo otra vez.')
  const r = record.dirs === null ? await runner.run({ cwd: repo.root, kind: 'write', args: ['sparse-checkout', 'disable'] })
    : await runner.run({ cwd: repo.root, kind: 'write', args: ['sparse-checkout', 'set', '--cone', '--stdin'], stdin: `${record.dirs.join('\n')}\n` })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido cambiar qué carpetas hay en el disco.')
  const now = await readSparse(runner, repo)
  if (now.present < record.plan.present) throw new AppError('RESULT_UNKNOWN', 'Git ha terminado, pero faltan en el disco archivos que tenían que estar. Revisa la carpeta.')
  return now
}
