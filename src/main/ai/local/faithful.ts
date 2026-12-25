import type { AiLanguage } from '../../../shared/types'
import type { DraftKind } from './prompt'

/**
 * Un modelo pequeño rellena huecos: cifras que no estaban, archivos que no existen, «para mejorar el rendimiento». Lo que
 * se puede comprobar contra lo que ha leído se comprueba, y lo que no aparece ahí no llega a la propuesta.
 */
export const MAX_SUBJECT = 72

const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Cifras, rutas, nombres de código y lo que va entre comillas invertidas. */
function claims(text: string): string[] {
  const code = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
  const rest = text.replace(/`[^`]+`/g, ' ')
  const words = rest.match(/[\p{L}\p{N}_$][\p{L}\p{N}_$./\\-]*[\p{L}\p{N}_$]|[\p{L}\p{N}]/gu) ?? []
  return [...code, ...words.filter((w) => /\d/.test(w) || /[a-z][A-Z]|_|[\\/]/.test(w) || /\p{L}\.\p{L}/u.test(w))]
}
/** Motivos, pruebas y efectos que nadie ha contado. Valen solo si esas mismas palabras están en los cambios. */
const EXCUSE: Record<AiLanguage, RegExp> = {
  es: /[,;]?\s+(?:para|lo que|con el fin de|a fin de|de forma que|asegurando|garantizando|mejorando|permitiendo)\s+(?:mejorar|garantizar|asegurar|evitar|facilitar|optimizar|permitir|aumentar|reflejar|mayor|una mejor|mejor|la|el|los|las|que)\b.*$/i,
  en: /[,;]?\s+(?:to|in order to|so that|which|ensuring|improving|allowing|for)\s+(?:improve|ensure|enhance|avoid|make|allow|better|improves|ensures|increase|reflect|optimi[sz]e|the|it|improved)\b.*$/i
}
const TESTED: Record<AiLanguage, RegExp> = { es: /\b(?:prueb[ao]s?|probad[ao]s?|tests?|verificad[ao]s?)\b/i, en: /\b(?:tests?|tested|verified)\b/i }

export function supported(text: string, source: string, language: AiLanguage): boolean {
  const seen = fold(source)
  if (!claims(text).every((c) => seen.includes(fold(c)))) return false
  return !TESTED[language].test(text) || TESTED[language].test(source) || /test/i.test(source)
}
function trim(text: string, source: string, language: AiLanguage): string {
  const excuse = EXCUSE[language].exec(text)
  const cut = excuse && !fold(source).includes(fold(excuse[0].trim())) ? text.slice(0, excuse.index) : text
  return cut.replace(/\s+/g, ' ').replace(/[\s.;,:]+$/, '')
}
/** Pasado de largo, se corta por donde termina una idea. Si no hay dónde, no vale. */
function shorten(subject: string, language: AiLanguage): string | null {
  if (subject.length <= MAX_SUBJECT) return subject
  const joints = language === 'es' ? /,\s|;\s|\s(?:y|e|para|con|en|desde|cuando|si)\s/g : /,\s|;\s|\s(?:and|for|with|in|from|when|if|to)\s/g
  const at = [...subject.matchAll(joints)].map((m) => m.index).filter((i) => i <= MAX_SUBJECT).at(-1)
  return at !== undefined && at >= 28 ? subject.slice(0, at).replace(/[\s,;:]+$/, '') : null
}
/** Palabras que solo tienen sentido en el otro idioma. Basta para notar que ha contestado en el que no era. */
const FOREIGN: Record<AiLanguage, RegExp> = {
  es: /\b(?:the|and|with|from|update|add|remove|change|files?|when)\b/gi,
  en: /\b(?:el|la|los|las|del|con|para|una?|añade|elimina|cambia|actualiza|archivos?)\b/gi
}
const wrongLanguage = (text: string, language: AiLanguage): boolean => (text.replace(/`[^`]*`/g, '').match(FOREIGN[language]) ?? []).length >= 2

export interface Drafted { subject: string; body: string }

/**
 * Lee lo que ha escrito el modelo. Devuelve null si el asunto no se sostiene: entonces se ofrece el resumen de los
 * archivos. Una línea del cuerpo que no se sostiene se quita, sin tirar el resto.
 */
export function readDraft(raw: string, kind: DraftKind, language: AiLanguage, source: string): Drafted | null {
  const [first = '', ...rest] = raw.replace(/\r/g, '').trim().split('\n')
  const type = kind === 'commit' ? /^([a-z]+): (.+)$/.exec(first.trim()) : null
  if (kind === 'commit' && !type) return null
  const text = trim((type ? type[2]! : first).trim(), source, language)
  const subject = shorten(type ? `${type[1]!}: ${lower(text)}` : text, language)
  if (subject === null || text.length < 6 || !supported(type ? text : subject, source, language) || wrongLanguage(text, language)) return null
  const seen = new Set([fold(text)])
  const items = rest.filter((l) => l.startsWith('- ')).flatMap((l) => {
    const item = trim(l.slice(2).trim(), source, language)
    const key = fold(item)
    if (item.length < 4 || seen.has(key) || !supported(item, source, language) || wrongLanguage(item, language)) return []
    seen.add(key)
    return [`- ${item}`]
  })
  // Una lista de un solo punto repite el asunto con otras palabras.
  return { subject, body: kind === 'commit' && items.length < 2 ? '' : items.join('\n') }
}
/** Minúscula inicial, salvo nombres propios y siglas. */
const lower = (s: string): string => (/^\p{Lu}[\p{Ll}\s]/u.test(s) ? s[0]!.toLocaleLowerCase('es') + s.slice(1) : s)
