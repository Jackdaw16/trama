import { registerCustomTheme } from '@pierre/diffs'

/** Colores de sintaxis con los mismos hilos del grafo. Contraste AA también sobre fondos de alta y baja. */
interface Palette { fg: string; soft: string; comment: string; keyword: string; string: string; number: string; fn: string; type: string; prop: string; tag: string; link: string }
const DARK: Palette = { fg: '#dde5ed', soft: '#b2bec9', comment: '#b1bdcc', keyword: '#d7abf3', string: '#8fdba8', number: '#f0b47d', fn: '#8cc8ff', type: '#62d3d2', prop: '#e4d69a', tag: '#f7a6b5', link: '#7dc1ff' }
const LIGHT: Palette = { fg: '#1b2530', soft: '#4a5866', comment: '#4c5965', keyword: '#7a33ad', string: '#1a6638', number: '#90460a', fn: '#0b57a8', type: '#0c6463', prop: '#6b5a04', tag: '#a22a48', link: '#0b5aae' }

const rule = (foreground: string, scope: string[], fontStyle?: string): object => ({ scope, settings: { foreground, ...(fontStyle ? { fontStyle } : {}) } })
function theme(name: string, type: 'dark' | 'light', background: string, c: Palette): object {
  return {
    name, type, colors: { 'editor.background': background, 'editor.foreground': c.fg },
    tokenColors: [
      rule(c.comment, ['comment', 'punctuation.definition.comment', 'string.comment']),
      rule(c.soft, ['punctuation', 'meta.brace', 'keyword.operator', 'storage.type.function.arrow', 'meta.delimiter']),
      rule(c.keyword, ['keyword', 'storage', 'storage.type', 'storage.modifier', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'keyword.operator.word', 'variable.language', 'constant.language', 'keyword.other']),
      rule(c.string, ['string', 'punctuation.definition.string', 'string.quoted', 'markup.inline.raw', 'markup.fenced_code', 'markup.raw']),
      rule(c.number, ['constant.numeric', 'constant.character.escape', 'constant.other', 'support.constant', 'string.regexp', 'keyword.other.unit', 'constant.other.color']),
      rule(c.fn, ['entity.name.function', 'support.function', 'meta.function-call.generic', 'variable.function', 'entity.name.command']),
      rule(c.type, ['entity.name.type', 'entity.name.class', 'entity.other.inherited-class', 'support.type', 'support.class', 'entity.name.namespace', 'storage.type.java', 'storage.type.cs', 'entity.name.type.module', 'meta.type.annotation entity.name.type']),
      rule(c.prop, ['variable.other.property', 'variable.other.object.property', 'support.type.property-name', 'meta.object-literal.key', 'entity.other.attribute-name', 'variable.object.property', 'entity.name.tag.yaml', 'variable.other.constant.property']),
      rule(c.tag, ['entity.name.tag', 'support.class.component', 'markup.deleted', 'keyword.other.important']),
      rule(c.fn, ['markup.heading', 'entity.name.section'], 'bold'),
      rule(c.fg, ['markup.bold'], 'bold'), rule(c.fg, ['markup.italic'], 'italic'),
      rule(c.link, ['markup.underline.link', 'string.other.link']),
      rule(c.string, ['markup.inserted']),
      rule(c.fg, ['variable', 'variable.other', 'variable.parameter', 'meta.definition.variable'])
    ]
  }
}

let done = false
export function registerThemes(): void {
  if (done) return
  done = true
  registerCustomTheme('trama-dark', () => Promise.resolve(theme('trama-dark', 'dark', '#171b22', DARK)))
  registerCustomTheme('trama-light', () => Promise.resolve(theme('trama-light', 'light', '#ffffff', LIGHT)))
}
export const SYNTAX = { DARK, LIGHT }
