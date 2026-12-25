import type { ConflictSegment } from '../../shared/types'

type Clash = Extract<ConflictSegment, { kind: 'conflict' }>
/** Un conflicto de la fusión original y las líneas que lo separan del siguiente. */
interface Origin { ours: string[]; theirs: string[]; base: string[] | null; after: string[] }
interface Shape { before: string[]; clashes: { clash: Clash; after: string[] }[] }

const bare = (l: string): string => (l.endsWith('\r') ? l.slice(0, -1) : l)
const equal = (a: string[], b: string[]): boolean => a.length === b.length && a.every((l, i) => l === b[i])

function shape(segments: ConflictSegment[]): Shape {
  const out: Shape = { before: [], clashes: [] }
  for (const s of segments) {
    if (s.kind === 'conflict') out.clashes.push({ clash: s, after: [] })
    else (out.clashes.at(-1)?.after ?? out.before).push(...s.lines.map(bare))
  }
  return out
}

/** Dónde cae cada conflicto en la versión actual y en la entrante, contando líneas desde el principio. */
function spans({ before, clashes }: Shape): string[] {
  let ours = before.length
  let theirs = before.length
  return clashes.map(({ clash, after }) => {
    const at = `${ours}+${clash.ours.length} ${theirs}+${clash.theirs.length}`
    ours += clash.ours.length + after.length
    theirs += clash.theirs.length + after.length
    return at
  })
}

/**
 * Los conflictos tal como los dejó Git, con su base. `plain` es la fusión con las marcas normales y `rich`, la misma con
 * la base incluida. Git puede partir en dos un tramo que `rich` da entero: la base solo se toma si ambos ocupan
 * exactamente las mismas líneas de las dos versiones.
 */
export function originsOf(plain: ConflictSegment[], rich: ConflictSegment[]): { before: string[]; list: Origin[] } {
  const a = shape(plain)
  const b = shape(rich)
  const bases = new Map(spans(b).map((at, i) => [at, b.clashes[i]!.clash] as const))
  const at = spans(a)
  return {
    before: a.before,
    list: a.clashes.map(({ clash, after }, i) => {
      const twin = bases.get(at[i]!)
      const sure = twin && equal(twin.ours, clash.ours) && equal(twin.theirs, clash.theirs)
      return { ours: clash.ours, theirs: clash.theirs, base: sure ? twin.base : null, after }
    })
  }
}

/** ¿Puede `text` ser los trozos `parts`, en orden, con cualquier cosa donde había conflictos ya resueltos? */
function fits(text: string[], parts: string[][]): boolean {
  if (parts.length === 1) return equal(text, parts[0]!)
  const first = parts[0]!
  const last = parts.at(-1)!
  if (first.length + last.length > text.length || !equal(text.slice(0, first.length), first) || !equal(text.slice(text.length - last.length), last)) return false
  let from = first.length
  const end = text.length - last.length
  for (const part of parts.slice(1, -1)) {
    while (from + part.length <= end && !part.every((l, i) => text[from + i] === l)) from++
    if (from + part.length > end) return false
    from += part.length
  }
  return true
}

/** Por encima de esto no merece la pena comprobar todas las combinaciones. */
const MANY = 400

/**
 * Base de cada conflicto que queda en el archivo. Los resueltos ya no están, así que el número de orden no sirve, y dos
 * tramos pueden ser idénticos por los dos lados y venir de textos distintos. Se busca qué conflicto original es cada uno
 * por su contenido, su orden y las líneas que lo rodean. Si caben varios con bases distintas, la respuesta es null.
 */
export function identifyBases(now: ConflictSegment[], original: { before: string[]; list: Origin[] }): (string[] | null)[] {
  const { before, clashes } = shape(now)
  const { list } = original
  const candidates = clashes.map(({ clash }) => list.flatMap((o, i) => (equal(o.ours, clash.ours) && equal(o.theirs, clash.theirs) ? [i] : [])))
  const agreed = (which: number[]): string[] | null => {
    const base = which.length > 0 ? list[which[0]!]!.base : null
    return base && which.every((i) => { const other = list[i]!.base; return other !== null && equal(other, base) }) ? base : null
  }
  const direct = candidates.map(agreed)
  if (direct.every((b, i) => b !== null || candidates[i]!.length < 2) || list.length > MANY) return direct

  // Líneas iguales entre el original i y el j; -1 es el principio del archivo y list.length, el final.
  const between = (i: number, j: number): string[][] => Array.from({ length: j - i }, (_, k) => (i + k < 0 ? original.before : list[i + k]!.after))
  const last = clashes.length - 1
  const reach = clashes.map(() => new Set<number>())
  clashes.forEach((_, n) => {
    for (const j of candidates[n]!) {
      const text = n === 0 ? before : clashes[n - 1]!.after
      const from = n === 0 ? [-1] : [...reach[n - 1]!]
      if (from.some((i) => i < j && fits(text, between(i, j)))) reach[n]!.add(j)
    }
  })
  // Y hacia atrás: solo cuentan los que además permiten llegar hasta el final.
  const valid = clashes.map(() => new Set<number>())
  for (let n = last; n >= 0; n--)
    for (const i of reach[n]!) {
      const to = n === last ? [list.length] : [...valid[n + 1]!]
      if (to.some((j) => i < j && fits(clashes[n]!.after, between(i, j)))) valid[n]!.add(i)
    }
  return clashes.map((_, n) => direct[n] ?? agreed([...valid[n]!]))
}
