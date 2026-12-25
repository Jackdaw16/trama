import { chmodSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cloneRepository } from '../../src/main/git/clone'
import { folderFromUrl, parseCloneUrl, transportOf, validateFolderName } from '../../src/main/git/remote-url'
import type { Sandbox} from '../fixtures/harness';
import { createSandbox, ctx, failure, ids, windows } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

/** Un remoto bare y dos clones, como dos personas trabajando. */
function pair(): { bare: string; ana: string; luis: string } {
  const bare = join(box.base, 'remoto.git')
  box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare)
  const ana = join(box.base, 'ana'); const luis = join(box.base, 'luis')
  box.git(box.base, 'clone', '-q', bare, ana)
  box.git(ana, 'switch', '-q', '-c', 'main')
  box.put(ana, 'f', '1\n'); box.commitAll(ana, 'uno'); box.git(ana, 'push', '-q', '-u', 'origin', 'main')
  box.git(box.base, 'clone', '-q', bare, luis)
  return { bare, ana, luis }
}
const tip = (bare: string, ref: string): string => box.git(box.base, 'ls-remote', bare, ref).split('\t')[0]!

describe('T10 · publicar, avanzar y divergir', () => {
  it('recorre el ciclo completo entre dos clones', async () => {
    const { bare, ana, luis } = pair()
    const a = await box.open(ana); const l = await box.open(luis)
    box.put(ana, 'f', '2\n'); await a.refresh()
    await a.stage(ctx(a), ids(a, 'f'), false)
    const { oid } = await a.commit(ctx(a), 'dos')
    const plan = await a.planPush(ctx(a), null)
    expect(plan).toMatchObject({ branch: 'main', remote: 'origin', destinationRef: 'refs/heads/main', setUpstream: false, oid, outgoing: [{ oid, subject: 'dos' }], behind: 0 })
    expect(tip(bare, 'refs/heads/main')).not.toBe(oid)
    expect(await a.confirmPush(plan.planId, {})).toMatchObject({ created: false, upToDate: false, oid })
    expect(tip(bare, 'refs/heads/main')).toBe(oid)
    expect(a.snapshot.upstream).toMatchObject({ ahead: 0, behind: 0 })

    expect(await l.fetch(ctx(l), 'origin', {})).toEqual({ remote: 'origin', updated: 1 })
    expect(l.snapshot.upstream).toMatchObject({ ahead: 0, behind: 1 })
    expect(l.snapshot.lastFetch).not.toBeNull()
    expect(await l.pullFF(ctx(l), {})).toMatchObject({ to: oid, commits: 1 })
    expect(box.head(luis)).toBe(oid)
    expect((await failure(l.pullFF(ctx(l), {}))).code).toBe('UP_TO_DATE')

    // Divergencia: Ana publica y Luis confirma por su cuenta.
    box.put(ana, 'f', '3\n'); box.commitAll(ana, 'tres'); await a.refresh()
    await a.confirmPush((await a.planPush(ctx(a), null)).planId, {})
    box.put(luis, 'g', 'g\n'); box.commitAll(luis, 'de luis'); await l.refresh()
    const before = box.fingerprint(luis)
    expect((await failure(l.pullFF(ctx(l), {}))).code).toBe('DIVERGED')
    expect(box.fingerprint(luis)).toBe(before)
    expect(l.snapshot.upstream).toMatchObject({ ahead: 1, behind: 1 })
    const refused = await l.planPush(ctx(l), null)
    expect(refused.behind).toBe(1)
    const remoteBefore = tip(bare, 'refs/heads/main')
    expect((await failure(l.confirmPush(refused.planId, {}))).code).toBe('PUSH_REJECTED')
    expect(tip(bare, 'refs/heads/main')).toBe(remoteBefore)
    expect(box.fingerprint(luis)).toBe(before)
  })
  it('un plan deja de valer si la rama avanza o cambia la dirección', async () => {
    const { bare, ana } = pair()
    const a = await box.open(ana)
    box.put(ana, 'f', '2\n'); box.commitAll(ana, 'dos'); await a.refresh()
    const plan = await a.planPush(ctx(a), null)
    box.git(ana, 'commit', '-q', '--allow-empty', '-m', 'otro')
    const remote = tip(bare, 'refs/heads/main')
    expect((await failure(a.confirmPush(plan.planId, {}))).code).toBe('STALE_STATE')
    const second = await a.planPush(ctx(a), null)
    box.git(ana, 'remote', 'set-url', 'origin', join(box.base, 'otro.git'))
    expect((await failure(a.confirmPush(second.planId, {}))).code).toBe('STALE_STATE')
    expect(tip(bare, 'refs/heads/main')).toBe(remote)
  })
  it('Pull no avanza con cambios locales, y un pre-push que rechaza se respeta', async () => {
    const { ana, luis, bare } = pair()
    box.put(ana, 'f', '2\n'); box.commitAll(ana, 'dos'); box.git(ana, 'push', '-q')
    const l = await box.open(luis)
    box.put(luis, 'suelto', 'x\n'); await l.refresh()
    expect((await failure(l.pullFF(ctx(l), {}))).code).toBe('DIRTY_TREE')
    box.put(ana, '.git/hooks/pre-push', '#!/bin/sh\necho "no hoy" >&2\nexit 1\n')
    if (!windows) chmodSync(join(ana, '.git/hooks/pre-push'), 0o755)
    box.put(ana, 'f', '3\n'); box.commitAll(ana, 'tres')
    const a = await box.open(ana)
    const remote = tip(bare, 'refs/heads/main')
    const error = await failure(a.confirmPush((await a.planPush(ctx(a), null)).planId, {}))
    expect(error).toMatchObject({ code: 'HOOK_REJECTED' })
    expect(error.detail).toContain('no hoy')
    expect(tip(bare, 'refs/heads/main')).toBe(remote)
  })
})

