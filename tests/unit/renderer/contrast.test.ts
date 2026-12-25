import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SYNTAX } from '@/features/diff/themes'

const css = readFileSync(join(import.meta.dirname, '../../../src/renderer/src/assets/main.css'), 'utf8')
const tokens = (selector: string): Record<string, string> => {
  const at = css.indexOf(`${selector} {`)
  return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/--([\w-]+): (#[0-9a-f]{6})\b/g)].map((m) => [m[1]!, m[2]!]))
}
const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
const lum = (c: number[]): number => { const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const ratio = (a: number[], b: number[]): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05) }
const mix = (a: string, b: string, t: number): number[] => rgb(a).map((v, i) => v * t + rgb(b)[i]! * (1 - t))

describe.each([['oscuro', ':root', SYNTAX.DARK, 0.13], ['claro', "[data-theme='light']", SYNTAX.LIGHT, 0.08]] as const)('contraste AA, tema %s', (_n, selector, syntax, strength) => {
  const t = tokens(selector)
  it('texto sobre cada superficie', () => {
    for (const fg of ['fg', 'fg-2', 'fg-3', 'accent', 'disk', 'add', 'del', 'warn'])
      for (const bg of ['base', 'panel']) expect(ratio(rgb(t[fg]!), rgb(t[bg]!)), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(4.5)
    for (const fg of ['fg', 'fg-2', 'fg-3']) for (const bg of ['hover', 'selected']) expect(ratio(rgb(t[fg]!), rgb(t[bg]!)), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(4.5)
    expect(ratio(rgb(t['on-accent']!), rgb(t['accent']!))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(rgb(t['on-ink']!), rgb(t['disk']!))).toBeGreaterThanOrEqual(4.5)
  })
  it('hilos del grafo distinguibles del fondo y legibles como etiqueta', () => { for (let i = 0; i < 10; i++) {
    expect(ratio(rgb(t[`ink-${i}`]!), rgb(t['panel']!)), `ink-${i}`).toBeGreaterThanOrEqual(3)
    expect(ratio(rgb(t[`ink-${i}`]!), rgb(t['on-ink']!)), `texto sobre ink-${i}`).toBeGreaterThanOrEqual(4.5)
  } })
  it('sintaxis sobre líneas normales, añadidas y eliminadas', () => {
    for (const [name, color] of Object.entries(syntax)) {
      expect(ratio(rgb(color), rgb(t['panel']!)), name).toBeGreaterThanOrEqual(4.5)
      // La palabra cambiada lleva un segundo velo encima del fondo de la línea.
      for (const side of ['add', 'del']) for (const veil of [strength, strength + 0.15])
        expect(ratio(rgb(color), mix(t[side]!, t['panel']!, veil)), `${name} en ${side} (${veil})`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
