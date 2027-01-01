import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RECOVERY_SPACE } from '../../src/main/git/recovery'
import type { RepoSession } from '../../src/main/git/session'
import type { CopyOutcome, CopyTarget } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** Copiar y mover commits: lo que se enseña es lo que pasa, y del origen no se quita nada hasta que están en el destino. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

/** main con un commit propio; `tema` (activa) con tres: añade b, cambia a (choca con main) y añade c. */
function repo(flags: string[] = []): { d: string; b: string; a: string; c: string } {
  const d = box.init('r', ...flags); box.put(d, 'a', 'base\n'); box.commitAll(d, 'base'); box.git(d, 'switch', '-qc', 'tema'); box.put(d, 'b', '1\n'); const b = box.commitAll(d, 'añade b'); box.put(d, 'a', 'tema\n'); const a = box.commitAll(d, 'cambia a'); box.put(d, 'c', '1\n'); const c = box.commitAll(d, 'añade c')
  box.git(d, 'switch', '-q', 'main'); box.put(d, 'a', 'main\n'); box.commitAll(d, 'de main'); box.git(d, 'switch', '-q', 'tema'); return { d, b, a, c }
}
const to = (name: string): CopyTarget => ({ kind: 'branch', ref: `refs/heads/${name}` })
const fresh = (name: string, start: string): CopyTarget => ({ kind: 'new', name, start })
const log = (d: string, range: string): string[] => box.git(d, 'log', '--format=%s', range).split('\n').filter(Boolean)
const points = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(objectname)', RECOVERY_SPACE).split('\n').filter(Boolean)
async function copy(s: RepoSession, oids: string[], target: CopyTarget, move = false, note = false): Promise<CopyOutcome> { await s.refresh(); const p = await s.planCopy(ctx(s), oids, target, move); if (!p.planId) throw new Error(p.stops.map((x) => x.text).join(' ')); return s.confirmCopy(p.planId, note) }

