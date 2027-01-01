import type { HunkInfo } from '../../shared/types'
import { ParseError } from './nul-split'

/** Un parche de un solo archivo tal como lo emite Git, troceado por posiciones de byte. */
export interface PatchFile {
  /** Cabecera completa, desde `diff --git` hasta la línea anterior al primer hunk. */
  header: Buffer
  hunks: PatchHunk[]
  binary: boolean
  additions: number
  deletions: number
  oldMode: string | null
  newMode: string | null
  isNew: boolean
  isDeleted: boolean
  renamed: boolean
}
export interface PatchHunk extends HunkInfo {
  /** Cuerpo sin la línea `@@`. Se conserva byte a byte. */
  body: Buffer
  /** Texto que sigue al segundo `@@`, con el espacio inicial. */
  section: Buffer
}

const NL = 10
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

function* lines(data: Buffer): Generator<{ start: number; end: number }> {
  let from = 0
  while (from < data.length) {
    const at = data.indexOf(NL, from)
    const end = at < 0 ? data.length : at + 1
    yield { start: from, end }
    from = end
  }
}

/** Interpreta un parche con cero o un archivo. Cuenta líneas y valida los hunks contra su cabecera. */
export function parsePatch(data: Buffer): PatchFile | null {
  if (data.length === 0) return null
  const out: PatchFile = {
    header: data, hunks: [], binary: false, additions: 0, deletions: 0,
    oldMode: null, newMode: null, isNew: false, isDeleted: false, renamed: false
  }
  let headerEnd = -1
  let current: { meta: Omit<PatchHunk, 'body'>; bodyStart: number; old: number; new: number } | null = null
  let previousEnd = 0

  const close = (end: number): void => {
    if (!current) return
    if (current.old !== current.meta.oldLines || current.new !== current.meta.newLines)
      throw new ParseError('El hunk no coincide con su cabecera')
    out.hunks.push({ ...current.meta, body: data.subarray(current.bodyStart, end) })
    current = null
  }

  for (const { start, end } of lines(data)) {
    const inside: { meta: Omit<PatchHunk, 'body'>; bodyStart: number; old: number; new: number } | null = current
    const complete = inside !== null && inside.old === inside.meta.oldLines && inside.new === inside.meta.newLines
    const first = data[start]
    // Dentro de un hunk incompleto toda línea es contenido, aunque parezca una cabecera.
    if (inside && !complete) {
      if (first === 32 || first === NL) { inside.old++; inside.new++ }
      else if (first === 45) { inside.old++; out.deletions++ }
      else if (first === 43) { inside.new++; out.additions++ }
      else if (first !== 92) throw new ParseError('Línea de parche no reconocida')
      previousEnd = end
      continue
    }
    if (inside && first === 92) { previousEnd = end; continue }

    const text = data.toString('latin1', start, Math.min(end, start + 400))
    const match = HUNK.exec(text)
    if (match) {
      close(previousEnd)
      if (headerEnd < 0) headerEnd = start
      const at = match[0].length
      current = {
        meta: {
          index: out.hunks.length,
          header: data.toString('utf8', start, end).trimEnd(),
          oldStart: Number(match[1]), oldLines: match[2] === undefined ? 1 : Number(match[2]),
          newStart: Number(match[3]), newLines: match[4] === undefined ? 1 : Number(match[4]),
          section: data.subarray(start + at, end)
        },
        bodyStart: end, old: 0, new: 0
      }
      previousEnd = end
      continue
    }
    if (inside) throw new ParseError('El parche contiene más de un archivo')
    if (headerEnd < 0) {
      if (text.startsWith('old mode ')) out.oldMode = text.slice(9).trim()
      else if (text.startsWith('new mode ')) out.newMode = text.slice(9).trim()
      else if (text.startsWith('new file mode ')) { out.isNew = true; out.newMode = text.slice(14).trim() }
      else if (text.startsWith('deleted file mode ')) { out.isDeleted = true; out.oldMode = text.slice(18).trim() }
      else if (text.startsWith('rename from ') || text.startsWith('copy from ')) out.renamed = true
      else if (text.startsWith('Binary files ') || text.startsWith('GIT binary patch')) out.binary = true
    }
    previousEnd = end
  }
  close(previousEnd)
  out.header = data.subarray(0, headerEnd < 0 ? data.length : headerEnd)
  return out
}

/**
 * Construye un parche con parte de los hunks y posiciones exactas, para que `git apply` no tenga que
 * adivinar dónde encajan. `forward`: se aplica sobre el lado antiguo. `reverse`: se aplicará con `-R`
 * sobre el lado nuevo.
 */
