import { randomBytes } from 'node:crypto'
import type { BrokenRef, RecoveryPoint } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { tips } from './refs'
import type { Repo } from './repo'

/**
 * Puntos de recuperación. Antes de cambiar la historia se guarda una referencia local al commit que se deja atrás, para
 * que Git no lo pueda borrar. La referencia es lo que recupera; el registro solo cuenta qué pasó, y si se pierde o la
 * carpeta se mueve, el punto sigue valiendo. Están fuera de `refs/heads` y `refs/tags`: no salen en listas de ramas ni
 * los envía un push corriente. No guardan ni el índice ni el disco.
 */
export const RECOVERY_SPACE = 'refs/trama/recuperacion/'
export const RECOVERY_ID = /^\d{8}T\d{9}Z-[a-z][a-z-]{0,30}-[0-9a-f]{12}$/

export interface RecoveryEntry {
  id: string
  operation: string
  /** Carpeta común del repositorio y worktree en que se hizo. */
  repo: string
  worktree: string
  branch: string
  before: string
  /** null mientras no conste cómo acabó. */
  after: string | null
  at: number
}
/** Dónde se apunta qué pasó. `put` falla si no ha podido escribir: sin registro no hay salvaguarda. */
export interface RecoveryJournal {
  all(): RecoveryEntry[]
  put(...entries: RecoveryEntry[]): Promise<void>
  drop(ids: ReadonlySet<string>): Promise<void>
}

