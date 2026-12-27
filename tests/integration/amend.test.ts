import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '../../src/main/git/app-error'
import type { GitRequest, GitRunner } from '../../src/main/git/exec'
import { MemoryJournal, RECOVERY_SPACE } from '../../src/main/git/recovery'
import type { RepoSession } from '../../src/main/git/session'
import { RecoveryLog } from '../../src/main/preferences/recovery-log'
import type { AmendContent, AmendOutcome, AmendPlan } from '../../src/shared/types'
import { createSandbox, ctx, failure, ids, windows, type Sandbox } from '../fixtures/harness'

/** Corregir el último commit y los puntos de recuperación. Todo en repositorios temporales con remotos locales. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

/** Una rama propia con un commit sin publicar, algo preparado y algo sin preparar, también en el mismo archivo. */
function repo(name = 'r', flags: string[] = []): string {
  const d = box.init(name, ...flags); box.git(d, 'config', 'core.autocrlf', 'false')
  box.put(d, 'f.txt', '1\n'); box.put(d, 'g.txt', 'g\n'); box.commitAll(d, 'base'); box.git(d, 'switch', '-qc', 'feat/x')
  box.put(d, 'f.txt', '2\n'); box.put(d, 'nuevo.txt', 'n\n'); box.commitAll(d, 'arregla el prezio\n\nCuerpo con ñ.')
  return d
}
function dirty(d: string): void {
  box.put(d, 'f.txt', '3\n'); box.put(d, 'g.txt', 'preparado\n'); box.git(d, 'add', 'f.txt', 'g.txt'); box.put(d, 'f.txt', '4\n'); box.put(d, 'nuevo.txt', 'sin preparar\n'); box.put(d, 'suelto.txt', 's\n')
}
const index = (d: string): string => box.git(d, 'ls-files', '--stage')
const disk = (d: string): string[] => ['f.txt', 'g.txt', 'nuevo.txt', 'suelto.txt'].map((f) => (box.exists(d, f) ? box.read(d, f) : ''))
const refs = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(refname) %(objectname)', RECOVERY_SPACE).split('\n').filter(Boolean)
const stopOf = async (s: RepoSession): Promise<string[]> => (await s.planAmend(ctx(s))).stops.map((x) => x.code)
const hook = (d: string, name: string, body: string): void => { box.put(d, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`); if (!windows) chmodSync(join(d, '.git/hooks', name), 0o755) }
async function amend(s: RepoSession, content: AmendContent, message: string): Promise<AmendOutcome & { plan: AmendPlan }> {
  const plan = await s.planAmend(ctx(s))
  return { ...(await s.confirmAmend(plan.planId!, content, message)), plan }
}
/** Ejecuta `act` justo antes de la primera orden que cumpla `when`. */
function before(runner: GitRunner, when: (r: GitRequest) => boolean, act: () => void): void {
  const run = runner.run.bind(runner); let fired = false
  runner.run = (r) => { if (!fired && when(r)) { fired = true; act() } return run(r) }
}
function shared(d: string): string { const bare = join(box.base, 'origen.git'); box.git(box.base, 'init', '-q', '--bare', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', 'origin', 'main'); box.git(d, 'fetch', '-q', 'origin'); return bare }

describe('corregir el último commit', () => {
  it('solo el mensaje: lo preparado y lo que no lo está se quedan exactamente igual', async () => {
    const d = repo(); dirty(d); const s = await box.open(d); const [old, tree, parent, stage, files] = [box.head(d), box.head(d, 'HEAD^{tree}'), box.head(d, 'HEAD^'), index(d), disk(d)]
    const who = box.git(d, 'log', '-1', '--format=%an %ae %at')
    const out = await amend(s, 'message', 'arregla el precio\n\nCuerpo con ñ.\n')
    expect(out).toMatchObject({ previous: old, branch: 'feat/x', subject: 'arregla el precio', contentChanged: false, aside: [] }); expect(out.messageChanged).toBeUndefined()
    expect(out.plan).toMatchObject({ branch: 'feat/x', staged: ['f.txt', 'g.txt'], unstaged: 2, untracked: 1, commit: { oid: old, message: 'arregla el prezio\n\nCuerpo con ñ.' } })
    expect(box.head(d)).toBe(out.oid); expect(out.oid).not.toBe(old); expect(box.head(d, 'HEAD^{tree}')).toBe(tree); expect(box.head(d, 'HEAD^')).toBe(parent)
    expect(index(d)).toBe(stage); expect(disk(d)).toEqual(files); expect(box.git(d, 'log', '-1', '--format=%an %ae %at')).toBe(who); expect(box.git(d, 'log', '-1', '--format=%B').trim()).toBe('arregla el precio\n\nCuerpo con ñ.')
    expect(s.snapshot.counts).toMatchObject({ staged: 2, unstaged: 2, untracked: 1 }); box.git(d, 'fsck', '--strict')
  })
  it('con lo preparado: entra solo eso, y la diferencia que se enseña es la que resulta', async () => {
    const d = repo(); dirty(d); const s = await box.open(d); const parent = box.head(d, 'HEAD^'); const files = disk(d)
    const plan = await s.planAmend(ctx(s))
    expect(plan.files!.message.files.map((f) => f.path)).toEqual(['f.txt', 'nuevo.txt']); expect(plan.files!.staged!.files.map((f) => [f.status, f.path])).toEqual([['M', 'f.txt'], ['M', 'g.txt'], ['A', 'nuevo.txt']])
    const doc = await s.readAmendDiff(ctx(s), plan.planId!, 'staged', 'f.txt'); expect(doc).toMatchObject({ kind: 'patch', additions: 1, deletions: 1 }); expect(doc.kind === 'patch' && doc.patch).toContain('-1\n+3\n')
    expect(await s.readAmendDiff(ctx(s), plan.planId!, 'message', 'f.txt')).toMatchObject({ kind: 'patch', patch: expect.stringContaining('-1\n+2\n') as string })
    expect((await failure(s.readAmendDiff(ctx(s), plan.planId!, 'message', 'g.txt'))).code).toBe('NOT_FOUND')
    const out = await s.confirmAmend(plan.planId!, 'staged', plan.commit!.message)
    expect(out.contentChanged).toBe(false); expect(box.git(d, 'show', 'HEAD:f.txt')).toBe('3\n'); expect(box.git(d, 'show', 'HEAD:nuevo.txt')).toBe('n\n'); expect(box.head(d, 'HEAD^')).toBe(parent)
    expect(box.git(d, 'diff', '--name-status', parent, 'HEAD').trim().split('\n')).toEqual(['M\tf.txt', 'M\tg.txt', 'A\tnuevo.txt'])
    expect(disk(d)).toEqual(files); expect(s.snapshot.counts).toMatchObject({ staged: 0, unstaged: 2, untracked: 1 })
  })
  it('hace lo mismo que git commit --amend', async () => {
    for (const content of ['message', 'staged'] as const) {
      const [a, b] = [repo(`a-${content}`), repo(`b-${content}`)]; dirty(a); dirty(b)
      const s = await box.open(a); await amend(s, content, 'otro texto\n\ncon cuerpo'); box.git(b, 'commit', '-q', '--amend', ...(content === 'message' ? ['--only'] : []), '-m', 'otro texto\n\ncon cuerpo')
      const facts = (d: string) => [box.head(d, 'HEAD^{tree}'), box.git(d, 'log', '-1', '--format=%B%an%ae'), index(d), box.git(d, 'status', '--porcelain=v2').replace(/^#.*\n/gm, ''), disk(d)]
      expect(facts(a)).toEqual(facts(b))
    }
  })
  it('el primer commit del repositorio, también con SHA-256', async () => {
    for (const flags of [[], ['--object-format=sha256']]) {
      const d = box.init(`raiz${flags.length}`, ...flags); box.git(d, 'switch', '-qc', 'feat/x'); box.put(d, 'a.txt', 'a\n'); box.commitAll(d, 'inizio'); box.put(d, 'b.txt', 'b\n'); box.git(d, 'add', 'b.txt')
      const s = await box.open(d); const plan = await s.planAmend(ctx(s)); expect(plan.files!.staged!.files.map((f) => f.path)).toEqual(['a.txt', 'b.txt'])
      expect(await s.readAmendDiff(ctx(s), plan.planId!, 'staged', 'b.txt')).toMatchObject({ kind: 'patch', from: 'nada' })
      await s.confirmAmend(plan.planId!, 'message', 'inicio'); expect(box.git(d, 'ls-tree', '--name-only', 'HEAD').trim()).toBe('a.txt'); expect(box.git(d, 'diff', '--cached', '--name-only').trim()).toBe('b.txt')
      await amend(s, 'staged', 'inicio completo'); expect(box.git(d, 'log', '--format=%s').trim()).toBe('inicio completo'); expect(refs(d)).toHaveLength(2)
    }
  })
  it('un commit vacío admite otro mensaje; lo preparado que lo dejaría sin nada no se ofrece', async () => {
    const d = repo(); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'marca'); const s = await box.open(d); await amend(s, 'message', 'marca corregida'); expect(box.git(d, 'log', '-1', '--format=%s').trim()).toBe('marca corregida')
    const e = repo('e'); box.git(e, 'restore', '--source=HEAD^', '--staged', '--worktree', 'f.txt', 'nuevo.txt'); const t = await box.open(e); const plan = await t.planAmend(ctx(t))
    expect(plan.stagedStop?.code).toBe('empty'); expect((await failure(t.confirmAmend(plan.planId!, 'staged', 'x'))).code).toBe('NOTHING_STAGED'); expect(refs(e)).toEqual([])
  })
  it('con altas pendientes, un checkout parcial y un renombrado preparado, el índice tampoco cambia', async () => {
    const d = box.init('s'); box.git(d, 'config', 'core.autocrlf', 'false'); box.git(d, 'switch', '-qc', 'x'); for (const f of ['a/1.txt', 'b/2.txt', 'c.txt']) box.put(d, f, `${f}\n`.repeat(20)); box.commitAll(d, 'uno'); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'dos'); box.git(d, 'sparse-checkout', 'set', 'a')
    box.put(d, 'nuevo.txt', 'n\n'); box.git(d, 'add', '-N', 'nuevo.txt'); box.git(d, 'mv', 'c.txt', 'k.txt'); const stage = box.git(d, 'ls-files', '-t', '--stage'); const names = (): string[] => box.git(d, 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n')
    const s = await box.open(d); const plan = await s.planAmend(ctx(s)); expect(plan.files!.staged!.files).toMatchObject([{ status: 'R', path: 'k.txt', origPath: 'c.txt' }]); expect(await s.readAmendDiff(ctx(s), plan.planId!, 'staged', 'k.txt')).toMatchObject({ kind: 'rename-only' })
    await s.confirmAmend(plan.planId!, 'message', 'tres'); expect(box.git(d, 'ls-files', '-t', '--stage')).toBe(stage); expect(names()).toEqual(['a/1.txt', 'b/2.txt', 'c.txt'])
    await amend(s, 'staged', 'cuatro'); expect(names()).toEqual(['a/1.txt', 'b/2.txt', 'k.txt']); expect(box.git(d, 'status', '--porcelain').trim()).toBe('A nuevo.txt')
  })
  it('sin nada que cambiar, o sin mensaje, no se crea otro commit', async () => {
    const d = repo(); const s = await box.open(d); const head = box.head(d); const plan = await s.planAmend(ctx(s))
    expect((await failure(s.confirmAmend(plan.planId!, 'message', ' \n'))).code).toBe('EMPTY_MESSAGE'); expect((await failure(s.confirmAmend(plan.planId!, 'message', 'arregla el prezio\n\nCuerpo con ñ.\n'))).message).toMatch(/es el mismo/)
    expect(box.head(d)).toBe(head); expect(refs(d)).toEqual([]); expect((await failure(s.confirmAmend(plan.planId!, 'message', 'x'))).code).toBe('STALE_STATE')
  })
})

describe('lo que no se puede corregir se dice y no se toca', () => {
  it('main, master y la predeterminada del remoto, aunque el commit sea privado', async () => {
    const d = repo(); const s = await box.open(d)
    for (const name of ['main', 'master', 'Trunk']) { box.git(d, 'checkout', '-qB', name); await s.refresh(); const plan = await s.planAmend(ctx(s)); expect(plan.stops.map((x) => x.code)).toEqual(['protected']); expect(plan.planId).toBeNull() }
    box.git(d, 'switch', '-qC', 'develop', 'main'); shared(d); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'x'); await s.refresh(); expect(await stopOf(s)).toEqual([])
    box.git(d, 'update-ref', 'refs/remotes/origin/develop', 'HEAD~1'); box.git(d, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop'); await s.refresh(); expect(await stopOf(s)).toEqual(['protected'])
  })
  it('publicado, siga o no a la remota; con tag; de fusión; sin rama; sin commits; a media fusión', async () => {
    const d = repo(); shared(d); const s = await box.open(d); expect(await stopOf(s)).toEqual([])
    box.git(d, 'push', '-q', 'origin', 'feat/x:otra'); await s.refresh(); expect((await s.planAmend(ctx(s))).stops).toMatchObject([{ code: 'published', text: expect.stringContaining('origin/otra') as string }])
    box.git(d, 'commit', '-q', '--allow-empty', '-m', 'encima'); await s.refresh(); expect(await stopOf(s)).toEqual([])
    box.git(d, 'tag', 'v1'); await s.refresh(); expect(await stopOf(s)).toEqual(['tagged'])
    box.git(d, 'switch', '-qc', 'lado', 'main'); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'l'); box.git(d, 'merge', '-q', '--no-edit', 'feat/x'); await s.refresh(); expect(await stopOf(s)).toEqual(['merge'])
    box.git(d, 'switch', '-q', '--detach'); await s.refresh(); expect(await stopOf(s)).toEqual(['nothing'])
    box.git(d, 'switch', '-qc', 'choca', 'main'); box.put(d, 'f.txt', '9\n'); box.commitAll(d, 'c'); box.tryGit(d, 'merge', 'feat/x'); await s.refresh(); expect(await stopOf(s)).toEqual(['operation'])
    const e = box.init('vacio'); const t = await box.open(e); expect(await stopOf(t)).toEqual(['nothing'])
  })
  it('ante la duda, tampoco: borrada en el remoto, reescrita allí, llegada de fuera o clon de una sola rama', async () => {
    const d = repo(); const bare = shared(d); const s = await box.open(d); const why = async (): Promise<string> => { await s.refresh(); const [x] = (await s.planAmend(ctx(s))).stops; return x ? `${x.code}: ${x.text}` : 'nada' }
    // Publicada, fusionada con squash y borrada: ninguna rama remota contiene ya el commit.
    box.git(d, 'push', '-qu', 'origin', 'feat/x'); box.git(bare, 'update-ref', '-d', 'refs/heads/feat/x'); box.git(d, 'fetch', '-qp', 'origin'); expect(await why()).toMatch(/^unsure: feat\/x seguía a origin\/feat\/x, que ya no existe/)
    // Otra rama en el mismo commit no borra la duda.
    box.git(d, 'switch', '-qc', 'copia', '--no-track'); expect(await why()).toMatch(/^unsure: feat\/x seguía/); box.git(d, 'switch', '-q', 'feat/x'); box.git(d, 'branch', '-qD', 'copia')
    // Alguien reescribió la rama remota: aquí queda constancia de que lo tuvo.
    box.git(d, 'push', '-qu', 'origin', 'feat/x'); box.git(bare, 'update-ref', 'refs/heads/feat/x', 'refs/heads/main'); box.git(d, 'fetch', '-q', 'origin'); expect(await why()).toMatch(/origin\/feat\/x lo tuvo en algún momento/)
    // Un commit que no se hizo aquí.
    const other = join(box.base, 'otro'); box.git(box.base, 'clone', '-q', bare, other); box.git(other, 'switch', '-qc', 'de-otro'); box.put(other, 'z.txt', 'z\n'); box.commitAll(other, 'ajeno')
    box.git(d, 'switch', '-qc', 'de-otro', 'main'); box.git(d, 'pull', '-q', other, 'de-otro'); expect(await why()).toMatch(/No consta que se hiciera en este clon/)
    const single = join(box.base, 'unica'); box.git(box.base, 'clone', '-q', '--single-branch', bare, single); box.git(single, 'switch', '-qc', 'nueva'); box.git(single, 'commit', '-q', '--allow-empty', '-m', 'x'); const t = await box.open(single); expect((await t.planAmend(ctx(t))).stops[0]!.text).toMatch(/no guarda copia de todas las ramas de origin/)
  })
  it.skipIf(windows)('en el borde de un clon poco profundo no se corta la historia', async () => {
    const d = repo(); const shallow = join(box.base, 'corto'); box.git(box.base, 'clone', '-q', '--depth=1', '--no-single-branch', '-b', 'feat/x', `file://${d}`, shallow); box.git(shallow, 'switch', '-qc', 'y'); const s = await box.open(shallow); expect(await stopOf(s)).toContain('shallow')
  })
  it('un envío que quizá llegó cuenta como publicado hasta saberlo, también desde otro worktree', async () => {
    const d = repo(); const bare = shared(d); const runner = box.runner(); const s = await box.open(d, runner); const run = runner.run.bind(runner)
    // El remoto lo recibe y la respuesta se pierde: aquí no queda constancia.
    runner.run = async (r) => { if (r.args[0] !== 'push') return run(r); box.git(bare, 'fetch', '-q', d, 'feat/x:refs/heads/feat/x'); throw new AppError('TIMEOUT', 'sin respuesta') }
    const push = await s.planPush(ctx(s), 'origin'); expect((await failure(s.confirmPush(push.planId, {}))).code).toBe('RESULT_UNKNOWN'); expect(box.tryGit(d, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/feat/x').code).not.toBe(0)
    expect((await s.planAmend(ctx(s))).stops[0]!.text).toMatch(/no sabe si llegó/)
    const linked = join(box.base, 'enlazado'); box.git(d, 'worktree', 'add', '-q', '-b', 'gemela', linked, 'feat/x'); const t = await box.open(linked); expect((await t.planAmend(ctx(t))).stops[0]!.text).toMatch(/no sabe si llegó/)
    // Si no está allí, deja de haber duda.
    box.git(bare, 'update-ref', '-d', 'refs/heads/feat/x'); expect((await s.verifyPush(push.planId)).status).toBe('absent'); expect(await stopOf(s)).toEqual([])
  })
  it('dice cuándo se consultó un remoto por última vez, y qué otra rama se queda con la versión anterior', async () => {
    const d = repo(); const s = await box.open(d); expect((await s.planAmend(ctx(s))).lastFetch).toBeNull(); shared(d); box.git(d, 'branch', 'gemela'); await s.refresh()
    const plan = await s.planAmend(ctx(s)); expect(plan.stops).toEqual([]); expect(Math.abs(plan.lastFetch! - Date.now())).toBeLessThan(60_000); expect(plan.notes).toEqual([expect.stringContaining('gemela') as string]); const old = box.head(d)
    await s.confirmAmend(plan.planId!, 'message', 'x'); expect(box.head(d, 'gemela')).toBe(old)
  })
})

