import { mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppEvent, RepoSnapshot } from '../../src/shared/types'
import { MemoryJournal } from '../../src/main/git/recovery'
import type { AiTransport } from '../../src/main/ai/request'
import { createHandlers, type Handlers } from '../../src/main/ipc/handlers'
import { PreferenceStore } from '../../src/main/preferences/store'
import { Workspace } from '../../src/main/workspace'
import { createSandbox, failure, windows, type Sandbox } from '../fixtures/harness'

let box: Sandbox
let ws: Workspace
let store: PreferenceStore
let api: Handlers
let events: AppEvent[]
let ai: AiTransport
beforeEach(async () => {
  box = await createSandbox()
  events = []
  ai = () => Promise.reject(new Error('sin red'))
  store = new PreferenceStore(join(box.base, 'datos'))
  ws = new Workspace({ store, env: { ...box.env, PATH: process.env['PATH'] }, neutralDir: box.home, policy: { allowLocal: true }, allowProtocol: 'file', aiTransport: (u, i) => ai(u, i), openExternal: () => undefined, taskCacheDir: box.home, recovery: new MemoryJournal(), emit: (e) => events.push(e) })
  await ws.locate()
  api = createHandlers(ws, store, { chooseFolder: () => Promise.resolve(null), chooseExecutable: () => Promise.resolve(null), savePatch: () => Promise.resolve(null), openPatch: () => Promise.resolve(null), copy: () => undefined, applyTheme: () => undefined, trash: () => Promise.reject(new Error('sin papelera')), reveal: () => undefined, allowClose: () => undefined, version: '0', platform: 'x' })
})
afterEach(() => { ws.dispose(); box?.dispose() })

async function open(folder: string): Promise<RepoSnapshot> {
  let r = await ws.request(folder)
  if (r.status === 'trust') r = await ws.confirmTrust(r.requestId)
  if (r.status !== 'open') throw new Error(r.status)
  return r.snapshot
}
const ctx = (s: RepoSnapshot): { repoId: string; generation: number } => ({ repoId: s.repoId, generation: s.generation })
/** Dos proyectos con el mismo nombre de carpeta y el mismo archivo, en rutas distintas. */
function twins(): [string, string] {
  return ['uno', 'dos'].map((n) => {
    const d = box.init(`${n}/tienda`); box.put(d, 'f.txt', `${n}\n`); box.commitAll(d, n); box.put(d, 'f.txt', `${n} editado\n`)
    return d
  }) as [string, string]
}

