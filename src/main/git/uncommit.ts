import type { RewriteStop, UncommitKeep, UncommitOutcome, UncommitPlan } from '../../shared/types'
import { listFiles, readTip } from './amend'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { resolveEnd } from './compare'
import { listArgs } from './diff'
import type { GitRunner } from './exec'
import { unseen } from './ignore'
import { IndexDraft, readBase } from './index-file'
import { splitNul } from './nul-split'
import { dropUnused, savePoint, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { reviewTip } from './rewrite'
import type { RepoState } from './state'

/**
 * Deshacer el último commit: la rama vuelve a su padre y el disco no se toca. Es lo que hacen `git reset --soft` y
 * `--mixed`, pero la rama solo se mueve si sigue donde se vio: `git reset` la llevaría atrás aunque otro programa acabara
 * de confirmar encima. Antes se guarda un punto de recuperación.
 */
export interface UncommitRecord { plan: UncommitPlan; createdAt: number; headKey: string; indexKey: string; doubtful: string[] }

export async function planUncommit(runner: GitRunner, repo: Repo, state: RepoState, doubtful: string[], planId: string): Promise<UncommitRecord> {
  const { stops, notes, parents, lastFetch } = await reviewTip(runner, repo, state, doubtful, 'uncommit')
  const oid = state.status.oid
  const plan: UncommitPlan = {
    planId: null, repository: repo.name, worktree: repo.root, branch: state.status.branch, commit: oid ? await readTip(runner, repo, oid) : null, parent: null, stops, notes, lastFetch,
    files: null, staged: state.status.entries.filter((e) => e.x !== '.' && e.type !== 'untracked' && e.type !== 'unmerged').map((e) => e.path), diskStop: null, hidden: []
  }
  const record: UncommitRecord = { plan, createdAt: Date.now(), headKey: state.headKey, indexKey: state.indexKey, doubtful }
  if (stops.length > 0 || !oid) return record
  const [parent] = parents
  if (parent === undefined) {
    plan.stops = [{ code: 'first', text: 'Es el primer commit: no hay ninguno anterior al que volver. Puedes corregirlo, o seguir con otro encima.' }]
    return record
  }
  const { subject } = await resolveEnd(runner, repo, state, parent)
  plan.parent = { oid: parent, subject }
  plan.files = await listFiles(runner, repo, (format) => listArgs(oid, parent, format), parent, oid)
  const paths = await changedPaths(runner, repo, oid, parent)
  plan.diskStop = await diskStop(runner, repo, state, paths.all)
  plan.hidden = await unseen(runner, repo, paths.added)
  plan.planId = planId
  return record
}

/** Todas las rutas del commit. `files` puede venir recortada, y de esto depende que no se pierda nada. */
async function changedPaths(runner: GitRunner, repo: Repo, oid: string, parent: string): Promise<{ all: Set<string>; added: string[] }> {
  const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 256 * 1024 * 1024 }, args: ['diff-tree', '-r', '-z', '--name-status', '--no-renames', '--no-relative', parent, oid, '--'] })
  if (r.code !== 0 || r.limit) throw classifyFailure(r, 'Git no ha podido leer los archivos del commit.')
  const f = splitNul(r.stdout)
  const all = new Set<string>()
  const added: string[] = []
  for (let i = 0; i + 1 < f.length; i += 2) {
    all.add(f[i + 1]!.toString('latin1'))
    if (f[i]!.toString('latin1') === 'A') added.push(f[i + 1]!.toString('utf8'))
  }
  return { all, added }
}

/**
 * Dejar los cambios sin preparar rehace el índice. Solo si lo que hay en él está también en el disco, y a la vista: de un
 * archivo con `assume-unchanged` o `skip-worktree` Git no mira el disco, y su cambio desaparecería sin que nada lo dijera.
 */
async function diskStop(runner: GitRunner, repo: Repo, state: RepoState, paths: Set<string>): Promise<RewriteStop | null> {
  const unique = state.status.entries.find((e) => e.type !== 'untracked' && e.x !== '.' && e.y !== '.')
  if (unique) return { code: 'only-index', text: `${unique.path} tiene preparada una versión que no es la del disco, y se perdería.` }
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-files', '-v', '-z'], limits: { maxBytes: 256 * 1024 * 1024 } })
  if (r.code !== 0 || r.limit) throw classifyFailure(r, 'Git no ha podido leer el índice.')
  const staged = new Set(state.status.entries.filter((e) => e.type !== 'untracked' && e.x !== '.').map((e) => e.pathBytes.toString('latin1')))
  const away = splitNul(r.stdout).find((line) => /^[Sa-z]/.test(line.toString('latin1', 0, 1)) && [paths, staged].some((set) => set.has(line.toString('latin1', 2))))
  return away ? { code: 'sparse', text: `Git tiene orden de no mirar en el disco ${away.toString('utf8', 2)} (sparse checkout o assume-unchanged): su cambio dejaría de verse.` } : null
}

