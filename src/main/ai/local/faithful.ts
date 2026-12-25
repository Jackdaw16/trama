import type { AiLanguage } from '../../../shared/types'
import { FROM_EXAMPLES, type DraftKind } from './prompt'

/**
 * Un modelo pequeño rellena huecos: cifras que no estaban, archivos que no existen, «para mejorar el rendimiento». Lo que
 * se puede comprobar contra lo que ha leído se comprueba, y lo que no aparece ahí no llega a la propuesta.
 */
export const MAX_SUBJECT = 72

const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Cifras, rutas, opciones de una orden, nombres de código y todo lo que va entre comillas. */
function claims(text: string): string[] {
  const code = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
  const quoted = [...text.matchAll(/"([^"]+)"|(?<![\p{L}])'([^']+)'(?![\p{L}])/gu)].map((m) => (m[1] ?? m[2])!)
  const rest = text.replace(/`[^`]+`/g, ' ')
  const words = rest.match(/[\p{L}\p{N}_$][\p{L}\p{N}_$./\\-]*[\p{L}\p{N}_$]|[\p{L}\p{N}]/gu) ?? []
  const flags = rest.match(/(?<=^|\s)--[a-z][\w-]*/gi) ?? []
  return [...code, ...quoted, ...flags, ...words.filter((w) => /\d/.test(w) || /[a-z][A-Z]|_|[\\/]/.test(w) || /\p{L}\.\p{L}/u.test(w))]
}
/** Motivos, pruebas y efectos que nadie ha contado. Valen solo si esas mismas palabras están en los cambios. */
const EXCUSE: Record<AiLanguage, RegExp> = {
  es: /[,;]?\s+(?:para\s+(?:mejorar|garantizar|asegurar|evitar|facilitar|optimizar|permitir|aumentar|reflejar|mayor|una mejor|mejor|que)|lo que|con el fin de|a fin de|de forma que|asegurando|garantizando|mejorando|permitiendo)\b.*$/i,
  en: /[,;]?\s+(?:(?:to|for|which)\s+(?:improve|ensure|enhance|avoid|make|allow|better|improves|ensures|increase|reflect|optimi[sz]e|improved)|in order to|so that|ensuring|improving|allowing)\b.*$/i
}
/** Afirmaciones que solo valen si alguien las ha escrito en los cambios: que se ha probado, aprobado o fusionado. */
const VOUCHED: Record<AiLanguage, RegExp[]> = {
  es: [/\bprob(?:ado|ada|ados|adas)\b|\bverificad\w+|\bvalidad[oa]s?\s+(?:por|con|que)\b|\bse\s+valid[oó]\b/, /\bprueb[ao]s?\b|\btests?\b/, /\baprob\w+/, /\bfusion\w+/, /\bseguridad\b/, /\brendimiento\b/],
  en: [/\btested\b|\bverified\b/, /\btests?\b/, /\bapprov\w+/, /\bmerged?\b|\bmerging\b/, /\bsecur\w+/, /\bperformance\b/]
}
/** Una prueba también consta por el nombre de su archivo. */
const HAS_TESTS = /test|spec|prueba/
/** Opiniones: se quita la palabra y se queda el hecho. */
const OPINION: Record<AiLanguage, RegExp> = {
  es: /\s+(?:duplicad[oa]s?|innecesari[oa]s?|obsolet[oa]s?|redundantes?|no usad[oa]s?|sin usar|correctamente|adecuadamente)\b/gi,
  en: /\b(?:unused|unnecessary|redundant|duplicated?|obsolete|legacy|properly|correctly)\s+/gi
}
/** Líneas que no cuentan ningún cambio: lo que sigue igual, o una de las instrucciones repetida. */
const EMPTY = /^(?:mantiene|conserva|no (?:se )?(?:añade|cambia|modifica|hay)|solo se|sin cambios|keeps?\b|maintains?\b|no (?:other |new )?changes?|does not|only what|se modific[oó] el archivo|updated? the file)/i
const VAGUE = /^(?:mejora|optimiza|improves?|enhances?|optimi[sz]es?)\b/i

const holds = (word: string, seen: string): boolean => new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(seen)
const whole = (word: string, seen: string): boolean => new RegExp(`(?:^|[^\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u').test(seen)

/** Las líneas que se van y las que llegan, sacadas del mismo texto que ha leído el modelo. */
function sides(seen: string): { gone: string; come: string; deleted: boolean } | null {
  const at = /^(?:cambios|changes):$/m.exec(seen)
  if (!at) return null
  const lines = seen.slice(at.index).split('\n').slice(1)
  const side = (sign: string): string => lines.filter((l) => l.startsWith(sign)).map((l) => l.slice(1)).join('\n')
  return { gone: side('-'), come: side('+'), deleted: /^- .* \((?:eliminado|deleted)[,)]/m.test(seen.slice(0, at.index)) }
}
const REMOVES = /^(?:elimin|quit|borr|suprim|remov|delet|drop)\p{L}*\s/u
const NUMBER = /(?<![\p{L}\p{N}_.])\d+(?:\.\d+)*(?![\p{L}\p{N}_])/gu
/** «De 1 a 2», al derecho: lo primero tiene que estar en lo que se va y lo segundo en lo que llega. */
const FROM_TO = /(?:^|\s)(?:de|desde|from)\s+(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([\w.]*\d[\w.]*))\s+(?:a|to)\s+(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([\w.]*\d[\w.]*))/u
function rightWay(said: string, seen: string): boolean {
  const s = sides(seen)
  if (!s) return true
  if (REMOVES.test(said)) {
    if (!s.deleted && s.gone === '') return false
    // Lo que dice que quita no puede seguir ahí igual que estaba.
    const [name] = claims(said)
    if (!s.deleted && name && whole(name, s.come) && !whole(name, s.gone)) return false
  }
  const move = FROM_TO.exec(said)
  if (move) {
    const from = (move[1] ?? move[2] ?? move[3] ?? move[4])!
    const to = (move[5] ?? move[6] ?? move[7] ?? move[8])!
    if (!whole(from, s.gone) || !whole(to, s.come)) return false
  }
  // Dar solo el valor antiguo es contar el cambio al revés.
  const numbers = said.match(NUMBER) ?? []
  return !numbers.some((n) => whole(n, s.gone) && !whole(n, s.come)) || numbers.some((n) => whole(n, s.come)) || REMOVES.test(said)
}

export function supported(text: string, source: string): boolean {
  const seen = fold(source)
  const said = fold(text)
  if (!claims(text).every((c) => seen.includes(fold(c)))) return false
  if (FROM_EXAMPLES.some((word) => holds(word, said) && !seen.includes(word))) return false
  if (!rightWay(said, seen)) return false
  // En los dos idiomas: lo que no consta tampoco consta escrito en el otro.
  return [...VOUCHED.es, ...VOUCHED.en].every((re) => { const m = re.exec(said); return !m || re.test(seen) || (/test|prueb/.test(m[0]) && HAS_TESTS.test(seen)) || seen.includes(m[0].slice(0, 6)) })
}
function trim(text: string, source: string, language: AiLanguage): string {
  const excuse = EXCUSE[language].exec(text)
  const cut = excuse && !fold(source).includes(fold(excuse[0].trim())) ? text.slice(0, excuse.index) : text
  return cut.replace(OPINION[language], (word) => (fold(source).includes(fold(word.trim())) ? word : ' ')).replace(/\s+/g, ' ').replace(/[\s.;,:]+$/, '').trim()
}
/** Pasado de largo, se corta por donde termina una idea. Si no hay dónde, no vale. */
function shorten(subject: string, language: AiLanguage): string | null {
  if (subject.length <= MAX_SUBJECT) return subject
  const joints = language === 'es' ? /,\s|;\s|\s(?:y|e|para|con|en|desde|cuando|si)\s/g : /,\s|;\s|\s(?:and|for|with|in|from|when|if|to)\s/g
  const at = [...subject.matchAll(joints)].map((m) => m.index).filter((i) => i <= MAX_SUBJECT).at(-1)
  return at !== undefined && at >= 28 ? subject.slice(0, at).replace(/[\s,;:]+$/, '') : null
}
/** Palabras corrientes del otro idioma. Lo que va entre comillas es una cita, y puede estar en cualquiera. */
const FOREIGN: Record<AiLanguage, RegExp> = {
  es: /\b(?:the|and|with|from|when|which|into|of|for|to|that|update[sd]?|add(?:s|ed)?|remove[sd]?|change[sd]?)\b/gi,
  en: /\b(?:el|la|los|las|del|de|con|para|por|una?|que|cuando|desde|añade|elimina|cambia|actualiza|busca|rechaza|archivos?)\b/gi
}
const wrongLanguage = (text: string, language: AiLanguage): boolean => {
  const own = text.replace(/`[^`]*`|"[^"]*"|'[^']*'/g, ' ')
  const foreign = (own.match(FOREIGN[language]) ?? []).length
  return foreign >= 2 || (foreign === 1 && !FOREIGN[language === 'es' ? 'en' : 'es'].test(own) && own.trim().split(/\s+/).length >= 4)
}

export interface Drafted { subject: string; body: string }

/**
 * Lee lo que ha escrito el modelo. Devuelve null si no queda nada que se sostenga: entonces se ofrece el resumen de los
 * archivos. Una línea que no se sostiene se quita, sin tirar el resto.
 */
export function readDraft(raw: string, kind: DraftKind, language: AiLanguage, source: string): Drafted | null {
  const [first = '', ...rest] = raw.replace(/\r/g, '').trim().split('\n')
  const good = (text: string): boolean => text.length >= 6 && !EMPTY.test(text) && supported(text, source) && !wrongLanguage(text, language)
  const seen = new Set<string>()
  const items = rest.filter((l) => l.startsWith('- ')).flatMap((l) => {
    // Un modelo pequeño a veces sigue hablando en la misma línea. Solo interesa la primera frase.
    const item = trim(l.slice(2).trim().replace(/([a-záéíóúñ`)\]])\.\s.*$/i, '$1'), source, language)
    const key = fold(item)
    if (seen.has(key) || !good(item) || VAGUE.test(item)) return []
    seen.add(key)
    return [item]
  })
  if (kind === 'commit') {
    const type = /^([a-z]+): (.+)$/.exec(first.trim())
    if (!type) return null
    const text = lower(trim(type[2]!, source, language))
    const subject = good(text) && !(VAGUE.test(text) && !holds(fold(text.split(' ')[0]!), fold(source))) ? shorten(`${type[1]!}: ${text}`, language) : null
    if (subject === null) return null
    const list = items.filter((i) => fold(i) !== fold(text))
    // Una lista de un solo punto repite el asunto con otras palabras.
    return { subject, body: list.length < 2 ? '' : list.map((i) => `- ${i}`).join('\n') }
  }
  const title = trim(first.replace(/^(?:t[ií]tulo|title|pr)\s*:\s*/i, '').replace(/^(?:feat|fix|refactor|perf|docs|test|build|ci|style|chore)(?:\([^)]*\))?:\s*/i, ''), source, language)
  // Si el título no vale pero la lista sí, el primer punto hace de título.
  const subject = good(title) ? shorten(upper(title), language) : items.length > 0 ? shorten(upper(items.shift()!), language) : null
  if (subject === null) return null
  return { subject, body: items.filter((i) => fold(i) !== fold(subject)).map((i) => `- ${i}`).join('\n') }
}
/** Minúscula inicial, salvo nombres propios y siglas. */
const lower = (s: string): string => (/^\p{Lu}[\p{Ll}\s]/u.test(s) ? s[0]!.toLocaleLowerCase('es') + s.slice(1) : s)
const upper = (s: string): string => s[0]!.toLocaleUpperCase('es') + s.slice(1)