describe('una pestaña por raíz física', () => {
  it('recientes, subcarpeta y alias llevan a la misma sesión', async () => {
    const [a] = twins(); mkdirSync(join(a, 'src/dentro'), { recursive: true })
    const first = await open(a)
    expect((await open(join(a, 'src/dentro'))).repoId).toBe(first.repoId)
    expect(await ws.openRecent(store.recents()[0]!.id)).toMatchObject({ status: 'open', snapshot: { repoId: first.repoId } })
    if (!windows) { symlinkSync(a, join(box.base, 'alias')); expect((await open(join(box.base, 'alias'))).repoId).toBe(first.repoId) }
    expect(await Promise.all([open(a), open(a)]).then((r) => new Set(r.map((s) => s.repoId)).size)).toBe(1)
    expect(ws.openCount).toBe(1)
  })
  it('dos aperturas simultáneas de una carpeta ya conocida dejan una sola sesión', async () => {
    const [a] = twins(); ws.closeSession((await open(a)).repoId)
    const both = await Promise.all([open(a), open(a)])
    expect(both[0].repoId).toBe(both[1].repoId)
    expect(ws.openCount).toBe(1)
  })
  it('dos worktrees son dos pestañas que comparten la cola de escrituras', async () => {
    const [a] = twins(); const linked = join(box.base, 'enlazado'); box.git(a, 'worktree', 'add', '-q', '-b', 'otra', linked)
    const main = await open(a); const other = await open(linked)
    expect(other.repoId).not.toBe(main.repoId)
    expect(other).toMatchObject({ linkedWorktree: true, head: { branch: 'otra' } })
    const [one, two] = [ws.session(main.repoId), ws.session(other.repoId)]
    expect(one.repo.commonDir).toBe(two.repo.commonDir)
    // Se lanzan a la vez: van en fila y ninguna ve el índice de la otra.
    box.put(linked, 'f.txt', 'en el enlazado\n'); const fresh = await two.refresh()
    await Promise.all([api.stage(ctx(main), [main.files[0]!.id], false), api.stage(ctx(fresh), [fresh.files[0]!.id], false)])
    expect(box.git(a, 'show', ':f.txt')).toBe('uno editado\n')
    expect(box.git(linked, 'show', ':f.txt')).toBe('en el enlazado\n')
  })
  it('una carpeta sustituida no hereda la sesión, la confianza ni el permiso de IA', async () => {
    const [a] = twins(); const first = await open(a)
    api.aiConfigure(first.repoId, { engine: 'anthropic' })
    expect(api.aiState(first.repoId)).toMatchObject({ engine: 'anthropic' })
    renameSync(a, `${a}-antes`); mkdirSync(a); box.git(a, 'init', '-q'); box.put(a, 'f.txt', 'otro proyecto\n')
    expect((await failure(ws.session(first.repoId).refresh())).code).toBe('REPO_REPLACED')
    expect((await failure(Promise.resolve().then(() => api.stage(ctx(first), [first.files[0]!.id], false)))).code).toBe('REPO_REPLACED')
    expect(box.git(a, 'ls-files')).toBe('')
    expect(await ws.request(a)).toMatchObject({ status: 'trust', reason: 'moved' })
    const second = await open(a)
    expect(second.repoId).not.toBe(first.repoId)
    expect(api.aiState(second.repoId)).toMatchObject({ engine: 'local' })
  })
  it('recrear solo .git en la misma carpeta también es otro repositorio', async () => {
    const [a] = twins(); const first = await open(a)
    renameSync(join(a, '.git'), join(box.base, 'git-antes')); box.git(a, 'init', '-q')
    expect((await failure(ws.session(first.repoId).refresh())).code).toBe('REPO_REPLACED')
    rmSync(join(a, '.git'), { recursive: true }); renameSync(join(box.base, 'git-antes'), join(a, '.git'))
    expect((await ws.session(first.repoId).refresh()).repoId).toBe(first.repoId)
  })
  it('las preferencias de RC1 se conservan: confianza e IA por ruta pasan a identidad', async () => {
    const [a] = twins(); await open(a); const { id } = store.recents()[0]!
    const legacy = store.get().recents[0]!.trust!.split(':').slice(0, 2).join(':')
    store.update((d) => ({ ...d, recents: d.recents.map((r) => ({ ...r, trust: legacy })), ai: { ...d.ai, repositories: [a, '/no/está'] as never } }))
    await store.settled()
    const migrated = new PreferenceStore(join(box.base, 'datos'))
    expect(migrated.recovered).toBe(false)
    expect(migrated.get().ai.repositories).toEqual([{ root: a, identity: legacy }])
    ws.dispose()
    ws = new Workspace({ store: migrated, env: { ...box.env, PATH: process.env['PATH'] }, neutralDir: box.home, policy: { allowLocal: true }, aiTransport: ai, openExternal: () => undefined, taskCacheDir: box.home, recovery: new MemoryJournal(), emit: () => undefined })
    await ws.locate()
    const r = await ws.openRecent(id)
    if (r.status !== 'open') throw new Error(r.status)
    expect(ws.assistant.state(ws.session(r.snapshot.repoId)).engine).toBe('anthropic')
    expect(migrated.get().recents[0]!.trust).toContain('|')
  })
})

