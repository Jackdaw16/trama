import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GithubCli, buildGhEnv, locateGh } from '../../src/main/github/cli'
import { PullRequests } from '../../src/main/github/pulls'
import { compareUrl, githubSlug } from '../../src/main/github/slug'
import type { RepoSession } from '../../src/main/git/session'
import type { PrPlan } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** GitHub simulado en el límite del proceso: Trama lanza un `gh` de mentira con los argumentos de verdad. */
interface Pull { number: number; state: string; title: string; body: string; draft: boolean; head: { ref: string; sha: string; repo: { full_name: string } }; base: { ref: string; sha: string; repo: { full_name: string } }; html_url: string }
interface World { login: string | null; repos: Record<string, { dir: string; source?: string; name?: string; archived?: boolean }>; pulls: Pull[]; next: number; mode: string }
interface Call { args: string[]; input: Record<string, unknown> | null; cwd: string; env: string[] }

let box: Sandbox; let world: World; let file: string; let opened: string[]; let installed: boolean; let pulls: PullRequests
const slugs = new Map<string, string>()
const sync = (): void => writeFileSync(file, JSON.stringify(world))
const reload = (): World => (world = JSON.parse(readFileSync(file, 'utf8')) as World)
const calls = (): Call[] => (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Call) : [])
const posts = (): Call[] => calls().filter((c) => c.args.includes('POST'))
beforeEach(async () => {
  box = await createSandbox(); file = join(box.base, 'github.json'); opened = []; installed = true; slugs.clear()
  world = { login: 'ada-dev', repos: {}, pulls: [], next: 42, mode: '' }
  const cli = new GithubCli({ env: { ...box.env, GH_REPO: 'otro/sitio', GH_HOST: 'github.example', ANTHROPIC_API_KEY: 'x' }, neutralDir: box.home, locate: () => (installed ? { file: process.execPath, prefix: [fileURLToPath(new URL('../fixtures/gh-falso.mjs', import.meta.url)), file] } : null) })
  pulls = new PullRequests({ cli, openExternal: (u) => opened.push(u), slugOf: (url) => slugs.get(url) ?? githubSlug(url) })
})
afterEach(() => box?.dispose())

/** Un repositorio «de GitHub»: un bare local que responde por ese nombre. */
function hosted(slug: string, extra: Partial<World['repos'][string]> = {}): string {
  const dir = box.init(`remoto-${slug.replace('/', '-')}.git`, '--bare'); slugs.set(dir, slug); world.repos[slug] = { dir, ...extra }; return dir
}
function project({ publish = true } = {}): string {
  const d = box.init('tienda'); box.git(d, 'remote', 'add', 'origin', hosted('acme/tienda'))
  box.put(d, 'a.txt', '1\n'); box.commitAll(d, 'base'); box.git(d, 'push', '-q', '-u', 'origin', 'main')
  box.git(d, 'switch', '-q', '-c', 'feature/auth/login'); box.put(d, 'b.txt', '1\n'); box.commitAll(d, 'añade login'); box.put(d, 'b.txt', '2\n'); box.commitAll(d, 'corrige login')
  if (publish) box.git(d, 'push', '-q', '-u', 'origin', 'feature/auth/login')
  sync(); return d
}
const MAIN = 'refs/heads/main'; const FEAT = 'refs/heads/feature/auth/login'
const review = (s: RepoSession, target = MAIN, source = FEAT, chosen: { base: string | null; head: string | null } = { base: null, head: null }): Promise<PrPlan> => pulls.plan(s, ctx(s), target, source, chosen, new AbortController().signal)
const text = { title: 'Añade el inicio de sesión', body: 'Qué cambia\n\n- ñ «comillas» `código` $HOME ; rm -rf /', draft: false }

