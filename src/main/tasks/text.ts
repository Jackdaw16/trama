/** Azure guarda las descripciones en HTML. Se enseñan como texto: nada de lo que traigan llega a pintarse como página. */
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', iquest: '¿', iexcl: '¡', hellip: '…', ndash: '–', mdash: '—', laquo: '«', raquo: '»', euro: '€' }
const decode = (text: string): string => text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, name: string) => {
  if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
})
export function htmlToText(html: string): string {
  return decode(html.replace(/\r/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\n/g, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/(p|div|h[1-6]|tr|ul|ol|pre|blockquote)\s*>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
/** Con algo más que párrafos y saltos, reescribirlo desde un cuadro de texto perdería el formato. */
export const isRich = (html: string): boolean => /<(?!\/?(div|p|br)\b[^>]*>)[a-z!/]/i.test(html) || /<(div|p|br)\b[^>]*\bstyle=/i.test(html)
export const textToHtml = (text: string): string => text.replace(/\r/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '<br>')
