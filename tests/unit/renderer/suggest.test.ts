import { describe, expect, it } from 'vitest'
import { diagnose, WORTH } from '@/lib/diagnosis'
import { mergeLine, suggest } from '@/lib/suggest'
import { ERROR_CODES } from '../../../src/shared/errors'
import type { RepoSnapshot } from '../../../src/shared/types'

const clash = (base: string[] | null, ours: string[], theirs: string[]) => ({ kind: 'conflict' as const, base, ours, theirs })
describe('propuestas sin modelo para un conflicto', () => {
  it('une lo que no se pisa y calla en lo demás', () => {
    expect(suggest(clash(['a'], ['b'], ['b']))!.lines).toEqual(['b']); expect(suggest(clash(['a'], ['a'], ['b']))!.lines).toEqual(['b']); expect(suggest(clash(['a'], ['b'], ['a']))!.lines).toEqual(['b']); expect(suggest(clash(['x  = 1'], ['  x = 1'], ['x = 1']))!.lines).toEqual(['  x = 1'])
    expect(suggest(clash(['return total(a)'], ['return sum(a)'], ['return total(a, iva)']))!.lines).toEqual(['return sum(a, iva)']); expect(suggest(clash([], ['a = 1'], ['b = 2']))!.lines).toEqual(['a = 1', 'b = 2']); expect(suggest(clash(['x'], ['x', 'y'], ['w', 'x']))!.lines).toEqual(['w', 'x', 'y'])
    expect(suggest(clash(["import a from 'a'", "import b from 'b'"], ["import a from 'a'", "import c from 'c'"], ["import a from 'a'", "import b from 'b'", "import d from 'd'"]))!.lines).toEqual(["import a from 'a'", "import c from 'c'", "import d from 'd'"])
    // Dos valores para lo mismo, dos versiones de una función, o sin saber de qué se partía: decide una persona.
    for (const c of [clash(['x = 1'], ['x = 2'], ['x = 3']), clash([], ['f() {', '  a', '}'], ['f() {', '  b', '}']), clash(null, ['a'], ['b']), clash(['a', 'b'], ['c'], ['d', 'e'])]) expect(suggest(c)).toBeNull()
  })
  it('dos cambios pegados en la misma línea no se mezclan', () => { expect(mergeLine('a b', 'x b', 'a y')).toBeNull(); expect(mergeLine('f(a, b, c)', 'f(x, b, c)', 'f(a, b, z)')).toBe('f(x, b, z)') })
})

const snapshot = (over: Partial<RepoSnapshot> = {}): RepoSnapshot => ({ head: { kind: 'branch', branch: 'feat', ref: 'refs/heads/feat', oid: 'a' }, upstream: { name: 'origin/feat', ref: '', remote: 'origin', remoteRef: '', gone: false, ahead: 1, behind: 3 }, counts: { paths: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0 }, blocked: null, ...over }) as unknown as RepoSnapshot
describe('qué significa un fallo', () => {
  it('cada código que se ofrece explicar tiene motivo, datos y alguna salida, y ninguna fuerza nada', () => {
    for (const code of ERROR_CODES.filter((c) => WORTH.has(c))) { const d = diagnose({ code, message: 'x', recoverable: true }, snapshot()); expect(d.why.length, code).toBeGreaterThan(20); expect(d.facts[0]).toBe('Estás en feat.'); expect(d.ways.length, code).toBeGreaterThan(0); expect(JSON.stringify(d)).not.toMatch(/--force|reset --hard|--no-verify/) }
  })
  it('un rechazo por ir detrás, uno por una regla y uno por el tamaño no se explican igual', () => {
    const say = (detail: string, over = {}): string => diagnose({ code: 'PUSH_REJECTED', message: 'rechazado', detail, recoverable: true }, snapshot(over)).why
    expect(say('! [rejected] feat -> feat (non-fast-forward)')).toContain('commits que este clon no tiene'); expect(say('remote: error: GH013: Repository rule violations found')).toContain('credencial'); expect(say("remote: error: File a.zip is 120.00 MB; this exceeds GitHub's file size limit")).toContain('más grande'); expect(say('TF402455: Pushes to this branch are not permitted')).toContain('pull request')
    expect(say('remote: ERROR algo propio', { upstream: null })).toContain('rechazado entero'); expect(diagnose({ code: 'AUTH_FAILED', message: 'x', recoverable: true }, snapshot()).facts[1]).toBe('Sigue a origin/feat: 1 commit por delante y 3 por detrás, según el último Fetch.')
  })
})