describe('copiar commits', () => {
  for (const flags of [[], ['--ref-format=reftable', '--object-format=sha256']]) it(`varios, en el orden elegido, con la autoría intacta y dentro de lo que se había dicho${flags.length ? ' (reftable y SHA-256)' : ''}`, async () => {
    const { d, b, c } = repo(flags); const s = await box.open(d); const was = box.head(d); const main = box.head(d, 'main'); const p = await s.planCopy(ctx(s), [c, b], to('main'), false)
    expect(p).toMatchObject({ target: { name: 'main', oid: main, active: false, fresh: false }, from: 'tema', same: false, stops: [] }); expect(p.commits.map((x) => [x.subject, x.status])).toEqual([['añade c', 'clean'], ['añade b', 'clean']]); expect(p.files!.files.map((f) => f.path)).toEqual(['b', 'c']); expect(box.head(d, 'main')).toBe(main)
    const out = await s.confirmCopy(p.planId!, true); expect(out).toMatchObject({ status: 'done', branch: 'main', count: 2, skipped: 0, moved: null }); expect(log(d, `${main}..main`)).toEqual(['añade b', 'añade c']); expect(box.git(d, 'log', '-1', '--format=%b', 'main')).toContain(`cherry picked from commit ${b}`); expect(box.git(d, 'log', '-1', '--format=%an %at', 'main')).toBe(box.git(d, 'log', '-1', '--format=%an %at', b))
    expect(box.head(d, 'tema')).toBe(was); expect(s.snapshot.head).toMatchObject({ branch: 'main' }); box.git(d, 'fsck', '--strict')
  })
  it('dice cuál chocará, y lo que va detrás no se adivina', async () => {
    const { d, b, a, c } = repo(); const s = await box.open(d); const p = await s.planCopy(ctx(s), [b, a, c], to('main'), false); expect(p.commits.map((x) => [x.status, x.paths])).toEqual([['clean', []], ['conflict', ['a']], ['unknown', []]])
    const out = await s.confirmCopy(p.planId!, false); expect(out).toMatchObject({ status: 'conflicts', branch: 'main', info: { done: 2, total: 3, conflicts: 1 } }); const q = await s.planSequence(ctx(s), 'abort'); await s.confirmSequence(q.planId!); expect(log(d, 'main')[0]).toBe('de main')
  })
  it('se salta lo que el destino ya tiene, y si no queda nada lo dice', async () => {
    const { d, b, c } = repo(); box.git(d, 'switch', '-q', 'main'); box.git(d, 'cherry-pick', b); const s = await box.open(d); const p = await s.planCopy(ctx(s), [b, c], to('main'), false); expect(p.commits.map((x) => x.status)).toEqual(['empty', 'clean']); expect(await s.confirmCopy(p.planId!, false)).toMatchObject({ count: 1, skipped: 1 })
    await s.refresh(); const q = await s.planCopy(ctx(s), [b, c], to('main'), false); expect(q.planId).toBeNull(); expect(q.stops.map((x) => x.code)).toEqual(['nothing'])
  })
  it('a una rama nueva que nace en otro sitio', async () => {
    const { d, c } = repo(); const s = await box.open(d); const out = await copy(s, [c], fresh('solo-c', 'refs/heads/main')); expect(out).toMatchObject({ branch: 'solo-c', count: 1 }); expect(log(d, 'main..solo-c')).toEqual(['añade c'])
    const bad = await s.planCopy(ctx(s), [c], fresh('tema', 'refs/heads/main'), false); expect((await failure(s.confirmCopy(bad.planId!, false))).code).toBe('REF_EXISTS')
  })
  it('no empieza con el árbol sucio, con una fusión, sobre algo ignorado o en una rama abierta en otra carpeta', async () => {
    const { d, b, c } = repo(); const s = await box.open(d); const codes = async (oids: string[], t: CopyTarget): Promise<string[]> => { await s.refresh(); return (await s.planCopy(ctx(s), oids, t, false)).stops.map((x) => x.code) }
    box.put(d, 'suelto', 'x'); expect(await codes([c], to('main'))).toEqual(['dirty']); box.git(d, 'clean', '-fq'); box.git(d, 'switch', '-q', 'main'); box.git(d, 'merge', '-q', '--no-edit', '-s', 'ours', 'tema'); const merge = box.head(d); box.git(d, 'branch', 'dst', 'main~1'); expect(await codes([merge], to('dst'))).toEqual(['merge'])
    box.git(d, 'switch', '-q', 'dst'); box.put(d, '.git/info/exclude', 'b\n'); box.put(d, 'b', 'mío\n'); expect(await codes([b], to('dst'))).toEqual(['ignored']); expect(box.read(d, 'b')).toBe('mío\n'); box.git(d, 'worktree', 'add', '-q', join(box.base, 'w'), 'main'); expect(await codes([c], to('main'))).toContain('worktree')
  })
  it('si algo se mueve después de revisarlo, no se copia', async () => {
    const { d, c } = repo(); const s = await box.open(d); const p = await s.planCopy(ctx(s), [c], to('main'), false); box.git(d, 'update-ref', 'refs/heads/main', box.head(d, 'main~1')); expect((await failure(s.confirmCopy(p.planId!, false))).message).toContain('main se ha movido'); expect(box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('tema')
  })
  it('si un hook o la firma lo impiden, queda en curso y se dice qué ha pasado', async () => {
    const { d, c } = repo(); box.put(d, '.git/hooks/prepare-commit-msg', '#!/bin/sh\necho "falta la tarea" >&2\nexit 1\n'); chmodSync(join(d, '.git/hooks/prepare-commit-msg'), 0o755); const s = await box.open(d); const main = box.head(d, 'main'); const e = await failure(copy(s, [c], to('main'))); expect(e.detail).toContain('falta la tarea'); expect(box.head(d, 'main')).toBe(main)
  })
})

describe('mover commits', () => {
  it('a una rama nueva: son los mismos, y el trabajo sin confirmar ni se entera', async () => {
    const { d, b, a, c } = repo(); box.put(d, 'b', 'a medias\n'); box.put(d, 'suelto', 'x'); const s = await box.open(d); const p = await s.planCopy(ctx(s), [a, c], fresh('feat/separada', c), true); expect(p).toMatchObject({ same: true, stops: [], move: { from: 'tema', base: b, reason: null } })
    expect(await s.confirmCopy(p.planId!, false)).toEqual({ status: 'done', branch: 'feat/separada', oid: c, count: 2, skipped: 0, moved: { from: 'tema', previous: c, now: b } }); expect([box.head(d, 'tema'), box.head(d, 'feat/separada')]).toEqual([b, c]); expect(box.git(d, 'status', '--porcelain').trim().split('\n')).toEqual(['M b', '?? suelto']); expect(points(d)).toEqual([c]); expect(s.snapshot.head).toMatchObject({ branch: 'feat/separada' })
  })
  it('a otra que ya existe: primero llegan y luego salen', async () => {
    const { d, b, a, c } = repo(); box.git(d, 'branch', 'destino', 'main~1'); const s = await box.open(d); const out = await copy(s, [a, c], to('destino'), true); expect(out).toMatchObject({ status: 'done', branch: 'destino', count: 2, moved: { from: 'tema', previous: c, now: b } }); expect(log(d, 'main~1..destino')).toEqual(['añade c', 'cambia a']); expect(box.head(d, 'tema')).toBe(b); expect(points(d)).toEqual([c])
  })
  it('con conflictos en el destino, el origen conserva los suyos', async () => {
    const { d, a, c } = repo(); const s = await box.open(d); const out = await copy(s, [a, c], to('main'), true); expect(out).toMatchObject({ status: 'conflicts', branch: 'main', kept: 'tema' }); expect(box.head(d, 'tema')).toBe(c); expect(points(d)).toEqual([])
  })
  it('de una protegida no se quitan: se ofrece la rama y se conserva el original', async () => {
    const d = box.init('m'); box.put(d, 'a', '1'); box.commitAll(d, 'base'); box.put(d, 'a', '2'); const x = box.commitAll(d, 'por error en main'); const s = await box.open(d); const p = await s.planCopy(ctx(s), [x], fresh('feat/nueva', x), true); expect(p).toMatchObject({ planId: null, move: { guarded: true } }); expect(p.move.reason).toContain('protegida')
    const q = await s.planCopy(ctx(s), [x], fresh('feat/nueva', x), false); expect(q.same).toBe(true); expect(await s.confirmCopy(q.planId!, false)).toMatchObject({ moved: null, branch: 'feat/nueva' }); expect(box.head(d, 'main')).toBe(x)
  })
  it('ni los publicados, ni los de en medio, ni los que llegaron de otro sitio', async () => {
    const { d, b, a, c } = repo(); const s = await box.open(d); const why = async (oids: string[]): Promise<string | null> => { await s.refresh(); return (await s.planCopy(ctx(s), oids, fresh('n', oids.at(-1)!), true)).move.reason }; expect(await why([b, a])).toContain('no son los últimos')
    const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', 'origin', 'tema~1:refs/heads/tema'); expect(await why([a, c])).toContain('ya está publicado'); expect(await why([c])).toBeNull()
    box.git(box.base, 'clone', '-q', d, 'otro'); const t = await box.open(join(box.base, 'otro')); await t.refresh(); box.git(t.repo.root, 'remote', 'remove', 'origin'); await t.refresh(); expect((await t.planCopy(ctx(t), [c], fresh('n', c), true)).move.reason).toContain('pudo llegar de otro sitio')
  })
})
