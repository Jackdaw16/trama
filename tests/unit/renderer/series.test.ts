import { describe, expect, it } from 'vitest'
import { canJoin, drop, join, joinAll, layoutOf, loose, move, part, place, restore } from '../../../src/renderer/src/state/series'
import type { SeriesCommit } from '../../../src/shared/types'

const commit = (oid: string, message: string, fixes: string | null = null): SeriesCommit => ({ oid, message, fixes, author: 'Ana', time: 0 })
const LIST = [commit('a', 'uno\n\ncuerpo'), commit('b', 'dos'), commit('c', 'tres'), commit('d', 'fixup! uno', 'a'), commit('e', 'squash! dos\n\ntambién esto', 'b')]
const known = new Map(LIST.map((c) => [c.oid, c] as const))
const view = (l: ReturnType<typeof layoutOf>): string => l.steps.map((s) => [s.oid, ...s.absorb].join('+')).join(' ')

describe('la lista de commits que se ordena', () => {
  it('mover, quitar y devolver a su sitio', () => {
    const l = layoutOf(LIST); expect(view(move(l, 'a', 2))).toBe('b c a d e'); expect(move(l, 'a', 9)).toBe(l)
    const less = drop(l, 'b'); expect([view(less), less.dropped]).toEqual(['a c d e', ['b']]); expect(view(restore(less, 'b', LIST))).toBe('a b c d e'); expect(view(restore(drop(less, 'a'), 'b', LIST))).toBe('b c d e')
  })
  it('unir con el anterior, con un mensaje o con los dos, y volver a separar', () => {
    const l = layoutOf(LIST); const both = join(l, 'b', true, known); expect(view(both)).toBe('a+b c d e'); expect(both.steps[0]!.message).toBe('uno\n\ncuerpo\n\ndos'); expect(join(l, 'b', false, known).steps[0]!.message).toBeNull(); expect(canJoin(l, 'a')).toBe(false)
    const three = join(both, 'c', false, known); expect(view(three)).toBe('a+b+c d e'); expect(view(part(three, 'a', 'b'))).toBe('a+c b d e'); const split = { ...l, steps: l.steps.map((s) => (s.oid === 'b' ? { ...s, parts: [{ message: 'x', files: [] }] } : s)) }; expect([canJoin(split, 'b'), canJoin(split, 'c')]).toEqual([false, false])
  })
  it('coloca cada corrección con el suyo, y squash! añade su texto', () => {
    const l = layoutOf(LIST); expect(loose(l, LIST).map((c) => c.oid)).toEqual(['d', 'e']); const done = place(l, LIST, known); expect(view(done)).toBe('a+d b+e c'); expect(done.steps.map((s) => s.message)).toEqual([null, 'dos\n\ntambién esto', null]); expect(loose(done, LIST)).toEqual([])
  })
  it('unir varios elegidos, aunque no estén seguidos', () => { const l = joinAll(layoutOf(LIST), ['a', 'c'], known); expect(view(l)).toBe('a+c b d e'); expect(l.steps[0]!.message).toBe('uno\n\ncuerpo\n\ntres') })
})