const changed = (): AppError => new AppError('STALE_STATE', 'El repositorio ha cambiado desde que lo revisaste. No se ha deshecho nada; mira la propuesta actualizada.')

export async function runUncommit(runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: UncommitRecord, keep: UncommitKeep, read: () => Promise<RepoState>): Promise<UncommitOutcome> {
  // La fotografía va antes que el estado: si alguien prepara algo después, el índice ya no será este y no se sustituye.
  const base = await readBase(repo)
  const state = await read()
  if (state.headKey !== record.headKey || state.indexKey !== record.indexKey || state.head.kind !== 'branch') throw changed()
  const { oid, branch } = state.head
  const parent = record.plan.parent!.oid
  // Mientras se decidía, otro programa puede haberlo publicado sin mover la rama.
  const [stop] = (await reviewTip(runner, repo, state, record.doubtful, 'uncommit')).stops
  if (stop) throw new AppError('STALE_STATE', stop.text)
  let draft: IndexDraft | null = null
  if (keep === 'disk') {
    const lost = await diskStop(runner, repo, state, (await changedPaths(runner, repo, oid, parent)).all)
    if (lost) throw new AppError('STALE_STATE', `${lost.text} No se ha deshecho nada.`)
    draft = await IndexDraft.ofCommit(runner, repo, base, parent, false)
  }
  try {
    const point = await savePoint(runner, repo, journal, { operation: 'uncommit', branch, before: oid })
    try {
      await moveBack(runner, repo, branch, oid, parent, draft)
    } catch (error) {
      if (error instanceof AppError && error.code === 'RESULT_UNKNOWN') throw error
      await dropUnused(runner, repo, journal, point).catch(() => undefined)
      throw error
    }
    await journal.put({ ...point, after: parent }).catch(() => undefined)
    return { branch, previous: oid, now: parent, keep, pointId: point.id }
  } finally {
    await draft?.dispose()
  }
}

/**
 * Los dos cambios, el del índice y el de la rama, con los bloqueos de Git en la mano. Primero se reserva la rama, que
 * tiene que seguir en su commit; después se instala el índice, si sigue siendo el que se leyó; y solo entonces se mueve la
 * rama. Si algo de eso falla, la reserva se suelta y no ha cambiado nada.
 */
async function moveBack(runner: GitRunner, repo: Repo, branch: string, from: string, to: string, draft: IndexDraft | null): Promise<void> {
  const git = runner.dialog({
    cwd: repo.root, args: ['update-ref', '-m', 'reset: moving to HEAD~1', '--stdin'],
    // Con ORIG_HEAD, como haría `git reset`: quien sepa Git lo buscará ahí.
    stdin: `start\nupdate refs/heads/${branch} ${to} ${from}\nupdate ORIG_HEAD ${from}\nprepare\n`
  })
  if (!(await git.until('prepare: ok'))) {
    const { code, stderr } = await git.close()
    if (/but expected|unable to resolve/i.test(stderr)) throw changed()
    if (/lock/i.test(stderr)) throw new AppError('INDEX_LOCKED', 'Otro proceso de Git está cambiando la rama. No se ha deshecho nada; espera a que termine y repite.', { detail: stderr.trim().slice(0, 2000) })
    throw classifyFailure({ code: code ?? 1, stderr }, 'Git no ha dejado mover la rama. No se ha deshecho nada.')
  }
  try {
    // La rama puede ser la misma y ya no estar puesta. Con la reserva hecha, esta lectura ya no puede cambiar.
    const head = await runner.run({ cwd: repo.root, args: ['symbolic-ref', '--quiet', 'HEAD'], quiet: true })
    if (head.stdout.toString('utf8').replace(/\n$/, '') !== `refs/heads/${branch}`) throw changed()
    await draft?.install()
  } catch (error) {
    await git.close()
    throw error
  }
  git.send('commit\n')
  const done = await git.until('commit: ok')
  const { stderr } = await git.close()
  if (!done) throw new AppError('RESULT_UNKNOWN', `Git no ha confirmado que ${branch} haya vuelto a ${to.slice(0, 8)}. El commit ${from.slice(0, 8)} está en Puntos de recuperación. Mira el historial antes de repetir.`, { commit: from, ...(stderr.trim() ? { detail: stderr.trim().slice(0, 2000) } : {}) })
}
