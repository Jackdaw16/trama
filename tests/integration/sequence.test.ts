import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RECOVERY_SPACE } from '../../src/main/git/recovery'
import type { RepoSession } from '../../src/main/git/session'
import { createSandbox, ctx, failure, windows, type Sandbox } from '../fixtures/harness'

/** Series a medias, empezadas aquí o en una terminal: contar por dónde van, seguir, omitir uno o volver al principio. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox(); box.env['GIT_EDITOR'] = ':'; box.env['GIT_SEQUENCE_EDITOR'] = ':' })
afterEach(() => box?.dispose())

/** main y `tema` cambian `a`; los otros dos commits de `tema` no chocan. */
function repo(flags: string[] = []): string {
  const d = box.init('r', ...flags); box.put(d, 'a', 'base\n'); box.put(d, 'otro', 'x\n'); box.commitAll(d, 'base'); box.git(d, 'switch', '-qc', 'tema'); box.put(d, 'a', 'tema\n'); box.commitAll(d, 'choca'); box.put(d, 'b', '1\n'); box.commitAll(d, 'añade b'); box.put(d, 'c', '1\n'); box.commitAll(d, 'añade c')
  box.git(d, 'switch', '-q', 'main'); box.put(d, 'a', 'main\n'); box.commitAll(d, 'de main'); return d
}
const log = (d: string, range = 'HEAD'): string[] => box.git(d, 'log', '--format=%s', range).split('\n').filter(Boolean)
const points = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(objectname)', RECOVERY_SPACE).split('\n').filter(Boolean)
const row = (s: RepoSession, path: string): string => s.snapshot.files.find((f) => f.path === path)!.id
/** Como desde la interfaz: escribe la decisión y marca el archivo. */
async function resolve(s: RepoSession, path: string, lines: string[]): Promise<void> {
  const open = async (): Promise<string> => { const doc = await s.readConflict(ctx(s), row(s, path)); if (doc.kind !== 'text') throw new Error(doc.reason); return doc.key }
  await s.saveConflict(ctx(s), row(s, path), await open(), [lines]); await s.resolveConflict(ctx(s), row(s, path), await open())
}

