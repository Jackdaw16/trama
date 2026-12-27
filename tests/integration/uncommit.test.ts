import { chmodSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitRunner } from '../../src/main/git/exec'
import { RECOVERY_SPACE } from '../../src/main/git/recovery'
import type { RepoSession } from '../../src/main/git/session'
import type { UncommitKeep, UncommitOutcome, UncommitPlan } from '../../src/shared/types'
import { createSandbox, ctx, failure, windows, type Sandbox } from '../fixtures/harness'

/** Deshacer el último commit. El oráculo es `git reset`, sobre una copia del mismo repositorio. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

/** El último commit cambia un archivo, crea otro y borra un tercero. Encima, algo preparado y algo sin preparar. */
function repo(name = 'r', flags: string[] = []): string {
  const d = box.init(name, ...flags); box.git(d, 'config', 'core.autocrlf', 'false')
  box.put(d, 'f.txt', '1\n'); box.put(d, 'g.txt', 'g\n'); box.put(d, 'viejo.txt', 'v\n'); box.commitAll(d, 'base'); box.git(d, 'switch', '-qc', 'feat/x')
  box.put(d, 'f.txt', '2\n'); box.put(d, 'nuevo.txt', 'n\n'); box.git(d, 'rm', '-q', 'viejo.txt'); box.commitAll(d, 'demasiado pronto\n\nCuerpo con ñ.')
  return d
}
const copy = (d: string): string => { const to = `${d}-git`; cpSync(d, to, { recursive: true }); return to }
const index = (d: string): string => box.git(d, 'ls-files', '--stage')
const status = (d: string): string => box.git(d, 'status', '--porcelain=v2', '-uall')
const points = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(refname) %(objectname)', RECOVERY_SPACE).split('\n').filter(Boolean)
const stopOf = async (s: RepoSession): Promise<string[]> => (await s.planUncommit(ctx(s))).stops.map((x) => x.code)
async function undo(s: RepoSession, keep: UncommitKeep): Promise<UncommitOutcome & { plan: UncommitPlan }> {
  const plan = await s.planUncommit(ctx(s))
  return { ...(await s.confirmUncommit(plan.planId!, keep)), plan }
}
/** Otro programa actúa justo antes de que Trama reserve la rama, o con ella ya reservada. */
function meanwhile(runner: GitRunner, when: 'antes' | 'reservada', act: () => void): void {
  const [dialog, run] = [runner.dialog.bind(runner), runner.run.bind(runner)]; let armed = false; let fired = false
  runner.dialog = (r) => { if (r.args[0] === 'update-ref' && r.stdin.includes('update refs/heads/')) { if (when === 'antes' && !fired) { fired = true; act() } armed = true } return dialog(r) }
  runner.run = (r) => { if (when === 'reservada' && armed && !fired && r.args[0] === 'symbolic-ref') { fired = true; act() } return run(r) }
}

