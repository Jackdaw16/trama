import { describe, expect, it } from 'vitest'
import { identifyBases, originsOf } from '../../src/main/git/conflict-base'
import type { ConflictSegment } from '../../src/shared/types'

function random(seed: number): () => number {
  let a = seed
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const same = (...lines: string[]): ConflictSegment => ({ kind: 'same', lines })
const clash = (ours: string, theirs: string, base: string | null = null): ConflictSegment => ({ kind: 'conflict', ours: [ours], theirs: [theirs], base: base === null ? null : [base] })
const strip = (all: ConflictSegment[]): ConflictSegment[] => all.map((s) => (s.kind === 'conflict' ? { ...s, base: null } : s))

describe('de qué texto parte cada conflicto', () => {
  const rich = [same('x'), clash('mío', 'suyo', 'A'), same('y'), clash('mío', 'suyo', 'B'), same('z')]
  const original = originsOf(strip(rich), rich)
  it('dos tramos idénticos se distinguen por lo que los rodea, también con el otro ya resuelto', () => {
    expect(identifyBases(strip(rich), original)).toEqual([['A'], ['B']])
    expect(identifyBases([same('x', 'ok', 'y'), clash('mío', 'suyo'), same('z')], original)).toEqual([['B']])
    expect(identifyBases([same('x'), clash('mío', 'suyo'), same('y', 'ok', 'z')], original)).toEqual([['A']])
    // Resuelto dejándolo sin líneas, y con finales de línea de Windows.
    expect(identifyBases([same('x\r', 'y\r'), clash('mío', 'suyo'), same('z\r')], original)).toEqual([['B']])
  })
  it('si no se puede saber, no se atribuye ninguna', () => {
    // El contexto se ha editado en otro programa: el tramo podría ser cualquiera de los dos.
    expect(identifyBases([same('otra cosa'), clash('mío', 'suyo'), same('distinto')], original)).toEqual([null])
    // Cuatro tramos iguales con una línea igual entre ellos: tras resolver tres, el que queda puede ser el segundo o el tercero.
    const loop = ['A', 'B', 'C', 'D'].flatMap((base) => [clash('mío', 'suyo', base), same('y')])
    const from = originsOf(strip(loop), loop)
    expect(identifyBases([same('y', 'y', 'y'), clash('mío', 'suyo'), same('y', 'y', 'y')], from)).toEqual([null])
    expect(identifyBases([same('y', 'y', 'y', 'y'), clash('mío', 'suyo'), same('y')], from)).toEqual([['D']])
  })
  it('con la misma base en todos los candidatos no hay duda', () => {
    const twice = [clash('a', 'b', 'c'), same('y'), clash('a', 'b', 'c')]
    expect(identifyBases([same('editado'), clash('a', 'b')], originsOf(strip(twice), twice))).toEqual([['c']])
  })
  it('un tramo que Git parte en dos no hereda la base del entero ni la de otro parecido', () => {
    const plain = [clash('1', '2'), same('común'), clash('3', '4'), same('fin'), clash('1', '2')]
    const whole: ConflictSegment[] = [{ kind: 'conflict', ours: ['1', 'común', '3'], theirs: ['2', 'común', '4'], base: ['viejo'] }, same('fin'), clash('1', '2', 'otro')]
    expect(originsOf(plain, whole).list.map((o) => o.base)).toEqual([null, null, ['otro']])
    expect(identifyBases(plain, originsOf(plain, whole))).toEqual([null, null, ['otro']])
  })
  it('nunca se equivoca: 20 000 archivos con líneas repetidas a propósito', () => {
    const rnd = random(7); const letter = (n: number): string => 'abcdef'[Math.floor(rnd() * n)]!
    const lines = (max: number, n: number): string[] => Array.from({ length: Math.floor(rnd() * (max + 1)) }, () => letter(n))
    let known = 0, total = 0
    for (let k = 0; k < 20_000; k++) {
      const count = 1 + Math.floor(rnd() * 5)
      const before = lines(3, 2)
      const list = Array.from({ length: count }, () => ({ clash: { kind: 'conflict' as const, ours: [letter(2)], theirs: [letter(2).toUpperCase()], base: [letter(6)] }, after: lines(3, 2) }))
      const all: ConflictSegment[] = [same(...before), ...list.flatMap((o) => [o.clash, same(...o.after)])]
      const truth: string[][] = []; const now: ConflictSegment[] = [same(...before)]
      const put = (l: string[]): void => { const s = now.at(-1); if (s?.kind === 'same') s.lines.push(...l); else now.push(same(...l)) }
      for (const o of list) { if (rnd() < 0.5) { now.push({ ...o.clash, base: null }); truth.push(o.clash.base) } else put(lines(2, 2)); put(o.after) }
      identifyBases(now, originsOf(strip(all), all)).forEach((b, i) => { total++; if (b) { known++; expect(b, JSON.stringify({ all, now })).toEqual(truth[i]) } })
    }
    // Y no es a costa de callarse siempre.
    expect(known / total).toBeGreaterThan(0.6)
  })
  it('un archivo con cientos de tramos iguales no bloquea la aplicación', () => {
    const many = Array.from({ length: 350 }, (_, i) => [clash('mío', 'suyo', `base ${i}`), same('y')]).flat()
    const t = performance.now()
    expect(identifyBases(strip(many), originsOf(strip(many), many))).toEqual(Array.from({ length: 350 }, (_, i) => [`base ${i}`]))
    expect(performance.now() - t).toBeLessThan(1500)
  })
})
