import { randomBytes } from 'node:crypto'
import type { RecoveryPoint } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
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
  put(entry: RecoveryEntry): Promise<void>
  drop(ids: ReadonlySet<string>): Promise<void>
}

/** Solo para la sesión. Sirve en las pruebas; la aplicación usa el que escribe en el disco. */
export class MemoryJournal implements RecoveryJournal {
  #points: RecoveryEntry[] = []
  all(): RecoveryEntry[] { return this.#points }
  put(entry: RecoveryEntry): Promise<void> { this.#points = [...this.#points.filter((p) => p.id !== entry.id), entry]; return Promise.resolve() }
  drop(ids: ReadonlySet<string>): Promise<void> { this.#points = this.#points.filter((p) => !ids.has(p.id)); return Promise.resolve() }
}

const MAX_POINTS = 500
/** Con milésimas: el nombre ordena los puntos por antigüedad. */
const stamp = (at: number): string => new Date(at).toISOString().replace(/[-:.]/g, '')
const zero = (repo: Repo): string => '0'.repeat(repo.objectFormat === 'sha256' ? 64 : 40)
const tipOf = async (runner: GitRunner, repo: Repo, ref: string): Promise<string | null> => {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--quiet', '--verify', ref] })
  return r.code === 0 ? r.stdout.toString('latin1').trim() : null
}

/** Guarda el commit que se va a dejar atrás. Si algo falla, no queda nada a medias y quien llama no debe seguir. */
export async function savePoint(runner: GitRunner, repo: Repo, journal: RecoveryJournal, what: { operation: string; branch: string; before: string }): Promise<RecoveryEntry> {
  const at = Date.now()
  const id = `${stamp(at)}-${what.operation}-${randomBytes(6).toString('hex')}`
  const entry: RecoveryEntry = { id, ...what, repo: repo.commonDir, worktree: repo.root, after: null, at }
  const ref = RECOVERY_SPACE + id
  const failed = (detail?: string, cause?: unknown): AppError => new AppError('GIT_FAILED', 'No se ha podido guardar el punto de recuperación, así que no se ha cambiado nada.', { ...(detail ? { detail } : {}), cause })
  // El valor anterior es «no existe»: nunca se escribe sobre otra referencia.
  const made = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', ref, what.before, zero(repo)] })
  if (made.code !== 0) throw failed(classifyFailure(made, '').detail)
  if ((await tipOf(runner, repo, ref)) !== what.before) throw failed()
  try {
    await journal.put(entry)
  } catch (error) {
    await removeRefs(runner, repo, [{ id, oid: what.before }]).catch(() => undefined)
    throw failed(error instanceof Error ? error.message : undefined, error)
  }
  return entry
}

/** Consta que la operación no llegó a hacerse: el punto sobra. Con un resultado incierto no se llama a esto. */
export async function dropUnused(runner: GitRunner, repo: Repo, journal: RecoveryJournal, entry: RecoveryEntry): Promise<void> {
  await removeRefs(runner, repo, [{ id: entry.id, oid: entry.before }])
  await journal.drop(new Set([entry.id]))
}

export async function listPoints(runner: GitRunner, repo: Repo, journal: RecoveryJournal): Promise<RecoveryPoint[]> {
  const r = await runner.run({
    cwd: repo.root, quiet: true,
    args: ['for-each-ref', `--count=${MAX_POINTS}`, '--sort=-refname', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(authordate:unix)%00%(subject)', RECOVERY_SPACE]
  })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer los puntos de recuperación.')
  const known = new Map(journal.all().map((e) => [e.id, e] as const))
  const points = r.stdout.toString('utf8').split('\n').filter(Boolean).flatMap((line): Omit<RecoveryPoint, 'only'>[] => {
    const [ref, oid, type, time, subject] = line.split('\0')
    const id = ref!.slice(RECOVERY_SPACE.length)
    if (!RECOVERY_ID.test(id) || type !== 'commit') return []
    // El registro solo se cree si habla del mismo commit que guarda la referencia.
    const entry = known.get(id)
    const sure = entry?.before === oid ? entry : undefined
    return [{
      id, operation: id.slice(20, -13), oid: oid!, subject: subject ?? '', time: Number(time) || 0, at: sure?.at ?? readStamp(id),
      branch: sure?.branch ?? null, after: sure?.after ?? null, worktree: sure && sure.worktree !== repo.root ? sure.worktree : null
    }]
  })
  const only = await unreachable(runner, repo, points.map((p) => p.oid))
  return points.map((p) => ({ ...p, only: only === null || only.has(p.oid) }))
}
const readStamp = (id: string): number => Date.parse(id.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z.*$/, '$1-$2-$3T$4:$5:$6.$7Z')) || 0

/** De estos commits, los que ninguna rama, tag ni copia remota contiene: sin el punto, Git acabaría borrándolos. null si no se sabe. */
async function unreachable(runner: GitRunner, repo: Repo, oids: string[]): Promise<Set<string> | null> {
  if (oids.length === 0) return new Set()
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--stdin'], stdin: `${oids.join('\n')}\n--not\n--branches\n--tags\n--remotes\n` })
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
