import { describe, expect, it } from 'vitest'
import { amendOutlook, copyOutlook, mergeOutlook, rebaseOutlook, revertOutlook, uncommitOutlook } from '@/lib/outlook'
import type { AmendPlan, CompareEnd, CopyPlan, MergePlan, RebasePlan, RevertPlan, UncommitPlan } from '../../../src/shared/types'

const counts = { paths: 3, staged: 1, unstaged: 1, untracked: 1, conflicts: 0 }
const end = (label: string, c: string): CompareEnd => ({ ref: `refs/heads/${label}`, kind: 'branch', label, oid: c.repeat(40), subject: 'x' })
const files = { files: [{ path: 'a' }, { path: 'b' }], truncated: false } as unknown as MergePlan['files']
const merge = (over: Partial<MergePlan>): MergePlan => ({ planId: 'p', kind: 'merge', target: end('main', 'a'), source: end('feat', 'b'), active: true, from: 'main', commits: { total: 7, rows: [] }, own: 2, files, conflicts: [], message: 'm', stops: [], notes: [], ...over })
const unsure = (o: { rows: { what: string; sure: boolean }[] } | null): string[] => o!.rows.filter((r) => !r.sure).map((r) => r.what)

describe('simulación', () => {
  it('todas responden a las mismas preguntas', () => {
    const all = [mergeOutlook(merge({}), counts), revertOutlook({ planId: 'p', branch: 'main', commit: { oid: 'c'.repeat(40), subject: 'x', author: 'a', time: 0 }, files, conflicts: [] } as unknown as RevertPlan, counts), uncommitOutlook({ planId: 'p', branch: 'feat', commit: { oid: 'c'.repeat(40) }, parent: { oid: 'd'.repeat(40) }, files, staged: [], lastFetch: null } as unknown as UncommitPlan, 'index', true), amendOutlook({ planId: 'p', branch: 'feat', commit: { oid: 'c'.repeat(40) }, files: { message: files, staged: files }, staged: ['a'], unstaged: 0, untracked: 0, hooks: [], lastFetch: 1 } as unknown as AmendPlan, 'staged', true)]
    for (const o of all) { expect(new Set(o!.rows.map((r) => r.what.replace('public', 'conflicts')))).toEqual(new Set(['commits', 'files', 'conflicts', 'risk', 'back'])); expect(o!.graph.length).toBeGreaterThan(0); expect(o!.line).not.toBe('') }
  })
  it('un avance rápido, una fusión limpia y una con choques no se cuentan igual', () => {
    const ff = mergeOutlook(merge({ kind: 'fast-forward', own: 0 }), counts)!; expect(ff.line).toBe('main avanza 7 commits, sin crear ninguno, sin conflictos'); expect(ff.graph).toHaveLength(1); expect(ff.graph[0]!.dots[1]!.label).toBe('+4')
    const ok = mergeOutlook(merge({}), counts)!; expect(ok.graph[1]).toMatchObject({ from: [0, 0], into: [0, 3] }); expect(unsure(ok)).toEqual([]); expect(ok.rows.find((r) => r.what === 'risk')!.text).toBe('Nada: 1 archivo preparado y 2 sin preparar se quedan como están.')
    const bad = mergeOutlook(merge({ conflicts: ['a', 'b', 'c'], files: null }), counts)!; expect(bad.rows.find((r) => r.what === 'conflicts')!.text).toBe('3 conflictos: a, b y 1 más.'); expect(unsure(bad)).toEqual(['commits', 'files']); expect(mergeOutlook(merge({ planId: null }), counts)).toBeNull()
  })
  it('lo que va detrás de un conflicto, lo que depende de un hook y lo publicado son estimaciones', () => {
    const rows = [{ oid: '1', subject: 'a', status: 'conflict', paths: ['x'], kept: false }, { oid: '2', subject: 'b', status: 'unknown', paths: [], kept: false }]
    expect(unsure(rebaseOutlook({ planId: 'p', branch: 'f', head: 'h', onto: null, rows, rewritten: 2, unchanged: false, same: false, files: null, stops: [], notes: [] } as unknown as RebasePlan, counts))).toEqual(['commits', 'files', 'conflicts'])
    expect(unsure(copyOutlook({ planId: 'p', target: { name: 'feat', oid: 'o', fresh: false, active: false }, from: 'main', same: false, commits: rows.map((r) => ({ ...r, author: '', time: 0 })), files: null, stops: [], notes: [], move: { from: 'main', base: null, reason: null, guarded: false, notes: [] } } as unknown as CopyPlan, false, 'feat', counts))).toEqual(['commits', 'files', 'conflicts'])
    const amend = amendOutlook({ planId: 'p', branch: 'feat', commit: { oid: 'c'.repeat(40) }, files: { message: files, staged: null }, staged: ['a'], unstaged: 0, untracked: 0, hooks: ['pre-commit'], lastFetch: null } as unknown as AmendPlan, 'message', true)!; expect(unsure(amend)).toEqual(['commits', 'public']); expect(amend.rows.find((r) => r.what === 'risk')!.text).toContain('sigue preparado')
  })
})