describe('si algo cambia mientras se confirma', () => {
  it('otro commit, otra rama o el propio commit ya publicado: no se hace nada', async () => {
    const acts: [string, (d: string) => void][] = [
      ['otro commit', (d) => box.git(d, 'commit', '-q', '--allow-empty', '-m', 'ajeno')], ['otra rama', (d) => box.git(d, 'switch', '-qc', 'ajena')], ['un reset', (d) => box.git(d, 'reset', '-q', '--soft', 'HEAD^')], ['publicado', (d) => box.git(d, 'push', '-q', 'origin', 'feat/x')]
    ]
    for (const [name, act] of acts) {
      const d = repo(name.replace(/ /g, '-')); box.git(d, 'remote', 'add', 'origin', join(box.base, 'comun.git')); box.git(box.base, 'init', '-q', '--bare', 'comun.git'); const s = await box.open(d); const plan = await s.planAmend(ctx(s)); act(d); const now = box.fingerprint(d)
      expect((await failure(s.confirmAmend(plan.planId!, 'message', 'x'))).code, name).toBe('STALE_STATE'); expect(box.fingerprint(d), name).toBe(now); expect(refs(d), name).toEqual([])
    }
  })
  it('HEAD se mueve con el punto ya guardado: se cancela, no queda punto y lo ajeno se conserva', async () => {
    const d = repo(); dirty(d); const runner = box.runner(); const s = await box.open(d, runner); const plan = await s.planAmend(ctx(s)); let moved = ''
    before(runner, (r) => r.args[0] === 'diff' && r.args.includes('--raw'), () => { box.git(d, 'commit', '-q', '--only', '--allow-empty', '-m', 'ajeno'); moved = box.head(d) })
    expect((await failure(s.confirmAmend(plan.planId!, 'message', 'x'))).code).toBe('STALE_STATE'); expect(box.head(d)).toBe(moved); expect(refs(d)).toEqual([]); expect(s.snapshot.counts.staged).toBe(2)
  })
  it('lo preparado cambia: con lo preparado se cancela; con solo el mensaje no estorba', async () => {
    const d = repo(); dirty(d); const s = await box.open(d); const head = box.head(d)
    const one = await s.planAmend(ctx(s)); box.put(d, 'g.txt', 'otro\n'); box.git(d, 'add', 'g.txt'); expect((await failure(s.confirmAmend(one.planId!, 'staged', 'x'))).code).toBe('STALE_STATE'); expect(box.head(d)).toBe(head); expect(refs(d)).toEqual([])
    const two = await s.planAmend(ctx(s)); box.put(d, 'g.txt', 'y otro\n'); box.git(d, 'add', 'g.txt'); const stage = index(d); await s.confirmAmend(two.planId!, 'message', 'x'); expect(index(d)).toBe(stage); expect(box.git(d, 'show', 'HEAD:g.txt')).toBe('g\n')
  })
})

