import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { matches } from '../../src/main/git/guards'
import { MemoryJournal } from '../../src/main/git/recovery'
import { realPath } from '../../src/main/git/repo'
import type { RepoSession } from '../../src/main/git/session'
import { createHandlers, type Handlers } from '../../src/main/ipc/handlers'
import { PreferenceStore } from '../../src/main/preferences/store'
import { Workspace } from '../../src/main/workspace'
import type { OpenOutcome, RemoteAction, RepoSnapshot } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** Varias carpetas del mismo repositorio, remotos, ramas protegidas e identidad. Lo que se retira deja rastro o no se retira. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())
const put = (d: string, path: string, text: string): void => { mkdirSync(join(d, path, '..'), { recursive: true }); writeFileSync(join(d, path), text) }
const save = (d: string, message: string): string => { box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', message); return box.git(d, 'rev-parse', 'HEAD').trim() }
function repo(name = 'r', ...flags: string[]): string { const d = box.init(name, ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); put(d, 'a', '1\n'); save(d, 'base'); return d }
function share(d: string, name = 'o'): string { const bare = join(box.base, `${name}.git`); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-qu', 'origin', 'main'); box.git(d, 'remote', 'set-head', 'origin', 'main'); return bare }

describe('worktrees', () => {
  let ws: Workspace; let api: Handlers; let chosen: string | null
  beforeEach(async () => {
    const store = new PreferenceStore(join(box.base, 'datos')); chosen = null
    ws = new Workspace({ store, env: { ...box.env, PATH: process.env['PATH'] }, neutralDir: box.home, policy: { allowLocal: true }, allowProtocol: 'file', aiTransport: () => Promise.reject(new Error('sin red')), openExternal: () => undefined, taskCacheDir: box.home, recovery: new MemoryJournal(), emit: () => undefined })
    await ws.locate(box.executable); api = createHandlers(ws, store, { chooseFolder: () => Promise.resolve(chosen), chooseExecutable: () => Promise.resolve(null), savePatch: () => Promise.resolve(null), openPatch: () => Promise.resolve(null), copy: () => undefined, applyTheme: () => undefined, allowClose: () => undefined, trash: () => Promise.resolve(), reveal: () => undefined, version: '0', platform: 'linux' })
  })
  afterEach(() => ws.dispose())
  const open = async (folder: string): Promise<RepoSnapshot> => { let r: OpenOutcome = await ws.request(folder); if (r.status === 'trust') r = await ws.confirmTrust(r.requestId); if (r.status !== 'open') throw new Error(r.status); return r.snapshot }
  const at = (s: RepoSnapshot): { repoId: string; generation: number } => ({ repoId: s.repoId, generation: ws.session(s.repoId).snapshot.generation })

  it('dos a la vez con cambios distintos: índice, operación y HEAD de cada uno; ramas, de los dos', async () => {
    const d = repo(); box.git(d, 'branch', 'feat/b'); const one = await open(d); const home = await api.worktreeHome(at(one)); expect(home.path).toBe(realPath(dirname(d)))
    const made = await api.createWorktree(at(one), home.token, 'r-b', { kind: 'branch', ref: 'refs/heads/feat/b' }); const r = await api.openWorktree(at(one), made.path); if (r.status !== 'open') throw new Error(r.status); const two = r.snapshot; expect(two.linkedWorktree).toBe(true); expect(two.repoId).not.toBe(one.repoId); expect(ws.openCount).toBe(2)
    put(d, 'uno.txt', '1\n'); put(made.path, 'dos.txt', '2\n'); const [a, b] = [ws.session(one.repoId), ws.session(two.repoId)]; await a.refresh(); await b.refresh(); await a.stage(ctx(a), [a.snapshot.files[0]!.id], true); await b.refresh()
    expect(a.snapshot.files.map((f) => [f.path, f.index])).toEqual([['uno.txt', 'A']]); expect(b.snapshot.files.map((f) => [f.path, f.index])).toEqual([['dos.txt', '.']]); expect([a.snapshot.head, b.snapshot.head]).toMatchObject([{ branch: 'main' }, { branch: 'feat/b' }])
    const list = await api.worktrees(at(one)); expect(list.map((w) => [w.name, w.current, w.main, w.changes])).toEqual([['r', true, true, 1], ['r-b', false, false, 1]])
    // La rama de la otra carpeta no se puede borrar ni volver a abrir.
    expect((await a.planClean(ctx(a), null)).branches.find((x) => x.name === 'feat/b')!.keep!.code).toBe('worktree'); expect((await failure(Promise.resolve(api.createWorktree(at(one), home.token, 'otra', { kind: 'branch', ref: 'refs/heads/feat/b' })))).code).toBe('BRANCH_IN_USE')
  })
  it('retirar solo cuando no se pierde nada: abierta, con cambios, bloqueada, con ignorados y con commits sueltos', async () => {
    const d = repo(); put(d, '.gitignore', 'node_modules\n.env\n'); save(d, 'ignora'); const one = await open(d); const home = await api.worktreeHome(at(one)); const { path } = await api.createWorktree(at(one), home.token, 'otro', { kind: 'new', name: 'feat/x', start: 'refs/heads/main' }); const why = async (): Promise<string | null> => (await api.planWorktreeRemoval(at(one), path)).stop
    const r = await api.openWorktree(at(one), path); expect(await why()).toContain('otra pestaña'); ws.closeSession(r.status === 'open' ? r.snapshot.repoId : ''); put(path, 'nuevo.txt', 'x\n'); expect(await why()).toContain('un archivo sin confirmar'); save(path, 'nuevo'); box.git(d, 'worktree', 'lock', '--reason', 'en el USB', path); expect(await why()).toContain('«en el USB»'); box.git(d, 'worktree', 'unlock', path)
    put(path, '.env', 'CLAVE=1\n'); put(path, 'node_modules/x/y.js', '1\n'); const plan = await api.planWorktreeRemoval(at(one), path); expect(plan).toMatchObject({ stop: null, branch: 'refs/heads/feat/x', alone: null }); expect(plan.ignored.sort()).toEqual(['.env', 'node_modules/'])
    // Lo que aparece después de revisarlo detiene la retirada.
    put(path, 'tarde.txt', 'x\n'); expect((await failure(Promise.resolve(api.confirmWorktreeRemoval(one.repoId, plan.planId!)))).code).toBe('STALE_STATE'); expect(existsSync(join(path, 'tarde.txt'))).toBe(true); box.git(path, 'add', '.'); box.git(path, 'commit', '-qm', 'tarde'); box.git(path, 'switch', '-q', '--detach'); put(path, 'suelto', '1\n'); const alone = save(path, 'sin rama')
    const last = await api.planWorktreeRemoval(at(one), path); expect(last.alone).toBe(alone); await api.confirmWorktreeRemoval(one.repoId, last.planId!); expect(existsSync(path)).toBe(false); expect(box.git(d, 'worktree', 'list').trim().split('\n')).toHaveLength(1); expect(box.git(d, 'for-each-ref', 'refs/trama')).toContain(alone); expect(box.git(d, 'rev-parse', 'feat/x')).toBeTruthy()
  })
  it('una carpeta que se borró a mano se olvida, y ni la original ni una ajena se retiran o se abren', async () => {
    const d = repo(); const one = await open(d); chosen = box.base; const home = (await api.chooseWorktreeParent())!; const { path } = await api.createWorktree(at(one), home.token, 'suelta', { kind: 'detached', start: box.git(d, 'rev-parse', 'HEAD').trim() }); const { rmSync } = await import('node:fs'); rmSync(path, { recursive: true }); expect((await api.worktrees(at(one)))[1]).toMatchObject({ missing: true }); const plan = await api.planWorktreeRemoval(at(one), path); expect(plan.missing).toBe(true); await api.confirmWorktreeRemoval(one.repoId, plan.planId!); expect(await api.worktrees(at(one))).toHaveLength(1)
    expect((await api.planWorktreeRemoval(at(one), realPath(d))).stop).toContain('original'); const other = repo('ajeno'); expect((await failure(Promise.resolve(api.openWorktree(at(one), realPath(other))))).code).toBe('NOT_FOUND'); expect((await failure(Promise.resolve(api.createWorktree(at(one), home.token, '../fuera', { kind: 'new', name: 'z', start: 'refs/heads/main' })))).code).toBe('INVALID_FOLDER'); expect((await failure(Promise.resolve().then(() => api.createWorktree(at(one), 'inventado', 'w', { kind: 'new', name: 'z', start: 'refs/heads/main' })))).code).toBe('INVALID_FOLDER')
  })
  it('una carpeta borrada se reconoce aunque Git escriba su ruta de otra manera', async () => {
    // Git guarda la ruta que se le dio. Si por el camino hay un enlace, o las barras son otras como en Windows, no es la de Trama.
    const d = repo(); const one = await open(d); const site = join(box.base, 'sitio'); mkdirSync(site); chosen = site; const home = (await api.chooseWorktreeParent())!; await api.createWorktree(at(one), home.token, 'suelta', { kind: 'new', name: 'feat/suelta', start: 'refs/heads/main' })
    const moved = join(box.base, 'otro-sitio'); renameSync(site, moved); symlinkSync(moved, site, 'junction'); await ws.session(one.repoId).refresh()
    const seen = (await api.worktrees(at(one))).find((w) => w.name === 'suelta')!; expect(seen).toMatchObject({ path: realPath(join(moved, 'suelta')), missing: false })
    rmSync(seen.path, { recursive: true }); const plan = await api.planWorktreeRemoval(at(one), seen.path); expect(plan).toMatchObject({ missing: true, stop: null }); await api.confirmWorktreeRemoval(one.repoId, plan.planId!); expect(box.git(d, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
  })
})

describe('remotos', () => {
  const confirm = async (s: RepoSession, action: RemoteAction) => { const plan = await s.planRemote(ctx(s), action); expect(plan.stop).toBeNull(); return { plan, out: await s.confirmRemote(plan.planId!) } }
  for (const flags of [[], ['--ref-format=reftable', '--object-format=sha256']]) it(`añadir, cambiar direcciones, renombrar y retirar, con lo que arrastra cada cosa (${flags.length ? 'reftable y SHA-256' : 'normal'})`, async () => {
    const d = repo('r', ...flags); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', ...flags, bare); const s = await box.open(d); await confirm(s, { do: 'add', name: 'origin', url: bare }); expect(box.git(d, 'remote', 'get-url', 'origin').trim()).toBe(bare); box.git(d, 'push', '-qu', 'origin', 'main'); await s.refresh()
    await confirm(s, { do: 'edit', name: 'origin', url: bare, pushUrl: 'git@example.invalid:yo/r.git' }); expect(await s.remotes(ctx(s))).toMatchObject([{ name: 'origin', fetchUrl: bare, pushUrls: ['git@example.invalid:yo/r.git'], branches: 1, followers: ['main'], secret: false }]); await confirm(s, { do: 'edit', name: 'origin', url: bare, pushUrl: null }); expect((await s.remotes(ctx(s)))[0]!.pushUrls).toEqual([])
    const named = await confirm(s, { do: 'rename', name: 'origin', to: 'empresa' }); expect(named.plan).toMatchObject({ followers: ['main'], branches: [{ name: 'origin/main' }] }); expect(box.git(d, 'for-each-ref', '--format=%(upstream)', 'refs/heads/main').trim()).toBe('refs/remotes/empresa/main')
    // Un commit que solo conoce la copia de la rama remota: antes de quitarla se apunta.
    const other = join(box.base, 'otro'); box.git(box.base, 'clone', '-q', bare, other); put(other, 'z', '1\n'); box.git(other, 'switch', '-qc', 'feat/ajena'); const alone = save(other, 'de otra persona'); box.git(other, 'push', '-q', 'origin', 'feat/ajena'); box.git(d, 'fetch', '-q', 'empresa'); await s.refresh()
    const gone = await confirm(s, { do: 'remove', name: 'empresa' }); expect(gone.plan.branches).toEqual([{ name: 'empresa/feat/ajena', oid: alone, only: true }, expect.objectContaining({ name: 'empresa/main', only: false })]); expect(gone.out).toEqual({ name: 'empresa', removed: 2, saved: 1 }); expect(box.git(d, 'remote').trim()).toBe(''); expect(box.git(d, 'for-each-ref', 'refs/trama')).toContain(alone); expect(box.git(bare, 'branch').trim().split('\n')).toHaveLength(2)
  })
  it('limpiar quita solo lo que se enseñó, y una dirección con clave o un nombre imposible no entran', async () => {
    const d = repo(); const bare = share(d); for (const b of ['a', 'b']) box.git(d, 'push', '-q', 'origin', `main:feat/${b}`); box.git(d, 'fetch', '-q'); box.git(bare, 'branch', '-D', 'feat/a'); const s = await box.open(d); const plan = await s.planRemote(ctx(s), { do: 'prune', name: 'origin' }); expect(plan.branches.map((b) => [b.name, b.only])).toEqual([['origin/feat/a', false]])
    // Otra rama desaparece del servidor mientras se decide: no se había enseñado, así que se queda.
    box.git(bare, 'branch', '-D', 'feat/b'); expect(await s.confirmRemote(plan.planId!)).toMatchObject({ removed: 1 }); expect(box.git(d, 'branch', '-r', '--format=%(refname:short)')).toContain('origin/feat/b'); expect(box.git(d, 'branch', '-r', '--format=%(refname:short)')).not.toContain('origin/feat/a')
    const field = async (a: RemoteAction): Promise<unknown> => { const p = await s.planRemote(ctx(s), a); return [p.planId, p.field] }; expect(await field({ do: 'add', name: 'x', url: 'https://yo:clave@example.invalid/r.git' })).toEqual([null, 'url']); expect(await field({ do: 'add', name: 'x', url: 'ext::sh -c x' })).toEqual([null, 'url']); expect(await field({ do: 'add', name: 'x', url: '--upload-pack=x' })).toEqual([null, 'url']); expect(await field({ do: 'add', name: 'origin', url: 'https://example.invalid/r.git' })).toEqual([null, 'name']); expect(await field({ do: 'add', name: 'a b', url: 'https://example.invalid/r.git' })).toEqual([null, 'name']); expect((await field({ do: 'add', name: 'azure', url: 'https://org@dev.azure.com/org/p/_git/r' }) as unknown[])[1]).toBeNull()
    box.git(d, 'remote', 'add', 'viejo', 'https://yo:supersecreta@example.invalid/r.git'); await s.refresh(); const old = (await s.remotes(ctx(s))).find((r) => r.name === 'viejo')!; expect(old.secret).toBe(true); expect(JSON.stringify(old)).not.toContain('supersecreta'); const late = await s.planRemote(ctx(s), { do: 'remove', name: 'viejo' }); box.git(d, 'remote', 'add', 'nuevo', 'https://example.invalid/r.git'); expect((await failure(s.confirmRemote(late.planId!))).code).toBe('STALE_STATE')
  })
})

describe('ramas protegidas de este clon', () => {
  it('un patrón impide corregir, borrar y renombrar, dice cuál es y vale para todos los worktrees', async () => {
    const d = repo(); share(d); box.git(d, 'switch', '-qc', 'Release/2.0'); put(d, 'b', '1\n'); save(d, 'entrega'); box.git(d, 'branch', 'feat/x', 'main'); const s = await box.open(d); expect((await s.planAmend(ctx(s))).planId).not.toBeNull(); await s.setProtect(ctx(s), 'release/*', true); expect(s.snapshot.protect).toEqual(['release/*']); expect(s.snapshot.branches.find((b) => b.name === 'Release/2.0')!.guard).toBe('está protegida por el patrón release/*')
    expect((await s.planAmend(ctx(s))).stops[0]).toMatchObject({ code: 'protected', text: expect.stringContaining('por el patrón release/*') }); expect((await s.planRename(ctx(s), 'refs/heads/Release/2.0')).stop).toContain('por el patrón'); box.git(d, 'switch', '-q', 'feat/x'); await s.refresh(); await s.setProtect(ctx(s), 'feat/x', true); expect(s.snapshot.branches.find((b) => b.name === 'feat/x')!.guard).toBe('está protegida en este clon')
    for (const bad of ['', '*', '**', 'a..b', '-x', 'release/*']) expect(['INVALID_REF_NAME', 'REF_EXISTS']).toContain((await failure(s.setProtect(ctx(s), bad, true))).code); await s.setProtect(ctx(s), 'release/*', false); expect(s.snapshot.protect).toEqual(['feat/x']); expect(s.snapshot.branches.find((b) => b.name === 'main')!.guard).toBe('está protegida'); expect(readFileSync(join(d, '.git/config'), 'utf8')).toContain('protect = feat/x')
  })
  it('los patrones no son expresiones', () => { expect([matches('release/*', 'release/1/2'), matches('a.b', 'axb'), matches('*-prod', 'x-prod'), matches('v1+', 'v11'), matches('hot*', 'feat/hot')]).toEqual([true, false, true, false, false]) })
})

describe('identidad', () => {
  it('se ve de dónde sale cada dato, se aplica solo a este clon y se puede quitar', async () => {
    const d = repo(); const s = await box.open(d); const before = readFileSync(join(box.home, 'gitconfig'), 'utf8'); const own = await s.identity(ctx(s)); expect(own.own).toEqual([]); expect(own.email!.scope).toBe('global'); const out = await s.applyIdentity(ctx(s), { name: 'Ana Trabajo', email: 'ana@empresa.invalid', sign: false, format: 'openpgp', key: null }); expect(out).toMatchObject({ name: { value: 'Ana Trabajo', scope: 'local' }, signing: { on: false } })
    put(d, 'b', '1\n'); save(d, 'con otra identidad'); expect(box.git(d, 'log', '-1', '--format=%an <%ae>').trim()).toBe('Ana Trabajo <ana@empresa.invalid>'); await s.refresh(); await s.applyIdentity(ctx(s), { name: 'Ana', email: 'ana@casa.invalid', sign: true, format: 'ssh', key: '~/.ssh/id.pub' }); expect(await s.identity(ctx(s))).toMatchObject({ signing: { on: true, format: 'ssh', key: { value: '~/.ssh/id.pub', scope: 'local' } } }); expect((await s.applyIdentity(ctx(s), null)).own).toEqual([]); expect(readFileSync(join(box.home, 'gitconfig'), 'utf8')).toBe(before)
    for (const bad of [{ name: '', email: 'a@b' }, { name: 'a <b>', email: 'a@b' }, { name: 'a', email: 'sin arroba' }]) expect((await failure(s.applyIdentity(ctx(s), { ...bad, sign: null, format: 'openpgp', key: null }))).code).toBe('BAD_REQUEST'); expect((await s.identity(ctx(s))).own).toEqual([])
  })
})

describe('limpiar ramas integradas con squash o con rebase', () => {
  it('las reconoce, dice cómo se integraron, guarda su punta y deja las que aún aportan algo', async () => {
    const d = repo(); const branch = (name: string, ...files: string[]): string => { box.git(d, 'switch', '-qc', name, 'main~0'); for (const f of files) { put(d, f, `${f}\n`); save(d, `añade ${f}`) } const tip = box.git(d, 'rev-parse', 'HEAD').trim(); box.git(d, 'switch', '-q', 'main'); return tip }
    const squash = branch('feat/squash', 's1', 's2'); branch('feat/rebase', 'r1', 'r2'); branch('feat/viva', 'v1'); box.git(d, 'merge', '-q', '--squash', 'feat/squash'); box.git(d, 'commit', '-qm', 'squash (#1)'); box.git(d, 'cherry-pick', 'main~1..feat/rebase'); put(d, 'mas', '1\n'); save(d, 'sigue main'); const s = await box.open(d); const plan = await s.planClean(ctx(s), null); const of = (n: string) => plan.branches.find((b) => b.name === n)!
    expect([of('feat/squash').equal, of('feat/rebase').equal, of('feat/viva').equal]).toEqual(['squash', 'rebase', null]); expect(of('feat/squash').keep).toBeNull(); expect(of('feat/viva').keep!.code).toBe('own'); const out = await s.confirmClean(plan.planId!, ['refs/heads/feat/squash', 'refs/heads/feat/rebase']); expect(out.deleted).toHaveLength(2); expect(box.git(d, 'for-each-ref', 'refs/trama')).toContain(squash)
  })
})