export function buildPartialPatch(file: PatchFile, selected: readonly number[], direction: 'forward' | 'reverse'): Buffer {
  const wanted = new Set(selected)
  const chosen = file.hunks.filter((h) => wanted.has(h.index))
  if (chosen.length !== wanted.size) throw new ParseError('Hunk inexistente')
  const parts: Buffer[] = [file.header]
  let delta = 0
  for (const hunk of chosen) {
    let { oldStart, newStart } = hunk
    // Un lado de longitud 0 señala la línea anterior, por eso su inicio va desplazado en uno.
    const oldFirst = hunk.oldLines === 0 ? oldStart + 1 : oldStart
    const newFirst = hunk.newLines === 0 ? newStart + 1 : newStart
    if (direction === 'forward') {
      const first = oldFirst + delta
      newStart = hunk.newLines === 0 ? first - 1 : first
    } else {
      const first = newFirst - delta
      oldStart = hunk.oldLines === 0 ? first - 1 : first
    }
    delta += hunk.newLines - hunk.oldLines
    parts.push(Buffer.from(`@@ -${oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@`, 'latin1'), hunk.section, hunk.body)
  }
  return Buffer.concat(parts)
}

/** Aplica hunks en memoria exigiendo coincidencia exacta. Es el oráculo de `git apply --cached`. */
export function applyHunks(source: Buffer, file: PatchFile, selected: readonly number[], direction: 'forward' | 'reverse'): Buffer {
  const src: Buffer[] = []
  for (const { start, end } of lines(source)) src.push(source.subarray(start, end))
  const wanted = new Set(selected)
  const removed = direction === 'forward' ? 45 : 43
  const added = direction === 'forward' ? 43 : 45
  const out: Buffer[] = []
  let at = 0
  for (const hunk of file.hunks) {
    if (!wanted.has(hunk.index)) continue
    const start = direction === 'forward' ? hunk.oldStart : hunk.newStart
    const length = direction === 'forward' ? hunk.oldLines : hunk.newLines
    const first = length === 0 ? start : start - 1
    if (first < at) throw new ParseError('Hunks solapados')
    while (at < first) out.push(src[at++]!)
    const body: Buffer[] = []
    for (const { start: s, end: e } of lines(hunk.body)) body.push(hunk.body.subarray(s, e))
    for (let i = 0; i < body.length; i++) {
      const line = body[i]!
      const kind = line[0]
      if (kind === 92) continue
      const noNewline = body[i + 1]?.[0] === 92
      let content = kind === NL ? line : line.subarray(1)
      if (noNewline && content.at(-1) === NL) content = content.subarray(0, -1)
      if (kind === added) out.push(content)
      else {
        const current = src[at]
        if (!current || !current.equals(content)) throw new ParseError('El contexto no coincide')
        if (kind !== removed) out.push(content)
        at++
      }
    }
  }
  while (at < src.length) out.push(src[at++]!)
  return Buffer.concat(out)
}

/** Las líneas de un bloque, numeradas como las ve quien elige: las marcas «sin salto final» van con la suya. */
export interface HunkLine { kind: ' ' | '-' | '+'; content: Buffer; bare: boolean }
export function hunkLines(hunk: PatchHunk): HunkLine[] {
  const out: HunkLine[] = []
  for (const { start, end } of lines(hunk.body)) {
    const first = hunk.body[start]
    if (first === 92) { out.at(-1)!.bare = true; continue }
    out.push({ kind: first === 45 ? '-' : first === 43 ? '+' : ' ', content: hunk.body.subarray(first === NL ? start : start + 1, end), bare: false })
  }
  return out
}

/**
 * Un bloque con solo algunos de sus cambios. Los no elegidos se quedan como están en el lado del que se parte: al preparar,
 * una línea quitada sin elegir sigue ahí y una añadida sin elegir no aparece; al retirar o apartar, al revés. Nunca se toca
 * una línea que no se ha elegido: si el cambio la obliga, porque le faltaba el salto final, no se hace y se dice cuál es.
 */
export function selectLines(file: PatchFile, chosen: ReadonlyMap<number, ReadonlySet<number>>, direction: 'forward' | 'reverse'): PatchFile {
  const hunks = file.hunks.map((hunk): PatchHunk => {
    const wanted = chosen.get(hunk.index)
    if (!wanted) return hunk
    const all = hunkLines(hunk)
    if ([...wanted].some((i) => !all[i] || all[i].kind === ' ')) throw new ParseError('Línea inexistente')
    const stays = direction === 'forward' ? '-' : '+'
    const kept = all.flatMap((l, i): HunkLine[] => (l.kind === ' ' || wanted.has(i) ? [l] : l.kind === stays ? [{ ...l, kind: ' ' }] : []))
    // Una línea sin salto final solo puede ser la última de su lado. Si detrás queda otra, habría que añadírselo.
    for (const side of ['-', '+'] as const) {
      const mine = kept.filter((l) => l.kind === ' ' || l.kind === side)
      if (mine.slice(0, -1).some((l) => l.bare)) throw new NeedsNewline()
    }
    const count = (side: '-' | '+'): number => kept.filter((l) => l.kind === ' ' || l.kind === side).length
    const body = Buffer.concat(kept.flatMap((l) => [Buffer.from(l.kind), l.content, ...(l.bare ? [Buffer.from('\\ No newline at end of file\n')] : [])]))
    const [oldLines, newLines] = [count('-'), count('+')]
    return { ...hunk, body, oldLines, newLines }
  })
  return { ...file, hunks }
}
/** La última línea no tiene salto final y el cambio elegido va detrás: hay que elegir también el que se lo pone. */
export class NeedsNewline extends Error {}
