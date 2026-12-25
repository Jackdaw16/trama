import type { CommitOutcome, ConflictSegment } from '../../../shared/types'
import type { Pick, Resolution } from '@/state/store'

export type Clash = Extract<ConflictSegment, { kind: 'conflict' }>
/** Los dos lados de un tramo. No basta para distinguirlo: puede haber varios iguales en el mismo archivo. */
export const identity = (c: Clash): string => JSON.stringify([c.ours, c.theirs])

/**
 * Lleva las decisiones a la nueva lectura del archivo. Los tramos iguales se emparejan por orden, y solo si sigue habiendo
 * los mismos: si falta alguno no se sabe cuál, y es preferible volver a preguntar que copiar la decisión de otro.
 * `lost` cuenta las decisiones que hay que repetir en tramos que siguen ahí.
 */
export function carry(before: Omit<Resolution, 'key'>, ids: string[]): { picks: (Pick | null)[]; lost: number } {
  const places = (list: string[]): Map<string, number[]> => {
    const out = new Map<string, number[]>()
    list.forEach((id, i) => out.set(id, [...(out.get(id) ?? []), i]))
    return out
  }
  const was = places(before.ids)
  const picks = ids.map((): Pick | null => null)
  let lost = 0
  for (const [id, now] of places(ids)) {
    const then = was.get(id) ?? []
    if (then.length === now.length) now.forEach((at, k) => { picks[at] = before.picks[then[k]!] ?? null })
    else lost += Math.min(now.length, then.filter((at) => before.picks[at]).length)
  }
  return { picks, lost }
}

export const decidedIn = (r: Resolution | undefined): number => r?.picks.filter((p) => p?.from).length ?? 0

/** Qué falta en un archivo en conflicto. `total` son los tramos que conservan marcas en el disco. */
export function stepOf(total: number, decided: number): string {
  if (total === 0) return 'Guardado · falta marcar como resuelto'
  const count = `${decided} de ${total} ${total === 1 ? 'decidido' : 'decididos'}`
  return decided === total ? `${count} · falta guardar` : count
}

const some = (paths: string[]): string => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` y ${paths.length - 3} más` : ''}`
/** Lo que hay que contar de un commit además de que se ha creado, o undefined si no hay nada raro. */
export function commitRemarks({ contentChanged, aside, messageChanged, subject }: CommitOutcome): string | undefined {
  const out: string[] = []
  if (messageChanged) out.push(`El commit lleva otro mensaje: «${subject || 'sin asunto'}». Otro programa confirmaba a la vez o un hook lo ha cambiado. El tuyo sigue en el editor.`)
  if (contentChanged) out.push('Un hook cambió el contenido respecto a lo que habías revisado. Compruébalo en el historial.')
  if (aside === null) out.push('No se ha podido leer el índice después de confirmar. Revisa qué queda preparado.')
  const pick = (committed: boolean, deleted: boolean): string[] => aside?.filter((a) => a.committed === committed && (a.deleted ?? false) === deleted).map((a) => a.path) ?? []
  const [outside, newer, removed, dropped] = [pick(false, false), pick(true, false), pick(false, true), pick(true, true)]
  if (outside.length > 0) out.push(`Otro programa ha cambiado el índice mientras confirmabas: ${some(outside)}. No ha entrado en el commit y sigue como lo dejó.`)
  // El mismo archivo por partida doble: decir solo que «no ha entrado» sería falso.
  if (newer.length > 0) out.push(`Otro programa ha preparado otra versión mientras confirmabas: ${some(newer)}. El commit lleva la ${contentChanged ? 'anterior' : 'que revisaste'}; la nueva sigue en el índice, sin confirmar.`)
  // Una baja preparada no es «otra versión»: el próximo commit borraría el archivo.
  if (dropped.length > 0) out.push(`Otro programa ha preparado una eliminación mientras confirmabas: ${some(dropped)}. El commit lleva el archivo; si confirmas lo que queda en el índice, se eliminará.`)
  if (removed.length > 0) out.push(`Otro programa ha preparado una eliminación mientras confirmabas: ${some(removed)}. No ha entrado en el commit y sigue preparada.`)
  return out.length > 0 ? out.join('\n') : undefined
}
