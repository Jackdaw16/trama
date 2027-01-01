import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { RecoveryEntry, RecoveryJournal } from '../git/recovery'
import { writeAtomic } from './atomic'

const entry = z.object({
  id: z.string(), operation: z.string(), repo: z.string(), worktree: z.string(), branch: z.string(), before: z.string(), after: z.string().nullable(), at: z.number()
})
const schema = z.object({ version: z.literal(1), points: z.array(entry) })

/**
 * Qué pasó en cada punto de recuperación: operación, repositorio, worktree, rama, commits y fecha. Ni mensajes ni
 * contenido. Está en los datos de Trama y no en el repositorio, para no dejar en él rutas de este equipo. Lo que recupera
 * es la referencia: si este archivo falta, la lista sale igual con menos detalle.
 */
export class RecoveryLog implements RecoveryJournal {
  readonly #file: string
  #points: RecoveryEntry[] = []
  #writing: Promise<void> = Promise.resolve()

  constructor(directory: string) {
    this.#file = join(directory, 'recuperacion.json')
    let raw: string
    try { raw = readFileSync(this.#file, 'utf8') } catch { return }
    try { this.#points = schema.parse(JSON.parse(raw)).points } catch {
      try { renameSync(this.#file, `${this.#file}.dañado`) } catch { /* se sobrescribirá */ }
    }
  }

  all(): RecoveryEntry[] { return this.#points }

  /** A diferencia de las preferencias, aquí un fallo al guardar llega a quien lo pide: detiene la operación. */
  async put(...next: RecoveryEntry[]): Promise<void> {
    const before = this.#points
    const ids = new Set(next.map((p) => p.id))
    this.#points = [...before.filter((p) => !ids.has(p.id)), ...next]
    try {
      await this.#save()
    } catch (error) {
      this.#points = [...this.#points.filter((p) => !ids.has(p.id)), ...before.filter((p) => ids.has(p.id))]
      throw error
    }
  }
  async drop(ids: ReadonlySet<string>): Promise<void> {
    this.#points = this.#points.filter((p) => !ids.has(p.id))
    await this.#save()
  }

  #save(): Promise<void> {
    const write = this.#writing.then(() => writeAtomic(this.#file, JSON.stringify({ version: 1, points: this.#points }, null, 2)))
    this.#writing = write.catch(() => undefined)
    return write
  }
}
