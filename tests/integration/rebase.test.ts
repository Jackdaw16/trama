import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepoSession } from '../../src/main/git/session'
import type { RebaseOutcome, RebaseStep, Series } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** Ordenar commits propios. La rama acaba como se enseñó o vuelve a donde estaba. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())
const put = (d: string, path: string, text: string): void => { mkdirSync(join(d, path, '..'), { recursive: true }); writeFileSync(join(d, path), text) }
const save = (d: string, message: string): string => { box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', message); return box.git(d, 'rev-parse', 'HEAD').trim() }
const log = (d: string, range: string): string[] => box.git(d, 'log', '--reverse', '--format=%s', range).trim().split('\n').filter(Boolean)
const step = (oid: string, more: Partial<RebaseStep> = {}): RebaseStep => ({ oid, message: null, absorb: [], parts: [], ...more })
/** main con un commit y una rama con cuatro propios, cada uno en su archivo. */
function series(...flags: string[]): { d: string; c: string[] } {
  const d = box.init('r', ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); put(d, 'base', '1\n'); save(d, 'base'); box.git(d, 'switch', '-qc', 'feat/x'); const c: string[] = []
  for (const f of ['uno', 'dos', 'tres', 'cuatro']) { put(d, f, `${f}\n`); box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', `añade ${f}\n\nCuerpo de ${f}.`, '--author=Beatriz <b@x.invalid>', '--date=2020-01-02T03:04:05+02:00'); c.push(box.git(d, 'rev-parse', 'HEAD').trim()) }
  return { d, c }
}
async function run(s: RepoSession, steps: RebaseStep[], onto: string | null = null): Promise<RebaseOutcome> { const plan = await s.planRebase(ctx(s), onto, steps); if (!plan.planId) throw new Error(plan.stops.map((x) => x.text).join(' ') || 'sin cambios'); return s.confirmRebase(plan.planId) }

describe('ordenar, unir, dividir y cambiar mensajes', () => {
  for (const [name, flags] of [['normal', []], ['reftable y SHA-256', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string[]][]) it(`reordena, cambia un mensaje, une dos y quita uno, con su autor y fecha (${name})`, async () => {
    const { d, c } = series(...flags); const s = await box.open(d); const list = await s.readSeries(ctx(s), null, null); expect(list).toMatchObject({ branch: 'feat/x', stop: null }); expect(list.commits.map((x) => x.oid)).toEqual(c); expect(list.commits[0]!.message).toBe('añade uno\n\nCuerpo de uno.')
    const before = box.fingerprint(d); const plan = await s.planRebase(ctx(s), null, [step(c[2]!), step(c[0]!, { absorb: [c[3]!], message: '# uno y cuatro\n\n# no es un comentario' })]); expect(box.fingerprint(d)).toBe(before); expect(plan).toMatchObject({ rewritten: 4, same: false, stops: [] }); expect(plan.rows.map((r) => [r.subject, r.status, r.kept])).toEqual([['añade tres', 'clean', false], ['# uno y cuatro', 'clean', false]]); expect(plan.notes[0]).toContain('Uno se queda fuera de feat/x: «añade dos»'); expect(plan.files!.files.map((f) => [f.path, f.status])).toEqual([['dos', 'D']]); expect(await s.readRebaseDiff(ctx(s), 'dos')).toMatchObject({ kind: 'patch', deletions: 1 })
    const out = await s.confirmRebase(plan.planId!); expect(out).toMatchObject({ status: 'done', previous: c[3], count: 2 }); expect(log(d, 'main..')).toEqual(['añade tres', '# uno y cuatro']); expect(box.git(d, 'log', '-1', '--format=%B').trim()).toBe('# uno y cuatro\n\n# no es un comentario'); expect(box.git(d, 'log', '-1', '--format=%an %ad', '--date=iso').trim()).toBe('Beatriz 2020-01-02 03:04:05 +0200'); expect(existsSync(join(d, 'dos'))).toBe(false); expect(existsSync(join(d, 'cuatro'))).toBe(true); expect(box.git(d, 'status', '--porcelain')).toBe(''); expect(box.git(d, 'for-each-ref', 'refs/trama')).toContain(c[3]); box.git(d, 'fsck', '--strict')
  })
  it('lo que va antes del primer cambio no se rehace, y sin cambios no hay nada que confirmar', async () => {
    const { d, c } = series(); const s = await box.open(d); const same = await s.planRebase(ctx(s), null, c.map((o) => step(o))); expect(same).toMatchObject({ planId: null, unchanged: true, rewritten: 0, same: true }); const plan = await s.planRebase(ctx(s), null, [step(c[0]!), step(c[1]!), step(c[3]!), step(c[2]!)]); expect(plan).toMatchObject({ rewritten: 2, same: true }); expect(plan.rows.map((r) => r.kept)).toEqual([true, true, false, false]); await s.confirmRebase(plan.planId!); expect(box.git(d, 'rev-parse', 'HEAD~2').trim()).toBe(c[1])
  })
  it('divide uno en tres, por archivos y por bloques, sin cambiar el resultado', async () => {
    const d = box.init('r'); box.git(d, 'config', 'core.autocrlf', 'false'); const body = (a: string, z: string): string => [a, ...'bcdefghijklmn', z].join('\n') + '\n'; put(d, 'f', body('a', 'z')); put(d, 'viejo', 'x\n'); save(d, 'base'); box.git(d, 'switch', '-qc', 'feat/x'); put(d, 'f', body('A', 'Z')); put(d, 'nuevo', '1\n'); box.git(d, 'rm', '-q', 'viejo'); const big = save(d, 'todo junto'); put(d, 'otro', '1\n'); const last = save(d, 'después'); const s = await box.open(d)
    const plan = await s.planRebase(ctx(s), null, [step(big, { message: 'el resto', parts: [{ message: 'solo el principio', files: [{ path: 'f', hunks: [0] }] }, { message: 'quita el viejo', files: [{ path: 'viejo', hunks: null }] }] }), step(last)]); expect(plan.same).toBe(true); const greedy = await s.planRebase(ctx(s), null, [step(big, { parts: [{ message: 'a', files: [{ path: 'f', hunks: [0] }, { path: 'viejo', hunks: null }] }, { message: 'b', files: [{ path: 'f', hunks: [1] }, { path: 'nuevo', hunks: null }] }] }), step(last)]); expect(greedy.stops[0]!.text).toContain('se queda sin nada'); expect(plan.rows.map((r) => r.subject)).toEqual(['solo el principio', 'quita el viejo', 'el resto', 'después']); const sure = await s.planRebase(ctx(s), null, [step(big, { message: 'el resto', parts: [{ message: 'solo el principio', files: [{ path: 'f', hunks: [0] }] }, { message: 'quita el viejo', files: [{ path: 'viejo', hunks: null }] }] }), step(last)]); await s.confirmRebase(sure.planId!); expect(log(d, 'main..')).toEqual(['solo el principio', 'quita el viejo', 'el resto', 'después']); expect(box.git(d, 'show', 'HEAD~3:f')).toBe(body('A', 'z')); expect(box.git(d, 'show', '--stat', '--format=', 'HEAD~1')).toContain('nuevo'); expect(box.git(d, 'diff', last, 'HEAD')).toBe('')
  })
  it('reconoce a cuál corrige cada fixup, y unirlos es lo mismo que autosquash', async () => {
    const { d, c } = series(); put(d, 'uno', 'uno mejor\n'); const fix = save(d, 'fixup! añade uno'); put(d, 'tres', 'tres mejor\n'); const two = save(d, `fixup! ${c[2]!.slice(0, 10)}`); const s = await box.open(d); const list = await s.readSeries(ctx(s), null, null); expect(list.commits.slice(4).map((x) => x.fixes)).toEqual([c[0], c[2]]); await run(s, [step(c[0]!, { absorb: [fix] }), step(c[1]!), step(c[2]!, { absorb: [two] }), step(c[3]!)]); expect(log(d, 'main..')).toEqual(['añade uno', 'añade dos', 'añade tres', 'añade cuatro']); expect(box.git(d, 'show', 'HEAD~3:uno')).toBe('uno mejor\n')
  })
})

describe('apoyar en otro sitio y lo que no se puede', () => {
  it('rehace los propios encima de la remota, con el resultado que se enseñó', async () => {
    const { d, c } = series(); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', 'origin', 'main'); box.git(d, 'switch', '-q', 'main'); put(d, 'llega', '1\n'); save(d, 'llega de fuera'); box.git(d, 'push', '-q', 'origin', 'main'); box.git(d, 'switch', '-q', 'feat/x'); box.git(d, 'fetch', '-q'); const s = await box.open(d)
    const plan = await s.planRebase(ctx(s), 'refs/remotes/origin/main', c.map((o) => step(o))); expect(plan).toMatchObject({ rewritten: 4, unchanged: false, onto: { label: 'origin/main' } }); await s.confirmRebase(plan.planId!); expect(log(d, 'origin/main..')).toEqual(['añade uno', 'añade dos', 'añade tres', 'añade cuatro']); expect(box.git(d, 'merge-base', 'HEAD', 'origin/main')).toBe(box.git(d, 'rev-parse', 'origin/main'))
  })
  it('publicados, protegidas, con fusiones o con el árbol sucio, no', async () => {
    const { d, c } = series(); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', 'origin', 'main', `${c[1]}:refs/heads/feat/x`); box.git(d, 'fetch', '-q'); const s = await box.open(d); const list = await s.readSeries(ctx(s), null, null); expect(list.commits.map((x) => x.oid)).toEqual(c.slice(2)); expect((await s.readSeries(ctx(s), null, c[0]!)).stop).toContain('ya está publicado'); expect((await s.planRebase(ctx(s), null, [step(c[3]!), step(c[2]!), step(c[1]!)])).planId).toBeNull()
    // Ordenar los propios sobre main también tocaría los que ya están publicados.
    const all = await s.planRebase(ctx(s), 'refs/heads/main', [c[1]!, c[0]!, c[2]!, c[3]!].map((o) => step(o))); expect(all.planId).toBeNull(); expect(all.stops[0]).toMatchObject({ code: 'private' }); put(d, 'sucio', 'x\n'); await s.refresh(); const dirty = await s.planRebase(ctx(s), null, [step(c[3]!), step(c[2]!)]); expect(dirty.stops).toMatchObject([{ code: 'dirty', files: ['sucio'] }])
    box.git(d, 'stash', '-qu'); box.git(d, 'switch', '-qc', 'feat/lado', c[3]!); put(d, 'l', '1\n'); save(d, 'lado'); box.git(d, 'switch', '-q', 'feat/x'); put(d, 'm', '1\n'); save(d, 'otro'); box.git(d, 'merge', '-q', '--no-edit', 'feat/lado'); await s.refresh(); expect((await s.readSeries(ctx(s), null, null)).stop).toContain('fusión'); box.git(d, 'switch', '-q', 'main'); await s.refresh(); expect((await s.readSeries(ctx(s), null, null)).stop).toContain('main está protegida')
  })
})

describe('conflictos y recuperación', () => {
  function clash(): { d: string; c: string[] } { const d = box.init('r'); box.git(d, 'config', 'core.autocrlf', 'false'); put(d, 'f', '1\n'); save(d, 'base'); box.git(d, 'switch', '-qc', 'feat/x'); const c = ['2', '3'].map((n) => { put(d, 'f', `${n}\n`); return save(d, `pone ${n}`) }); put(d, 'g', '1\n'); c.push(save(d, 'añade g')); return { d, c } }
  it('avisa del choque, se para, sobrevive a un reinicio y abortar devuelve el mismo OID', async () => {
    const { d, c } = clash(); const s = await box.open(d); const order = [step(c[1]!), step(c[0]!), step(c[2]!)]; const plan = await s.planRebase(ctx(s), null, order); expect(plan.rows.map((r) => r.status)).toEqual(['conflict', 'unknown', 'unknown']); expect(plan.rows[0]!.paths).toEqual(['f']); expect(plan.same).toBe(false); const out = await s.confirmRebase(plan.planId!); expect(out).toMatchObject({ status: 'stopped', previous: c[2], reason: null, info: { conflicts: 1, branch: 'feat/x' } }); s.close()
    const again = await box.open(d); expect(again.snapshot.operation).toBe('rebase'); expect(again.snapshot.head.kind).toBe('detached'); const abort = await again.planSequence(ctx(again), 'abort'); expect(await again.confirmSequence(abort.planId!)).toMatchObject({ status: 'aborted', branch: 'feat/x', oid: c[2] }); expect(box.git(d, 'rev-parse', 'feat/x').trim()).toBe(c[2]); expect(readFileSync(join(d, 'f'), 'utf8')).toBe('3\n'); expect(box.git(d, 'for-each-ref', 'refs/trama')).toContain(c[2])
  })
  it('si la rama o los archivos cambian después de revisarlo, no empieza', async () => {
    const { d, c } = series(); const s = await box.open(d); const order = [step(c[1]!), step(c[0]!), step(c[2]!), step(c[3]!)]; const one = await s.planRebase(ctx(s), null, order); put(d, 'tarde', 'x\n'); expect((await failure(s.confirmRebase(one.planId!))).code).toBe('STALE_STATE'); box.git(d, 'clean', '-fdq'); await s.refresh(); const two = await s.planRebase(ctx(s), null, order); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'otro'); const tip = box.git(d, 'rev-parse', 'HEAD'); expect((await failure(s.confirmRebase(two.planId!))).code).toBe('STALE_STATE'); expect(box.git(d, 'rev-parse', 'HEAD')).toBe(tip); expect(box.git(d, 'for-each-ref', 'refs/trama')).toBe('')
  })
  it('un pre-rebase que se niega deja la rama como estaba y sin puntos sobrantes', async () => {
    const { d, c } = series(); put(d, '.git/hooks/pre-rebase', '#!/bin/sh\necho "no se rebasa los viernes" >&2\nexit 1\n'); const { chmodSync } = await import('node:fs'); chmodSync(join(d, '.git/hooks/pre-rebase'), 0o755); const s = await box.open(d); const e = await failure(run(s, [step(c[1]!), step(c[0]!), step(c[2]!), step(c[3]!)])); expect(`${e.message} ${e.detail}`).toContain('viernes'); expect(box.git(d, 'rev-parse', 'HEAD').trim()).toBe(c[3]); expect(box.git(d, 'for-each-ref', 'refs/trama')).toBe('')
  })
  it('una serie que ya está arriba se queda en nada y se dice', async () => {
    const { d, c } = series(); box.git(d, 'switch', '-q', 'main'); put(d, 'z', '1\n'); save(d, 'avanza'); box.git(d, 'cherry-pick', c[0]!); box.git(d, 'switch', '-q', 'feat/x'); const s = await box.open(d); const list: Series = await s.readSeries(ctx(s), 'refs/heads/main', null); expect(list.commits).toHaveLength(4); const plan = await s.planRebase(ctx(s), 'refs/heads/main', c.map((o) => step(o))); expect(plan.rows.map((r) => r.status)).toEqual(['empty', 'clean', 'clean', 'clean']); expect(await s.confirmRebase(plan.planId!)).toMatchObject({ status: 'done', count: 3 })
  })
})