describe('T11 · destinos dudosos', () => {
  it('sin upstream publica la rama homónima solo tras confirmar', async () => {
    const { bare, ana } = pair()
    box.git(ana, 'switch', '-q', '-c', 'feat/nueva'); box.put(ana, 'n', 'n\n'); box.commitAll(ana, 'nueva')
    const a = await box.open(ana)
    expect((await failure(a.pullFF(ctx(a), {}))).code).toBe('NO_UPSTREAM')
    const plan = await a.planPush(ctx(a), null)
    expect(plan).toMatchObject({ setUpstream: true, destinationRef: 'refs/heads/feat/nueva', outgoing: [{ subject: 'nueva' }] })
    expect(box.git(box.base, 'ls-remote', bare, 'refs/heads/feat/nueva')).toBe('')
    expect(await a.confirmPush(plan.planId, {})).toMatchObject({ created: true })
    expect(tip(bare, 'refs/heads/feat/nueva')).toBe(box.head(ana))
    expect(a.snapshot.upstream).toMatchObject({ name: 'origin/feat/nueva', ahead: 0, behind: 0 })
  })
  it('con varios remotos pide elegir', async () => {
    const { ana } = pair()
    box.git(ana, 'remote', 'add', 'copia', join(box.base, 'copia.git')); box.git(ana, 'switch', '-q', '-c', 'x')
    const a = await box.open(ana)
    expect((await failure(a.planPush(ctx(a), null))).code).toBe('NO_UPSTREAM')
    expect(await a.planPush(ctx(a), 'copia')).toMatchObject({ remote: 'copia' })
  })
  it('una rama borrada en el remoto no hace avanzar hacia la copia local', async () => {
    const { bare, ana, luis } = pair()
    box.put(ana, 'f', '2\n'); box.commitAll(ana, 'dos'); box.git(ana, 'push', '-q')
    box.git(luis, 'fetch', '-q'); box.git(bare, 'update-ref', '-d', 'refs/heads/main')
    const l = await box.open(luis)
    expect(l.snapshot.upstream).toMatchObject({ behind: 1 })
    const head = box.head(luis)
    expect((await failure(l.pullFF(ctx(l), {}))).code).toBe('UPSTREAM_GONE')
    expect(box.head(luis)).toBe(head)
    expect(box.git(luis, 'rev-parse', 'refs/remotes/origin/main').trim()).not.toBe(head)
  })
  it.each([
    ['dos direcciones de push', (d: string, b: string) => { for (const u of [b, `${b}2`]) box.git(d, 'remote', 'set-url', '--add', '--push', 'origin', u) }],
    ['mirror', (d: string) => box.git(d, 'config', 'remote.origin.mirror', 'true')],
    ['refspec que escribe en refs/heads', (d: string) => box.git(d, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*')],
    ['flujo triangular', (d: string) => { box.git(d, 'remote', 'add', 'fork', '/x'); box.git(d, 'config', 'remote.pushDefault', 'fork') }],
    ['transporte externo', (d: string) => box.git(d, 'remote', 'set-url', 'origin', 'ext::sh -c id')]
  ])('bloquea %s', async (_name, configure) => {
    const { bare, ana } = pair()
    box.put(ana, 'f', '2\n'); box.commitAll(ana, 'dos')
    configure(ana, bare)
    const a = await box.open(ana)
    const remote = tip(bare, 'refs/heads/main')
    expect((await failure(a.planPush(ctx(a), null))).code).toBe('REMOTE_UNSUPPORTED')
    expect(tip(bare, 'refs/heads/main')).toBe(remote)
  })
  it('en producción un remoto local no está permitido', async () => {
    const { ana } = pair()
    const s = await box.open(ana, box.runner('https:ssh'))
    const error = await failure(s.fetch(ctx(s), 'origin', {}))
    expect(error.code).toBe('REMOTE_UNSUPPORTED')
  })
})

describe('clonar', () => {
  const policy = { allowLocal: true }
  it('clona en una carpeta nueva y nunca escribe encima', async () => {
    const { bare } = pair()
    const phases: string[] = []
    const target = await cloneRepository(box.runner(), policy, { url: bare, parent: box.base, folder: 'copia con ñ' }, { onProgress: (p) => phases.push(p) })
    expect(box.read(target, 'f')).toBe('1\n')
    expect((await failure(cloneRepository(box.runner(), policy, { url: bare, parent: box.base, folder: 'copia con ñ' }, {}))).code).toBe('INVALID_FOLDER')
    const missing = await failure(cloneRepository(box.runner(), policy, { url: join(box.base, 'nada.git'), parent: box.base, folder: 'nada' }, {}))
    expect(missing.code).toBe('REPO_NOT_FOUND')
    expect(existsSync(join(box.base, 'nada'))).toBe(false)
    expect((await failure(cloneRepository(box.runner(), { allowLocal: false }, { url: bare, parent: box.base, folder: 'x' }, {}))).code).toBe('INVALID_URL')
  })
  it('valida direcciones', () => {
    for (const ok of ['https://github.com/a/b.git', 'https://dev.azure.com/org/p/_git/r', 'https://org@dev.azure.com/org/p/_git/r', 'git@github.com:grupo/repo.git', 'ssh://git@host.example:2222/a/b.git', 'git@ssh.dev.azure.com:v3/org/p/r'])
      expect(() => parseCloneUrl(ok), ok).not.toThrow()
    for (const bad of ['', '--upload-pack=x', 'http://a.b/c', 'git://a/b', 'file:///etc', '/tmp/x', 'C:\\repos\\x', 'ext::sh -c id', 'https://ana:clave@github.com/a/b', 'https://ghp_token@github.com/a/b',
      'https://github.com/a b', 'https://github.com', 'ssh://-oProxyCommand=x/a', 'git@-host:a', '-u@host:x', 'https://h/a?token=1', 'fd::3'])
      expect(() => parseCloneUrl(bad), bad).toThrow()
    expect(transportOf('C:/x')).toBe('local')
    expect(transportOf('ext::x')).toBe('other')
    for (const bad of ['', '.', 'CON', 'nul.txt', 'a/b', 'a\\b', 'x.', 'x ', 'a:b', '-x', '.git']) expect(() => validateFolderName(bad), bad).toThrow()
    expect(folderFromUrl('git@github.com:grupo/mi-repo.git')).toBe('mi-repo')
  })
})
