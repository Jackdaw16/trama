import type { PatchPlan, PatchProblem, PatchScope } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { compareFiles, withScratch } from './compare'
import { diffSimulated } from './diff'
import type { DiffDoc } from '../../shared/types'
import type { GitRunner } from './exec'
import { IndexDraft, readBase } from './index-file'
import { splitNul } from './nul-split'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { lockReason, readState, type RepoState } from './state'

/**
 * Parches. Salen como los escribe `git format-patch`, o como un `git diff` si son cambios sin confirmar. Al entrar, Git los
 * ensaya sobre el disco de ahora: o encajan enteros o no se escribe nada. Una ruta que se sale del repositorio o que
 * apunta a `.git` se rechaza antes de mirar lo demás.
 */
export const PATCH_MAX = 20 * 1024 * 1024
const NUL = Buffer.from([0])

export async function exportCommits(runner: GitRunner, repo: Repo, oids: string[]): Promise<Buffer> {
  const parts: Buffer[] = []
  const parents = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--no-walk=unsorted', '--parents', '--stdin'], stdin: `${oids.join('\n')}\n` })
  if (parents.code !== 0) throw new AppError('NOT_FOUND', 'Alguno de esos commits no está en este clon.')
  if (parents.stdout.toString('latin1').split('\n').some((l) => l.split(' ').length > 2)) throw new AppError('BAD_REQUEST', 'Hay un commit de fusión, y un parche no puede llevarla. Exporta los commits que trajo.')
  for (const [i, oid] of oids.entries()) {
    const r = await runner.run({ cwd: repo.root, args: ['format-patch', '--stdout', '-1', '--no-signature', '--no-cover-letter', '--full-index', '--binary', ...(oids.length > 1 ? ['--start-number', String(i + 1)] : []), oid], limits: { maxBytes: PATCH_MAX } })
    if (r.limit) throw new AppError('BAD_REQUEST', 'El parche pasaría de 20 MB. Exporta menos commits.')
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido escribir el parche.')
    parts.push(r.stdout)
  }
  return Buffer.concat(parts)
}