describe('la dirección del repositorio', () => {
  it('reconoce HTTPS y SSH de GitHub.com', () => {
    for (const url of ['https://github.com/acme/tienda.git', 'https://github.com/acme/tienda', 'https://github.com/acme/tienda/', 'https://ada-dev@github.com/acme/tienda.git', 'https://x:secreto@github.com/acme/tienda.git', 'https://GitHub.com/acme/tienda.git', 'git@github.com:acme/tienda.git', 'github.com:acme/tienda', 'ssh://git@github.com/acme/tienda.git', 'ssh://git@github.com:22/acme/tienda.git', 'ssh://git@ssh.github.com:443/acme/tienda.git'])
      expect(githubSlug(url), url).toBe('acme/tienda')
    expect(githubSlug('git@github.com:acme/mi.repo-1_x.git')).toBe('acme/mi.repo-1_x')
  })
  it('lo demás no se adivina', () => {
    for (const url of ['https://gitlab.com/acme/tienda.git', 'https://github.example/acme/tienda.git', 'https://github.com.malo.example/acme/tienda', 'git@github-trabajo:acme/tienda.git', 'https://github.com/acme', 'https://github.com/acme/tienda/tree/main', 'https://github.com/../tienda', 'https://github.com/acme/..', 'https://github.com/acme/tienda?x=1', 'https://github.com:8443/acme/tienda', '/srv/github.com/acme/tienda.git', 'C:/github.com/acme/tienda', 'ext::sh -c x', ''])
      expect(githubSlug(url), url).toBeNull()
  })
  it('el enlace de comparación solo lleva repositorios y ramas', () => {
    expect(compareUrl({ repo: 'acme/tienda', branch: 'main' }, { repo: 'acme/tienda', branch: 'feature/auth/login' })).toBe('https://github.com/acme/tienda/compare/main...feature/auth/login?quick_pull=1')
    expect(compareUrl({ repo: 'acme/tienda', branch: 'main' }, { repo: 'yo/tienda', branch: 'a#b?c&d ñ' })).toBe('https://github.com/acme/tienda/compare/main...yo:a%23b%3Fc%26d%20%C3%B1?quick_pull=1')
    expect(compareUrl({ repo: 'acme/tienda', branch: 'main' }, { repo: 'acme/tienda-2', branch: 'x' })).toBe('https://github.com/acme/tienda/compare/main...acme:tienda-2:x?quick_pull=1')
  })
  it('`gh` se busca en rutas absolutas y su entorno no arrastra lo que lo desviaría', () => {
    expect(locateGh({ PATH: '.;relativa;' }, 'win32')).toBeNull(); expect(locateGh({ Path: '' }, 'win32')).toBeNull()
    const env = buildGhEnv({ PATH: '/x', GH_TOKEN: 't', GH_HOST: 'otro', GH_REPO: 'a/b', GH_DEBUG: 'api', GIT_DIR: '/y', ANTHROPIC_API_KEY: 'k', HTTPS_PROXY: 'p' })
    expect(env).toMatchObject({ PATH: '/x', GH_TOKEN: 't', HTTPS_PROXY: 'p', GH_PROMPT_DISABLED: '1' })
    for (const k of ['GH_HOST', 'GH_REPO', 'GH_DEBUG', 'GIT_DIR', 'ANTHROPIC_API_KEY']) expect(env[k]).toBeUndefined()
  })
})

