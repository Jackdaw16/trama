import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppEvent } from '../../src/shared/types'
import { MemoryJournal } from '../../src/main/git/recovery'
import { locateGit, candidatePaths } from '../../src/main/git/locate'
import { PreferenceStore } from '../../src/main/preferences/store'
import { Workspace } from '../../src/main/workspace'
import type { Sandbox} from '../fixtures/harness';
import { createDemo, createSandbox, ctx, failure, ids, row } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

function workspace(events: AppEvent[] = []): { ws: Workspace; store: PreferenceStore } {
  const store = new PreferenceStore(join(box.base, 'datos'))
  const ws = new Workspace({
    store, env: { ...box.env, PATH: process.env['PATH'] }, neutralDir: box.home, policy: { allowLocal: true }, allowProtocol: 'file',
    aiTransport: () => Promise.reject(new Error('sin red')), openExternal: () => undefined, taskCacheDir: box.home, recovery: new MemoryJournal(), emit: (e) => events.push(e)
  })
  return { ws, store }
}

describe('T01 · apertura', () => {
  it('pide confianza antes de ejecutar Git y la recuerda para esa carpeta física', async () => {
    const { dir } = createDemo(box)
    const { ws, store } = workspace()
    await ws.locate()
    const first = await ws.request(dir)
    expect(first).toMatchObject({ status: 'trust', root: dir, widened: false, reason: 'new' })
    expect(ws.log).toHaveLength(0)
    if (first.status !== 'trust') throw new Error()
    const opened = await ws.confirmTrust(first.requestId)
    expect(opened).toMatchObject({ status: 'open', snapshot: { name: 'demo con espacios', head: { kind: 'branch', branch: 'main' } } })
    expect((await failure(ws.confirmTrust(first.requestId))).code).toBe('STALE_STATE')
    expect(await ws.request(dir)).toMatchObject({ status: 'open' })
    // Misma ruta, otra carpeta: la confianza no se hereda.
    renameSync(dir, `${dir}-antes`)
    box.init('nuevo'); renameSync(join(box.base, 'nuevo'), dir)
    expect(await ws.openRecent(store.recents()[0]!.id)).toMatchObject({ status: 'trust', reason: 'moved' })
    ws.dispose()
  })
  it('una subcarpeta avisa de que la raíz es más amplia', async () => {
    const { dir } = createDemo(box)
    mkdirSync(join(dir, 'sub/más'), { recursive: true })
    const { ws } = workspace()
    await ws.locate()
    const r = await ws.request(join(dir, 'sub/más'))
    expect(r).toMatchObject({ status: 'trust', widened: true, root: dir, path: join(dir, 'sub/más') })
    ws.dispose()
  })
  it('carpeta normal, bare, interior de .git y carpeta desaparecida', async () => {
    const { base } = createDemo(box)
    const plain = join(box.base, 'normal'); mkdirSync(plain)
    expect((await failure(box.open(plain))).code).toBe('NOT_A_REPO')
    expect((await failure(box.open(join(base, 'origin.git')))).code).toBe('BARE_REPO')
    expect((await failure(box.open(join(base, 'demo con espacios/.git')))).code).toBe('NOT_A_REPO')
    const { ws } = workspace()
    await ws.locate()
    expect((await failure(ws.request(join(box.base, 'no-existe')))).code).toBe('ACCESS_LOST')
    ws.dispose()
  })
  it('worktree enlazado: directorios propios y común, y ramas ocupadas', async () => {
    const { dir, base } = createDemo(box)
    const linked = join(base, 'otro árbol')
    box.git(dir, 'worktree', 'add', '-q', linked, 'feat/tax')
    const s = await box.open(linked)
    expect(s.repo).toMatchObject({ root: linked, commonDir: join(dir, '.git'), linkedWorktree: true })
    expect(s.snapshot.head).toMatchObject({ branch: 'feat/tax' })
    expect(s.snapshot.branches.find((b) => b.name === 'main')).toMatchObject({ busyWorktree: true })
    expect((await failure(s.switchBranch(ctx(s), 'refs/heads/main'))).code).toBe('BRANCH_IN_USE')
    box.put(linked, 'tax.ts', 'export const tax = 0.21\n')
    await s.refresh()
    await s.stage(ctx(s), ids(s, 'tax.ts'), false)
    const outcome = await s.commit(ctx(s), 'fix: corrige el impuesto')
    expect(box.head(dir, 'feat/tax')).toBe(outcome.oid)
  })
  it('sin Git en el equipo da un diagnóstico y no busca en rutas relativas', async () => {
    const status = await locateGit({ env: { PATH: `.:relativa:${box.home}` }, neutralDir: box.home, exists: () => false })
    expect(status).toMatchObject({ available: false })
    const win = candidatePaths({ env: { Path: '.;C:\\Herramientas;proyecto\\bin;"D:\\Git\\cmd"', ProgramFiles: 'C:\\Program Files' }, platform: 'win32', neutralDir: 'C:\\' })
    expect(win).toEqual(['C:\\Herramientas\\git.exe', 'D:\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\cmd\\git.exe'])
  })
  it('en Finder respeta el Git elegido y busca Homebrew antes que el lanzador de Apple', () => {
    const mac = candidatePaths({ env: { PATH: '/usr/bin' }, platform: 'darwin', neutralDir: '/', preferred: '/equipo/git' })
    expect(mac.slice(0, 3)).toEqual(['/equipo/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'])
    expect(mac.filter((p) => p === '/usr/bin/git')).toEqual(['/usr/bin/git'])
  })
  it('las preferencias de RC4 valen tal cual, y lo nuevo no arrastra repositorios olvidados', async () => {
    const dir = join(box.base, 'rc4'); mkdirSync(dir)
    const recents = ['/a', '/b'].map((path, i) => ({ id: `r${i}`, name: path, path, lastOpened: i, trust: 'x' }))
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ version: 1, theme: 'light', diffStyle: 'split', wrapLines: true, layout: { sidebar: 300, details: 400 }, columns: { graph: null, author: 140, date: 84, oid: 78, hidden: ['oid'] }, gitPath: null, recents, window: null, ai: { repositories: [], model: 'm', language: 'en' } }))
    const store = new PreferenceStore(dir)
    expect(store.recovered).toBe(false)
    expect(store.view()).toEqual({ theme: 'light', diffStyle: 'split', wrapLines: true, layout: { sidebar: 300, details: 400 }, columns: { graph: null, author: 140, date: 84, oid: 78, hidden: ['oid'] }, changes: { share: null, folded: null }, refsView: 'tree', folds: {} })
    store.update((d) => ({ ...d, folds: { '/a': { 'l:feature/': false }, '/b': { 'r:origin:': false } }, changes: { share: 0.7, folded: null } })); store.forget('r0'); await store.settled()
    expect(new PreferenceStore(dir).view()).toMatchObject({ folds: { '/b': { 'r:origin:': false } }, changes: { share: 0.7 } })
    // Un valor que no se entiende no tira lo demás.
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, 'preferences.json'), 'utf8')) as object, changes: { share: 'mucho' }, refsView: 'nube' }))
    expect(new PreferenceStore(dir).view()).toMatchObject({ theme: 'light', changes: { share: null, folded: null }, refsView: 'tree' })
  })

  it('preferencias: escritura atómica, recuperación de un archivo dañado y sin claves', async () => {
    const dir = join(box.base, 'prefs')
    const store = new PreferenceStore(dir)
    store.update((d) => ({ ...d, theme: 'light' }))
    store.update((d) => ({ ...d, diffStyle: 'split' }))
    await store.settled()
    expect(new PreferenceStore(dir).view()).toMatchObject({ theme: 'light', diffStyle: 'split' })
    expect(readdirSync(dir)).toEqual(['preferences.json'])
    writeFileSync(join(dir, 'preferences.json'), '{ roto')
    const recovered = new PreferenceStore(dir)
    expect(recovered.recovered).toBe(true)
    expect(recovered.view().theme).toBe('dark')
    expect(readFileSync(join(dir, 'preferences.json.dañado'), 'utf8')).toBe('{ roto')
  })
})