/** `index`: lo preparado. `worktree`: lo que falta por preparar. Los archivos nuevos sin seguimiento no salen en un diff. */
export async function exportChanges(runner: GitRunner, repo: Repo, entries: StatusEntry[], scope: PatchScope): Promise<Buffer> {
  const wanted = entries.filter((e) => e.type !== 'untracked' && (scope === 'index' ? e.x !== '.' : e.y !== '.') && lockReason(e) === undefined)
  if (wanted.length === 0) throw new AppError('NOTHING_SELECTED', 'No hay cambios que exportar. Los archivos nuevos hay que prepararlos antes.')
  const r = await runner.run({ cwd: repo.root, args: ['diff', ...(scope === 'index' ? ['--cached'] : []), '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '--', ...wanted.flatMap((e) => [e.path, ...(e.origPath ? [e.origPath] : [])])], limits: { maxBytes: PATCH_MAX } })
  if (r.limit) throw new AppError('BAD_REQUEST', 'El parche pasaría de 20 MB. Exporta menos archivos.')
  if (r.code !== 0 || r.stdout.length === 0) throw classifyFailure(r, 'Git no ha podido escribir el parche.')
  return r.stdout
}

export interface PatchRecord { plan: PatchPlan; createdAt: number; headKey: string; statusKey: string; data: Buffer }

/** Fuera del repositorio, dentro de `.git`, absoluta o con unidad: no se aplica ninguna parte del parche. */
export function unsafePath(path: string): boolean {
  const parts = path.replaceAll('\\', '/').split('/')
  return path === '' || /^[/\\]/.test(path) || /^[A-Za-z]:/.test(path) || parts.some((p) => p === '..' || p === '.' || /^\.git[ .]*$/i.test(p) || /^git~1$/i.test(p))
}

export async function planPatch(runner: GitRunner, repo: Repo, state: RepoState, data: Buffer, file: string, planId: string, signal: AbortSignal): Promise<PatchRecord> {
  const plan: PatchPlan = { planId: null, file, files: null, paths: [], problems: [], mixed: [], stop: null }
  const record: PatchRecord = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, data }
  if (data.length > PATCH_MAX) { plan.stop = 'El parche pasa de 20 MB.'; return record }
  if (state.operation || state.status.entries.some((e) => e.type === 'unmerged')) { plan.stop = 'Hay una operación a medias o archivos en conflicto. Termínalo antes de aplicar un parche.'; return record }
  const opts = { cwd: repo.root, signal, stdin: data }
  const listed = await runner.run({ ...opts, args: ['apply', '--numstat', '-z', '-'] })
  if (listed.code !== 0) {
    plan.stop = /invalid path|inconsistent|beyond a symbolic link/i.test(listed.stderr) ? 'El parche está mal formado o nombra rutas que Git no admite. No se aplica.' : 'No es un parche de Git, o está cortado o modificado: no se puede leer.'
    return record
  }
  // Cada archivo: añadidas, quitadas y ruta. En un renombrado, la ruta va vacía y siguen las dos.
  const fields = splitNul(listed.stdout).map((b) => b.toString('utf8'))
  for (let i = 0; i < fields.length; i++) {
    const path = fields[i]!.split('\t').slice(2).join('\t')
    if (path === '') { plan.paths.push(fields[i + 1] ?? '', fields[i + 2] ?? ''); i += 2 } else plan.paths.push(path)
  }
  plan.paths = [...new Set(plan.paths)]
  const outside = plan.paths.filter(unsafePath)
  if (outside.length > 0) { plan.problems = outside.map((path) => ({ path, text: 'Se sale del repositorio o toca los datos de Git.' })); plan.stop = 'El parche escribe donde no debe. No se aplica ninguna parte.'; return record }
  if (plan.paths.length === 0) { plan.stop = 'El parche no cambia ningún archivo.'; return record }

  const check = await runner.run({ ...opts, args: ['apply', '--check', '--whitespace=nowarn', '-'] })
  if (check.code !== 0) {
    plan.problems = problemsIn(check.stderr)
    plan.stop = plan.problems.length > 0 ? 'No encaja con los archivos de ahora, y Trama no aplica un parche a medias. Seguramente se hizo sobre otra versión: cambia a la rama o al commit del que salió.' : 'Git no admite este parche.'
    return record
  }
  const touched = new Set(plan.paths)
  plan.mixed = state.status.entries.filter((e) => touched.has(e.path) || (e.origPath !== null && touched.has(e.origPath))).map((e) => e.path)
  plan.files = await preview(runner, repo, state, data, async (before, after, env) => compareFiles(runner, repo, before, after, signal, env))
  plan.planId = planId
  return record
}

function problemsIn(stderr: string): PatchProblem[] {
  const out = new Map<string, string>()
  for (const line of stderr.split('\n')) {
    const at = /^error: patch failed: (.+):(\d+)$/.exec(line)
    const why = /^error: (.+): (patch does not apply|No such file or directory|already exists in (?:working directory|index)|does not match index|does not exist in index|wrong type)$/.exec(line)
    if (at) out.set(at[1]!, `No encaja en la línea ${at[2]}.`)
    else if (why && !out.has(why[1]!)) out.set(why[1]!, /already exists/.test(why[2]!) ? 'Ya existe.' : /No such|not exist/.test(why[2]!) ? 'No existe aquí.' : 'No encaja.')
  }
  return [...out].map(([path, text]) => ({ path, text }))
}

/** Antes y después como árboles de un almacén aparte. `before` es el disco de ahora, en lo que el parche toca. */
async function preview<T>(runner: GitRunner, repo: Repo, state: RepoState, data: Buffer, read: (before: string, after: string, env: Record<string, string>) => Promise<T>): Promise<T> {
  return withScratch(repo, async (store) => {
    const draft = await IndexDraft.open(runner, repo, await readBase(repo))
    const env = { ...draft.env, ...store }
    const run = async (args: string[], stdin?: Buffer): Promise<string> => {
      const r = await runner.run({ cwd: repo.root, kind: 'write', env, args, ...(stdin ? { stdin } : {}) })
      if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido calcular cómo quedarían los archivos.')
      return r.stdout.toString('latin1').trim()
    }
    try {
      const loose = state.status.entries.filter((e) => e.type !== 'unmerged' && e.y !== '.' && lockReason(e) === undefined && !e.path.endsWith('/'))
      if (loose.length > 0) await run(['update-index', '-z', '--add', '--remove', '--stdin'], Buffer.concat(loose.flatMap((e) => [e.pathBytes, NUL])))
      const before = await run(['write-tree'])
      await run(['apply', '--cached', '--whitespace=nowarn', '-'], data)
      return await read(before, await run(['write-tree']), store)
    } finally {
      await draft.dispose()
    }
  })
}

export function patchDiff(runner: GitRunner, repo: Repo, state: RepoState, { data }: PatchRecord, path: string, signal: AbortSignal): Promise<DiffDoc> {
  return preview(runner, repo, state, data, (before, after, env) => diffSimulated(runner, repo, before, after, env, 'con el parche', path, signal))
}

/** Lo escribe en el disco, sin preparar y sin confirmar. Git aplica todo o nada. */
export async function runPatch(runner: GitRunner, repo: Repo, record: PatchRecord): Promise<{ count: number }> {
  const state = await readState(runner, repo)
  if (state.headKey !== record.headKey || state.statusKey !== record.statusKey) throw new AppError('STALE_STATE', 'Los archivos han cambiado desde que lo revisaste. No se ha aplicado nada: míralo otra vez.')
  const r = await runner.run({ cwd: repo.root, kind: 'write', stdin: record.data, args: ['apply', '--whitespace=nowarn', '-'] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido aplicar el parche. No se ha escrito nada.')
  return { count: record.plan.files?.files.length ?? record.plan.paths.length }
}