describe('revisar una PR', () => {
  it('fija cuenta, repositorio, dirección y lo publicado, sin escribir en ningún sitio', async () => {
    const d = project(); const s = await box.open(d); const before = box.fingerprint(d) + box.git(d, 'for-each-ref')
    const p = await review(s)
    expect(p).toMatchObject({
      session: { state: 'ready', login: 'ada-dev' }, fork: false, existing: null, publish: null, problem: null, notes: [],
      base: { repo: 'acme/tienda', branch: 'main', remote: 'origin', published: box.head(d, 'main') }, head: { repo: 'acme/tienda', branch: 'feature/auth/login', published: box.head(d) }, compare: { total: 2, from: 'clone' }
    })
    expect(p.compare!.commits.map((c) => c.subject)).toEqual(['corrige login', 'añade login'])
    expect(box.fingerprint(d) + box.git(d, 'for-each-ref')).toBe(before)
    expect(calls().every((c) => c.args[4] === 'GET' && c.args[2] === 'github.com' && c.cwd === box.home)).toBe(true)
    expect(calls()[0]!.env.filter((k) => /^(GH_HOST|GH_REPO|ANTHROPIC|GIT_)/.test(k))).toEqual([])
    // Invertir es otra propuesta, no la misma al revés: main no aporta nada a la rama.
    expect(await review(s, FEAT, MAIN)).toMatchObject({ base: { branch: 'feature/auth/login' }, head: { branch: 'main' }, compare: { total: 0 }, problem: expect.stringContaining('ya contiene') as string })
  })

  it('una rama sin publicar se dice, y publicarla no arrastra a la activa ni toca main', async () => {
    const d = project({ publish: false }); box.git(d, 'branch', '-q', '--set-upstream-to=origin/main'); box.git(d, 'switch', '-q', '-c', 'otra'); const s = await box.open(d)
    const p = await review(s)
    // Sigue a origin/main, como la deja `git switch -c rama origin/main`: el destino del envío no puede ser main.
    expect(p).toMatchObject({ head: { branch: 'feature/auth/login', published: null }, publish: { status: 'absent', remote: 'origin', branch: 'feature/auth/login', destination: 'feature/auth/login' }, compare: null })
    expect((await failure(pulls.create(s.id, p.planId, text))).code).toBe('BAD_REQUEST')
    const main = box.head(slugDir(), 'main')
    const push = await s.planPush(ctx(s), 'origin', { ref: FEAT, destinationRef: FEAT })
    expect(push).toMatchObject({ branch: 'feature/auth/login', destinationRef: FEAT, setUpstream: false, oid: box.head(d, 'feature/auth/login') })
    await s.confirmPush(push.planId, {})
    expect(box.git(slugDir(), 'for-each-ref', '--format=%(refname:short)').trim().split('\n')).toEqual(['feature/auth/login', 'main']); expect(box.head(slugDir(), 'main')).toBe(main)
    expect(box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('otra')
    expect(await review(s)).toMatchObject({ publish: null, compare: { total: 2 }, problem: null })
  })

  it('con commits por publicar compara lo publicado y dice cuántos faltan', async () => {
    const d = project(); box.put(d, 'c', '1\n'); box.commitAll(d, 'sin publicar'); const s = await box.open(d)
    expect(await review(s)).toMatchObject({ publish: { status: 'different', commits: 1 }, compare: { total: 2 }, problem: null })
  })

  it('si la base publicada es otra, lo enseña y recalcula sobre ella', async () => {
    const d = project(); const other = join(box.base, 'colega'); box.git(box.base, 'clone', '-q', slugDir(), other); box.git(other, 'switch', '-q', 'main'); box.git(other, 'merge', '-q', '--ff-only', 'origin/feature/auth/login~1'); box.git(other, 'push', '-q', 'origin', 'main')
    const s = await box.open(d); const p = await review(s)
    expect(p.notes.join()).toMatch(/main no es igual en GitHub .* tiene un commit que tu copia no tiene/); expect(p.compare).toMatchObject({ total: 1, from: 'clone' })
    // Y si además es un commit que este clon no conoce, la comparación la hace GitHub.
    box.put(other, 'z', '1\n'); box.commitAll(other, 'de un colega'); box.git(other, 'push', '-q', 'origin', 'main')
    const q = await review(s)
    expect(q.notes.join()).toMatch(/un commit que este clon todavía no tiene/); expect(q.compare).toMatchObject({ total: 1, from: 'github', commits: [{ subject: 'corrige login' }] })
  })

  it('detecta la PR abierta de ese par exacto y no la confunde con otras', async () => {
    const d = project(); const at = (ref: string, repo: string): Pull['head'] => ({ ref, sha: 'a'.repeat(40), repo: { full_name: repo } })
    const pull = (number: number, state: string, head: Pull['head'], base: Pull['head']): Pull => ({ number, state, title: `n${number}`, body: '', draft: false, head, base, html_url: `https://github.com/acme/tienda/pull/${number}` })
    const main = at('main', 'acme/tienda')
    world.pulls = [pull(7, 'closed', at('feature/auth/login', 'acme/tienda'), main), pull(8, 'open', at('feature/auth/login', 'acme/otro'), main), pull(9, 'open', at('feature/auth/login', 'acme/tienda'), at('develop', 'acme/tienda'))]; sync()
    const s = await box.open(d); expect((await review(s)).existing).toBeNull()
    world.pulls.push(pull(11, 'open', at('feature/auth/login', 'acme/tienda'), main)); sync()
    const p = await review(s); expect(p.existing).toEqual({ number: 11, draft: false, title: 'n11' })
    expect((await failure(pulls.create(s.id, p.planId, text))).code).toBe('BAD_REQUEST'); expect(posts()).toEqual([])
    pulls.open(s.id, p.planId, 'pr'); expect(opened).toEqual(['https://github.com/acme/tienda/pull/11'])
  })
})
const slugDir = (slug = 'acme/tienda'): string => world.repos[slug]!.dir

describe('varios remotos', () => {
  /** El reparto habitual de un fork: `origin` es el mío y `upstream` el original. */
  function forked(source = 'acme/tienda'): string {
    const d = project(); const mine = hosted('ada-dev/tienda', { source }); sync()
    box.git(d, 'remote', 'rename', 'origin', 'upstream'); box.git(d, 'remote', 'add', 'origin', mine)
    box.git(d, 'push', '-q', 'origin', 'main'); box.git(d, 'switch', '-q', '-c', 'mía', 'main'); box.put(d, 'm', '1\n'); box.commitAll(d, 'mío'); box.git(d, 'push', '-q', '-u', 'origin', 'mía')
    return d
  }
  it('un fork: cada extremo en su repositorio y `head` con su dueño', async () => {
    const s = await box.open(forked()); const p = await review(s, MAIN, 'refs/heads/mía')
    expect(p).toMatchObject({ fork: true, problem: null, base: { repo: 'acme/tienda', remote: 'upstream' }, head: { repo: 'ada-dev/tienda', remote: 'origin' } }); expect(p.choices.base).toHaveLength(2)
    await pulls.create(s.id, p.planId, text)
    expect(posts()[0]!.args).toContain('repos/acme/tienda/pulls'); expect(posts()[0]!.input).toMatchObject({ head: 'ada-dev:mía', base: 'main' })
    // Elegir el otro repositorio base es posible y vuelve a revisarlo todo.
    expect(await review(s, MAIN, 'refs/heads/mía', { base: 'origin', head: null })).toMatchObject({ fork: false, base: { repo: 'ada-dev/tienda' } })
  })
  it('un repositorio sin relación se rechaza', async () => {
    const s = await box.open(forked('alguien/otra-cosa'))
    expect((await review(s, MAIN, 'refs/heads/mía')).problem).toMatch(/no es un fork de acme\/tienda/)
  })
  it('si no se puede saber cuál, lo pregunta; no elige `origin` por su nombre', async () => {
    const d = forked(); box.git(d, 'branch', '--unset-upstream', 'main'); const s = await box.open(d)
    const p = await review(s, MAIN, 'refs/heads/mía')
    expect(p.base).toBeNull(); expect(p.problem).toMatch(/Hay varios repositorios posibles para recibir la PR/); expect(p.choices.base.map((c) => c.repo).sort()).toEqual(['acme/tienda', 'ada-dev/tienda'])
    expect(calls()).toEqual([])
  })
  it('un remoto que no es de GitHub no se inventa', async () => {
    const d = project(); box.git(d, 'remote', 'set-url', 'origin', 'https://gitlab.com/acme/tienda.git'); const s = await box.open(d)
    expect(await review(s)).toMatchObject({ base: null, problem: expect.stringContaining('copiar el texto') as string }); expect(calls()).toEqual([])
  })
  it('un repositorio renombrado se usa con su nombre de ahora', async () => {
    const d = project(); world.repos['acme/tienda']!.name = 'acme/almacen'; sync(); const s = await box.open(d)
    expect(await review(s)).toMatchObject({ base: { repo: 'acme/almacen' }, head: { repo: 'acme/almacen' }, fork: false, notes: expect.arrayContaining(['acme/tienda se llama ahora acme/almacen.']) as string[] })
  })
})

describe('crear', () => {
  it('manda por la entrada estándar justo lo revisado y nada más', async () => {
    const s = await box.open(project()); const p = await review(s); const made = await pulls.create(s.id, p.planId, text)
    expect(made).toEqual({ planId: p.planId, number: 42, url: 'https://github.com/acme/tienda/pull/42', draft: false, repo: 'acme/tienda', notes: [] })
    expect(posts()).toHaveLength(1)
    expect(posts()[0]!.args).toEqual(['api', '--hostname', 'github.com', '--method', 'POST', 'repos/acme/tienda/pulls', '--input', '-'])
    expect(posts()[0]!.input).toEqual({ ...text, head: 'feature/auth/login', base: 'main' })
    pulls.open(s.id, p.planId, 'pr'); expect(opened).toEqual(['https://github.com/acme/tienda/pull/42'])
  })
  it('como borrador, solo si se pide', async () => {
    const s = await box.open(project()); const p = await review(s)
    expect(await pulls.create(s.id, p.planId, { ...text, draft: true })).toMatchObject({ draft: true, notes: [] })
  })
  it('un doble clic crea una', async () => {
    const s = await box.open(project()); const [p, q] = [await review(s), await review(s)]
    const r = await Promise.allSettled([pulls.create(s.id, q.planId, text), pulls.create(s.id, q.planId, text), pulls.create(s.id, p.planId, text)])
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'rejected']); expect(posts()).toHaveLength(1); expect(reload().pulls).toHaveLength(1)
    expect((await failure(pulls.create(s.id, q.planId, text))).code).toBe('STALE_STATE')
  })
  it('si la cuenta, una rama o la PR han cambiado desde la revisión, no crea nada', async () => {
    const d = project(); const s = await box.open(d)
    let p = await review(s); world.login = 'otra-cuenta'; sync()
    expect((await failure(pulls.create(s.id, p.planId, text))).message).toMatch(/ya no es la de ada-dev/)
    world.login = 'ada-dev'; sync(); p = await review(s); box.put(d, 'c', '1\n'); box.commitAll(d, 'más'); box.git(d, 'push', '-q')
    expect((await failure(pulls.create(s.id, p.planId, text))).message).toMatch(/feature\/auth\/login ha cambiado en GitHub/)
    expect(posts()).toEqual([])
  })
  it.each([['sin permiso', 'GITHUB_REJECTED', /ada-dev no tiene permiso/], ['borradores no', 'GITHUB_REJECTED', /no ha aceptado/]])('%s: lo dice y no hay PR', async (mode, code, why) => {
    const s = await box.open(project()); const p = await review(s); world.mode = mode; sync()
    const error = await failure(pulls.create(s.id, p.planId, text)); expect(error.code).toBe(code); expect(error.message).toMatch(why); expect(error.detail).toBeTruthy(); expect(reload().pulls).toEqual([])
  })
  it.each(['se pierde', 'error 502'])('%s después de crearla: pregunta, la encuentra y no repite', async (mode) => {
    const s = await box.open(project()); const p = await review(s); world.mode = mode; sync()
    expect(await pulls.create(s.id, p.planId, text)).toMatchObject({ number: 42 }); expect(posts()).toHaveLength(1); expect(reload().pulls).toHaveLength(1)
  })
  it('se pierde y no consta: no lo da por hecho ni por fallado', async () => {
    const s = await box.open(project()); const p = await review(s); world.mode = 'se pierde sin crear'; sync()
    const error = await failure(pulls.create(s.id, p.planId, text)); expect(error.code).toBe('RESULT_UNKNOWN'); expect(error.message).toMatch(/Compruébalo antes de repetir/)
    expect((await failure(pulls.create(s.id, p.planId, text))).code).toBe('STALE_STATE'); expect(posts()).toHaveLength(1)
  })
  it('cancelar a mitad también pregunta antes de contestar', async () => {
    const s = await box.open(project()); const p = await review(s); world.mode = 'tarda'; sync()
    const stop = new AbortController(); const making = pulls.create(s.id, p.planId, text, stop.signal)
    const limit = Date.now() + 15_000; while (reload().pulls.length === 0 && Date.now() < limit) await new Promise((r) => setTimeout(r, 50))
    stop.abort(); expect(await making).toMatchObject({ number: 42 }); expect(posts()).toHaveLength(1)
  })
  it('si la rama se mueve mientras se crea, se avisa', async () => {
    const s = await box.open(project()); const p = await review(s); world.mode = 'se mueve'; sync()
    expect((await pulls.create(s.id, p.planId, text)).notes.join()).toMatch(/feature\/auth\/login se ha movido mientras se creaba/)
  })
  it('un enlace que no es del repositorio revisado no se acepta', async () => {
    const s = await box.open(project()); const p = await review(s); world.mode = 'enlace ajeno'; sync()
    expect((await failure(pulls.create(s.id, p.planId, text))).code).toBe('RESULT_UNKNOWN'); expect(() => pulls.open(s.id, p.planId, 'pr')).toThrow(/No hay ninguna página/); expect(opened).toEqual([])
  })
})

describe('sin GitHub CLI o sin sesión', () => {
  it.each([['no-cli', () => { installed = false }], ['no-session', () => { world.login = null; sync() }]] as const)('%s: queda la comparación, el texto y seguir en GitHub', async (state, change) => {
    const s = await box.open(project()); change(); const p = await review(s)
    expect(p).toMatchObject({ session: { state }, problem: null, publish: null, compare: { total: 2 }, base: { repo: 'acme/tienda' } })
    expect((await failure(pulls.create(s.id, p.planId, text))).code).toBe('BAD_REQUEST'); expect(posts()).toEqual([])
    pulls.open(s.id, p.planId, 'compare'); expect(opened).toEqual(['https://github.com/acme/tienda/compare/main...feature/auth/login?quick_pull=1'])
    // Abrir la página no acredita nada.
    expect(() => pulls.open(s.id, p.planId, 'pr')).toThrow()
  })
  it('sin red lo dice, y no lo confunde con no tener sesión', async () => {
    const s = await box.open(project()); world.mode = 'sin red'; sync()
    expect((await review(s)).session).toMatchObject({ state: 'error', reason: 'No se ha podido hablar con GitHub.' })
  })
})
