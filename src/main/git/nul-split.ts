/** Divide un flujo de bytes en registros terminados en NUL sin decodificar antes de tiempo. */
export class NulSplitter {
  #rest: Buffer[] = []

  push(chunk: Buffer): Buffer[] {
    const out: Buffer[] = []
    let from = 0
    for (;;) {
      const at = chunk.indexOf(0, from)
      if (at < 0) break
      const piece = chunk.subarray(from, at)
      if (this.#rest.length > 0) {
        this.#rest.push(piece)
        out.push(Buffer.concat(this.#rest))
        this.#rest = []
      } else out.push(piece)
      from = at + 1
    }
    if (from < chunk.length) this.#rest.push(Buffer.from(chunk.subarray(from)))
    return out
  }

  /** Bytes sin terminar. Un flujo correcto acaba con cero. */
  get pending(): number {
    return this.#rest.reduce((n, b) => n + b.length, 0)
  }
}

export class ParseError extends Error {
  override name = 'ParseError'
}

export function splitNul(data: Buffer): Buffer[] {
  const splitter = new NulSplitter()
  const records = splitter.push(data)
  if (splitter.pending > 0) throw new ParseError('Registro de Git truncado')
  return records
}

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** Decodifica una ruta. `exact` es falso si no sobrevive a la ida y vuelta por UTF-8. */
export function decodePath(bytes: Buffer): { text: string; exact: boolean } {
  try {
    return { text: strict.decode(bytes), exact: true }
  } catch {
    return { text: bytes.toString('utf8'), exact: false }
  }
}