describe('rebase a medias', () => {
  for (const flags of [[], ['--ref-format=reftable']]) it(`cuenta por dónde va, se resuelve y termina${flags.length ? ' (reftable)' : ''}`, async () => {
    const d = repo(flags); box.git(d, 'switch', '-q', 'tema'); const original = box.head(d); expect(box.tryGit(d, 'rebase', 'main').code).toBe(1); const s = await box.open(d); const info = await s.sequenceInfo(ctx(s))
    expect(info).toMatchObject({ kind: 'rebase', branch: 'tema', original, onto: { label: 'main' }, done: 1, total: 3, current: { subject: 'choca' }, conflicts: 1, empty: false, stops: { continue: 'Queda un archivo por resolver.', skip: null, abort: null } }); expect(info.next.map((n) => [n.action, n.text])).toEqual([['pick', 'añade b'], ['pick', 'añade c']])
    expect(s.snapshot.blocked).toContain('rebase en curso'); expect(await s.readConflict(ctx(s), row(s, 'a'))).toMatchObject({ kind: 'text', reverting: false, labels: { ours: 'la base nueva con lo ya recolocado' } }); expect((await failure(s.continueSequence(ctx(s)))).code).toBe('CONFLICTS')
    await resolve(s, 'a', ['los dos']); const out = await s.continueSequence(ctx(s)); expect(out).toMatchObject({ status: 'done', kind: 'rebase', branch: 'tema', previous: original, oid: box.head(d) }); expect(log(d, 'main..tema')).toEqual(['añade c', 'añade b', 'choca']); expect(box.read(d, 'a')).toBe('los dos\n'); expect(s.snapshot).toMatchObject({ operation: null, blocked: null, files: [] })
  })
  it('omitir deja fuera solo ese commit, y lo decidido queda en un stash', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.tryGit(d, 'rebase', 'main'); const s = await box.open(d); const doc = await s.readConflict(ctx(s), row(s, 'a')); if (doc.kind !== 'text') throw new Error('texto'); await s.saveConflict(ctx(s), row(s, 'a'), doc.key, [['mi decisión']])
    const p = await s.planSequence(ctx(s), 'skip'); expect(p).toMatchObject({ edited: ['a'], stop: null }); const out = await s.confirmSequence(p.planId!); expect(out).toMatchObject({ status: 'done', saved: { title: 'Commit omitido: choca' } }); expect(log(d, 'main..tema')).toEqual(['añade c', 'añade b']); expect(box.read(d, 'a')).toBe('main\n'); expect(box.git(d, 'show', `${out.saved!.oid}:a`)).toBe('mi decisión\n')
  })
  it('abortar vuelve al commit original aunque se haya reiniciado, y guarda lo ya recolocado', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.put(d, 'a', 'otra vez\n'); box.commitAll(d, 'vuelve a chocar'); const original = box.head(d); box.tryGit(d, 'rebase', 'main'); let s = await box.open(d); await resolve(s, 'a', ['uno']); expect(await s.continueSequence(ctx(s))).toMatchObject({ status: 'conflicts', info: { done: 4, total: 4, conflicts: 1 } })
    const made = box.head(d); s.close(); s = await box.open(d); box.put(d, 'suelto', 'mío\n'); await s.refresh(); const p = await s.planSequence(ctx(s), 'abort'); expect(p).toMatchObject({ kept: ['suelto'], edited: [], made: { total: 3 } }); expect(p.made.rows.map((r) => r.subject)).toEqual(['añade c', 'añade b', 'choca'])
    expect(await s.confirmSequence(p.planId!)).toMatchObject({ status: 'aborted', branch: 'tema', oid: original, saved: null }); expect(box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('tema'); expect(box.head(d)).toBe(original); expect(points(d)).toEqual([made]); expect(box.read(d, 'suelto')).toBe('mío\n'); expect(box.git(d, 'status', '--porcelain').trim()).toBe('?? suelto')
  })
  it('un rebase devuelve todo el disco: lo editado en cualquier archivo se guarda antes', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.tryGit(d, 'rebase', 'main'); box.put(d, 'otro', 'edición suelta\n'); const s = await box.open(d); const p = await s.planSequence(ctx(s), 'abort'); expect(p.edited).toEqual(['otro']); const out = await s.confirmSequence(p.planId!); expect(box.read(d, 'otro')).toBe('x\n'); expect(box.git(d, 'show', `${out.saved!.oid}:otro`)).toBe('edición suelta\n'); box.git(d, 'fsck', '--strict')
  })
  it('si algo cambia después de revisarlo, no aborta', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.tryGit(d, 'rebase', 'main'); const s = await box.open(d); const p = await s.planSequence(ctx(s), 'abort'); box.put(d, 'a', 'editado fuera\n'); expect((await failure(s.confirmSequence(p.planId!))).code).toBe('STALE_STATE'); expect(box.read(d, 'a')).toBe('editado fuera\n'); expect(box.exists(d, '.git/rebase-merge')).toBe(true)
  })
  it.skipIf(windows)('no continúa a ciegas pasos que ejecutan órdenes o abren un editor, pero deja abortar', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); for (const [step, word] of [['exec touch lanzado', 'exec'], ['reword HEAD', 'reword']] as const) {
      const editor = join(box.base, 'pasos'); writeFileSync(editor, `#!/bin/sh\nhead -1 "$1" > "$1.n"; echo "${step}" >> "$1.n"; sed -n 2,3p "$1" >> "$1.n"; mv "$1.n" "$1"\n`); chmodSync(editor, 0o755); box.env['GIT_SEQUENCE_EDITOR'] = editor; expect(box.tryGit(d, 'rebase', '-i', 'main').code).toBe(1)
      const s = await box.open(d); box.git(d, 'checkout', '-q', '--theirs', 'a'); box.git(d, 'add', 'a'); await s.refresh(); const info = await s.sequenceInfo(ctx(s)); expect(info.stops.continue).toContain(word); expect(info.stops.skip).toContain(word); expect((await failure(s.continueSequence(ctx(s)))).code).toBe('OPERATION_IN_PROGRESS'); expect(box.exists(d, 'lanzado')).toBe(false)
      const p = await s.planSequence(ctx(s), 'abort'); await s.confirmSequence(p.planId!); expect(log(d, 'main..tema')).toHaveLength(3); s.close()
    }
  })
  it('un commit que se queda vacío no se confunde con un fallo', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.tryGit(d, 'rebase', 'main'); const s = await box.open(d); await resolve(s, 'a', ['main']); expect((await s.sequenceInfo(ctx(s))).empty).toBe(true); expect(await s.continueSequence(ctx(s))).toMatchObject({ status: 'done' }); expect(log(d, 'main..tema')).toEqual(['añade c', 'añade b'])
  })
  it('si un hook detiene el commit, sigue en el mismo sitio y se cuenta por qué', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.tryGit(d, 'rebase', 'main'); const s = await box.open(d); await resolve(s, 'a', ['los dos']); box.put(d, '.git/hooks/commit-msg', '#!/bin/sh\necho "falta la referencia" >&2\nexit 1\n'); chmodSync(join(d, '.git/hooks/commit-msg'), 0o755)
    const r = await s.continueSequence(ctx(s)).then((o) => ({ o, e: null }), (e: { detail?: string }) => ({ o: null, e })); if (r.e) { expect(r.e.detail).toContain('falta la referencia'); expect((await s.sequenceInfo(ctx(s))).done).toBe(1) } else expect(log(d, 'main..tema')).toHaveLength(3)
  })
})

