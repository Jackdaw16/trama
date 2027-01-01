import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemoryJournal } from '../../src/main/git/recovery'
import { createHandlers, type Handlers } from '../../src/main/ipc/handlers'
import { PreferenceStore } from '../../src/main/preferences/store'
import { Workspace } from '../../src/main/workspace'
import type { BisectState, OpenOutcome, RepoSnapshot } from '../../src/shared/types'
import { createSandbox, ctx, failure, windows, type Sandbox } from '../fixtures/harness'

/** Buscar dónde se rompió, submódulos, Git LFS y sparse checkout, con Git real. Maven es un guion: aquí solo se prueba cómo se usa. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())
const put = (d: string, path: string, text: string): void => { mkdirSync(join(d, path, '..'), { recursive: true }); writeFileSync(join(d, path), text) }
const save = (d: string, message: string): string => { box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', message); return box.git(d, 'rev-parse', 'HEAD').trim() }
const init = (name = 'r', ...flags: string[]): string => { const d = box.init(name, ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); return d }
const lfs = ((): boolean => { try { execFileSync('git', ['lfs', 'version'], { stdio: 'ignore' }); return true } catch { return false } })()

describe('buscar el commit que lo rompió', () => {
  let ws: Workspace; let api: Handlers; let bin: string
  /** Diez commits. Del sexto en adelante el precio está mal, y el cuarto no compila. */
  function broken(...flags: string[]): { d: string; c: string[] } { const d = init('r', ...flags); put(d, 'pom.xml', '<project/>\n'); const c: string[] = []; for (let i = 1; i <= 10; i++) { put(d, 'precio.txt', `${i >= 6 ? 'mal' : 'bien'}\n`); put(d, 'n', `${i}\n`); if (i === 4) put(d, 'roto', 'x\n'); else if (existsSync(join(d, 'roto'))) box.git(d, 'rm', '-q', 'roto'); c.push(save(d, `paso ${i}`)) } return { d, c } }
  const open = async (folder: string): Promise<RepoSnapshot> => { let r: OpenOutcome = await ws.request(folder); if (r.status === 'trust') r = await ws.confirmTrust(r.requestId); if (r.status !== 'open') throw new Error(r.status); return r.snapshot }
  beforeEach(async () => {
    bin = join(box.base, 'bin'); mkdirSync(bin); const store = new PreferenceStore(join(box.base, 'datos')); ws = new Workspace({ store, env: { ...box.env, PATH: `${bin}${windows ? ';' : ':'}${process.env['PATH'] ?? ''}` }, neutralDir: box.home, workDir: join(box.base, 'busquedas'), policy: { allowLocal: true }, allowProtocol: 'file', aiTransport: () => Promise.reject(new Error('sin red')), openExternal: () => undefined, taskCacheDir: box.home, recovery: new MemoryJournal(), emit: () => undefined })
    await ws.locate(box.executable); api = createHandlers(ws, store, { chooseFolder: () => Promise.resolve(null), chooseExecutable: () => Promise.resolve(null), savePatch: () => Promise.resolve(null), openPatch: () => Promise.resolve(null), copy: () => undefined, applyTheme: () => undefined, allowClose: () => undefined, trash: () => Promise.resolve(), reveal: () => undefined, version: '0', platform: 'linux' })
  })
  afterEach(() => ws.dispose())
  const at = (s: RepoSnapshot): { repoId: string; generation: number } => ({ repoId: s.repoId, generation: ws.session(s.repoId).snapshot.generation })

  for (const [name, flags] of [['normal', []], ['reftable y SHA-256', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string[]][]) it(`lo encuentra a mano sin mover la carpeta principal, y una marca equivocada se corrige (${name})`, async () => {
    const { d, c } = broken(...flags); put(d, 'n', 'a medias\n'); const s = await open(d); const before = box.fingerprint(d).replace(/refs\/bisect.*/g, ''); const plan = await api.planBisect(at(s), c[0]!, 'refs/heads/main'); expect(plan).toMatchObject({ stop: null, commits: 9, steps: 4, good: { subject: 'paso 1' }, bad: { subject: 'paso 10' } }); let now: BisectState = await api.startBisect(s.repoId, plan.planId!); expect(now.path).toContain('trama-bisect-'); expect(now.tools).toEqual(['maven'])
    // Se equivoca, lo deshace y sigue.
    const wrong = now.current!.oid; now = await api.markBisect(at(s), 'skip', wrong); expect(now.log).toHaveLength(1); now = await api.unmarkBisect(at(s)); expect(now.current!.oid).toBe(wrong); expect(now.log).toEqual([]); expect((await failure(Promise.resolve(api.markBisect(at(s), 'good', c[0]!)))).code).toBe('STALE_STATE')
    for (let i = 0; i < 9 && !now.culprit; i++) now = await api.markBisect(at(s), readFileSync(join(now.path!, 'precio.txt'), 'utf8').startsWith('mal') ? 'bad' : 'good', now.current!.oid); expect(now.culprit).toMatchObject({ oid: c[5], subject: 'paso 6' }); expect(readFileSync(join(d, 'n'), 'utf8')).toBe('a medias\n'); expect(box.git(d, 'branch', '--show-current').trim()).toBe('main'); const folder = now.path!; await api.endBisect(at(s), false); expect(existsSync(folder)).toBe(false); expect((await api.bisect(at(s))).path).toBeNull(); expect(box.fingerprint(d).replace(/refs\/bisect.*/g, '')).toBe(before)
  })
  it('sobrevive a cerrar Trama, no empieza dos y solo acepta un orden posible', async () => {
    const { d, c } = broken(); const s = await open(d); expect((await api.planBisect(at(s), c[9]!, c[0]!)).stop).toContain('anterior'); expect((await api.planBisect(at(s), c[1]!, c[1]!)).stop).toContain('mismo commit'); const plan = await api.planBisect(at(s), c[0]!, c[9]!); const first = await api.startBisect(s.repoId, plan.planId!); ws.closeSession(s.repoId); const again = await open(d); expect((await api.bisect(at(again))).current!.oid).toBe(first.current!.oid); expect((await api.planBisect(at(again), c[0]!, c[9]!)).stop).toContain('Ya hay una')
    put(first.path!, 'n', 'editado a mano\n'); expect((await failure(Promise.resolve(api.markBisect(at(again), 'bad', first.current!.oid)))).code).toBe('DIRTY_TREE'); expect((await failure(Promise.resolve(api.endBisect(at(again), false)))).code).toBe('DIRTY_TREE'); await api.endBisect(at(again), true); expect(existsSync(first.path!)).toBe(false)
  })
  it.skipIf(windows)('con pruebas: nada se lanza sin la orden aprobada, y distingue fallo, revisión que no compila y problema del equipo', async () => {
    const mvn = join(bin, 'mvn'); const script = (fail: string): string => `#!/bin/sh\necho "$PWD|$*" >> ${join(box.base, 'lanzado')}\n${fail}\nif [ -f roto ]; then echo '[ERROR] COMPILATION ERROR :'; exit 1; fi\nif grep -q mal precio.txt; then echo '[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0'; echo 'There are test failures.'; exit 1; fi\necho '[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0'\n`; writeFileSync(mvn, script('')); chmodSync(mvn, 0o755)
    const { d, c } = broken(); const s = await open(d); let now = await api.startBisect(s.repoId, (await api.planBisect(at(s), c[0]!, c[9]!)).planId!); expect((await failure(Promise.resolve(api.testBisect(at(s), 'inventada', 'op0')))).code).toBe('STALE_STATE'); expect(existsSync(join(box.base, 'lanzado'))).toBe(false); const command = await api.bisectCommand(at(s), { tool: 'maven', filter: 'PrecioTest', folder: '' }); expect(command).toMatchObject({ shown: 'mvn -B -ntp test -Dtest=PrecioTest -Dsurefire.failIfNoSpecifiedTests=false', folder: now.path, missing: null })
    writeFileSync(mvn, script("echo 'Could not transfer artifact x'; exit 1")); const env = await api.testBisect(at(s), command.approval!, 'op1'); expect(env.run.verdict).toBe('stop'); expect(env.state.log).toEqual([]); writeFileSync(mvn, script('')); const seen: string[] = []; for (let i = 0; i < 9 && !now.culprit; i++) { const r = await api.testBisect(at(s), command.approval!, `p${i}`); seen.push(r.run.verdict); now = r.state } expect(now.culprit!.oid).toBe(c[5]); expect(seen).toContain('bad'); for (const l of readFileSync(join(box.base, 'lanzado'), 'utf8').trim().split('\n')) expect(l.startsWith(now.path!)).toBe(true); await api.endBisect(at(s), false)
    await expect(Promise.resolve().then(() => api.bisectCommand(at(s), { tool: 'maven', filter: '', folder: '../..' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('submódulos', () => {
  it('dice qué se espera y qué hay, trae uno y no mueve el que perdería trabajo', async () => {
    const lib = init('lib'); put(lib, 'a', '1\n'); const one = save(lib, 'uno'); const d = init(); put(d, 'x', '1\n'); save(d, 'base'); for (const p of ['libs/a', 'libs/b']) box.git(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, p); save(d, 'añade submódulos'); put(lib, 'a', '2\n'); const two = save(lib, 'dos'); const copy = join(box.base, 'copia'); box.git(box.base, 'clone', '-q', d, copy); const s = await box.open(copy); const list = await s.submodules(ctx(s)); expect(list.map((x) => [x.path, x.expected, x.actual])).toEqual([['libs/a', one, null], ['libs/b', one, null]])
    expect(await s.updateSubmodule(ctx(s), 'libs/a', {})).toMatchObject({ actual: one, branch: null, alone: false, changes: 0 }); expect(existsSync(join(copy, 'libs/b/a'))).toBe(false); const sub = join(copy, 'libs/a'); box.git(sub, 'checkout', '-q', two); await s.refresh(); expect((await s.submodules(ctx(s)))[0]).toMatchObject({ actual: two, ahead: 1, behind: 0, alone: false }); expect((await s.updateSubmodule(ctx(s), 'libs/a', {})).actual).toBe(one)
    box.git(sub, 'config', 'user.name', 'A'); box.git(sub, 'config', 'user.email', 'a@x.invalid'); put(sub, 'mio', '1\n'); await s.refresh(); expect((await failure(s.updateSubmodule(ctx(s), 'libs/a', {}))).message).toContain('sin confirmar'); const mine = save(sub, 'mío'); await s.refresh(); expect((await s.submodules(ctx(s)))[0]!.alone).toBe(true); expect((await failure(s.updateSubmodule(ctx(s), 'libs/a', {}))).message).toContain('ninguna rama'); expect(box.git(sub, 'rev-parse', 'HEAD').trim()).toBe(mine)
  })
})

describe('Git LFS', () => {
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 5000\n`
  it('sin tenerlo instalado se ve qué falta, y el repositorio se usa igual', async () => {
    const d = init(); put(d, 'x', '1\n'); save(d, 'base'); put(d, 'img/.gitattributes', '*.psd filter=lfs diff=lfs merge=lfs -text\n'); put(d, 'img/logo.psd', pointer); put(d, 'fuera.psd', 'normal\n'); box.git(d, '-c', 'filter.lfs.clean=cat', '-c', 'filter.lfs.required=false', 'add', '-A'); box.git(d, 'commit', '-qm', 'imágenes'); const s = await box.open(d); const r = await s.lfs(ctx(s)); expect(r).toMatchObject({ patterns: ['img/*.psd'], total: 1, pending: [{ path: 'img/logo.psd', size: 5000 }], more: 0 }); put(d, 'x', '2\n'); await s.refresh(); await s.stage(ctx(s), [s.snapshot.files.find((f) => f.path === 'x')!.id], true); expect((await s.commit(ctx(s), 'sigue')).subject).toBe('sigue')
    if (!r.version) expect((await failure(s.pullLfs(ctx(s), [], {}))).code).toBe('TOOL_MISSING')
  })
  it.skipIf(!lfs)('descarga solo lo que se pide, con el Git LFS de verdad', async () => {
    const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare); const url = `file://${windows ? '/' : ''}${bare.replaceAll('\\', '/')}`; const d = init(); box.git(d, 'lfs', 'install', '--local'); put(d, '.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n'); put(d, 'uno.bin', 'contenido uno\n'); put(d, 'dos.bin', 'contenido dos\n'); save(d, 'grandes'); box.git(d, 'remote', 'add', 'origin', url); box.git(d, 'push', '-q', 'origin', 'main')
    const copy = join(box.base, 'copia'); box.git(box.base, '-c', 'filter.lfs.smudge=cat', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false', 'clone', '-q', url, copy); const s = await box.open(copy); expect((await failure(s.pullLfs(ctx(s), ['uno.bin'], {}))).message).toContain('git lfs install'); box.git(copy, 'lfs', 'install', '--local'); await s.refresh(); expect((await s.lfs(ctx(s))).pending.map((p) => p.path)).toEqual(['dos.bin', 'uno.bin']); const after = await s.pullLfs(ctx(s), ['uno.bin'], {}); expect(after.pending.map((p) => p.path)).toEqual(['dos.bin']); expect(readFileSync(join(copy, 'uno.bin'), 'utf8')).toBe('contenido uno\n')
  })
})

describe('solo algunas carpetas', () => {
  it('anticipa lo que desaparece, respeta los cambios y vuelve al árbol completo', async () => {
    const d = init(); for (const f of ['raiz', 'web/a', 'web/src/b', 'api/c', 'api/src/d', 'docs/e']) put(d, f, '1\n'); save(d, 'base'); const s = await box.open(d); expect(await s.sparse(ctx(s))).toEqual({ on: false, cone: true, dirs: [], total: 6, present: 6 }); expect(await s.sparseFolders(ctx(s), '')).toEqual(['api', 'docs', 'web']); expect(await s.sparseFolders(ctx(s), 'web')).toEqual(['web/src'])
    const plan = await s.planSparse(ctx(s), ['api/src']); expect(plan).toMatchObject({ leaving: { total: 3, paths: ['docs/e', 'web/a', 'web/src/b'] }, arriving: 0, present: 3, stop: null }); expect(existsSync(join(d, 'docs/e'))).toBe(true); expect(await s.confirmSparse(plan.planId!)).toMatchObject({ on: true, dirs: ['api/src'], present: 3 }); expect([existsSync(join(d, 'docs/e')), existsSync(join(d, 'api/c')), existsSync(join(d, 'raiz'))]).toEqual([false, true, true]); expect(box.git(d, 'status', '--porcelain')).toBe('')
    put(d, 'api/c', 'cambiado\n'); await s.refresh(); expect((await s.planSparse(ctx(s), ['web'])).stop).toContain('api/c'); box.git(d, 'checkout', '-q', '--', 'api/c'); await s.refresh(); const back = await s.planSparse(ctx(s), null); expect(back.arriving).toBe(3); await s.confirmSparse(back.planId!); expect((await s.sparse(ctx(s))).present).toBe(6); expect((await s.planSparse(ctx(s), [])).stop).toContain('al menos una'); expect((await s.planSparse(ctx(s), ['../x'])).stop).toContain('no admite')
  })
  it('Git borraría sin avisar lo ignorado de la carpeta que sale: no se hace hasta que se dice que sí', async () => {
    const d = init(); put(d, '.gitignore', '.env\nnode_modules/\n'); for (const f of ['web/a', 'api/b']) put(d, f, '1\n'); save(d, 'base'); put(d, 'web/.env', 'secreto\n'); put(d, 'web/node_modules/x/y', '1\n'); put(d, 'api/.env', 'se queda\n'); const s = await box.open(d); let plan = await s.planSparse(ctx(s), ['api']); expect(plan.lost).toEqual({ total: 2, paths: ['web/.env', 'web/node_modules/'] }); expect((await failure(s.confirmSparse(plan.planId!))).code).toBe('BAD_REQUEST'); expect(readFileSync(join(d, 'web/.env'), 'utf8')).toBe('secreto\n')
    // Lo que aparece después de mirarlo no se da por visto.
    plan = await s.planSparse(ctx(s), ['api']); put(d, 'web/src/.env', 'nuevo\n'); expect((await failure(s.confirmSparse(plan.planId!, true))).code).toBe('STALE_STATE'); expect(existsSync(join(d, 'web/src/.env'))).toBe(true); plan = await s.planSparse(ctx(s), ['api']); await s.confirmSparse(plan.planId!, true); expect(existsSync(join(d, 'web'))).toBe(false); expect(readFileSync(join(d, 'api/.env'), 'utf8')).toBe('se queda\n')
  })
})
