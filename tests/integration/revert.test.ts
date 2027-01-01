import { chmodSync, cpSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepoSession } from '../../src/main/git/session'
import type { RevertOutcome, RevertPlan } from '../../src/shared/types'
import { createSandbox, ctx, failure, row, windows, type Sandbox } from '../fixtures/harness'

/** Revertir. El oráculo es `git revert`, sobre una copia del mismo repositorio. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const TEN = Array.from({ length: 10 }, (_, i) => `línea ${i + 1}\n`).join('')
/** `malo` cambia una línea, crea un archivo y borra otro. Después hay un commit en otra parte del mismo archivo. */
function repo(name = 'r', flags: string[] = []): { d: string; malo: string } {
  const d = box.init(name, ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); box.put(d, 'f.txt', TEN); box.put(d, 'borrado.txt', 'b\n'); box.commitAll(d, 'base')
  box.put(d, 'f.txt', TEN.replace('línea 2', 'LÍNEA 2')); box.put(d, 'nuevo.txt', 'n\n'); box.git(d, 'rm', '-q', 'borrado.txt'); const malo = box.commitAll(d, 'cambia la "2" con ñ')
  box.put(d, 'f.txt', TEN.replace('línea 2', 'LÍNEA 2').replace('línea 9', 'LÍNEA 9')); box.commitAll(d, 'cambia la 9')
  return { d, malo }
}
let copies = 0
const copy = (d: string): string => { const to = `${d}-git-${++copies}`; cpSync(d, to, { recursive: true }); return to }
const log = (d: string, format: string): string => box.git(d, 'log', '-1', `--format=${format}`).trim()
const objects = (d: string): string => box.git(d, 'count-objects', '-v')
const hook = (d: string, name: string, body: string): void => { box.put(d, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`); if (!windows) chmodSync(join(d, '.git/hooks', name), 0o755) }
async function revert(s: RepoSession, oid: string, mainline: number | null = null, message?: string): Promise<RevertOutcome & { plan: RevertPlan }> {
  const plan = await s.planRevert(ctx(s), oid, mainline)
  return { ...(await s.confirmRevert(plan.planId!, message ?? `${plan.message!}\n`)), plan }
}
const stopOf = async (s: RepoSession, oid: string): Promise<string[]> => { await s.refresh(); return (await s.planRevert(ctx(s), oid, null)).stops.map((x) => x.code) }
/** `malo` cambia una línea que el último commit vuelve a cambiar. */
function clash(name = 'choque', flags: string[] = []): { d: string; malo: string } {
  const d = box.init(name, ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); box.put(d, 'f.txt', 'a\n1\nz\n'); box.put(d, 'g.txt', 'g\n'); box.commitAll(d, 'base')
  box.put(d, 'f.txt', 'a\n2\nz\n'); box.put(d, 'g.txt', 'G\n'); const malo = box.commitAll(d, 'pone un 2'); box.put(d, 'f.txt', 'a\n3\nz\n'); box.commitAll(d, 'pone un 3')
  return { d, malo }
}

describe('revertir un commit', () => {
  it('deja lo mismo que «git revert», con su mensaje, y lo que se enseña antes es lo que resulta', async () => {
    const { d, malo } = repo(); const git = copy(d); box.git(git, 'revert', '--no-edit', malo); const s = await box.open(d); const [head, stored] = [box.head(d), objects(d)]
    const plan = await s.planRevert(ctx(s), malo, null)
    expect(plan).toMatchObject({ branch: 'main', head, commit: { oid: malo, subject: 'cambia la "2" con ñ', author: 'Prueba' }, parents: [], conflicts: [], stops: [], notes: [] })
    expect(plan.files!.files.map((f) => [f.status, f.path, f.additions, f.deletions])).toEqual([['A', 'borrado.txt', 1, 0], ['M', 'f.txt', 1, 1], ['D', 'nuevo.txt', 0, 1]])
    const doc = await s.readRevertDiff(ctx(s), malo, 'f.txt'); expect(doc).toMatchObject({ kind: 'patch', additions: 1, deletions: 1 }); expect(doc.kind === 'patch' && doc.patch).toContain('-LÍNEA 2\n+línea 2\n')
    // Mirar no escribe: ni objetos, ni referencias, ni disco.
    expect(objects(d)).toBe(stored); expect(box.git(d, 'status', '--porcelain')).toBe(''); expect(box.head(d)).toBe(head)
    const out = await s.confirmRevert(plan.planId!, `${plan.message!}\n`)
    expect(out).toMatchObject({ status: 'reverted', branch: 'main', reverted: malo, commit: { contentChanged: false, aside: [] } })
    expect(box.head(d, 'HEAD^{tree}')).toBe(box.head(git, 'HEAD^{tree}')); expect(log(d, '%B')).toBe(log(git, '%B')); expect(log(d, '%P')).toBe(head)
    expect(box.git(d, 'status', '--porcelain')).toBe(''); expect(box.tryGit(d, 'rev-parse', '-q', '--verify', 'REVERT_HEAD').code).toBe(1); expect(s.snapshot).toMatchObject({ operation: null, blocked: null }); box.git(d, 'fsck', '--strict')
  })
  it('vale para lo publicado y en main, y revertir una reversión lo vuelve a aplicar', async () => {
    const { d, malo } = repo(); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-qu', 'origin', 'main')
    const s = await box.open(d); const tree = box.head(d, 'HEAD^{tree}'); const first = await revert(s, malo); expect(first.status).toBe('reverted')
    const one = box.head(d); const git = copy(d); box.git(git, 'revert', '--no-edit', one); await revert(s, one)
    expect(box.head(d, 'HEAD^{tree}')).toBe(tree); expect(log(d, '%B')).toBe(log(git, '%B')); expect(log(d, '%s')).toBe('Reapply "cambia la "2" con ñ"')
    // Una de tercera generación conserva el prefijo, como en Git.
    const plan = await s.planRevert(ctx(s), box.head(d), null); box.git(git, 'revert', '--no-edit', 'HEAD'); expect(plan.message!.split('\n')[0]).toBe(log(git, '%s'))
  })
  it('en un commit de fusión hay que decir qué se conserva, y cada respuesta da lo que daría Git', async () => {
    const d = box.init('fusion'); box.git(d, 'config', 'core.autocrlf', 'false'); box.put(d, 'base', 'b\n'); box.commitAll(d, 'base'); box.git(d, 'switch', '-qc', 'rama'); box.put(d, 'rama.txt', 'r\n'); box.commitAll(d, 'de la rama')
    box.git(d, 'switch', '-q', 'main'); box.put(d, 'main.txt', 'm\n'); box.commitAll(d, 'de main'); box.git(d, 'merge', '-q', '--no-ff', '-m', 'fusión', 'rama'); const merge = box.head(d); const s = await box.open(d)
    const ask = await s.planRevert(ctx(s), merge, null); expect(ask).toMatchObject({ planId: null, mainline: null, files: null, stops: [] }); expect(ask.parents.map((p) => p.subject)).toEqual(['de main', 'de la rama'])
    expect((await s.planRevert(ctx(s), merge, 9)).planId).toBeNull()
    for (const [mainline, gone] of [[2, 'main.txt'], [1, 'rama.txt']] as const) {
      const git = copy(d); box.git(git, 'revert', '--no-edit', '-m', String(mainline), merge); const plan = await s.planRevert(ctx(s), merge, mainline)
      expect(plan.files!.files.map((f) => f.status + f.path)).toEqual([`D${gone}`]); expect(plan.message).toBe(log(git, '%B')); expect(plan.notes[0]).toContain('revertir esta reversión')
      if (mainline === 1) { await s.confirmRevert(plan.planId!, plan.message!); expect(box.head(d, 'HEAD^{tree}')).toBe(box.head(git, 'HEAD^{tree}')) }
    }
  })
  it('con conflictos queda en curso: se resuelve, se termina y el commit revertido no es padre del nuevo', async () => {
    const { d, malo } = clash(); const s = await box.open(d); const head = box.head(d); const plan = await s.planRevert(ctx(s), malo, null); expect(plan).toMatchObject({ conflicts: ['f.txt'], stops: [] }); expect(plan.planId).not.toBeNull()
    expect(await s.confirmRevert(plan.planId!, plan.message!)).toMatchObject({ status: 'conflicts', conflicts: 1 }); expect(s.snapshot).toMatchObject({ operation: 'revert', counts: { conflicts: 1, staged: 1 } }); expect(s.snapshot.blocked).toContain('Hay una reversión en curso con un archivo por resolver')
    expect((await failure(s.commit(ctx(s), 'otra cosa'))).code).toBe('OPERATION_IN_PROGRESS'); expect((await failure(s.finishPending(ctx(s), 'antes de tiempo'))).code).toBe('CONFLICTS')
    const doc = await s.readConflict(ctx(s), row(s, 'f.txt').id); if (doc.kind !== 'text') throw new Error(doc.reason)
    expect(doc).toMatchObject({ reverting: true, ancestor: true, labels: { ours: 'main', theirs: `como antes de ${box.git(d, 'rev-parse', '--short', malo).trim()} (pone un 2)` } }); expect(doc.segments.find((x) => x.kind === 'conflict')).toMatchObject({ ours: ['3'], base: ['2'], theirs: ['1'] })
    await s.saveConflict(ctx(s), row(s, 'f.txt').id, doc.key, [['3 y 1']]); const saved = await s.readConflict(ctx(s), row(s, 'f.txt').id); if (saved.kind !== 'text') throw new Error('texto'); await s.resolveConflict(ctx(s), row(s, 'f.txt').id, saved.key)
    expect(s.snapshot.blocked).toContain('todo está resuelto'); const info = await s.pendingInfo(ctx(s)); expect(info).toEqual({ kind: 'revert', heads: [malo], message: plan.message, remaining: 0 })
    await s.finishPending(ctx(s), info.message); expect(log(d, '%P')).toBe(head); expect(box.read(d, 'f.txt')).toBe('a\n3 y 1\nz\n'); expect(box.read(d, 'g.txt')).toBe('g\n'); expect(s.snapshot).toMatchObject({ operation: null, blocked: null }); expect(box.git(d, 'status', '--porcelain')).toBe('')
  })
  it('abortar devuelve la rama a como estaba y guarda antes lo que se había decidido', async () => {
    const { d, malo } = clash(); const s = await box.open(d); const print = box.fingerprint(d); await revert(s, malo); box.put(d, 'f.txt', 'a\na medias\nz\n'); await s.refresh()
    const plan = await s.planAbort(ctx(s)); expect(plan).toMatchObject({ kind: 'revert', branch: 'main', source: malo.slice(0, 8), edited: ['f.txt'], undone: 2 })
    const { saved } = await s.confirmAbort(plan.planId); expect(saved!.title).toBe(`Reversión abortada: ${malo.slice(0, 8)} en main`); expect(box.git(d, 'show', 'stash@{0}:f.txt')).toBe('a\na medias\nz\n')
    expect(box.fingerprint(d).split('\n--\n').slice(0, 3)).toEqual(print.split('\n--\n').slice(0, 3)); expect(s.snapshot.operation).toBeNull()
    // Resolverlo todo a favor de la rama no deja nada que confirmar: se dice, y se aborta.
    await revert(s, malo); box.git(d, 'checkout', 'HEAD', '--', 'f.txt', 'g.txt'); await s.refresh(); expect(await failure(s.finishPending(ctx(s), 'nada'))).toMatchObject({ code: 'NOTHING_STAGED', message: expect.stringContaining('no queda nada que revertir') as string })
    await s.confirmAbort((await s.planAbort(ctx(s))).planId); expect(s.snapshot.blocked).toBeNull()
  })
  it('no empieza si no hay nada que revertir, si no se puede saber o si se llevaría algo por delante', async () => {
    const { d, malo } = repo(); const s = await box.open(d); const root = box.git(d, 'rev-list', '--max-parents=0', 'HEAD').trim()
    expect(await stopOf(s, root)).toEqual(['first'])
    box.put(d, 'suelto', 's\n'); expect(await stopOf(s, malo)).toEqual(['dirty']); expect((await s.planRevert(ctx(s), malo, null)).files!.files).toHaveLength(3); rmSync(join(d, 'suelto'))
    // Un archivo ignorado justo donde volvería uno que el commit borró. Git lo sobrescribiría sin decir nada.
    box.put(d, '.git/info/exclude', 'borrado.txt\n'); box.put(d, 'borrado.txt', 'mío\n'); expect(await stopOf(s, malo)).toEqual(['ignored']); expect(box.read(d, 'borrado.txt')).toBe('mío\n'); rmSync(join(d, 'borrado.txt'))
    box.git(d, 'switch', '-qc', 'otra', root); expect(await stopOf(s, malo)).toEqual(['outside']); box.git(d, 'switch', '-q', '--detach', 'main'); expect(await stopOf(s, malo)).toEqual(['outside']); box.git(d, 'switch', '-q', 'main')
    await s.refresh(); await revert(s, malo); expect(await stopOf(s, malo)).toEqual(['nothing'])
    const shallow = join(box.base, 'poco'); box.git(box.base, 'clone', '-q', '--depth=1', `file://${d}`, shallow); const t = await box.open(shallow); expect(await stopOf(t, box.head(shallow))).toEqual(['shallow'])
  })
  it('si la rama se mueve o aparece algo entre la revisión y la confirmación, no se hace nada', async () => {
    const { d, malo } = repo(); const s = await box.open(d); let plan = await s.planRevert(ctx(s), malo, null); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'ajeno')
    expect((await failure(s.confirmRevert(plan.planId!, 'x'))).code).toBe('STALE_STATE'); expect(log(d, '%s')).toBe('ajeno'); await s.refresh()
    plan = await s.planRevert(ctx(s), malo, null); box.put(d, 'f.txt', 'editado\n'); expect((await failure(s.confirmRevert(plan.planId!, 'x'))).code).toBe('STALE_STATE'); expect(box.read(d, 'f.txt')).toBe('editado\n'); expect(box.tryGit(d, 'rev-parse', '-q', '--verify', 'REVERT_HEAD').code).toBe(1)
  })
  it('si un hook rechaza el commit, la reversión queda en curso y se puede terminar o abortar', async () => {
    const { d, malo } = repo(); hook(d, 'pre-commit', 'echo "no pasa" >&2; exit 1'); hook(d, 'pre-merge-commit', `touch "${d.replaceAll('\\', '/')}/.git/no-debia"; exit 1`); const s = await box.open(d); const head = box.head(d)
    const error = await failure(revert(s, malo)); expect(error).toMatchObject({ code: 'HOOK_REJECTED', message: expect.stringContaining('termínala o abórtala') as string }); expect(error.detail).toContain('no pasa'); expect(box.head(d)).toBe(head); expect(s.snapshot.operation).toBe('revert')
    hook(d, 'pre-commit', 'exit 0'); await s.finishPending(ctx(s), 'ahora sí'); expect(log(d, '%s %P')).toBe(`ahora sí ${head}`); expect(box.exists(d, '.git/no-debia')).toBe(false)
  })
  it('si Git resuelve el conflicto por su cuenta con rerere, no lo da por hecho: queda en curso y se dice', async () => {
    const { d, malo } = clash(); box.git(d, 'config', 'rerere.enabled', 'true'); box.git(d, 'config', 'rerere.autoupdate', 'true'); const s = await box.open(d); const head = box.head(d)
    box.tryGit(d, 'revert', '--no-edit', malo); box.put(d, 'f.txt', 'a\nresuelto\nz\n'); box.git(d, 'commit', '-qam', 'resuelto a mano'); box.git(d, 'reset', '-q', '--hard', head); await s.refresh()
    expect((await failure(revert(s, malo))).message).toContain('termínala o abórtala'); expect(box.head(d)).toBe(head); expect(s.snapshot).toMatchObject({ operation: 'revert', counts: { conflicts: 0 } })
    await s.finishPending(ctx(s), 'revertido'); expect(box.read(d, 'f.txt')).toBe('a\nresuelto\nz\n'); expect(log(d, '%P')).toBe(head)
  })
  it('una serie de reversiones no es una reversión suelta: terminarla o abortarla afecta a lo que ya hizo', async () => {
    const { d, malo } = clash(); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'x'); box.put(d, 'h.txt', 'h\n'); const extra = box.commitAll(d, 'otro archivo'); expect(box.tryGit(d, 'revert', '--no-edit', extra, malo).code).toBe(1); const head = box.head(d)
    const s = await box.open(d); expect(s.snapshot.operation).toBe('sequencer'); expect(s.snapshot.blocked).toContain('serie de reversiones'); expect((await failure(s.planAbort(ctx(s)))).code).toBe('NOT_FOUND'); expect((await failure(s.finishPending(ctx(s), 'x'))).code).toBe('NOT_FOUND'); expect(box.head(d)).toBe(head)
  })
  it.each([['reftable', ['--ref-format=reftable']], ['sha256', ['--object-format=sha256']]])('también con %s: limpia, con conflictos y abortada', async (_, flags) => {
    const a = repo('limpia', flags); const s = await box.open(a.d); expect((await revert(s, a.malo)).status).toBe('reverted'); expect(box.git(a.d, 'status', '--porcelain')).toBe('')
    const b = clash('choca', flags); const t = await box.open(b.d); const print = box.fingerprint(b.d); expect((await revert(t, b.malo)).status).toBe('conflicts'); expect((await t.pendingInfo(ctx(t))).heads).toEqual([b.malo]); await t.confirmAbort((await t.planAbort(ctx(t))).planId); expect(box.fingerprint(b.d)).toBe(print)
  })
})
