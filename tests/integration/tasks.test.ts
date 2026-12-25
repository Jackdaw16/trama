import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AzureSource, SourceView, SpaceDraft, StartTarget, TaskList, TaskQuery, TaskRow, TaskSetup, TaskSource } from '../../src/shared/types'
import { AppError } from '../../src/main/git/app-error'
import type { RepoSession } from '../../src/main/git/session'
import { GithubCli } from '../../src/main/github/cli'
import { githubSlug } from '../../src/main/github/slug'
import { PreferenceStore } from '../../src/main/preferences/store'
import { AzureCli, buildAzEnv, locateAz } from '../../src/main/tasks/az'
import { azureRepo } from '../../src/main/tasks/azure-remote'
import { TaskCache } from '../../src/main/tasks/cache'
import { GithubTasks } from '../../src/main/tasks/github'
import { Tasks } from '../../src/main/tasks/service'
import { createSandbox, failure as failed, windows, type Sandbox } from '../fixtures/harness'
import { ANA, AZ_FAKE, GH_FAKE, JsonWorld, azureWorld, worldFile, type FakeAzure, type FakeGithub } from '../fixtures/tareas'

/** Dos proveedores simulados en el límite del proceso: Trama lanza `gh` y `az` de mentira con los argumentos de verdad. */
interface GhCall { args: string[]; input: Record<string, unknown> | null }
interface AzCall { args: string[]; words: string; opt: Record<string, string | string[] | true>; body: unknown; inFile: { path: string; mode: string } | null; cwd: string; env: Record<string, string> }

let box: Sandbox; let hub: JsonWorld<FakeGithub>; let az: JsonWorld<FakeAzure>; let store: PreferenceStore; let tasks: Tasks; let cacheDir: string
let installed: { gh: boolean; az: 'ready' | 'missing' | 'unsafe' }; let opened: string[]; let words: (title: string) => Promise<string | null>
const urls = new Map<string, string>()
const failure = (run: () => unknown): Promise<AppError> => failed(Promise.resolve().then(run))
const now = (): AbortSignal => new AbortController().signal