describe('hooks', () => {
  it('uno que se niega deja todo como estaba y sin punto de recuperación', async () => {
    const d = repo(); dirty(d); hook(d, 'pre-commit', 'echo "ni hablar" >&2; exit 1'); const s = await box.open(d); const now = box.fingerprint(d)
    for (const content of ['message', 'staged'] as const) { const plan = await s.planAmend(ctx(s)); expect(plan.hooks).toContain('pre-commit'); const e = await failure(s.confirmAmend(plan.planId!, content, 'x')); expect(e.code).toBe('HOOK_REJECTED'); expect(e.detail).toContain('ni hablar'); expect(box.fingerprint(d)).toBe(now); expect(refs(d)).toEqual([]) }
  })
  it('corrigiendo el mensaje, uno que prepara algo entra en el commit, se dice, y lo preparado sigue', async () => {
    const d = repo(); dirty(d); hook(d, 'pre-commit', 'echo generado > gen.txt; git add gen.txt'); const s = await box.open(d); const out = await amend(s, 'message', 'x')
    expect(out).toMatchObject({ contentChanged: true, aside: [] }); expect(box.git(d, 'show', 'HEAD:gen.txt')).toBe('generado\n'); expect(box.git(d, 'diff', '--cached', '--name-only').trim().split('\n')).toEqual(['f.txt', 'g.txt']); expect(box.git(d, 'show', ':f.txt')).toBe('3\n')
  })
  it('uno que rehace el commit al acabar no se confunde con la corrección: se da el último', async () => {
    const d = repo(); hook(d, 'post-commit', '[ -n "$DENTRO" ] || DENTRO=1 git commit -q --amend --no-edit --allow-empty --trailer "Hecho-por: hook"'); const s = await box.open(d); const old = box.head(d); const out = await amend(s, 'message', 'texto nuevo')
    expect(out.oid).toBe(box.head(d)); expect(out.previous).toBe(old); expect(box.git(d, 'log', '-1', '--format=%B')).toContain('Hecho-por: hook'); expect((await s.recoveryPoints(ctx(s)))[0]).toMatchObject({ oid: old, after: out.oid })
  })
})

