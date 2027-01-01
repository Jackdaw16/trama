import type { Clash } from './resolution'

/**
 * Cómo podría quedar un tramo en conflicto, sin modelo: solo cuando una regla lo sostiene. Si no hay ninguna, no se propone nada.
 * Es texto que se enseña; ponerlo y guardarlo son dos gestos de quien decide.
 */
export interface Suggestion { lines: string[]; why: string }

const flat = (l: string[]): string => l.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
const equal = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])
/** Una línea de importación en los lenguajes corrientes. El orden entre ellas no cambia nada. */
const IMPORT = /^\s*(?:import\s.+|from\s+\S+\s+import\s.+|using\s+(?:static\s+)?[\w.]+;|#include\s+[<"].+[>"]|use\s+[\w:\\]+.*;|(?:const|let|var)\s+.+=\s*require\(.+\);?)\s*$/
const WORD = /[\p{L}\p{N}_$]+|\s+|[^\s\p{L}\p{N}_$]/gu

/** Qué trozo cambia de `base` a `next`, contando palabras. */
function change(base: string[], next: string[]): { from: number; to: number; text: string[] } {
  let head = 0
  while (head < base.length && head < next.length && base[head] === next[head]) head++
  let tail = 0
  while (tail < base.length - head && tail < next.length - head && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail++
  return { from: head, to: base.length - tail, text: next.slice(head, next.length - tail) }
}
/** Los dos cambian la misma línea en sitios distintos, sin tocarse: se aplican los dos. */
export function mergeLine(base: string, ours: string, theirs: string): string | null {
  if (ours === theirs || theirs === base) return ours
  if (ours === base) return theirs
  const words = base.match(WORD) ?? []
  const [a, b] = [change(words, ours.match(WORD) ?? []), change(words, theirs.match(WORD) ?? [])]
  const [first, second] = a.from <= b.from ? [a, b] : [b, a]
  // Con una palabra igual entre medias por lo menos: pegados, podrían ser el mismo cambio visto de dos formas.
  if (first.to >= second.from || words.slice(first.to, second.from).every((w) => w.trim() === '')) return null
  return [...words.slice(0, first.from), ...first.text, ...words.slice(first.to, second.from), ...second.text, ...words.slice(second.to)].join('')
}

export function suggest({ ours, base, theirs }: Clash): Suggestion | null {
  if (equal(ours, theirs)) return { lines: ours, why: 'Los dos lados dicen lo mismo.' }
  if (base !== null && equal(ours, base)) return { lines: theirs, why: 'Solo ha cambiado el otro lado.' }
  if (base !== null && equal(theirs, base)) return { lines: ours, why: 'Solo ha cambiado tu lado.' }
  if (flat(ours) === flat(theirs)) return { lines: ours, why: 'Solo se diferencian en los espacios: se deja como está en tu lado.' }
  const filled = [...ours, ...theirs, ...(base ?? [])].filter((l) => l.trim() !== '')
  if (filled.length > 0 && filled.every((l) => IMPORT.test(l))) {
    const gone = new Set((base ?? []).filter((l) => !ours.includes(l) || !theirs.includes(l)))
    const lines = [...new Set([...ours, ...theirs])].filter((l) => !gone.has(l))
    return { lines, why: 'Son importaciones: se juntan las de los dos, sin repetir y sin las que alguno quitó.' }
  }
  if (base === null) return null
  if (base.length > 0 && base.length === ours.length && base.length === theirs.length) {
    const lines = base.map((l, i) => mergeLine(l, ours[i]!, theirs[i]!))
    if (lines.every((l) => l !== null)) return { lines, why: 'Cada lado cambia una parte distinta: se aplican los dos cambios.' }
  }
  // Los dos conservan lo que había y añaden algo detrás, o delante.
  const after = (side: string[]): boolean => side.length > base.length && base.every((l, i) => l === side[i])
  const before = (side: string[]): boolean => side.length > base.length && base.every((l, i) => l === side[side.length - base.length + i])
  if (base.length > 0 && after(ours) && before(theirs)) return { lines: [...theirs.slice(0, theirs.length - base.length), ...ours], why: 'Uno añade líneas delante y el otro detrás: se quedan las dos.' }
  if (base.length > 0 && before(ours) && after(theirs)) return { lines: [...ours, ...theirs.slice(base.length)], why: 'Uno añade líneas delante y el otro detrás: se quedan las dos.' }
  if (after(ours) && after(theirs)) {
    const [a, b] = [ours.slice(base.length), theirs.slice(base.length)]
    // Si comparten alguna línea con contenido, podrían ser dos versiones de lo mismo: ahí no se adivina.
    const shared = a.some((l) => /[\p{L}\p{N}]/u.test(l) && b.includes(l))
    if (!shared) return { lines: [...base, ...a, ...b], why: 'Los dos añaden líneas distintas en el mismo sitio: primero las tuyas. Comprueba que el orden no importe.' }
  }
  return null
}
