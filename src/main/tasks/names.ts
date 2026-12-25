/** Nombre de rama para una tarea, siempre el mismo para el mismo título: `feature/4521-calculo-comisiones`. */
const SKIP = new Set('a al ante con como cuando de del desde e el en entre es esta este esto la las lo los no o para pero por que se si sin sobre su sus un una uno y ya the an and are as at be by for from in into is it its of on or that this to when with without'.split(' '))
const MAX = 44

export const slug = (text: string): string => {
  const words = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const kept = words.filter((w) => !SKIP.has(w))
  let out = ''
  for (const word of kept.length > 0 ? kept : words) {
    const next = out ? `${out}-${word}` : word
    if (next.length > MAX) break
    out = next
  }
  return out || (kept[0] ?? '').slice(0, MAX)
}
export const prefixFor = (type: string | null): string => (type && /\b(bug|error|defect|fallo|incidencia|issue de error)\b/i.test(type) ? 'fix' : 'feature')
export function branchFor(task: { number: number; title: string; type: string | null }, words = slug(task.title)): string {
  return `${prefixFor(task.type)}/${task.number}${words ? `-${words}` : ''}`
}