describe('pérdida de acceso', () => {
  it('avisa una vez y se recupera sola cuando la carpeta vuelve', async () => {
    const { dir } = createDemo(box)
    const { ws } = workspace()
    await ws.locate()
    const request = await ws.request(dir)
    if (request.status !== 'trust') throw new Error()
    const events: AppEvent[] = []
    const { ws: other } = workspace(events)
    await other.locate()
    const again = await other.request(dir)
    const opened = await other.confirmTrust((again as { requestId: string }).requestId)
    if (opened.status !== 'open') throw new Error()
    other.activate(opened.snapshot.repoId)
    other.setActive(false)
    // Deja terminar el sondeo que ya estaba en marcha.
    await new Promise((r) => setTimeout(r, 400))
    events.length = 0
    renameSync(dir, `${dir}-fuera`)
    other.setActive(true)
    await expect.poll(() => events.map((e) => e.type)).toEqual(['repo-lost'])
    renameSync(`${dir}-fuera`, dir)
    other.setActive(true)
    await expect.poll(() => events.at(-1)?.type).toBe('snapshot')
    ws.dispose(); other.dispose()
  })
})

describe('T07 · operaciones en curso y conflictos', () => {
  const conflicting = (dir: string): void => {
    box.put(dir, 'f', 'base\n'); box.commitAll(dir, 'base')
    box.git(dir, 'switch', '-q', '-c', 'otra'); box.put(dir, 'f', 'otra\n'); box.commitAll(dir, 'otra')
    box.git(dir, 'switch', '-q', 'main'); box.put(dir, 'f', 'principal\n'); box.commitAll(dir, 'principal')
  }
  it('fusión con conflicto y rebase: nada ajeno a la fusión puede escribir', async () => {
    const dir = box.init(); conflicting(dir)
    box.tryGit(dir, 'merge', 'otra')
    const s = await box.open(dir)
    expect(s.snapshot).toMatchObject({ operation: 'merge', counts: { conflicts: 1 } })
    expect(s.snapshot.blocked).toMatch(/fusión en curso con un archivo por resolver/)
    const before = box.fingerprint(dir)
    expect(await s.readDiff(ctx(s), { fileId: row(s, 'f').id, side: 'worktree' })).toMatchObject({ kind: 'patch', patchId: null })
    for (const attempt of [
      () => s.stage(ctx(s), ids(s, 'f'), true), () => s.commit(ctx(s), 'x'), () => s.switchBranch(ctx(s), 'refs/heads/otra'), () => s.createBranch(ctx(s), 'nueva', null, true),
      () => s.saveStash(ctx(s), ''), () => s.pullFF(ctx(s), {}), () => s.planPush(ctx(s), null)
    ]) expect(['OPERATION_IN_PROGRESS', 'CONFLICTS']).toContain((await failure(attempt())).code)
    expect(box.fingerprint(dir)).toBe(before)
    box.git(dir, 'merge', '--abort')
    box.tryGit(dir, 'rebase', 'otra')
    await s.refresh()
    expect(s.snapshot.operation).toBe('rebase')
  })
  it.each(['cherry-pick', 'revert', 'bisect'] as const)('detecta %s', async (kind) => {
    const dir = box.init(); conflicting(dir)
    if (kind === 'bisect') box.git(dir, 'bisect', 'start')
    else if (kind === 'cherry-pick') box.tryGit(dir, 'cherry-pick', 'otra')
    else { box.put(dir, 'f', 'más\n'); box.commitAll(dir, 'más'); box.tryGit(dir, 'revert', '--no-edit', 'HEAD~1') }
    const s = await box.open(dir)
    expect(s.snapshot.operation).toBe(kind)
    expect(s.snapshot.blocked).not.toBeNull()
  })
  it('HEAD separado: lectura y rama de rescate, también con cambios en disco', async () => {
    const { dir } = createDemo(box)
    box.git(dir, 'stash', '-u'); box.git(dir, 'checkout', '-q', '--detach', 'HEAD~1')
    const at = box.head(dir)
    const s = await box.open(dir)
    expect(s.snapshot.head).toEqual({ kind: 'detached', oid: at })
    box.put(dir, 'price.ts', 'export const price = 9\n')
    await s.refresh()
    expect((await failure(s.stage(ctx(s), ids(s, 'price.ts'), false))).code).toBe('OPERATION_IN_PROGRESS')
    await s.createBranch(ctx(s), 'rescate', null, true)
    expect(box.git(dir, 'symbolic-ref', 'HEAD').trim()).toBe('refs/heads/rescate')
    expect(box.head(dir)).toBe(at)
    expect(box.read(dir, 'price.ts')).toBe('export const price = 9\n')
  })
  it('un archivo ignorado que chocaría al cambiar de rama se conserva', async () => {
    const dir = box.init()
    box.put(dir, '.gitignore', 'local.cfg\n'); box.commitAll(dir, 'base')
    box.git(dir, 'switch', '-q', '-c', 'con-config'); box.put(dir, 'local.cfg', 'versionado\n')
    box.git(dir, 'add', '-f', 'local.cfg'); box.git(dir, 'commit', '-qm', 'cfg'); box.git(dir, 'switch', '-q', 'main')
    box.put(dir, 'local.cfg', 'MÍO\n')
    const s = await box.open(dir)
    expect(s.snapshot.files).toHaveLength(0)
    expect((await failure(s.switchBranch(ctx(s), 'refs/heads/con-config'))).code).toBe('IGNORED_COLLISION')
    expect(box.read(dir, 'local.cfg')).toBe('MÍO\n')
    expect(s.snapshot.head).toMatchObject({ branch: 'main' })
  })
})