describe('deshacer el último commit', () => {
  it('con los cambios preparados: igual que «reset --soft», sin tocar ni el índice ni el disco', async () => {
    const d = repo(); box.put(d, 'g.txt', 'preparado\n'); box.git(d, 'add', 'g.txt'); box.put(d, 'g.txt', 'disco\n'); box.put(d, 'suelto.txt', 's\n')
    const git = copy(d); box.git(git, 'reset', '--soft', 'HEAD~1')
    const s = await box.open(d); const [old, parent, before] = [box.head(d), box.head(d, 'HEAD^'), index(d)]
    const out = await undo(s, 'index')
    expect(out).toMatchObject({ branch: 'feat/x', previous: old, now: parent, keep: 'index' })
    expect(out.plan).toMatchObject({ branch: 'feat/x', commit: { oid: old, message: 'demasiado pronto\n\nCuerpo con ñ.' }, parent: { oid: parent, subject: 'base' }, staged: ['g.txt'], hidden: [] })
    expect(out.plan.files!.files.map((f) => f.status + f.path)).toEqual(['Mf.txt', 'Anuevo.txt', 'Dviejo.txt'])
    expect(box.head(d)).toBe(parent); expect(box.git(d, 'branch', '--show-current').trim()).toBe('feat/x'); expect(index(d)).toBe(before); expect(index(d)).toBe(index(git)); expect(status(d)).toBe(status(git))
    expect(box.git(d, 'reflog', '-1', '--format=%gs')).toBe(box.git(git, 'reflog', '-1', '--format=%gs')); expect(box.head(d, 'ORIG_HEAD')).toBe(old)
    expect(points(d)).toEqual([`${RECOVERY_SPACE}${out.pointId} ${old}`]); expect(await s.recoveryPoints(ctx(s))).toMatchObject([{ operation: 'uncommit', oid: old, after: parent, branch: 'feat/x', only: true }])
    // Confirmar otra vez lo mismo da el mismo árbol: no se ha perdido nada por el camino.
    box.git(d, 'commit', '-qm', 'otra vez'); expect(box.git(d, 'show', '--format=', '--name-status', 'HEAD')).toBe('M\tf.txt\nM\tg.txt\nA\tnuevo.txt\nD\tviejo.txt\n'); box.git(d, 'fsck', '--strict')
  })
  it('con los cambios sin preparar: igual que «reset --mixed», y el disco queda idéntico', async () => {
    const d = repo(); box.put(d, 'g.txt', 'preparado\n'); box.git(d, 'add', 'g.txt'); box.put(d, 'f.txt', 'disco\n'); box.put(d, 'suelto.txt', 's\n')
    const git = copy(d); box.git(git, 'reset', '-q', '--mixed', 'HEAD~1')
    const s = await box.open(d); const files = ['f.txt', 'g.txt', 'nuevo.txt', 'suelto.txt'].map((f) => box.read(d, f)); const old = box.head(d)
    const out = await undo(s, 'disk')
    expect(box.head(d)).toBe(out.now); expect(index(d)).toBe(index(git)); expect(status(d)).toBe(status(git)); expect(['f.txt', 'g.txt', 'nuevo.txt', 'suelto.txt'].map((f) => box.read(d, f))).toEqual(files); expect(box.exists(d, 'viejo.txt')).toBe(false)
    expect(s.snapshot.counts).toMatchObject({ staged: 0, unstaged: 3, untracked: 2 }); expect(points(d)).toEqual([`${RECOVERY_SPACE}${out.pointId} ${old}`])
  })
  it('si algo solo está preparado, no se ofrece dejarlo sin preparar; preparado, sí', async () => {
    const d = repo(); box.put(d, 'g.txt', 'solo en el índice\n'); box.git(d, 'add', 'g.txt'); box.put(d, 'g.txt', 'otra cosa\n'); const s = await box.open(d); const [before, head] = [index(d), box.head(d)]
    const plan = await s.planUncommit(ctx(s)); expect(plan.diskStop).toMatchObject({ code: 'only-index', text: expect.stringContaining('g.txt') as string })
    expect((await failure(s.confirmUncommit(plan.planId!, 'disk'))).message).toContain('No se ha deshecho nada'); expect([index(d), box.head(d), points(d)]).toEqual([before, head, []])
    await undo(s, 'index'); expect(index(d)).toBe(before)
    // Marcado para que Git no mire el disco: sin preparar, el cambio dejaría de verse.
    const e = repo('oculto'); box.git(e, 'update-index', '--assume-unchanged', 'f.txt'); expect((await (await box.open(e)).planUncommit(ctx(box.sessions.at(-1)!))).diskStop?.code).toBe('sparse')
  })
  it('avisa de los archivos que un .gitignore ocultaría al dejar de estar en el índice', async () => {
    const d = repo(); box.put(d, '.gitignore', 'dist/\n'); box.put(d, 'dist/salida.js', 'x\n'); box.git(d, 'add', '-f', 'dist/salida.js', '.gitignore'); box.git(d, 'commit', '-qm', 'con la salida'); const s = await box.open(d)
    const { plan } = await undo(s, 'disk'); expect(plan.hidden).toEqual(['dist/salida.js']); expect(box.read(d, 'dist/salida.js')).toBe('x\n'); expect(s.snapshot.files.map((f) => f.path)).toEqual(['.gitignore'])
  })
  it('no deshace lo publicado, lo protegido, lo dudoso, una fusión ni el primer commit', async () => {
    const d = repo(); const s = await box.open(d); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', bare); box.git(d, 'remote', 'add', 'origin', bare)
    const see = async (): Promise<string[]> => { await s.refresh(); return stopOf(s) }
    expect(await see()).toEqual([])
    box.git(d, 'tag', 'v1'); expect(await see()).toEqual(['tagged']); box.git(d, 'tag', '-d', 'v1')
    box.git(d, 'push', '-qu', 'origin', 'feat/x'); expect(await see()).toEqual(['published']); expect((await s.planUncommit(ctx(s))).stops[0]!.text).toContain('Reviértelo con otro commit')
    // Borrada en el remoto: pudo verla alguien. No basta con que ya no esté.
    box.git(d, 'commit', '-q', '--allow-empty', '-m', 'mío'); box.git(d, 'push', '-q'); box.git(d, 'update-ref', '-d', 'refs/remotes/origin/feat/x'); expect(await see()).toEqual(['unsure'])
    box.git(d, 'switch', '-q', 'main'); expect(await see()).toContain('protected')
    box.git(d, 'switch', '-qc', 'otra'); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'a'); box.git(d, 'merge', '-q', '--no-ff', '-m', 'fusión', 'feat/x'); expect(await see()).toContain('merge')
    box.git(d, 'switch', '-q', '--detach'); expect(await see()).toEqual(['nothing'])
    const e = box.init('uno'); box.put(e, 'a', '1\n'); box.commitAll(e, 'único'); box.git(e, 'branch', '-m', 'feat/uno'); expect(await stopOf(await box.open(e))).toEqual(['first'])
    expect(points(d)).toEqual([])
  })
  it('si otro programa confirma encima, su commit se queda y no se deshace nada', async () => {
    for (const keep of ['index', 'disk'] as const) {
      const d = repo(`carrera-${keep}`); const runner = box.runner(); const s = await box.open(d, runner); const plan = await s.planUncommit(ctx(s))
      meanwhile(runner, 'antes', () => { box.git(d, 'commit', '-q', '--allow-empty', '-m', 'ajeno') })
      expect((await failure(s.confirmUncommit(plan.planId!, keep))).code).toBe('STALE_STATE')
      expect(box.git(d, 'log', '-1', '--format=%s').trim()).toBe('ajeno'); expect(status(d)).toBe(''); expect(points(d)).toEqual([])
    }
  })
  it('si cambian lo preparado o la rama con la reserva hecha, se suelta y todo sigue igual', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); const head = box.head(d); const plan = await s.planUncommit(ctx(s))
    box.put(d, 'ajeno.txt', 'a\n'); meanwhile(runner, 'reservada', () => { box.git(d, 'add', 'ajeno.txt') })
    expect(await failure(s.confirmUncommit(plan.planId!, 'disk'))).toMatchObject({ code: 'STALE_STATE', message: expect.stringContaining('No se ha deshecho nada') as string })
    expect(box.head(d)).toBe(head); expect(status(d)).toContain('A. N... 000000 100644'); expect(points(d)).toEqual([])
    // El mismo commit en otra rama: mover la que ya no está puesta dejaría el disco sin explicación.
    const e = repo('cambio'); const r2 = box.runner(); const t = await box.open(e, r2); const p2 = await t.planUncommit(ctx(t)); meanwhile(r2, 'antes', () => { box.git(e, 'switch', '-qc', 'gemela') })
    expect((await failure(t.confirmUncommit(p2.planId!, 'index'))).code).toBe('STALE_STATE'); expect(box.head(e, 'feat/x')).toBe(box.head(e, 'gemela')); expect(points(e)).toEqual([])
  })
  it('un hook que no deja mover la rama la deja donde estaba, y el índice también', async () => {
    const d = repo(); const s = await box.open(d); const [head, before] = [box.head(d), index(d)]; const plan = await s.planUncommit(ctx(s))
    box.put(d, '.git/hooks/reference-transaction', '#!/bin/sh\n[ "$1" = prepared ] && grep -q refs/heads/ && { echo "ramas congeladas" >&2; exit 1; }\nexit 0\n'); if (!windows) chmodSync(join(d, '.git/hooks/reference-transaction'), 0o755)
    expect((await failure(s.confirmUncommit(plan.planId!, 'disk'))).detail).toContain('ramas congeladas'); expect([box.head(d), index(d), points(d)]).toEqual([head, before, []])
  })
  it.each([['reftable', ['--ref-format=reftable']], ['sha256', ['--object-format=sha256']]])('también con %s, y desde otro worktree', async (_, flags) => {
    const d = repo('f', flags); const s = await box.open(d); const old = box.head(d); await undo(s, 'disk'); expect(box.git(d, 'log', '--format=%s').trim()).toBe('base'); expect(s.snapshot.counts).toMatchObject({ staged: 0, unstaged: 2, untracked: 1 })
    const w = join(box.base, 'arbol'); box.git(d, 'worktree', 'add', '-q', '-b', 'aparte', w, old); box.put(w, 'z', 'z\n'); box.commitAll(w, 'en el worktree'); const t = await box.open(w); await undo(t, 'index')
    expect(box.head(w)).toBe(old); expect(box.git(w, 'diff', '--cached', '--name-only').trim()).toBe('z'); expect(box.git(d, 'log', '--format=%s').trim()).toBe('base')
  })
})