function build(): Tasks {
  const gh = new GithubCli({ env: { ...box.env, GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, neutralDir: box.home, locate: () => (installed.gh ? { file: process.execPath, prefix: [GH_FAKE, hub.file] } : null) })
  const cli = new AzureCli({ env: { ...box.env, GIT_DIR: '/otro', ANTHROPIC_API_KEY: 'x', GH_TOKEN: 'x', AZURE_DEVOPS_EXT_PAT: undefined }, neutralDir: box.home, locate: () => (installed.az === 'ready' ? { state: 'ready', launcher: { file: process.execPath, prefix: [AZ_FAKE, az.file] } } : { state: installed.az }) })
  return new Tasks({
    store, github: new GithubTasks(gh), azure: cli, cache: new TaskCache(cacheDir), sessions: () => box.sessions, openExternal: (u) => opened.push(u), words: (title) => words(title),
    readers: { slugOf: (url) => githubSlug(urls.get(url) ?? url), azureOf: (url) => azureRepo(urls.get(url) ?? url) }
  })
}
beforeEach(async () => {
  box = await createSandbox(); urls.clear(); opened = []; installed = { gh: true, az: 'ready' }; words = () => Promise.resolve(null)
  hub = new JsonWorld<FakeGithub>(worldFile(box.base, 'github'), { login: 'ada-dev', repos: {}, pulls: [], issues: [], next: 900, mode: '' })
  az = new JsonWorld(worldFile(box.base, 'azure'), azureWorld())
  store = new PreferenceStore(join(box.base, 'datos')); cacheDir = join(box.base, 'tareas'); tasks = build()
})
afterEach(async () => { await store.settled(); box?.dispose() })

/** Un repositorio con su remoto bare, que responde por la dirección que se le diga. */
async function repo(name: string, url: string): Promise<{ dir: string; bare: string; session: RepoSession }> {
  const dir = box.init(name); const bare = box.init(`${name}.git`, '--bare'); urls.set(bare, url)
  box.git(dir, 'remote', 'add', 'origin', bare); box.put(dir, 'a.txt', '1\n'); box.commitAll(dir, 'base'); box.git(dir, 'push', '-q', '-u', 'origin', 'main')
  return { dir, bare, session: await box.open(dir) }
}
const board = (extra: Partial<AzureSource> = {}): AzureSource => ({ provider: 'azure', org: 'contoso', project: 'Comisiones', stableId: null, team: null, areas: [], query: null, ...extra })
const issuesOf = (slug: string): TaskSource => ({ provider: 'github', repo: slug, stableId: null })
async function space(s: RepoSession, sources: TaskSource[], draft: Partial<SpaceDraft> = {}): Promise<TaskSetup> {
  const { space: own } = await tasks.setup(s.id)
  return tasks.saveSpace(s.id, { id: own.id, name: 'Empresa', repos: own.repos.filter((r) => r.member).map((r) => r.id), sources, ...draft })
}
const Q: TaskQuery = { scope: 'space', state: 'open', pages: 1 }
const list = (s: RepoSession, q: Partial<TaskQuery> = {}, from: 'remote' | 'cache' = 'remote', signal = now()): Promise<TaskList> => tasks.list(s.id, { ...Q, ...q }, from, signal)
const refs = (l: TaskList): string[] => l.rows.map((r) => r.ref)
const azCalls = (name?: string): AzCall[] => az.calls<AzCall>().filter((c) => !name || c.words === name)
const only = (setup: TaskSetup): SourceView => setup.space.sources[0]!
const target = (s: RepoSession, name: string, extra: Partial<StartTarget> = {}): StartTarget => ({ repoId: s.id, mode: 'create', base: 'refs/heads/main', name, switchTo: false, ...extra })

/** Empresa: API, web y worker en Azure Repos con un tablero común. Trama: código e issues en GitHub. */
async function company(): Promise<{ api: RepoSession; web: RepoSession; worker: RepoSession; trama: RepoSession }> {
  const at = (name: string): string => `https://contoso@dev.azure.com/contoso/Comisiones/_git/${name}`
  const [api, web, worker, trama] = [await repo('api', at('api')), await repo('web', at('web')), await repo('worker', 'git@ssh.dev.azure.com:v3/contoso/Comisiones/worker'), await repo('trama', 'https://github.com/ada-dev/trama.git')]
  hub.set((h) => {
    h.repos['ada-dev/trama'] = { dir: trama.bare, id: 77 }
    h.issues.push({ repo: 'ada-dev/trama', number: 12, title: 'El diff se corta al final', state: 'open', assignees: ['ada-dev'], labels: ['bug'], body: 'Pasa con archivos sin salto final.' }, { repo: 'ada-dev/trama', number: 13, title: 'Una PR, no una tarea', state: 'open', pull_request: true }, { repo: 'ada-dev/trama', number: 14, title: 'Atajo para buscar', state: 'open' }, { repo: 'ada-dev/trama', number: 9, title: 'Ya cerrada', state: 'closed', state_reason: 'not_planned' })
  })
  const setup = await tasks.setup(api.session.id)
  await space(api.session, [board({ team: 'Equipo Núcleo', areas: [{ path: 'Comisiones\\Núcleo', children: true }] })], { repos: setup.space.repos.filter((r) => ['api', 'web', 'worker'].includes(r.name)).map((r) => r.id) })
  await space(trama.session, [issuesOf('ada-dev/trama')], { name: 'Personal' })
  return { api: api.session, web: web.session, worker: worker.session, trama: trama.session }
}

describe('orígenes y espacios', () => {
  it('reconoce Azure Repos por HTTPS y SSH, y no adivina lo demás', () => {
    const own = { org: 'contoso', project: 'Mi Proyecto', repo: 'api' }
    for (const url of ['https://dev.azure.com/contoso/Mi%20Proyecto/_git/api', 'https://contoso@dev.azure.com/contoso/Mi%20Proyecto/_git/api', 'https://contoso.visualstudio.com/Mi%20Proyecto/_git/api', 'https://contoso.visualstudio.com/DefaultCollection/Mi%20Proyecto/_git/api', 'git@ssh.dev.azure.com:v3/contoso/Mi%20Proyecto/api', 'ssh://git@ssh.dev.azure.com:22/v3/contoso/Mi%20Proyecto/api', 'contoso@vs-ssh.visualstudio.com:v3/contoso/Mi%20Proyecto/api']) expect(azureRepo(url), url).toEqual(own)
    expect(azureRepo('https://dev.azure.com/contoso/_git/api')).toEqual({ org: 'contoso', project: 'api', repo: 'api' })
    for (const url of ['https://dev.azure.com/contoso/api', 'https://dev.azure.com.malo.example/contoso/p/_git/api', 'https://azure.example/contoso/p/_git/api', 'https://dev.azure.com/contoso/%40p/_git/api', 'https://dev.azure.com/con%2Ftoso/p/_git/api', 'https://dev.azure.com/contoso/p/_git/api?x=1', 'https://dev.azure.com/contoso/%ZZ/_git/api', 'git@ssh.dev.azure.com:v3/contoso/api', '/srv/dev.azure.com/a/_git/b', '']) expect(azureRepo(url), url).toBeNull()
  })
  it('sin configurar no pregunta nada: enseña lo que dicen los remotos y deja elegir', async () => {
    const { session, dir } = await repo('fork', 'git@github.com:ada-dev/tienda.git')
    const up = box.init('up.git', '--bare'); urls.set(up, 'https://github.com/acme/tienda.git'); box.git(dir, 'remote', 'add', 'upstream', up)
    const work = box.init('work.git', '--bare'); urls.set(work, 'https://dev.azure.com/contoso/Comisiones/_git/tienda'); box.git(dir, 'remote', 'add', 'empresa', work)
    const { space: own, candidates } = await tasks.setup(session.id)
    expect(own).toMatchObject({ id: null, sources: [] }); expect(own.repos.filter((r) => r.member).map((r) => r.name)).toEqual(['fork'])
    expect(candidates.map((c) => [c.remote, c.label])).toEqual([['upstream', 'acme/tienda'], ['empresa', 'contoso / Comisiones'], ['origin', 'ada-dev/tienda']])
    expect(await list(session)).toEqual({ rows: [], sources: [] })
    expect(hub.calls()).toEqual([]); expect(az.calls()).toEqual([])
  })
  it('tres repositorios con el mismo tablero hacen una sola pregunta y la tarea sale una vez', async () => {
    const { api, web, worker, trama } = await company()
    for (const s of [api, web, worker]) {
      const before = azCalls('boards query').length
      const l = await list(s)
      expect(refs(l)).toEqual(['AB#4521', 'AB#4522']); expect(azCalls('boards query').length - before).toBe(1)
      expect(l.sources).toMatchObject([{ label: 'contoso / Comisiones · Equipo Núcleo', from: 'remote', account: ANA, error: null }])
    }
    const own = await list(trama)
    expect(refs(own)).toEqual(['ada-dev/trama#14', 'ada-dev/trama#12'])
    expect(own.rows[1]).toMatchObject({ provider: 'github', state: 'Open', open: true, people: ['ada-dev'], mine: true, place: 'ada-dev/trama' })
    // Mis tareas junta los dos espacios y no repite.
    const mine = await list(trama, { scope: 'mine' })
    expect(refs(mine).sort()).toEqual(['AB#4521', 'ada-dev/trama#12']); expect(mine.sources).toHaveLength(2)
  })
  it('el código en GitHub puede tener sus tareas en Azure, y un repositorio está en un solo espacio', async () => {
    const { session } = await repo('tienda', 'https://github.com/acme/tienda.git')
    const first = await space(session, [board()])
    expect((await list(session)).rows.map((r) => r.provider)).toEqual(['azure', 'azure', 'azure'])
    const other = await repo('otro', 'https://github.com/acme/otro.git')
    const second = await space(other.session, [issuesOf('acme/otro')], { name: 'Otro' })
    expect(second.others.map((o) => o.name)).toEqual(['Empresa'])
    const joined = await tasks.joinSpace(other.session.id, first.space.id!)
    expect(joined.space).toMatchObject({ id: first.space.id, name: 'Empresa' }); expect(joined.others).toEqual([])
    expect(store.get().tasks.spaces).toHaveLength(1)
    await tasks.removeSpace(session.id, first.space.id!); expect(store.get().tasks.spaces).toEqual([])
  })
  it('las asociaciones quedan en el perfil, sobreviven a reabrir y no tocan los repositorios', async () => {
    const { api } = await company(); const before = box.git(api.repo.root, 'status', '--porcelain', '--ignored') + box.git(api.repo.root, 'config', '--local', '--list')
    await store.settled()
    const again = new PreferenceStore(join(box.base, 'datos')); expect(again.get().tasks.spaces.map((s) => [s.name, s.repos.length])).toEqual([['Empresa', 3], ['Personal', 1]])
    expect(box.git(api.repo.root, 'status', '--porcelain', '--ignored') + box.git(api.repo.root, 'config', '--local', '--list')).toBe(before)
    // Un archivo de una versión anterior, sin tareas, se abre igual.
    const file = join(box.base, 'datos/preferences.json'); const { tasks: gone, ...rest } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; expect(gone).toBeDefined()
    writeFileSync(file, JSON.stringify(rest)); expect(new PreferenceStore(join(box.base, 'datos')).get().tasks).toEqual({ spaces: [], links: [] })
  })
  it('un repositorio borrado y creado de nuevo con el mismo nombre no hereda la asociación', async () => {
    const { trama } = await company(); await list(trama)
    hub.set((h) => { h.repos['ada-dev/trama']!.id = 78 })
    expect((await build().list(trama.id, Q, 'remote', now())).sources[0]).toMatchObject({ from: 'none', count: 0, error: { code: 'REPO_REPLACED' } })
  })
  it('renombrado en GitHub, sigue siendo el mismo y se dice', async () => {
    const { trama } = await company(); const [before] = (await list(trama)).rows
    hub.set((h) => { h.repos['ada-dev/trama']!.name = 'ada-dev/telar' })
    const after = await build().list(trama.id, Q, 'remote', now())
    expect(after.sources[0]).toMatchObject({ note: 'ada-dev/trama se llama ahora ada-dev/telar.', error: null }); expect(after.rows[0]!.key).toBe(before!.key)
  })
})

describe('Azure con su propio proceso', () => {
  it('los estados terminados salen de su categoría, no de su nombre', async () => {
    const { session } = await repo('api', 'https://dev.azure.com/contoso/Comisiones/_git/api'); await space(session, [board()])
    expect((await list(session)).rows.map((r) => [r.ref, r.state, r.open])).toEqual([['AB#4521', 'En curso', true], ['AB#4522', 'Nueva', true], ['AB#4600', 'Nueva', true]])
    expect(refs(await list(session, { state: 'closed' }))).toEqual(['AB#4400']); expect((await list(session, { state: 'all' })).rows).toHaveLength(4)
    az.set((a) => { a.mode = 'sin tipos' })
    const blind = await build().list(session.id, Q, 'remote', now())
    expect(blind.rows).toHaveLength(4); expect(blind.rows.every((r) => r.open === null)).toBe(true); expect(blind.sources[0]!.note).toContain('se enseñan todas')
  })
  it('equipo y consulta guardada acotan; lo que falte en la consulta se pide aparte', async () => {
    const { session } = await repo('api', 'https://dev.azure.com/contoso/Comisiones/_git/api')
    expect((await tasks.azureOptions('projects', 'contoso', null, now())).map((p) => p.name)).toEqual(['Comisiones', "L'Atelier"])
    expect((await tasks.azureOptions('teams', 'contoso', 'Comisiones', now())).map((p) => p.name)).toEqual(['Equipo Núcleo', 'Equipo Web'])
    // Las de árbol no se ofrecen: `az` no sabe leerlas.
    const queries = await tasks.azureOptions('queries', 'contoso', 'Comisiones', now()); expect(queries.map((q) => q.name)).toEqual(['Shared Queries/Para esta semana'])
    const areas = await tasks.azureAreas('contoso', 'Comisiones', 'Equipo Web', now()); expect(areas).toEqual([{ path: 'Comisiones\\Web', children: false }])
    await space(session, [board({ team: 'Equipo Web', areas })]); expect(refs(await list(session))).toEqual(['AB#4600'])
    az.set((a) => { a.orgs['contoso']!.queries![0]!.columns = ['System.Id'] })
    await space(session, [board({ query: queries[0]! })])
    const l = await list(session); expect(l.rows.map((r) => r.title)).toEqual(['Cálculo de comisiones por tramo', 'Rediseño del menú']); expect(refs(await list(session, { scope: 'mine' }))).toEqual(['AB#4521'])
    expect(await failure(() => tasks.azureOptions('projects', '../x', null, now()))).toMatchObject({ code: 'BAD_REQUEST' })
  })
  it('un nombre con comilla no rompe la consulta y ningún argumento puede leer un archivo', async () => {
    const { session } = await repo('api', 'https://dev.azure.com/contoso/Comisiones/_git/api'); await space(session, [board({ project: "L'Atelier" })])
    az.set((a) => { a.orgs['contoso']!.items.push({ id: 7, title: 'Con comilla', type: 'Historia', state: 'Nueva', project: "L'Atelier" }) })
    expect(refs(await list(session))).toEqual(['AB#7']); expect(azCalls('boards query').at(-1)!.opt['wiql']).toContain("[System.TeamProject] = 'L''Atelier'")
    for (const project of ['@/etc/passwd', '-x', 'a/b', ' ', 'x\n']) expect(await failure(() => space(session, [board({ project })])), project).toMatchObject({ code: 'BAD_REQUEST' })
    const cli = new AzureCli({ env: box.env, neutralDir: box.home, locate: () => ({ state: 'ready', launcher: { file: process.execPath, prefix: [AZ_FAKE, az.file] } }) })
    for (const value of ['@/etc/passwd', 'a=@/etc/passwd']) expect(await failure(() => cli.ask('contoso', ['boards', 'query'], [['wiql', value]])), value).toMatchObject({ code: 'BAD_REQUEST' })
    expect(await failure(() => cli.invoke('contoso', { area: 'wit', resource: 'comments', route: { project: '@/etc/passwd' }, version: '7.1' }))).toMatchObject({ code: 'BAD_REQUEST' })
  })
  it('cada orden nombra su organización, no detecta nada y no arrastra secretos ni variables de Git', async () => {
    const { api } = await company(); await list(api); const source = only(await tasks.setup(api.id)).id
    await tasks.create(source, { type: 'Historia', title: '@secreto ; rm -rf $HOME "ñ"', body: 'línea 1\n<b>línea 2</b>', mine: true, fields: {} }, 'i1', now())
    const calls = azCalls(); const remote = calls.filter((c) => !/^(extension|account) list$/.test(c.words))
    expect(remote.length).toBeGreaterThan(3); expect(remote.every((c) => c.opt['org'] === 'https://dev.azure.com/contoso' && c.opt['detect'] === 'false' && c.cwd === box.home)).toBe(true)
    expect(calls[0]!.env).toMatchObject({ AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no', AZURE_CORE_COLLECT_TELEMETRY: 'false' }); expect(Object.keys(calls[0]!.env).filter((k) => /^(GIT_|GH_|ANTHROPIC)/.test(k))).toEqual([])
    // El texto va en un archivo privado que ya no existe. Nada de él está en los argumentos.
    const made = calls.find((c) => c.inFile)!; expect(calls.flatMap((c) => c.args).join(' ')).not.toMatch(/secreto|línea/); expect(existsSync(made.inFile!.path)).toBe(false); expect(readdirSync(box.home).filter((f) => f.startsWith('az-'))).toEqual([])
    if (!windows) expect(made.inFile!.mode).toBe('600')
    // Si Trama muere a mitad, lo borra al volver a abrir.
    box.put(box.home, 'az-Ab12Cd/cuerpo.json', '{}'); build(); expect(existsSync(join(box.home, 'az-Ab12Cd'))).toBe(false)
    expect(az.load().orgs['contoso']!.items.at(-1)).toMatchObject({ title: '@secreto ; rm -rf $HOME "ñ"', description: 'línea 1<br>&lt;b&gt;línea 2&lt;/b&gt;', area: 'Comisiones\\Núcleo', who: ANA })
  })
  it('en Windows se lanza el Python de `az.cmd`, nunca el guion', () => {
    const has = (...files: string[]) => (p: string): boolean => files.includes(p)
    const msi = 'C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2'
    expect(locateAz({ Path: `C:\\x;"${msi}\\wbin"` }, 'win32', has(`${msi}\\wbin\\az.cmd`, `${msi}\\python.exe`))).toEqual({ state: 'ready', launcher: { file: `${msi}\\python.exe`, prefix: ['-X', 'utf8', '-IBm', 'azure.cli'], env: { AZ_INSTALLER: 'MSI' } } })
    expect(locateAz({ ProgramFiles: 'C:\\Program Files' }, 'win32', has(`${msi}\\wbin\\az.cmd`, `${msi}\\python.exe`)).state).toBe('ready')
    expect(locateAz({ PATH: 'C:\\venv\\Scripts' }, 'win32', has('C:\\venv\\Scripts\\az.bat', 'C:\\venv\\Scripts\\python.exe'))).toMatchObject({ launcher: { prefix: ['-X', 'utf8', '-m', 'azure.cli'] } })
    expect(locateAz({ PATH: 'C:\\raro' }, 'win32', has('C:\\raro\\az.cmd')).state).toBe('unsafe'); expect(locateAz({ PATH: '.;relativa' }, 'win32', () => true).state).toBe('missing')
    expect(locateAz({ PATH: 'bin:/opt/az/bin' }, 'linux', has('/opt/az/bin/az', 'bin/az'))).toMatchObject({ launcher: { file: '/opt/az/bin/az' } }); expect(locateAz({ PATH: '' }, 'darwin', () => false).state).toBe('missing')
    expect(buildAzEnv({ PATH: '/x', AZURE_DEVOPS_EXT_PAT: 'p', GH_TOKEN: 't', PYTHONPATH: '/m' })).toMatchObject({ PATH: '/x', AZURE_DEVOPS_EXT_PAT: 'p' }); expect(buildAzEnv({ GH_TOKEN: 't', PYTHONPATH: '/m' })).not.toHaveProperty('PYTHONPATH')
  })
})

describe('cuando algo falla', () => {
  it('sin CLI, sin extensión o sin sesión dice qué falta, y lo demás sigue', async () => {
    const { session } = await repo('mixto', 'https://github.com/acme/mixto.git')
    hub.set((h) => { h.repos['acme/mixto'] = { dir: '', id: 5 }; h.issues.push({ repo: 'acme/mixto', number: 1, title: 'x', state: 'open' }) })
    await space(session, [issuesOf('acme/mixto'), board()])
    const seen = async (): Promise<unknown[]> => { tasks = build(); return (await list(session)).sources.map((s) => s.error?.hint ?? s.from) }
    expect(await seen()).toEqual(['remote', 'remote'])
    installed.az = 'missing'; expect(await seen()).toEqual(['remote', 'az-missing']); installed.az = 'unsafe'; expect(await seen()).toEqual(['remote', 'az-unsafe']); installed.az = 'ready'
    az.set((a) => { a.extension = false }); expect(await seen()).toEqual(['remote', 'az-extension']); az.set((a) => { a.extension = true; a.logins = null }); expect(await seen()).toEqual(['remote', 'az-login'])
    hub.set((h) => { h.login = null }); expect(await seen()).toEqual(['gh-login', 'az-login']); installed.gh = false; expect(await seen()).toEqual(['gh-missing', 'az-login'])
    // Trama no ha instalado ni configurado nada por su cuenta.
    expect(azCalls().map((c) => c.words).filter((w) => /add|login|configure|set/.test(w))).toEqual([])
    tasks.guide('az-extension'); expect(opened).toEqual(['https://learn.microsoft.com/azure/devops/cli/'])
  })
  it('sin conexión enseña lo último con su fecha, deja crear ramas y no guarda escrituras para luego', async () => {
    const { api, trama } = await company(); const source = only(await tasks.setup(trama.id)).id
    const [row] = (await list(trama)).rows; await list(api)
    hub.set((h) => { h.mode = 'sin red' }); az.set((a) => { a.mode = 'sin red' }); tasks = build()
    const kept = await list(trama); expect(refs(kept)).toEqual(['ada-dev/trama#14', 'ada-dev/trama#12']); expect(kept.sources[0]).toMatchObject({ from: 'cache', account: 'ada-dev', error: { code: 'NETWORK', hint: null } }); expect(kept.sources[0]!.at).toBeGreaterThan(Date.now() - 60_000)
    expect((await list(api)).sources[0]).toMatchObject({ from: 'cache', count: 2 })
    // Otro alcance no se ha consultado nunca: no se inventa a partir de este.
    expect((await list(trama, { state: 'closed' })).sources[0]).toMatchObject({ from: 'none', count: 0 })
    const plan = await tasks.plan(row!.key, [target(trama, 'feature/14-atajo')]); await tasks.confirm(plan.planId, trama.id); expect(box.git(trama.repo.root, 'branch', '--list', 'feature/*')).toContain('feature/14-atajo')
    expect(await failure(() => tasks.comment(source, 14, 'hola', 'c1', now()))).toMatchObject({ code: 'NETWORK' })
    hub.set((h) => { h.mode = '' }); await list(trama); expect(hub.load().issues.find((i) => i.number === 14)!.comments ?? []).toEqual([])
  })
  it('la caché es de cada cuenta, cabe en pocos archivos y no guarda descripciones', async () => {
    const { trama } = await company(); await list(trama)
    const files = readdirSync(cacheDir); expect(files).toHaveLength(1); const text = readFileSync(join(cacheDir, files[0]!), 'utf8'); expect(text).toContain('El diff se corta'); expect(text).not.toContain('salto final')
    if (!windows) expect((statSync(join(cacheDir, files[0]!)).mode & 0o777).toString(8)).toBe('600')
    expect(refs(await list(trama, {}, 'cache'))).toHaveLength(2)
    hub.set((h) => { h.login = 'grace' }); expect(await list(trama, {}, 'cache')).toMatchObject({ rows: [], sources: [{ from: 'none', account: 'grace' }] })
    hub.set((h) => { h.mode = 'sin red' }); expect((await list(trama)).rows).toEqual([])
    // Con la sesión caducada tampoco: puede que esa persona ya no deba verlo.
    hub.set((h) => { h.login = null; h.mode = '' }); expect((await list(trama)).rows).toEqual([])
    tasks.clearCache(); expect(existsSync(cacheDir)).toBe(false)
  })
  it('con varias cuentas de Azure, o con el token de otra persona, no guarda nada', async () => {
    const { api } = await company(); az.set((a) => { a.logins = [ANA, 'otra@fabrikam.example'] })
    expect((await list(api)).sources[0]).toMatchObject({ from: 'remote', account: null, count: 2 }); expect(existsSync(cacheDir)).toBe(false)
    az.set((a) => { a.logins = ['otra@fabrikam.example']; a.orgs['contoso']!.yo = ANA }); tasks = build()
    expect((await list(api, { scope: 'mine' })).sources[0]).toMatchObject({ from: 'remote', account: null })
  })
  it('una cuenta sin acceso a una organización no afecta a la otra', async () => {
    const { session } = await repo('api', 'https://dev.azure.com/contoso/Comisiones/_git/api'); await space(session, [board(), board({ org: 'fabrikam', project: 'Tienda' })])
    az.set((a) => { a.orgs['fabrikam']!.veto = [ANA] })
    const l = await list(session); expect(l.sources.map((s) => s.error?.code ?? s.from)).toEqual(['remote', 'AZURE_AUTH']); expect(l.rows).toHaveLength(3)
  })
  it('pagina y dice que hay más', async () => {
    const { trama } = await company(); hub.set((h) => { for (let n = 100; n < 220; n++) h.issues.push({ repo: 'ada-dev/trama', number: n, title: `t${n}`, state: 'open' }) })
    const first = await list(trama); expect(first.rows).toHaveLength(50); expect(first.sources[0]!.more).toBe(true)
    const all = await list(trama, { pages: 3 }); expect(all.rows).toHaveLength(122); expect(all.sources[0]!.more).toBe(false)
    const { session } = await repo('grande', 'https://dev.azure.com/fabrikam/Tienda/_git/g'); await space(session, [board({ org: 'fabrikam', project: 'Tienda' })], { name: 'Grande' })
    az.set((a) => { for (let n = 10_000; n < 11_005; n++) a.orgs['fabrikam']!.items.push({ id: n, title: `t${n}`, type: 'Historia', state: 'Nueva', project: 'Tienda' }) })
    expect((await list(session)).sources[0]).toMatchObject({ count: 50, more: true, note: expect.stringContaining('1000 como mucho') as string })
  })
  it('cancelar corta la consulta y no deja nada a medias', async () => {
    const { trama } = await company(); hub.set((h) => { h.repos['ada-dev/trama']!.tarda = 8000 })
    const c = new AbortController(); const at = Date.now(); const late = failure(() => list(trama, {}, 'remote', c.signal)); setTimeout(() => c.abort(), 600)
    expect(await late).toMatchObject({ code: 'CANCELLED' }); expect(Date.now() - at).toBeLessThan(6000); expect(existsSync(cacheDir)).toBe(false)
  })
})

describe('dos organizaciones con el mismo número', () => {
  it('son dos tareas, con sus vínculos y sus escrituras aparte', async () => {
    const { session } = await repo('api', 'https://dev.azure.com/contoso/Comisiones/_git/api'); const { space: own } = await space(session, [board(), board({ org: 'fabrikam', project: 'Tienda' })])
    const l = await list(session, { scope: 'mine' }); const [b, a] = l.rows as [TaskRow, TaskRow]
    expect([a.ref, b.ref]).toEqual(['AB#4521', 'AB#4521']); expect(a.key).not.toBe(b.key); expect([a.place, b.place]).toEqual(['Comisiones', 'Tienda'])
    await tasks.confirm((await tasks.plan(a.key, [target(session, 'feature/4521-a')])).planId, session.id)
    const after = await list(session, { scope: 'mine' }); expect(after.rows.find((r) => r.key === a.key)!.links).toHaveLength(1); expect(after.rows.find((r) => r.key === b.key)!.links).toEqual([])
    await tasks.comment(own.sources[1]!.id, 4521, 'solo aquí', 'c', now()); az.load(); expect(az.data.orgs['fabrikam']!.items[0]!.comments).toHaveLength(1); expect(az.data.orgs['contoso']!.items[0]!.comments).toHaveLength(1)
  })
})

describe('leer y escribir en GitHub', () => {
  const open = async (): Promise<{ s: RepoSession; id: string }> => { const { trama } = await company(); const id = only(await tasks.setup(trama.id)).id; await list(trama); return { s: trama, id } }
  it('detalle, edición, estado y asignación, cada cosa por su lado', async () => {
    const { id } = await open(); let d = await tasks.detail(id, 12, now())
    expect(d).toMatchObject({ body: 'Pasa con archivos sin salto final.', richBody: false, account: 'ada-dev', moves: ['Closed', 'Closed as not planned'], can: { edit: true, comment: true, assign: true, move: true }, fields: [{ name: 'Autor', value: 'grace' }, { name: 'Etiquetas', value: 'bug' }] })
    await tasks.change(id, 12, d.revision, { kind: 'edit', title: ' Se corta ', body: 'Otro' }, now()); d = await tasks.detail(id, 12, now()); expect(d).toMatchObject({ row: { title: 'Se corta', state: 'Open' }, body: 'Otro' })
    await tasks.change(id, 12, d.revision, { kind: 'assign', me: false }, now()); d = await tasks.detail(id, 12, now()); expect(d.row).toMatchObject({ people: [], mine: false, state: 'Open' })
    await tasks.change(id, 12, d.revision, { kind: 'move', state: 'Closed as not planned' }, now()); expect((await tasks.detail(id, 12, now())).row).toMatchObject({ state: 'Closed as not planned', open: false, title: 'Se corta' })
    expect(await failure(() => tasks.detail(id, 13, now()))).toMatchObject({ code: 'NOT_FOUND' })
    // El texto va por la entrada, nunca en los argumentos.
    expect(hub.calls<GhCall>().flatMap((c) => c.args).join(' ')).not.toMatch(/Se corta|Otro/)
  })
  it('si alguien la ha cambiado, no la pisa', async () => {
    const { id } = await open(); const d = await tasks.detail(id, 12, now()); hub.set((h) => { Object.assign(h.issues[0]!, { title: 'De otra persona', updated_at: '2026-12-25T00:00:00Z' }) })
    expect(await failure(() => tasks.change(id, 12, d.revision, { kind: 'edit', title: 'x', body: 'y' }, now()))).toMatchObject({ code: 'TASK_CHANGED' }); expect(hub.load().issues[0]!.title).toBe('De otra persona')
  })
  it('sin permiso se ve antes de intentarlo, y un «sí» que no asigna no se cree', async () => {
    const { id } = await open(); hub.set((h) => { h.repos['ada-dev/trama']!.permissions = { pull: true } }); tasks = build()
    expect((await tasks.detail(id, 12, now())).can).toEqual({ edit: false, comment: true, assign: false, move: false })
    const d = await tasks.detail(id, 14, now()); expect(await failure(() => tasks.change(id, 14, d.revision, { kind: 'assign', me: true }, now()))).toMatchObject({ code: 'GITHUB_REJECTED' }); expect(await failure(() => tasks.change(id, 14, d.revision, { kind: 'move', state: 'Closed' }, now()))).toMatchObject({ code: 'GITHUB_REJECTED' })
    const made = await tasks.create(id, { type: null, title: 'Nueva', body: '', mine: true, fields: {} }, 'n1', now()); expect(made.notes).toEqual([expect.stringContaining('sin asignártela')])
    hub.set((h) => { h.issues[0]!.locked = true }); expect((await tasks.detail(id, 12, now())).can.comment).toBe(false)
  })
  it('una respuesta perdida no duplica: se pregunta, y reintentar no vuelve a crear', async () => {
    const { id } = await open(); const draft = { type: null, title: 'Única', body: 'cuerpo', mine: false, fields: {} }; const count = (): number => hub.load().issues.filter((i) => i.title === 'Única').length
    hub.set((h) => { h.mode = 'tarea se pierde' }); const made = await tasks.create(id, draft, 'uno', now()); expect(made.notes[0]).toContain('consta creada una sola vez'); expect(count()).toBe(1)
    hub.set((h) => { h.mode = '' }); expect(await tasks.create(id, draft, 'uno', now())).toEqual(made); expect(count()).toBe(1)
    // No llegó: se dice que no se sabe. El mismo intento mira antes de enviar.
    hub.set((h) => { h.mode = 'tarea sin crear'; h.issues = h.issues.filter((i) => i.title !== 'Única') }); expect(await failure(() => tasks.create(id, draft, 'dos', now()))).toMatchObject({ code: 'RESULT_UNKNOWN' }); expect(count()).toBe(0)
    hub.set((h) => { h.mode = '' }); await tasks.create(id, draft, 'dos', now()); await tasks.create(id, draft, 'dos', now()); expect(count()).toBe(1)
    hub.set((h) => { h.mode = 'comentario se pierde' }); await tasks.comment(id, 12, 'hola\n\n- a', 'c1', now()); hub.set((h) => { h.mode = '' }); await tasks.comment(id, 12, 'hola\n\n- a', 'c1', now()); expect(hub.load().issues[0]!.comments).toHaveLength(1)
    hub.set((h) => { h.mode = 'comentario sin llegar' }); expect(await failure(() => tasks.comment(id, 12, 'otro', 'c2', now()))).toMatchObject({ code: 'RESULT_UNKNOWN' }); hub.set((h) => { h.mode = '' }); await tasks.comment(id, 12, 'otro', 'c2', now()); expect(hub.load().issues[0]!.comments).toHaveLength(2)
  })
})

describe('leer y escribir en Azure Boards', () => {
  const open = async (): Promise<{ s: RepoSession; id: string }> => { const { api } = await company(); const id = only(await tasks.setup(api.id)).id; await list(api); return { s: api, id } }
  it('detalle como texto, con los estados a los que puede pasar', async () => {
    const { id } = await open(); const d = await tasks.detail(id, 4521, now())
    expect(d).toMatchObject({ body: 'Afecta a la API, a la web y al worker.\n\nEl tramo alto empieza en 10 000.', richBody: false, revision: '1', moves: ['Nueva', 'Lista para probar'], comments: [{ author: 'Luis Ejemplo', text: 'El redondeo es a dos decimales.' }], row: { type: 'Historia', people: ['Ana Prueba'], mine: true } })
    // Con formato de verdad no se edita desde aquí: se perdería.
    expect(await tasks.detail(id, 4600, now())).toMatchObject({ richBody: true, body: 'Con tabla y' })
  })
  it('editar y mover comprueban la revisión en el mismo paso; los demás campos no se tocan', async () => {
    const { id } = await open(); const d = await tasks.detail(id, 4521, now()); az.set((a) => { a.orgs['contoso']!.items[0]!.fields = { 'Microsoft.VSTS.Common.Priority': 2 } })
    await tasks.change(id, 4521, d.revision, { kind: 'move', state: 'Lista para probar' }, now())
    const batch = azCalls('devops invoke').at(-1)!; expect(batch.opt).toMatchObject({ area: 'wit', resource: 'batch', 'http-method': 'PATCH' }); expect(batch.body).toMatchObject([{ uri: '/_apis/wit/workitems/4521?api-version=7.1', body: [{ op: 'test', path: '/rev', value: 1 }, { path: '/fields/System.State', value: 'Lista para probar' }] }])
    expect(await failure(() => tasks.change(id, 4521, d.revision, { kind: 'edit', title: 'tarde', body: null }, now()))).toMatchObject({ code: 'TASK_CHANGED' })
    expect(await tasks.detail(id, 4521, now())).toMatchObject({ revision: '2', row: { title: 'Cálculo de comisiones por tramo', state: 'Lista para probar' }, fields: [{ name: 'Área' }, { name: 'Iteración' }, { name: 'Prioridad', value: '2' }] })
    az.set((a) => { a.mode = 'cambio se pierde' }); expect(await failure(() => tasks.change(id, 4521, '2', { kind: 'edit', title: 'Otra', body: 'a\nb' }, now()))).toMatchObject({ code: 'RESULT_UNKNOWN' }); az.set((a) => { a.mode = '' }); expect((await tasks.detail(id, 4521, now()))).toMatchObject({ row: { title: 'Otra' }, body: 'a\nb' })
  })
  it('asignar avisa si otra persona la cambia a la vez', async () => {
    const { id } = await open(); az.set((a) => { a.mode = 'cambia a la vez' }); expect((await tasks.change(id, 4522, '1', { kind: 'assign', me: true }, now())).notes).toEqual([expect.stringContaining('Alguien más')])
    az.set((a) => { a.mode = '' }); expect(await failure(() => tasks.change(id, 4522, '1', { kind: 'assign', me: false }, now()))).toMatchObject({ code: 'TASK_CHANGED' }); expect((await tasks.detail(id, 4522, now())).row.mine).toBe(true)
  })
  it('crear pregunta los campos obligatorios de cada tipo y no duplica si se pierde la respuesta', async () => {
    const { id } = await open(); const { types } = await tasks.types(id, now())
    expect(types).toEqual([{ name: 'Historia', required: [] }, { name: 'Bug', required: [{ id: 'Custom.Entorno', name: 'Entorno', help: 'Dónde se ha visto', options: ['Producción', 'Pruebas'] }] }])
    const draft = { type: 'Bug', title: "Falla l'informe", body: '', mine: false, fields: {} as Record<string, string> }
    expect(await failure(() => tasks.create(id, draft, 'a', now()))).toMatchObject({ code: 'AZURE_REJECTED', detail: expect.stringContaining('Entorno') as string })
    az.set((a) => { a.mode = 'tarea se pierde' }); const full = { ...draft, fields: { 'Custom.Entorno': 'Pruebas' } }; expect((await tasks.create(id, full, 'a', now())).notes[0]).toContain('una sola vez'); az.set((a) => { a.mode = '' }); await tasks.create(id, full, 'a', now())
    expect(az.load().orgs['contoso']!.items.filter((i) => i.title === draft.title)).toMatchObject([{ type: 'Bug', fields: { 'Custom.Entorno': 'Pruebas' }, area: 'Comisiones\\Núcleo' }])
    az.set((a) => { a.mode = 'comentario se pierde' }); await tasks.comment(id, 4521, 'uno <b>\ndos', 'c', now()); az.set((a) => { a.mode = '' }); await tasks.comment(id, 4521, 'uno <b>\ndos', 'c', now()); expect(az.load().orgs['contoso']!.items[0]!.comments!.map((c) => c.text)).toEqual([expect.any(String), 'uno &lt;b&gt;<br>dos'])
  })
  it('sin permiso lo dice Azure, y no queda nada hecho', async () => {
    const { id } = await open(); az.set((a) => { a.mode = 'sin permiso' })
    for (const act of [() => tasks.change(id, 4521, '1', { kind: 'move', state: 'Nueva' }, now()), () => tasks.change(id, 4521, '1', { kind: 'assign', me: false }, now()), () => tasks.comment(id, 4521, 'x', 'p1', now()), () => tasks.create(id, { type: 'Historia', title: 'x', body: '', mine: false, fields: {} }, 'p2', now())]) expect(await failure(act)).toMatchObject({ code: 'AZURE_REJECTED' })
    expect(az.load().orgs['contoso']!.items).toHaveLength(4)
  })
})

describe('empezar una tarea', () => {
  it('una rama por repositorio, cada una con su base, y sin tocar nada más', async () => {
    const { api, web, worker } = await company(); const [row] = (await list(api)).rows
    box.git(web.repo.root, 'branch', 'desarrollo'); box.put(web.repo.root, 'suelto.txt', 'x'); const before = azCalls().length
    const plan = await tasks.plan(row!.key, [target(api, 'feature/4521-calculo'), target(web, 'feature/4521-web', { base: 'refs/heads/desarrollo' }), target(worker, 'feature/4521-worker', { switchTo: true })])
    expect(plan.steps).toMatchObject([{ base: 'main', problem: null }, { base: 'desarrollo', problem: null, notes: ['Tus cambios sin confirmar se quedan donde están.'] }, { switchTo: true, problem: null }])
    expect(box.git(api.repo.root, 'branch')).not.toContain('4521')
    for (const s of plan.steps) await tasks.confirm(plan.planId, s.repoId)
    expect([api, web, worker].map((s) => box.git(s.repo.root, 'branch', '--show-current').trim())).toEqual(['main', 'main', 'feature/4521-worker'])
    const links = (await list(api)).rows.find((r) => r.key === row!.key)!.links; expect(links.map((l) => [l.repo, l.branch, l.base, l.exists])).toEqual([['api', 'feature/4521-calculo', 'main', true], ['web', 'feature/4521-web', 'desarrollo', true], ['worker', 'feature/4521-worker', 'main', true]])
    // Ni un push, ni un stash, ni una escritura en Azure.
    for (const s of [api, web, worker]) { expect(box.git(s.repo.root, 'ls-remote', '--heads', 'origin').trim().split('\n')).toHaveLength(1); expect(box.git(s.repo.root, 'stash', 'list')).toBe('') }
    expect(azCalls().slice(before).filter((c) => /update|add/.test(c.words) || /POST|PATCH/.test(String(c.opt['http-method'])))).toEqual([]); expect(az.load().orgs['contoso']!.items[0]).toMatchObject({ state: 'En curso' })
    expect(tasks.references(api.id, 'refs/heads/feature/4521-calculo')).toMatchObject([{ ref: 'AB#4521', mention: 'Tarea: AB#4521', closes: null }])
    tasks.unlink(links[0]!.id); expect(box.git(api.repo.root, 'branch')).toContain('feature/4521-calculo'); expect(tasks.references(api.id, 'refs/heads/feature/4521-calculo')).toEqual([])
  })
  it('si falla el segundo, el primero se queda y solo se repite lo pendiente', async () => {
    const { api, web } = await company(); const [row] = (await list(api)).rows
    const plan = await tasks.plan(row!.key, [target(api, 'feature/4521-a'), target(web, 'feature/4521-a')]); const first = await tasks.confirm(plan.planId, api.id)
    const lock = join(web.repo.root, '.git/refs/heads/feature'); writeFileSync(lock, 'no es una carpeta')
    expect(await failure(() => tasks.confirm(plan.planId, web.id))).toBeInstanceOf(AppError); expect(box.git(api.repo.root, 'branch')).toContain('feature/4521-a')
    rmSync(lock); const second = await tasks.confirm(plan.planId, web.id); expect(second.branch).toBe('feature/4521-a')
    expect((await tasks.confirm(plan.planId, api.id)).id).toBe(first.id); expect((await tasks.confirm(plan.planId, web.id)).id).toBe(second.id); expect(store.get().tasks.links).toHaveLength(2)
  })
  it('cada problema se dice en su repositorio y no se intenta', async () => {
    const { api, web, worker, trama } = await company(); const [row] = (await list(api)).rows
    box.git(api.repo.root, 'branch', 'feature/ya'); box.put(web.repo.root, 'a.txt', 'cambiado\n'); box.git(worker.repo.root, 'switch', '-q', '-c', 'otra'); box.put(worker.repo.root, 'a.txt', '2\n'); box.commitAll(worker.repo.root, 'b'); box.git(worker.repo.root, 'switch', '-q', 'main'); box.put(worker.repo.root, 'a.txt', '3\n'); box.commitAll(worker.repo.root, 'c'); box.tryGit(worker.repo.root, 'merge', 'otra')
    const { planId, steps } = await tasks.plan(row!.key, [target(api, 'feature/ya'), target(web, 'feature/x', { switchTo: true }), target(worker, 'feature/x'), target(trama, 'con espacio')])
    expect(steps.map((s) => s.problem)).toEqual(['Ya existe una rama con ese nombre.', expect.stringContaining('un archivo con cambios'), expect.stringContaining('fusión en curso'), expect.stringContaining('espacios')]); for (const s of steps) expect(await failure(() => tasks.confirm(planId, s.repoId))).toMatchObject({ code: 'BAD_REQUEST' })
    expect((await tasks.plan(row!.key, [target(api, 'feature/ya/dentro'), target(web, 'x', { base: 'refs/heads/nada' })])).steps.map((s) => s.problem)).toEqual([expect.stringContaining('Choca con la rama'), 'La rama base ya no existe.'])
    // Vincular una que ya existe no la mueve.
    const oid = box.head(api.repo.root, 'feature/ya'); const link = await tasks.plan(row!.key, [target(api, 'feature/ya', { mode: 'link', base: null })]); await tasks.confirm(link.planId, api.id); expect(box.head(api.repo.root, 'feature/ya')).toBe(oid); expect((await tasks.plan(row!.key, [target(api, 'feature/ya', { mode: 'link', base: null })])).steps[0]!.problem).toBe('Ya está vinculada a esta tarea.')
  })
  it('el nombre sale siempre igual, y el modelo solo puede elegir palabras del título', async () => {
    const { api } = await company(); const { rows } = await list(api)
    expect(await tasks.idea(rows[0]!.key, false, now())).toEqual({ name: 'feature/4521-calculo-comisiones-tramo', source: 'rule', note: null }); expect((await tasks.idea(rows[1]!.key, false, now())).name).toBe('fix/4522-informe-mensual-sale-vacio')
    words = () => Promise.resolve('comisiones-tramo'); expect(await tasks.idea(rows[0]!.key, true, now())).toEqual({ name: 'feature/4521-comisiones-tramo', source: 'model', note: null })
    words = () => Promise.resolve(null); expect(await tasks.idea(rows[0]!.key, true, now())).toMatchObject({ name: 'feature/4521-calculo-comisiones-tramo', source: 'rule', note: expect.any(String) as string })
  })
})

describe('la tarea y su pull request', () => {
  const start = async (s: RepoSession, key: string, name: string): Promise<string> => { const link = await tasks.confirm((await tasks.plan(key, [target(s, name)])).planId, s.id); return link.id }
  it('en Azure Repos se asocia a propósito y se comprueba', async () => {
    const { api } = await company(); const [row] = (await list(api)).rows; const id = await start(api, row!.key, 'feature/4521-a')
    expect((await tasks.check(id, now())).pull).toBeNull()
    az.set((a) => { a.orgs['contoso']!.pulls!.push({ id: 31, repo: 'api', branch: 'feature/4521-a', title: 'Comisiones', description: 'Resuelve AB#4521' }) })
    // Que el texto la nombre no quiere decir que conste.
    expect((await tasks.check(id, now())).pull).toMatchObject({ provider: 'azure', number: 31, state: 'abierta', text: 'mention', relation: 'absent' })
    az.set((a) => { a.mode = 'no se asocia' }); expect(await failure(() => tasks.attachPull(id, now()))).toMatchObject({ code: 'RESULT_UNKNOWN' }); az.set((a) => { a.mode = '' })
    expect((await tasks.attachPull(id, now())).pull).toMatchObject({ relation: 'confirmed' }); await tasks.attachPull(id, now()); expect(az.load().orgs['contoso']!.pulls![0]!.linked).toEqual([4521])
    tasks.openPull(id); expect(opened).toEqual(['https://dev.azure.com/contoso/Comisiones/_git/api/pullrequest/31'])
  })
  const pull = (slug: string, branch: string, body: string, base = 'main', from = slug): FakeGithub['pulls'][number] => ({ number: 60, state: 'open', title: 'PR', body, head: { ref: branch, sha: 'a', repo: { full_name: from } }, base: { ref: base, sha: 'b', repo: { full_name: slug } }, html_url: `https://github.com/${slug}/pull/60` })
  it('en GitHub distingue nombrar de cerrar, y solo cree lo que GitHub confirma', async () => {
    const { trama } = await company(); const row = (await list(trama)).rows.find((r) => r.number === 12)!; const id = await start(trama, row.key, 'fix/12-diff')
    const look = async (body: string, base = 'main'): Promise<unknown> => { hub.set((h) => { h.pulls = [pull('ada-dev/trama', 'fix/12-diff', body, base)] }); const { text, relation, note } = (await tasks.check(id, now())).pull!; return [text, relation, note?.slice(0, 24) ?? null] }
    expect(await look('nada')).toEqual(['none', 'absent', null]); expect(await look('Tarea: ada-dev/trama#12')).toEqual(['mention', 'absent', 'Mencionarla deja un enla']); expect(await look('Closes #12')).toEqual(['closes', 'confirmed', 'GitHub la cerrará al fus']); expect(await look('Closes #12', 'desarrollo')).toEqual(['closes', 'absent', 'El texto dice que la cie'])
  })
  it('la PR de un fork está en el repositorio que la recibe', async () => {
    const { session, dir, bare } = await repo('fork', 'https://github.com/ada-dev/tienda.git'); const up = box.init('up.git', '--bare'); urls.set(up, 'https://github.com/acme/tienda.git'); box.git(dir, 'remote', 'add', 'upstream', up); await session.refresh()
    hub.set((h) => { h.repos = { 'ada-dev/tienda': { dir: bare, id: 1 }, 'acme/tienda': { dir: up, id: 2 } }; h.issues.push({ repo: 'acme/tienda', number: 3, title: 'x', state: 'open' }); h.pulls = [pull('acme/tienda', 'feature/3-x', 'Closes acme/tienda#3', 'main', 'ada-dev/tienda')] })
    await space(session, [issuesOf('acme/tienda')]); const id = await start(session, (await list(session)).rows[0]!.key, 'feature/3-x')
    expect((await tasks.check(id, now())).pull).toMatchObject({ repo: 'acme/tienda', number: 60, relation: 'confirmed' })
  })
  it('una tarea de Azure con la PR en GitHub: consta, pero Azure no dice de qué repositorio', async () => {
    const { session, bare } = await repo('tienda', 'https://github.com/acme/tienda.git'); await space(session, [board()]); const id = await start(session, (await list(session)).rows[0]!.key, 'feature/4521-a')
    hub.set((h) => { h.repos['acme/tienda'] = { dir: bare, id: 3 }; h.pulls = [pull('acme/tienda', 'feature/4521-a', 'Tarea: AB#4521')] })
    expect((await tasks.check(id, now())).pull).toMatchObject({ provider: 'github', text: 'mention', relation: 'absent' })
    az.set((a) => { a.orgs['contoso']!.items[0]!.relations = [{ rel: 'ArtifactLink', url: 'vstfs:///GitHub/PullRequest/0a0a0a0a-0000-4000-8000-000000000000%2F60' }] })
    expect((await tasks.check(id, now())).pull).toMatchObject({ relation: 'unknown', note: expect.stringContaining('no dice de cuál') as string }); expect(await failure(() => tasks.attachPull(id, now()))).toMatchObject({ code: 'BAD_REQUEST' })
    // Con el repositorio cerrado no se puede mirar, y se dice cuál falta.
    box.sessions.splice(0).forEach((s) => s.close()); expect(await failure(() => tasks.check(id, now()))).toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining(basename('tienda')) as string })
  })
})