describe('aislamiento entre pestañas', () => {
  it('cada petición actúa sobre el repositorio que nombra, esté a la vista o no', async () => {
    const [a, b] = twins(); const A = await open(a); const B = await open(b)
    api.activateRepository(B.repoId)
    await api.stage(ctx(A), [A.files[0]!.id], false)
    expect(box.git(a, 'status', '--short')).toBe('M  f.txt\n')
    expect(box.git(b, 'status', '--short')).toBe(' M f.txt\n')
    // Los identificadores de fila coinciden: lo que distingue es el repositorio.
    expect(A.files[0]!.id).toBe(B.files[0]!.id)
    expect((await failure(Promise.resolve().then(() => api.stage({ repoId: 'otro', generation: 1 }, ['f1'], false)))).code).toBe('STALE_STATE')
    const now = events.filter((e) => e.type === 'snapshot').at(-1)
    expect(now).toMatchObject({ snapshot: { repoId: A.repoId } })
  })
  it('un plan de envío no se puede confirmar desde otra pestaña', async () => {
    const [a, b] = twins(); const bare = join(box.base, 'r.git'); box.git(box.base, 'init', '-q', '--bare', bare)
    for (const d of [a, b]) box.git(d, 'remote', 'add', 'origin', bare)
    const A = await open(a); const B = await open(b)
    const plan = await api.planPush(ctx(A), null, null)
    expect((await failure(Promise.resolve().then(() => api.confirmPush(B.repoId, plan.planId, 'op')))).code).toBe('STALE_STATE')
    expect(box.git(bare, 'for-each-ref')).toBe('')
  })
  it('cerrar una pestaña no toca las demás ni sus vistas previas de IA', async () => {
    const [a, b] = twins(); const A = await open(a); const B = await open(b)
    for (const s of [A, B]) { api.aiConfigure(s.repoId, { engine: 'anthropic' }); await api.stage(ctx(s), [s.files[0]!.id], false) }
    api.aiSetKey(null, 'sk-ant-ficticia-0123456789')
    const [pa, pb] = [await api.previewMessage(ctx(ws.session(A.repoId).snapshot), 'es'), await api.previewMessage(ctx(ws.session(B.repoId).snapshot), 'es')]
    let release = (): void => undefined
    const gate = new Promise<void>((r) => { release = r })
    ai = async (_u, init) => { await gate; if (init.signal?.aborted) throw new Error('aborted'); return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ subject: 'de A', body: '' }) }] }) }
    const slow = api.generateMessage(pa.previewId) as Promise<{ subject: string }>
    const closed = failure(api.generateMessage(pb.previewId) as Promise<unknown>)
    await new Promise((r) => setTimeout(r, 150))
    api.closeRepository(B.repoId)
    release()
    expect((await slow).subject).toBe('de A')
    expect((await closed).code).toBe('CANCELLED')
    expect((await failure(Promise.resolve().then(() => api.refresh(B.repoId)))).code).toBe('STALE_STATE')
    expect((await api.refresh(A.repoId)).repoId).toBe(A.repoId)
  })
  it('en segundo plano no sondea ni mantiene procesos, y al volver se relee', async () => {
    const [a, b] = twins()
    // Historial largo: el `git log` se queda detenido con la tubería llena.
    box.gitInput(a, Array.from({ length: 6000 }, (_, i) => `commit refs/heads/larga\nmark :${i + 1}\ncommitter P <p@x> ${1_700_000_000 + i} +0000\ndata <<F\nc${i} ${'x'.repeat(80)}\nF\n${i ? `from :${i}\n` : ''}\n`).join(''), 'fast-import', '--quiet')
    const A = await open(a); const B = await open(b); const runner = ws.session(A.repoId).runner
    api.activateRepository(A.repoId); await ws.session(A.repoId).refresh()
    const page = await api.historyStart(ctx(ws.session(A.repoId).snapshot))
    expect(page.done).toBe(false)
    expect(runner.activeCount).toBeGreaterThan(0)
    api.activateRepository(B.repoId)
    await expect.poll(() => runner.activeCount, { timeout: 4000 }).toBe(0)
    events.length = 0
    box.put(a, 'nuevo.txt', 'x\n')
    await new Promise((r) => setTimeout(r, 300))
    expect(events.filter((e) => e.type === 'snapshot' && e.snapshot.repoId === A.repoId)).toEqual([])
    api.activateRepository(A.repoId)
    await expect.poll(() => events.some((e) => e.type === 'snapshot' && e.snapshot.repoId === A.repoId && e.snapshot.files.some((f) => f.path === 'nuevo.txt'))).toBe(true)
    // El historial sigue por donde iba.
    const next = await api.historyNext(A.repoId, page.cursor)
    expect(next.rows[0]!.subject.startsWith(`c${5999 - page.rows.filter((r) => /^c\d/.test(r.subject)).length} `)).toBe(true)
  })
  it('abrir y cerrar muchas veces no deja sesiones ni procesos', async () => {
    const [a, b] = twins()
    for (let i = 0; i < 12; i++) {
      const s = await open(i % 2 ? a : b); api.activateRepository(s.repoId); await api.historyStart(ctx(s)); api.closeRepository(s.repoId)
    }
    expect(ws.openCount).toBe(0)
    const s = await open(a)
    await expect.poll(() => ws.session(s.repoId).runner.activeCount).toBe(0)
  })
})