describe('firma', () => {
  it.skipIf(windows)('se firma si tu Git firma; si no, se avisa de que el original sí lo estaba; y si falla, no cambia nada', async () => {
    const d = repo(); const gpg = join(box.base, 'firma'); writeFileSync(gpg, '#!/bin/sh\ncat > /dev/null\necho "[GNUPG:] SIG_CREATED D 1 8 00 0 X" >&2\necho "-----BEGIN PGP SIGNATURE-----"; echo; echo "ficticia"; echo "-----END PGP SIGNATURE-----"\n'); chmodSync(gpg, 0o755)
    box.git(d, 'config', 'gpg.program', gpg); box.git(d, 'config', 'commit.gpgSign', 'true'); const s = await box.open(d); const signed = (): boolean => /^gpgsig/m.test(box.git(d, 'cat-file', 'commit', 'HEAD'))
    const one = await amend(s, 'message', 'firmado'); expect(signed()).toBe(true); expect(one.plan.notes).toEqual([])
    box.git(d, 'config', 'gpg.program', 'false'); const now = box.fingerprint(d); const plan = await s.planAmend(ctx(s)); expect((await failure(s.confirmAmend(plan.planId!, 'message', 'x'))).code).toBe('SIGNING_FAILED'); expect(box.fingerprint(d)).toBe(now); expect(refs(d)).toHaveLength(1)
    box.git(d, 'config', 'commit.gpgSign', 'false'); const two = await amend(s, 'message', 'sin firma'); expect(two.plan.notes).toEqual([expect.stringContaining('no llevará firma') as string]); expect(signed()).toBe(false)
  })
})

