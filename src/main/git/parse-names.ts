import type { CommitFile, StatusCode } from '../../shared/types'
import { ParseError, decodePath, splitNul } from './nul-split'

/**
 * `--name-status -z`: estado, origen y (en renombres y copias) destino. El orden es distinto del de
 * status v2, donde la ruta nueva va primero.
 */
export function parseNameStatus(data: Buffer): CommitFile[] {
  const f = splitNul(data)
  const out: CommitFile[] = []
  for (let i = 0; i < f.length; ) {
    const code = f[i++]!.toString('latin1')
    const status = code[0] as StatusCode
    if (!/^[ACDMRTUXB]\d*$/.test(code)) throw new ParseError('Estado de archivo desconocido')
    const first = f[i++]
    if (!first) throw new ParseError('Archivo sin ruta')
    if (status === 'R' || status === 'C') {
      const second = f[i++]
      if (!second) throw new ParseError('Renombre sin destino')
      out.push({
        status, score: Number(code.slice(1)) || 0, origPath: decodePath(first).text, path: decodePath(second).text,
        additions: null, deletions: null
      })
    } else out.push({ status, path: decodePath(first).text, additions: null, deletions: null })
  }
  return out
}

/** `--numstat -z`: los renombres dejan la ruta vacía y añaden dos campos. Binarios: `-`. */
export function parseNumstat(data: Buffer): Map<string, { additions: number | null; deletions: number | null }> {
  const f = splitNul(data)
  const out = new Map<string, { additions: number | null; deletions: number | null }>()
  for (let i = 0; i < f.length; i++) {
    const record = f[i]!
    const a = record.indexOf(9)
    const b = record.indexOf(9, a + 1)
    if (a < 0 || b < 0) throw new ParseError('Numstat inesperado')
    const count = (s: string): number | null => (s === '-' ? null : Number(s))
    const stat = { additions: count(record.toString('latin1', 0, a)), deletions: count(record.toString('latin1', a + 1, b)) }
    let path = record.subarray(b + 1)
    if (path.length === 0) {
      const next = f[i + 2]
      if (!next) throw new ParseError('Numstat de renombre incompleto')
      path = next
      i += 2
    }
    out.set(decodePath(path).text, stat)
  }
  return out
}
