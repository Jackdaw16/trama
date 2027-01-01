import type { HunkInfo } from '../../../shared/types'

/** `index`: posición dentro del bloque, sin contar las marcas de «sin salto final». Es la que entiende el motor. */
export interface PatchRow { index: number; kind: ' ' | '-' | '+'; text: string; old: number | null; now: number | null; bare: boolean }
/** Las líneas de un bloque tal como las numera Git. Un bloque termina cuando se cumplen sus cuentas, no donde parezca. */
export function hunkRows(patch: string, hunk: HunkInfo): PatchRow[] {
  const all = patch.split('\n')
  const at = all.findIndex((l) => l.trimEnd() === hunk.header)
  const rows: PatchRow[] = []
  let [old, now] = [hunk.oldStart, hunk.newStart]
  let [left, right] = [hunk.oldLines, hunk.newLines]
  for (let i = at + 1; at >= 0 && i < all.length && (left > 0 || right > 0 || all[i]!.startsWith('\\')); i++) {
    const line = all[i]!
    if (line.startsWith('\\')) { if (rows.length > 0) rows.at(-1)!.bare = true; continue }
    const kind = line[0] === '-' ? '-' : line[0] === '+' ? '+' : ' '
    rows.push({ index: rows.length, kind, text: line.slice(1), old: kind === '+' ? null : old, now: kind === '-' ? null : now, bare: false })
    if (kind !== '+') { old++; left-- }
    if (kind !== '-') { now++; right-- }
  }
  return rows
}
