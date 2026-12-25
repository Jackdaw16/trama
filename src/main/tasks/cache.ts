import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { RemoteRow } from './provider'

/**
 * Lo último que contestó cada origen: la lista, sin descripciones ni comentarios. La clave incluye la cuenta, así que otra
 * identidad no llega a verlo. Es un archivo por consulta en el perfil local, con tope de número, de filas y de edad.
 */
export interface Cached { at: number; more: boolean; note: string | null; rows: RemoteRow[] }
export interface CacheKey { provider: string; host: string; account: string; source: string; scope: string; state: string }
const FILES = 60
const ROWS = 500
const AGE = 30 * 24 * 3600_000

export class TaskCache {
  constructor(private readonly dir: string) {}

  #file(key: CacheKey): string { return join(this.dir, `${createHash('sha256').update(JSON.stringify([key.provider, key.host, key.account.toLowerCase(), key.source, key.scope, key.state])).digest('hex').slice(0, 40)}.json`) }

  read(key: CacheKey): Cached | null {
    try {
      const data = JSON.parse(readFileSync(this.#file(key), 'utf8')) as Cached & { v: number; account: string }
      if (data.v !== 1 || data.account.toLowerCase() !== key.account.toLowerCase() || !Array.isArray(data.rows) || Date.now() - data.at > AGE) return null
      return { at: data.at, more: data.more, note: data.note, rows: data.rows }
    } catch { return null }
  }

  write(key: CacheKey, value: Cached): void {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      const file = this.#file(key)
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify({ v: 1, account: key.account, ...value, more: value.more || value.rows.length > ROWS, rows: value.rows.slice(0, ROWS) }), { mode: 0o600 })
      renameSync(temporary, file)
      this.#trim()
    } catch { /* sin caché se sigue pudiendo trabajar */ }
  }

  #trim(): void {
    const files = readdirSync(this.dir).filter((f) => f.endsWith('.json')).map((f) => { const path = join(this.dir, f); return { path, at: statSync(path).mtimeMs } }).sort((a, b) => b.at - a.at)
    for (const [i, f] of files.entries()) if (i >= FILES || Date.now() - f.at > AGE) unlinkSync(f.path)
  }

  clear(): void { rmSync(this.dir, { recursive: true, force: true }) }
}