describe('ramas', () => {
  it('crea, cambia y crea sin cambiar desde un commit antiguo', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const old = box.head(dir, 'HEAD~1')
    const before = box.fingerprint(dir)
    await s.createBranch(ctx(s), 'desde-antes', old, false)
    expect(box.head(dir, 'refs/heads/desde-antes')).toBe(old)
    expect(box.fingerprint(dir)).toBe(before)
    expect((await failure(s.createBranch(ctx(s), 'otra', null, true))).code).toBe('DIRTY_TREE')
    expect((await failure(s.switchBranch(ctx(s), 'refs/heads/feat/tax'))).code).toBe('DIRTY_TREE')
    box.git(dir, 'stash', '-u')
    await s.refresh()
    await s.createBranch(ctx(s), 'feat/ñandú', null, true)
    expect(s.snapshot.head).toMatchObject({ branch: 'feat/ñandú' })
    await s.switchBranch(ctx(s), 'refs/heads/feat/tax')
    expect(s.snapshot.head).toMatchObject({ branch: 'feat/tax' })
  })
  it('rechaza nombres especiales, ambiguos o repetidos', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    for (const name of ['', '-f', '@{-1}', '@', 'a b', 'a..b', 'a~1', 'fin.lock', 'HEAD', 'refs/heads/x', 'x\u0007', '.oculta', 'abcdef1', 'a//b'])
      expect((await failure(s.createBranch(ctx(s), name, null, false))).code, name).toBe('INVALID_REF_NAME')
    for (const name of ['main', 'MAIN', 'v0.1', 'origin/main', 'feat', 'main/sub'])
      expect((await failure(s.createBranch(ctx(s), name, null, false))).code, name).toBe('REF_EXISTS')
  })
})

