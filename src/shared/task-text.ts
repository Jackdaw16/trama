/** Cómo se nombra una tarea en la descripción de una PR y qué dice de ella un texto ya escrito. */
export const mentionLine = (ref: string): string => `Tarea: ${ref}`
export const closesLine = (ref: string): string => `Closes ${ref}`

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
/** Dentro de código, GitHub no lee referencias. */
const prose = (body: string): string => body.replace(/^(`{3,}|~{3,})[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '')

/**
 * Lo que dice el texto de una PR sobre una tarea. `repo` es el repositorio de la PR: ahí `#12` basta. Es solo texto: que
 * conste en el proveedor es otra cosa, y se pregunta aparte.
 */
export function textRelation(body: string, ref: string, repo: string | null): 'none' | 'mention' | 'closes' {
  const [place, number] = [ref.slice(0, ref.lastIndexOf('#')), ref.slice(ref.lastIndexOf('#') + 1)]
  const forms = [`${escape(place)}#${number}`]
  if (place !== 'AB') {
    forms.push(`https?:\\/\\/github\\.com\\/${escape(place)}\\/issues\\/${number}`)
    if (repo?.toLowerCase() === place.toLowerCase()) forms.push(`#${number}`, `GH-${number}`)
  }
  const target = `(?:${forms.join('|')})(?![\\w-])`
  const text = prose(body)
  if (new RegExp(`(?:^|[^\\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::\\s*|\\s+)${target}`, 'i').test(text)) return 'closes'
  return new RegExp(`(?:^|[^\\w/#&-])${target}`, 'i').test(text) ? 'mention' : 'none'
}
/** Añade una línea al final, separada de lo escrito. Si ya está, no toca nada. */
export function withLine(body: string, line: string): string {
  if (body.split('\n').some((l) => l.trim() === line)) return body
  const text = body.replace(/\s+$/, '')
  // Junto a otra referencia no hace falta un párrafo nuevo.
  return text === '' ? line : /(^|\n)(Tarea: |Closes )\S+$/.test(text) ? `${text}\n${line}` : `${text}\n\n${line}`
}
export const withoutLine = (body: string, line: string): string => body.split('\n').filter((l) => l.trim() !== line).join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '')
