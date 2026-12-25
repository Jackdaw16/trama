import type { CommitRow } from '../../shared/types'
import { NulSplitter, ParseError } from './nul-split'

export const LOG_FORMAT = '--format=%H%x00%P%x00%an%x00%at%x00%s'

/**
 * Agrupa los campos NUL de `git log -z` de cinco en cinco. El separador entre registros también es
 * NUL, así que un asunto vacío es un campo vacío legítimo y nunca un registro sobrante.
 */
export class LogParser {
  readonly #splitter = new NulSplitter()
  #fields: string[] = []

  push(chunk: Buffer): CommitRow[] {
    const rows: CommitRow[] = []
    for (const field of this.#splitter.push(chunk)) {
      this.#fields.push(field.toString('utf8'))
      if (this.#fields.length === 5) {
        rows.push(toRow(this.#fields))
        this.#fields = []
      }
    }
    return rows
  }

  /** Cierra la lectura. Según el formato, Git puede omitir el NUL del último asunto. */
  end(): CommitRow[] {
    if (this.#fields.length === 0 && this.#splitter.pending === 0) return []
    if (this.#fields.length !== 4) throw new ParseError('Historial truncado')
    const [last] = this.#splitter.push(Buffer.from([0]))
    return [toRow([...this.#fields, last!.toString('utf8')])]
  }
}

function toRow(f: string[]): CommitRow {
  const oid = f[0]!
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw new ParseError('OID de historial no válido')
  return { oid, parents: f[1] === '' ? [] : f[1]!.split(' '), author: f[2]!, time: Number(f[3]) || 0, subject: f[4]! }
}