describe('cherry-pick y reversiones en serie', () => {
  for (const flags of [[], ['--ref-format=reftable']]) it(`varios commits con un conflicto: seguir o volver atrás${flags.length ? ' (reftable)' : ''}`, async () => {
    const d = repo(flags); const before = box.head(d); expect(box.tryGit(d, 'cherry-pick', 'tema~2', 'tema~1', 'tema').code).toBe(1); const s = await box.open(d); let info = await s.sequenceInfo(ctx(s))
    expect(info).toMatchObject({ kind: 'cherry-pick', branch: 'main', original: before, done: 1, total: 3, current: { subject: 'choca' } }); expect(info.next.map((n) => n.text)).toEqual(['añade b', 'añade c']); await resolve(s, 'a', ['los dos']); expect(await s.continueSequence(ctx(s))).toMatchObject({ status: 'done', branch: 'main', previous: before }); expect(log(d, `${before}..main`)).toEqual(['añade c', 'añade b', 'choca'])
    // Otra vez, con el que choca al final: abortar deja la rama como estaba y guarda los que ya entraron.
    box.git(d, 'reset', '-q', '--hard', before); box.tryGit(d, 'cherry-pick', 'tema~1', 'tema', 'tema~2'); await s.refresh(); info = await s.sequenceInfo(ctx(s)); expect(info).toMatchObject({ done: 3, total: 3 }); const made = box.head(d); box.put(d, 'suelto', 'mío\n'); await s.refresh()
    const p = await s.planSequence(ctx(s), 'abort'); expect(p.made.total).toBe(2); expect(await s.confirmSequence(p.planId!)).toMatchObject({ status: 'aborted', branch: 'main', oid: before }); expect(box.head(d)).toBe(before); expect(points(d)).toEqual([made]); expect(box.read(d, 'suelto')).toBe('mío\n')
  })
  it('uno solo que se queda vacío se omite, no se confirma', async () => {
    const d = repo(); const before = box.head(d); box.tryGit(d, 'cherry-pick', 'tema~2'); const s = await box.open(d); await resolve(s, 'a', ['main']); const info = await s.sequenceInfo(ctx(s)); expect(info.stops.continue).toContain('omítelo'); expect(info.empty).toBe(true); const p = await s.planSequence(ctx(s), 'skip'); expect(await s.confirmSequence(p.planId!)).toMatchObject({ status: 'done' }); expect(box.head(d)).toBe(before); expect(s.snapshot.operation).toBeNull()
  })
  it('una serie de reversiones habla de reversiones, y vuelve al principio', async () => {
    const d = repo(); box.git(d, 'switch', '-q', 'tema'); box.put(d, 'a', 'después\n'); box.commitAll(d, 'encima'); const before = box.head(d); expect(box.tryGit(d, 'revert', '--no-edit', 'HEAD~1', 'HEAD~3').code).toBe(1); const s = await box.open(d); const info = await s.sequenceInfo(ctx(s)); expect(info).toMatchObject({ kind: 'sequencer', done: 2, total: 2, current: { subject: 'choca' } })
    expect(await s.readConflict(ctx(s), row(s, 'a'))).toMatchObject({ reverting: true }); const p = await s.planSequence(ctx(s), 'abort'); expect(await s.confirmSequence(p.planId!)).toMatchObject({ status: 'aborted', oid: before }); expect(log(d)[0]).toBe('encima')
  })
  it('unos parches a medias con git am se reconocen y se dejan a Git', async () => {
    const d = repo(); box.git(d, 'format-patch', '-q', '-1', 'tema~2', '-o', box.base); expect(box.tryGit(d, 'am', join(box.base, '0001-choca.patch')).code).not.toBe(0); const s = await box.open(d); expect(s.snapshot.operation).toBe('am'); expect(s.snapshot.blocked).toContain('git am'); expect((await failure(s.sequenceInfo(ctx(s)))).code).toBe('NOT_FOUND')
  })
})