describe('T12 · stash', () => {
  it('conserva por separado índice y disco, y deja fuera los no rastreados', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    expect(s.planStash(ctx(s))).toEqual({ staged: ['Guía rápida.md', 'price.ts'], unstaged: ['price.ts'], excludedUntracked: 2 })
    const { oid } = await s.saveStash(ctx(s), 'precio a medias')
    expect(box.read(dir, 'price.ts')).toBe('export const price = 1\n')
    expect(s.snapshot.files.map((f) => f.path).sort()).toEqual(['-nota [1].txt', 'sample.bin'])
    expect(s.snapshot.stashes).toMatchObject([{ oid, title: 'On main: precio a medias', hasUntracked: false }])
    expect((await failure(s.saveStash(ctx(s), ''))).code).toBe('NOTHING_TO_STASH')
    expect((await failure(s.applyStash(ctx(s), oid))).code).toBe('DIRTY_TREE')
    box.git(dir, 'clean', '-fdq')
    await s.refresh()
    await s.applyStash(ctx(s), oid)
    expect(box.git(dir, 'show', ':price.ts')).toBe('export const price = 2\n')
    expect(box.read(dir, 'price.ts')).toBe('export const price = 3\n')
    expect(row(s, 'Guía rápida.md').origPath).toBe('README.md')
    expect(s.snapshot.stashes).toHaveLength(1)
  })
  it('un stash con conflicto o con no rastreados no se fuerza ni se pierde', async () => {
    const { dir } = createDemo(box)
    box.git(dir, 'stash', '-u')
    const s = await box.open(dir)
    expect(s.snapshot.stashes[0]).toMatchObject({ hasUntracked: true })
    expect((await failure(s.applyStash(ctx(s), s.snapshot.stashes[0]!.oid))).code).toBe('STASH_UNSUPPORTED')
    box.put(dir, 'tax.ts', 'export const tax = 1\n')
    await s.refresh()
    const { oid } = await s.saveStash(ctx(s), 'impuesto')
    box.put(dir, 'tax.ts', 'export const tax = 2\n'); box.commitAll(dir, 'otro impuesto')
    await s.refresh()
    expect((await failure(s.applyStash(ctx(s), oid))).code).toBe('STASH_CONFLICT')
    expect(s.snapshot.stashes.map((x) => x.oid)).toContain(oid)
    expect(s.snapshot.counts.conflicts).toBe(1)
    expect((await failure(s.applyStash(ctx(s), oid))).code).toBe('CONFLICTS')
  })
})