/** Solo para la sesión. Sirve en las pruebas; la aplicación usa el que escribe en el disco. */
export class MemoryJournal implements RecoveryJournal {
  #points: RecoveryEntry[] = []
  all(): RecoveryEntry[] { return this.#points }
  put(...entries: RecoveryEntry[]): Promise<void> { const ids = new Set(entries.map((e) => e.id)); this.#points = [...this.#points.filter((p) => !ids.has(p.id)), ...entries]; return Promise.resolve() }
  drop(ids: ReadonlySet<string>): Promise<void> { this.#points = this.#points.filter((p) => !ids.has(p.id)); return Promise.resolve() }
}

const MAX_POINTS = 500
/** Con milésimas: el nombre ordena los puntos por antigüedad. */
const stamp = (at: number): string => new Date(at).toISOString().replace(/[-:.]/g, '')
const zero = (repo: Repo): string => '0'.repeat(repo.objectFormat === 'sha256' ? 64 : 40)

/** Guarda el commit que se va a dejar atrás. Si algo falla, no queda nada a medias y quien llama no debe seguir. */
export const savePoint = async (runner: GitRunner, repo: Repo, journal: RecoveryJournal, what: Saved): Promise<RecoveryEntry> => (await savePoints(runner, repo, journal, [what]))[0]!

interface Saved { operation: string; branch: string; before: string }
/** Lo mismo con varios a la vez: todos o ninguno. */
export async function savePoints(runner: GitRunner, repo: Repo, journal: RecoveryJournal, list: Saved[]): Promise<RecoveryEntry[]> {
  const at = Date.now()
  const entries = list.map((what): RecoveryEntry => ({ id: `${stamp(at)}-${what.operation}-${randomBytes(6).toString('hex')}`, ...what, repo: repo.commonDir, worktree: repo.root, after: null, at }))
  const failed = (detail?: string, cause?: unknown): AppError => new AppError('GIT_FAILED', `No se ${entries.length === 1 ? 'ha podido guardar el punto' : 'han podido guardar los puntos'} de recuperación, así que no se ha cambiado nada.`, { ...(detail ? { detail } : {}), cause })
  // El valor anterior es «no existe»: nunca se escribe sobre otra referencia.
  const stdin = `start\n${entries.map((e) => `update ${RECOVERY_SPACE}${e.id} ${e.before} ${zero(repo)}\n`).join('')}prepare\ncommit\n`
  const made = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', '--stdin'], stdin })
  if (made.code !== 0) throw failed(classifyFailure(made, '').detail)
  const now = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--format=%(refname) %(objectname)', `${RECOVERY_SPACE}${stamp(at)}-*`] })
  const there = new Set(now.stdout.toString('latin1').split('\n'))
  if (now.code !== 0 || !entries.every((e) => there.has(`${RECOVERY_SPACE}${e.id} ${e.before}`))) throw failed()
  try {
    await journal.put(...entries)
  } catch (error) {
    await removeRefs(runner, repo, entries.map((e) => ({ id: e.id, oid: e.before }))).catch(() => undefined)
    throw failed(error instanceof Error ? error.message : undefined, error)
  }
  return entries
}

/** Consta que la operación no llegó a hacerse: el punto sobra. Con un resultado incierto no se llama a esto. */
export async function dropUnused(runner: GitRunner, repo: Repo, journal: RecoveryJournal, ...entries: RecoveryEntry[]): Promise<void> {
  await removeRefs(runner, repo, entries.map((e) => ({ id: e.id, oid: e.before })))
  await journal.drop(new Set(entries.map((e) => e.id)))
}

export async function listPoints(runner: GitRunner, repo: Repo, journal: RecoveryJournal, broken: BrokenRef[] = []): Promise<RecoveryPoint[]> {
  const r = await runner.run({
    cwd: repo.root, quiet: true,
    args: ['for-each-ref', `--count=${MAX_POINTS}`, '--sort=-refname', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(authordate:unix)%00%(subject)%00%(*objectname)%00%(*objecttype)%00%(*authordate:unix)%00%(*subject)', RECOVERY_SPACE]
  })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer los puntos de recuperación.')
  const known = new Map(journal.all().map((e) => [e.id, e] as const))
  const points = r.stdout.toString('utf8').split('\n').filter(Boolean).flatMap((line): Omit<RecoveryPoint, 'only'>[] => {
    const [ref, oid, type, ...own] = line.split('\0')
    const tag = type === 'tag'
    const [time, subject, , , peeledTime, peeledSubject] = own
    const id = ref!.slice(RECOVERY_SPACE.length)
    if (!RECOVERY_ID.test(id) || (tag ? own[3] : type) !== 'commit') return []
    // El registro solo se cree si habla del mismo commit que guarda la referencia.
    const entry = known.get(id)
    const sure = entry?.before === oid ? entry : undefined
    return [{
      id, operation: id.slice(20, -13), oid: oid!, commit: tag ? own[2]! : oid!, subject: (tag ? peeledSubject : subject) ?? '', time: Number(tag ? peeledTime : time) || 0, at: sure?.at ?? readStamp(id),
      branch: sure?.branch ?? null, after: sure?.after ?? null, worktree: sure && sure.worktree !== repo.root ? sure.worktree : null
    }]
  })
  const only = await unreachable(runner, repo, points.map((p) => p.commit), broken)
  return points.map((p) => ({ ...p, only: only === null || only.has(p.commit) }))
}
const readStamp = (id: string): number => Date.parse(id.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z.*$/, '$1-$2-$3T$4:$5:$6.$7Z')) || 0

/** De estos commits, los que ninguna rama, tag ni copia remota contiene: sin el punto, Git acabaría borrándolos. null si no se sabe. */
export async function unreachable(runner: GitRunner, repo: Repo, oids: string[], broken: BrokenRef[] = []): Promise<Set<string> | null> {
  if (oids.length === 0) return new Set()
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--stdin', '--not', ...tips(broken)], stdin: `${oids.join('\n')}\n` })
  return r.code === 0 ? new Set(r.stdout.toString('latin1').split('\n').filter(Boolean)) : null
}

/** Quita los puntos elegidos, todos o ninguno, y solo si siguen guardando el commit que se enseñó. */
export async function forgetPoints(runner: GitRunner, repo: Repo, journal: RecoveryJournal, points: { id: string; oid: string }[]): Promise<number> {
  await removeRefs(runner, repo, points)
  await journal.drop(new Set(points.map((p) => p.id))).catch(() => undefined)
  return points.length
}

async function removeRefs(runner: GitRunner, repo: Repo, points: { id: string; oid: string }[]): Promise<void> {
  if (points.some((p) => !RECOVERY_ID.test(p.id))) throw new AppError('BAD_REQUEST', 'Ese punto de recuperación no es válido.')
  const stdin = `start\n${points.map((p) => `delete ${RECOVERY_SPACE}${p.id} ${p.oid}\n`).join('')}prepare\ncommit\n`
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', '--stdin'], stdin })
  if (r.code !== 0) throw classifyFailure(r, 'No se ha quitado ningún punto de recuperación: alguno ha cambiado o ya no está. Mira la lista otra vez.')
}