describe('puntos de recuperación', () => {
  it('tras reiniciar y limpiar con Git, el original se abre en otra rama', async () => {
    const d = repo(); dirty(d); const data = join(box.base, 'datos'); const s = await box.open(d, box.runner(), new RecoveryLog(data)); const old = box.head(d); const out = await amend(s, 'staged', 'corregido'); s.close()
    box.git(d, 'reflog', 'expire', '--expire=now', '--all'); box.git(d, 'gc', '-q', '--prune=now')
    const t = await box.open(d, box.runner(), new RecoveryLog(data)); const [point, ...rest] = await t.recoveryPoints(ctx(t)); expect(rest).toEqual([])
    expect(point).toMatchObject({ operation: 'amend', oid: old, subject: 'arregla el prezio', branch: 'feat/x', after: out.oid, worktree: null, only: true }); expect(Math.abs(point!.at - Date.now())).toBeLessThan(60_000)
    const files = disk(d); await t.createBranch(ctx(t), 'rescate/x', point!.oid, false); expect(box.head(d, 'rescate/x')).toBe(old); expect(box.git(d, 'show', 'rescate/x:f.txt')).toBe('2\n'); expect(box.head(d)).toBe(out.oid); expect(disk(d)).toEqual(files)
    expect((await t.recoveryPoints(ctx(t)))[0]!.only).toBe(false)
  })
  it('sin registro, o con uno dañado, se recupera igual y se dice lo que consta', async () => {
    const d = repo(); const data = join(box.base, 'datos'); const s = await box.open(d, box.runner(), new RecoveryLog(data)); const old = box.head(d); await amend(s, 'message', 'x')
    writeFileSync(join(data, 'recuperacion.json'), '{"version":1,"points":[{'); const t = await box.open(d, box.runner(), new RecoveryLog(data))
    expect(await t.recoveryPoints(ctx(t))).toMatchObject([{ operation: 'amend', oid: old, branch: null, after: null }]); expect(Math.abs((await t.recoveryPoints(ctx(t)))[0]!.at - Date.now())).toBeLessThan(60_000)
  })
  it('ni salen entre las ramas ni se envían, y cada worktree ve los de todos', async () => {
    const d = repo(); const bare = shared(d); const journal = new MemoryJournal(); const s = await box.open(d, box.runner(), journal); await amend(s, 'message', 'x')
    expect(JSON.stringify([s.snapshot.branches, s.snapshot.tags, s.snapshot.remoteBranches])).not.toContain('recuperacion'); expect((await s.historyStart(ctx(s))).rows.map((r) => r.subject)).toEqual(['x', 'base'])
    const push = await s.planPush(ctx(s), 'origin'); await s.confirmPush(push.planId, {}); expect(box.git(bare, 'for-each-ref', '--format=%(refname)').trim().split('\n')).toEqual(['refs/heads/feat/x', 'refs/heads/main'])
    const linked = join(box.base, 'enlazado'); box.git(d, 'worktree', 'add', '-q', '-b', 'otra', linked, 'main'); const t = await box.open(linked, box.runner(), journal); expect(await t.recoveryPoints(ctx(t))).toMatchObject([{ branch: 'feat/x', worktree: s.repo.root }])
  })
  it('si no se puede guardar el punto o su registro, no se corrige nada', async () => {
    const d = repo(); dirty(d); const now = box.fingerprint(d); const broken = new MemoryJournal(); broken.put = () => Promise.reject(new Error('disco lleno')); const s = await box.open(d, box.runner(), broken)
    const plan = await s.planAmend(ctx(s)); const e = await failure(s.confirmAmend(plan.planId!, 'staged', 'x')); expect(e.message).toMatch(/no se ha cambiado nada/); expect(e.detail).toBe('disco lleno'); expect(box.fingerprint(d)).toBe(now); expect(refs(d)).toEqual([])
    hook(d, 'reference-transaction', 'if [ "$1" = prepared ] && grep -q refs/trama/; then exit 1; fi; exit 0'); const t = await box.open(d); const next = await t.planAmend(ctx(t)); expect((await failure(t.confirmAmend(next.planId!, 'message', 'x'))).message).toMatch(/no se ha cambiado nada/); expect(box.fingerprint(d)).toBe(now)
  })
  it('se quitan los elegidos, todos o ninguno, y nada que no sea un punto', async () => {
    const d = repo(); const s = await box.open(d); for (const m of ['a', 'b', 'c']) await amend(s, 'message', m)
    box.git(d, 'update-ref', `${RECOVERY_SPACE}otra-cosa`, 'HEAD'); const points = await s.recoveryPoints(ctx(s)); expect(points.map((p) => p.subject)).toEqual(['b', 'a', 'arregla el prezio'])
    const [c, b, a] = points.map(({ id, oid }) => ({ id, oid })); expect((await failure(s.forgetRecovery(ctx(s), [c!, { ...b!, oid: a!.oid }]))).message).toMatch(/No se ha quitado ningún/); expect(refs(d)).toHaveLength(4)
    expect((await failure(s.forgetRecovery(ctx(s), [{ id: '../../heads/feat/x', oid: box.head(d) }]))).code).toBe('BAD_REQUEST'); expect(box.head(d, 'feat/x')).toBe(box.head(d))
    expect(await s.forgetRecovery(ctx(s), [c!, a!])).toEqual({ count: 2 }); expect((await s.recoveryPoints(ctx(s))).map((p) => p.id)).toEqual([b!.id])
  })
  it('después de corregir, deshacer la última preparación ya no vale', async () => {
    const d = repo(); box.put(d, 'g.txt', 'x\n'); const s = await box.open(d); const { undo } = await s.stage(ctx(s), ids(s, 'g.txt'), false); await amend(s, 'staged', 'x'); expect((await failure(s.undoIndex(ctx(s), undo!.id))).code).toBe('UNDO_EXPIRED')
  })
})