describe('pronóstico de fusión', () => {
  it('anticipa conflictos sin escribir nada en el repositorio, ni siquiera objetos', async () => {
    const dir = box.init()
    box.put(dir, 'a', 'a\n'); box.put(dir, 'ruta con ñ.txt', 'b\n'); box.commitAll(dir, 'base')
    box.git(dir, 'switch', '-q', '-c', 'choca'); box.put(dir, 'ruta con ñ.txt', 'choca\n'); box.commitAll(dir, 'choca')
    box.git(dir, 'switch', '-q', 'main'); box.git(dir, 'switch', '-q', '-c', 'encaja'); box.put(dir, 'c', 'c\n'); box.commitAll(dir, 'encaja')
    box.git(dir, 'switch', '-q', 'main'); box.git(dir, 'branch', 'igual')
    box.put(dir, 'ruta con ñ.txt', 'principal\n'); box.commitAll(dir, 'principal')
    const s = await box.open(dir)
    const before = box.fingerprint(dir)
    const objects = box.git(dir, 'count-objects', '-v')
    expect(await s.forecastMerge(ctx(s), 'refs/heads/main', 'refs/heads/choca')).toMatchObject({ status: 'conflicts', conflicts: ['ruta con ñ.txt'], incoming: 1, outgoing: 1 })
    expect(await s.forecastMerge(ctx(s), 'refs/heads/main', 'refs/heads/encaja')).toMatchObject({ status: 'clean', conflicts: [] })
    expect(await s.forecastMerge(ctx(s), 'refs/heads/main', 'refs/heads/igual')).toMatchObject({ status: 'up-to-date' })
    expect(box.fingerprint(dir)).toBe(before)
    expect(box.git(dir, 'count-objects', '-v')).toBe(objects)
  })
})
