import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepoSession } from '../../src/main/git/session'
import type { Operation } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** Qué se ha hecho y qué salida tiene hoy cada cosa: deshacer lo propio, revertir lo publicado o recuperar una copia. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())
let d: string
const put = (path: string, text: string | Buffer): void => { mkdirSync(join(d, path, '..'), { recursive: true }); writeFileSync(join(d, path), text) }
const save = (message: string): string => { box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', message); return box.git(d, 'rev-parse', 'HEAD').trim() }
const init = (...flags: string[]): void => { d = box.init('r', ...flags); box.git(d, 'config', 'core.autocrlf', 'false') }
const row = (s: RepoSession, path: string): string => s.snapshot.files.find((f) => f.path === path)!.id
const say = ({ kind, name, subject, way }: Operation): string => `${kind} ${name} «${subject}» → ${way}`

describe('historial de operaciones', () => {
  for (const [label, flags] of [['normal', []], ['reftable y SHA-256', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string[]][]) it(`distingue deshacer, revertir y recuperar según dónde está cada commit (${label})`, async () => {
    const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', ...flags, bare); init(...flags); put('a', '1\n'); save('base'); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', '-u', 'origin', 'main'); box.git(d, 'switch', '-qc', 'feat'); put('a', '2\n'); save('publicado'); box.git(d, 'push', '-q', '-u', 'origin', 'feat'); put('b', '1\n'); save('con otro encima'); put('c', '1\n'); const last = save('el último')
    const s = await box.open(d); let ops = (await s.operations(ctx(s))).items; expect(ops.map(say)).toEqual(['commit feat «el último» → undo', 'commit feat «con otro encima» → revert', 'commit feat «publicado» → revert', 'commit main «base» → revert']); expect(ops.map((o) => o.published)).toEqual([false, false, true, true]); expect(ops[2]!.note).toContain('publicado'); expect(ops[1]!.note).toContain('encima')
    // Corregirlo con Trama deja un punto: es una sola fila, y recupera lo de antes.
    const plan = await s.planAmend(ctx(s)); await s.confirmAmend(plan.planId!, 'message', 'mejor dicho'); await s.refresh(); ops = (await s.operations(ctx(s))).items; expect(say(ops[0]!)).toBe('amend feat «mejor dicho» → branch'); expect(ops[0]).toMatchObject({ target: last, before: last }); expect(ops[0]!.point).not.toBeNull(); expect(ops.filter((o) => o.kind === 'amend')).toHaveLength(1)
    // Lo que se hace con otro programa consta igual, aunque solo en el registro de Git.
    const was = box.git(d, 'rev-parse', 'HEAD').trim(); box.git(d, 'reset', '-q', '--keep', 'HEAD~1'); await s.refresh(); ops = (await s.operations(ctx(s))).items; expect(ops[0]).toMatchObject({ kind: 'reset', way: 'branch', target: was, point: null }); expect(ops[0]!.note).toContain('caduca'); box.git(d, 'switch', '-q', 'main'); await s.refresh(); ops = (await s.operations(ctx(s))).items; expect(ops.find((o) => o.subject === 'publicado')).toMatchObject({ way: null }); expect(ops.find((o) => o.subject === 'publicado')!.note).toContain('cámbiate')
  })
  it('una fusión, una copia, una rama borrada y un rebase salen con su nombre', async () => {
    init(); put('a', '1\n'); save('base'); box.git(d, 'branch', 'trabajo'); box.git(d, 'switch', '-q', 'trabajo'); put('b', '1\n'); save('en trabajo'); box.git(d, 'switch', '-qc', 'otra', 'main'); put('c', '1\n'); save('en otra'); box.git(d, 'rebase', '-q', 'trabajo'); box.git(d, 'switch', '-qc', 'destino', 'main'); put('e', '1\n'); save('en destino'); box.git(d, 'merge', '-q', '--no-edit', 'otra'); box.git(d, 'branch', '-D', 'otra'); const s = await box.open(d); let ops = (await s.operations(ctx(s))).items; expect(say(ops[0]!)).toBe("merge destino «Merge branch 'otra' into destino» → revert"); expect(ops.some((o) => o.name === 'otra')).toBe(false)
    const clean = await s.planClean(ctx(s), 'refs/heads/destino'); await s.confirmClean(clean.planId!, ['refs/heads/trabajo']); await s.refresh(); ops = (await s.operations(ctx(s))).items; expect(say(ops.find((o) => o.kind === 'clean')!)).toBe('clean trabajo «en trabajo» → branch')
  })
})

describe('copia de lo descartado', () => {
  for (const [label, flags] of [['normal', []], ['reftable y SHA-256', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string[]][]) it(`vuelve tal cual, sin lo preparado y sin ensuciar la lista de stash (${label})`, async () => {
    init(...flags); put('a', '1\n'); put('ruta con ñ.bin', Buffer.from([0, 1, 2])); save('base'); put('a', 'preparado\n'); box.git(d, 'add', 'a'); put('a', 'a medias\n'); put('ruta con ñ.bin', Buffer.from([9, 0, 9])); const s = await box.open(d); const index = box.git(d, 'ls-files', '--stage'); const out = await s.discard(ctx(s), [row(s, 'a'), row(s, 'ruta con ñ.bin')]); expect(out.done).toBe(2); expect(readFileSync(join(d, 'a'), 'utf8')).toBe('preparado\n'); expect(box.git(d, 'ls-files', '--stage')).toBe(index); expect(box.git(d, 'stash', 'list')).toBe('')
    await s.refresh(); const [op] = (await s.operations(ctx(s))).items; expect(op).toMatchObject({ kind: 'discard', way: 'files', point: out.pointId, name: 'Descartado: a y 1 más' }); box.git(d, 'gc', '-q', '--prune=now'); await s.restoreStash(ctx(s), op!.target!, op!.name); await s.refresh(); expect((await s.operations(ctx(s))).items[0]).toMatchObject({ way: null }); expect((await s.viewStash(ctx(s), op!.target!, 'disk')).files.map((f) => f.path)).toEqual(['a', 'ruta con ñ.bin']); box.git(d, 'checkout', '-q', 'stash@{0}', '--', 'ruta con ñ.bin'); expect([...readFileSync(join(d, 'ruta con ñ.bin'))]).toEqual([9, 0, 9]); expect(box.git(d, 'show', 'stash@{0}:a')).toBe('a medias\n')
  })
  it('sin poder copiar no descarta; con permiso expreso, sí. Lo borrado se restaura sin copia', async () => {
    init(); put('a', '1\n'); box.git(d, 'add', 'a'); put('a', '2\n'); let s = await box.open(d); const e = await failure(s.discard(ctx(s), [row(s, 'a')])); expect(e.code).toBe('NO_BACKUP'); expect(readFileSync(join(d, 'a'), 'utf8')).toBe('2\n'); expect((await s.discard(ctx(s), [row(s, 'a')], false)).done).toBe(1); expect(readFileSync(join(d, 'a'), 'utf8')).toBe('1\n'); s.close()
    save('base'); box.git(d, 'rm', '-q', '--cached', 'a'); box.git(d, 'reset', '-q'); const { rmSync } = await import('node:fs'); rmSync(join(d, 'a')); s = await box.open(d); const out = await s.discard(ctx(s), [row(s, 'a')]); expect(out).toEqual({ done: 1, failed: [] }); expect(existsSync(join(d, 'a'))).toBe(true); expect((await s.recoveryPoints(ctx(s)))).toEqual([])
  })
})
