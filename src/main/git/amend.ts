import type { AmendContent, AmendOutcome, AmendPlan, CompareFiles, DiffDoc, RewriteStop, TipCommit } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { commit, hasHook } from './commit'
import { cachedArgs, diffCommitFile, diffIndexFile, listArgs } from './diff'
import type { GitRunner } from './exec'
import { IndexDraft, readBase } from './index-file'
import { parseNameStatus, parseNumstat } from './parse-names'
import { dropUnused, savePoint, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { reviewTip } from './rewrite'
import { isGitlinkStaged, type RepoState } from './state'

/**
 * Corregir el último commit. Lo hace `git commit --amend`, con sus hooks y su firma, y por el mismo camino que un commit
 * corriente: Git trabaja sobre un borrador del índice y la rama está retenida mientras arranca. Antes se guarda un punto
 * de recuperación. No es lo mismo que darse cuenta de que un hook ha rehecho un commit: eso está en `landing.ts`.
 */
export interface AmendRecord { plan: AmendPlan; createdAt: number; headKey: string; indexKey: string; parents: string[]; doubtful: string[] }

const MAX_FILES = 5000
const HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-rewrite']

export async function planAmend(runner: GitRunner, repo: Repo, state: RepoState, doubtful: string[], planId: string): Promise<AmendRecord> {
  const { stops, notes, parents, lastFetch } = await reviewTip(runner, repo, state, doubtful, 'amend')
  const oid = state.status.oid
  const staged = state.status.entries.filter((e) => e.x !== '.' && e.type !== 'untracked' && e.type !== 'unmerged')
  const plan: AmendPlan = {
    planId: null, repository: repo.name, worktree: repo.root, branch: state.status.branch, commit: oid ? await readTip(runner, repo, oid) : null, stops, notes, lastFetch,
    files: null, staged: staged.map((e) => e.path), stagedStop: null,
    unstaged: state.status.entries.filter((e) => e.y !== '.' && e.type !== 'untracked').length, untracked: state.status.entries.filter((e) => e.type === 'untracked').length,
    hooks: HOOKS.filter((name) => hasHook(repo, [name]))
  }
  const record: AmendRecord = { plan, createdAt: Date.now(), headKey: state.headKey, indexKey: state.indexKey, parents, doubtful }
  if (stops.length > 0 || !oid) return record

  const parent = parents[0] ?? null
  const now = await listFiles(runner, repo, (format) => listArgs(oid, parent, format), parent ?? '', oid)
  plan.files = { message: now, staged: null }
  if (staged.length > 0) {
    plan.stagedStop = stagedStop(staged.find(isGitlinkStaged)?.path)
    if (!plan.stagedStop) {
      const next = await listFiles(runner, repo, (format) => cachedArgs(repo, parent, format), parent ?? '', '')
      if (next.files.length === 0 && parents.length > 0) plan.stagedStop = { code: 'empty', text: 'Lo preparado deshace todo lo que hacía este commit y quedaría vacío. Git no lo admite así: deshaz el commit con otro.' }
      else plan.files.staged = next
    }
  }
  if (plan.commit?.signed && !(await signs(runner, repo))) plan.notes = [...plan.notes, 'Está firmado, y tu Git no firma por defecto: la versión nueva no llevará firma.']
  plan.planId = planId
  return record
}
const stagedStop = (submodule: string | undefined): RewriteStop | null => submodule === undefined ? null
  : { code: 'submodule', text: `${submodule} es un submódulo preparado, y Trama no los confirma. Puedes corregir solo el mensaje.` }

export async function readTip(runner: GitRunner, repo: Repo, oid: string): Promise<TipCommit> {
  const [meta, raw] = await Promise.all([
    runner.run({ cwd: repo.root, quiet: true, args: ['log', '-1', '--no-show-signature', '--no-notes', '--no-color', '--format=%an%x00%ae%x00%at%x00%B', oid, '--'] }),
    runner.run({ cwd: repo.root, quiet: true, args: ['cat-file', 'commit', oid] })
  ])
  if (meta.code !== 0) throw classifyFailure(meta, 'Git no ha podido leer el último commit.')
  const [name, email, time, ...message] = meta.stdout.toString('utf8').split('\0')
  return { oid, message: message.join('\0').replace(/\n+$/, ''), author: { name: name!, email: email!, time: Number(time) }, signed: /^gpgsig/m.test(raw.stdout.toString('latin1').split('\n\n', 1)[0] ?? '') }
}
const signs = async (runner: GitRunner, repo: Repo): Promise<boolean> =>
  (await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--type=bool', '--get', 'commit.gpgSign'] })).stdout.toString('latin1').trim() === 'true'

export async function listFiles(runner: GitRunner, repo: Repo, args: (format: '--name-status' | '--numstat') => string[], from: string, to: string): Promise<CompareFiles> {
  const opts = { cwd: repo.root, limits: { maxBytes: 64 * 1024 * 1024 } }
  const [names, stats] = await Promise.all([runner.run({ ...opts, args: args('--name-status') }), runner.run({ ...opts, quiet: true, args: args('--numstat') })])
  if (names.code !== 0) throw classifyFailure(names, 'Git no ha podido listar los archivos del commit.')
  const all = parseNameStatus(names.stdout)
  const counts = stats.code === 0 ? parseNumstat(stats.stdout) : new Map<string, { additions: number | null; deletions: number | null }>()
  return { from, to, truncated: all.length > MAX_FILES, files: all.slice(0, MAX_FILES).map((f) => ({ ...f, ...(counts.get(f.path) ?? {}) })) }
}

/** La diferencia final de un archivo: el padre del commit frente a lo que llevará la versión nueva. */
export function amendDiff(runner: GitRunner, repo: Repo, record: AmendRecord, content: AmendContent, path: string, signal: AbortSignal): Promise<DiffDoc> {
  const parent = record.parents[0] ?? null
  return content === 'message' ? diffCommitFile(runner, repo, record.plan.commit!.oid, parent, path, signal) : diffIndexFile(runner, repo, parent, path, record.indexKey, signal)
}

const changed = (): AppError => new AppError('STALE_STATE', 'El repositorio ha cambiado desde que lo revisaste. No se ha cambiado nada; mira la propuesta actualizada.')

export async function runAmend(
  runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: AmendRecord, content: AmendContent, message: string, read: () => Promise<RepoState>
): Promise<AmendOutcome> {
  // La fotografía va antes que el estado: lo que alguien prepare después no se cuela.
  const base = await readBase(repo)
  const state = await read()
  const onlyMessage = content === 'message'
  if (state.headKey !== record.headKey || (!onlyMessage && state.indexKey !== record.indexKey) || state.head.kind !== 'branch') throw changed()
  const { plan, parents } = record
  if (!onlyMessage && plan.files?.staged == null) throw new AppError('NOTHING_STAGED', plan.stagedStop?.text ?? 'No hay nada preparado que añadir.')
  if (onlyMessage && message.trim() === plan.commit!.message.trim()) throw new AppError('BAD_REQUEST', 'El mensaje es el mismo: no hay nada que corregir.')
  // Mientras se escribía el mensaje, otro programa puede haberlo publicado sin mover la rama.
  const [stop] = (await reviewTip(runner, repo, state, record.doubtful, 'amend')).stops
  if (stop) throw new AppError('STALE_STATE', stop.text)

  const { oid, branch } = state.head
  const draft = onlyMessage ? await IndexDraft.ofCommit(runner, repo, base, oid) : await IndexDraft.open(runner, repo, base)
  try {
    const point = await savePoint(runner, repo, journal, { operation: 'amend', branch, before: oid })
    try {
      const outcome = await commit(runner, repo, state, draft, message, { amend: { parents, onlyMessage } })
      // El commit ya está hecho: que falle este apunte solo deja el punto sin su «después».
      await journal.put({ ...point, after: outcome.oid }).catch(() => undefined)
      return { ...outcome, previous: oid, pointId: point.id }
    } catch (error) {
      if (error instanceof AppError && error.code === 'RESULT_UNKNOWN')
        throw new AppError(error.code, `${error.message} La versión anterior, ${oid.slice(0, 8)}, está en Puntos de recuperación.`, { ...(error.detail ? { detail: error.detail } : {}), ...(error.commit ? { commit: error.commit } : {}), cause: error })
      // Git ha dicho que no: nada se ha sustituido. De un fallo que no se reconoce no se saca esa conclusión.
      if (error instanceof AppError) await dropUnused(runner, repo, journal, point).catch(() => undefined)
      throw error
    }
  } finally {
    await draft.dispose()
  }
}
