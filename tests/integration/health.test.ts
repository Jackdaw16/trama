import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { classifyFailure } from '../../src/main/git/classify'
import { anonymize, causeOf } from '../../src/main/git/connection'
import type { RepoSession } from '../../src/main/git/session'
import type { ErrorCode } from '../../src/shared/errors'
import { createSandbox, ctx, failure, windows, type Sandbox } from '../fixtures/harness'

/** Diagnóstico: decir exactamente qué pasa y cómo se arregla, sin tocar nada al mirarlo. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const NOWHERE = '1234567890123456789012345678901234567890'
function cloned(): { d: string; bare: string } {
  const d = box.init('r'); box.put(d, 'a', '1\n'); box.commitAll(d, 'uno'); box.put(d, 'a', '2\n'); box.commitAll(d, 'dos'); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare)
  box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-qu', 'origin', 'main'); box.git(d, 'remote', 'set-head', 'origin', 'main'); return { d, bare }
}
const headFile = (d: string): string => join(d, '.git/refs/remotes/origin/HEAD')

describe('referencias rotas', () => {
  const cases: [string, string, 'dangling' | 'missing' | 'unreadable', string][] = [
    ['la principal ha cambiado de nombre', 'ref: refs/remotes/origin/antigua\n', 'dangling', 'ya no está'], ['apunta a un objeto que no está', `${NOWHERE}\n`, 'missing', 'commit que no está'],
    ['su archivo está dañado', 'basura\n', 'unreadable', 'dañada'], ['su archivo está vacío', '', 'unreadable', 'dañada']
  ]
  for (const [name, content, problem, title] of cases) it(`origin/HEAD: ${name}`, async () => {
    const { d } = cloned(); writeFileSync(headFile(d), content); const s = await box.open(d)
    // Se navega igual: ramas, estado e historial.
    expect(s.snapshot.branches.map((b) => b.name)).toEqual(['main']); expect(s.snapshot.remoteBranches.map((b) => b.name)).toEqual(['main']); expect((await s.historyStart(ctx(s))).rows.map((r) => r.subject)).toEqual(['dos', 'uno']); expect(s.snapshot.broken.map((b) => b.ref)).toEqual(problem === 'dangling' ? [] : ['refs/remotes/origin/HEAD'])
    const { refs, locks } = await s.health(ctx(s)); expect(refs).toHaveLength(1); expect(refs[0]).toMatchObject({ ref: 'refs/remotes/origin/HEAD', problem, serious: problem !== 'dangling', commands: ['git remote set-head origin --auto'] }); expect(refs[0]!.title).toContain(title); expect(locks).toEqual([])
    // Mirar no la ha tocado.
    expect(box.read(d, '.git/refs/remotes/origin/HEAD')).toBe(content)
    // Lo que se propone la arregla de verdad. Con el archivo dañado, después de quitarlo a mano.
    if (problem === 'unreadable') { expect(refs[0]!.file).toBe('.git/refs/remotes/origin/HEAD'); expect(box.tryGit(d, 'remote', 'set-head', 'origin', '--auto').code).not.toBe(0); rmSync(headFile(d)) }
    box.git(d, ...refs[0]!.commands[0]!.split(' ').slice(1)); await s.refresh(); expect((await s.health(ctx(s))).refs).toEqual([]); expect(s.snapshot.broken).toEqual([])
  })
  it('Fetch con una rota lleva al diagnóstico, no a «problemas de red»', async () => {
    const { d } = cloned(); const s = await box.open(d); writeFileSync(headFile(d), 'basura\n'); const e = await failure(s.fetch(ctx(s), 'origin', {})); expect(e.code).toBe('BROKEN_REF'); expect(e.message).toContain('refs/remotes/origin/HEAD')
  })
  it('la copia de una rama remota y una rama local se distinguen, y cada una tiene su salida', async () => {
    const { d } = cloned(); writeFileSync(join(d, '.git/refs/remotes/origin/vieja'), `${NOWHERE}\n`); writeFileSync(join(d, '.git/refs/heads/mía'), `${NOWHERE}\n`); const s = await box.open(d)
    expect((await s.historyStart(ctx(s))).rows).toHaveLength(2); const { refs } = await s.health(ctx(s)); const by = new Map(refs.map((r) => [r.ref, r])); expect([...by.keys()].sort()).toEqual(['refs/heads/mía', 'refs/remotes/origin/vieja'])
    expect(by.get('refs/remotes/origin/vieja')!.commands).toEqual(['git branch -d -r origin/vieja', 'git fetch origin']); expect(by.get('refs/heads/mía')!.commands).toEqual([]); expect(by.get('refs/heads/mía')!.text).toContain('No la borres')
    box.git(d, 'branch', '-d', '-r', 'origin/vieja'); await s.refresh(); expect(s.snapshot.broken.map((b) => b.ref)).toEqual(['refs/heads/mía'])
  })
  it('un permiso denegado no es una referencia rota ni un bloqueo', async () => {
    const say = (stderr: string): ErrorCode => classifyFailure({ code: 1, stderr }, 'x').code
    expect(say("error: cannot lock ref 'refs/remotes/origin/HEAD': Unable to create '/r/.git/refs/remotes/origin/HEAD.lock': Permission denied")).toBe('PERMISSION_DENIED'); expect(say("fatal: Unable to create '/r/.git/index.lock': Permission denied")).toBe('PERMISSION_DENIED')
    expect(say("fatal: Unable to create '/r/.git/index.lock': File exists.\n\nAnother git process seems to be running")).toBe('INDEX_LOCKED'); expect(say("error: cannot lock ref 'refs/remotes/origin/HEAD': Unable to create '/r/.git/refs/remotes/origin/HEAD.lock': File exists.")).toBe('INDEX_LOCKED')
    for (const text of ["error: cannot lock ref 'refs/remotes/origin/HEAD': unable to resolve reference 'refs/remotes/origin/HEAD': reference broken", 'fatal: bad object refs/remotes/origin/HEAD', 'error: refs/remotes/origin/x does not point to a valid object!']) expect(say(text)).toBe('BROKEN_REF')
    expect(say("error: cannot lock ref 'refs/remotes/origin/a/b': 'refs/remotes/origin/a' exists; cannot create 'refs/remotes/origin/a/b'")).toBe('REF_CONFLICT')
    if (windows || process.getuid?.() === 0) return
    const { d } = cloned(); const s = await box.open(d); box.put(d, 'a', '3\n'); await s.refresh(); chmodSync(join(d, '.git'), 0o555); try { expect((await failure(s.stage(ctx(s), [s.snapshot.files[0]!.id], false))).code).toBe('PERMISSION_DENIED') } finally { chmodSync(join(d, '.git'), 0o755) }
  })
  it('con reftable también se ve adónde lleva una simbólica que ya no llega', async () => {
    const d = box.init('t', '--ref-format=reftable'); box.put(d, 'a', '1'); box.commitAll(d, 'uno'); box.git(d, 'remote', 'add', 'origin', 'https://servidor.invalid/r.git'); box.git(d, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/nada'); const s = await box.open(d)
    expect((await s.health(ctx(s))).refs).toEqual([expect.objectContaining({ problem: 'dangling', target: 'refs/remotes/origin/nada' })])
  })
})

describe('bloqueos', () => {
  it('dice cuál es, a qué carpeta afecta y desde cuándo, y no lo borra', async () => {
    const { d } = cloned(); const w = join(box.base, 'otra'); box.git(d, 'worktree', 'add', '-q', '-b', 'otra', w); const s = await box.open(d); const lock = join(d, '.git/worktrees/otra/index.lock'); writeFileSync(lock, ''); writeFileSync(join(d, '.git/refs/heads/main.lock'), 'x')
    const { locks, busy } = await s.health(ctx(s)); expect(busy).toBe(false); expect(locks.map((l) => [l.what, l.worktree && join(l.worktree), l.size]).sort()).toEqual([['la referencia refs/heads/main', null, 1], ['lo preparado (el índice)', w, 0]]); expect(locks.every((l) => Date.now() - l.at < 60_000)).toBe(true)
    expect(await s.lockPath(ctx(s), locks.find((l) => l.size === 0)!.path)).toContain('index.lock'); expect((await failure(s.lockPath(ctx(s), join(d, 'a')))).code).toBe('NOT_FOUND'); expect(box.exists(d, '.git/worktrees/otra/index.lock')).toBe(true)
  })
})

describe('conexión', () => {
  it('cada causa es una causa', () => {
    const says: [string, string][] = [
      ['fatal: unable to access \'https://x/\': Could not resolve host: x', 'dns'], ['ssh: Could not resolve hostname x: Name or service not known\nfatal: Could not read from remote repository.', 'dns'], ['git@x: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.', 'auth-ssh'],
      ['Host key verification failed.\nfatal: Could not read from remote repository.', 'host-key'], ["fatal: Authentication failed for 'https://x/'", 'auth-https'], ["fatal: could not read Username for 'https://x': terminal prompts disabled", 'auth-https'], ['remote: Permission to o/r.git denied to yo.\nfatal: unable to access \'https://x/\': The requested URL returned error: 403', 'forbidden'],
      ['ERROR: Repository not found.\nfatal: Could not read from remote repository.', 'not-found'], ['remote: error: GH006: Protected branch update failed for refs/heads/main.', 'protected'], ['remote: TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.', 'protected'],
      ['fatal: unable to access \'https://x/\': SSL certificate problem: unable to get local issuer certificate', 'tls'], ['fatal: unable to access \'https://x/\': CONNECT tunnel failed, response 407', 'proxy'], ['ssh: connect to host x port 22: Connection timed out', 'timeout'], ['ssh: connect to host x port 22: Connection refused', 'refused'],
      ['error: RPC failed; curl 56 Recv failure: Connection reset by peer', 'cut'], ["git: 'remote-https' is not a git command. See 'git --help'.", 'no-tool'], ["fatal: transport 'file' not allowed", 'protocol']
    ]
    for (const [text, cause] of says) expect(causeOf(text), text).toBe(cause)
    expect(causeOf('error: pathspec no coincide')).toBeNull()
  })
  it('lo que se puede pegar en una incidencia no identifica a nadie', () => {
    const text = anonymize(`git@git.empresa.test: Permission denied (publickey).\nremote: Permission to equipo/secreto.git denied to demetrio.\nfatal: unable to access 'https://ana:clave@git.empresa.test/equipo/secreto.git/'\n${homedir()}/x /repos/cliente/a 10.1.2.3 SHA256:abcdef ghp_abcdefghijkl`, ['https://git.empresa.test/equipo/secreto.git', 'git@git.empresa.test:equipo/secreto.git'], '/repos/cliente')
    for (const secret of ['empresa', 'equipo', 'secreto', 'demetrio', 'ana', 'clave', homedir(), 'cliente', '10.1.2.3', 'abcdef']) expect(text, secret).not.toContain(secret)
    expect(text).toContain('Permission denied (publickey)')
  })
  it('leer dice cuál es la principal allí, y publicar lo ensaya sin enviar nada', async () => {
    const { d, bare } = cloned(); box.git(d, 'push', '-q', 'origin', 'main:nueva'); box.git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/nueva'); const s = await box.open(d); box.put(d, 'a', '3'); box.commitAll(d, 'tres'); await s.refresh(); const server = box.git(bare, 'for-each-ref'); box.put(d, '.git/hooks/pre-push', '#!/bin/sh\ntouch lanzado\n'); chmodSync(join(d, '.git/hooks/pre-push'), 0o755)
    expect(await s.checkConnection(ctx(s), 'origin', 'read', {})).toMatchObject({ ok: true, cause: null, principal: { there: 'nueva', here: 'main', same: false } }); expect(await s.checkConnection(ctx(s), 'origin', 'write', {})).toMatchObject({ ok: true, cause: null }); expect(box.git(bare, 'for-each-ref')).toBe(server); expect(box.exists(d, 'lanzado')).toBe(false)
    // Que allí haya algo más nuevo no quita el permiso.
    box.git(bare, 'update-ref', 'refs/heads/main', box.git(bare, 'commit-tree', '-p', 'main', '-m', 'ajeno', 'main^{tree}').trim()); expect((await s.checkConnection(ctx(s), 'origin', 'write', {})).ok).toBe(true)
  })
  it.skipIf(windows)('un SSH que no acepta la clave se cuenta como lo que es', async () => {
    const d = box.init('r'); box.put(d, 'a', '1'); box.commitAll(d, 'uno'); box.git(d, 'remote', 'add', 'origin', 'git@git.empresa.test:equipo/r.git'); const ssh = join(box.base, 'ssh'); writeFileSync(ssh, '#!/bin/sh\necho "git@git.empresa.test: Permission denied (publickey)." >&2\nexit 255\n'); chmodSync(ssh, 0o755); box.env['GIT_SSH_COMMAND'] = ssh
    const s = await box.open(d, box.runner('ssh')); const r = await s.checkConnection(ctx(s), 'origin', 'read', {}); expect(r).toMatchObject({ ok: false, cause: 'auth-ssh', transport: 'ssh', host: 'git.empresa.test' }); expect(r.report).not.toContain('empresa'); expect((await failure(s.fetch(ctx(s), 'origin', {}))).message).toContain('claves SSH')
  })
})

describe('integridad', () => {
  it('lo suelto no es un daño: se separa y se puede recuperar', async () => {
    const { d } = cloned(); box.put(d, 'b', 'x'); const lost = box.commitAll(d, 'perdido'); box.git(d, 'reset', '-q', '--hard', 'HEAD~1'); box.put(d, 'a', 'stash'); box.git(d, 'stash', '-q'); const stash = box.head(d, 'stash@{0}'); box.git(d, 'stash', 'drop', '-q'); box.git(d, 'reflog', 'expire', '--expire=now', '--all'); const s = await box.open(d); const phases: string[] = []
    const r = await s.checkIntegrity(ctx(s), { onProgress: (p) => phases.push(p) }); expect(r).toMatchObject({ damaged: [], missing: [], refs: [], limits: [] }); expect(r.loose.commits.map((c) => [c.oid, c.stash]).sort()).toEqual([[lost, false], [stash, true]].sort()); await s.createBranch(ctx(s), 'vuelve', lost, false); expect(box.head(d, 'vuelve')).toBe(lost)
  })
  it('distingue un objeto dañado de uno que falta', async () => {
    const { d } = cloned(); const blob = box.head(d, 'HEAD~1:a'); const file = join(d, '.git/objects', blob.slice(0, 2), blob.slice(2)); chmodSync(file, 0o644); writeFileSync(file, 'basura'); const s = await box.open(d)
    let r = await s.checkIntegrity(ctx(s), {}); expect(r.damaged.join()).toContain(blob); rmSync(file, { force: true }); r = await s.checkIntegrity(ctx(s), {}); expect(r.damaged).toEqual([]); expect(r.missing).toEqual([{ oid: blob, type: 'blob' }])
  })
  it('un clon poco profundo o parcial no está roto: se dice lo que no se ha podido mirar', async () => {
    const { bare } = cloned(); box.git(bare, 'config', 'uploadpack.allowFilter', 'true'); const url = windows ? `file:///${bare.replaceAll('\\', '/')}` : `file://${bare}`; box.git(box.base, 'clone', '-q', '--depth=1', url, 'poco'); box.git(box.base, 'clone', '-q', '--filter=blob:none', '--no-checkout', url, 'parcial')
    const a = await box.open(join(box.base, 'poco')); expect(await a.checkIntegrity(ctx(a), {})).toMatchObject({ damaged: [], missing: [], limits: [expect.stringContaining('poco profundo')] }); const b = await box.open(join(box.base, 'parcial')); expect(await b.checkIntegrity(ctx(b), {})).toMatchObject({ damaged: [], missing: [], limits: [expect.stringContaining('parcial')] })
  })
  it('se puede cancelar', async () => {
    const { d } = cloned(); const s = await box.open(d); const stop = new AbortController(); stop.abort(); expect((await failure(s.checkIntegrity(ctx(s), { signal: stop.signal }))).code).toBe('CANCELLED')
  })
})

describe('movimientos', () => {
  const view = async (s: RepoSession, ref = 'HEAD'): ReturnType<RepoSession['moves']> => { await s.refresh(); return s.moves(ctx(s), ref) }
  it('cuenta por dónde ha pasado la rama y qué ha quedado fuera', async () => {
    const { d } = cloned(); box.put(d, 'b', 'x'); const lost = box.commitAll(d, 'perdido'); box.git(d, 'reset', '-q', '--hard', 'HEAD~1'); box.git(d, 'commit', '-q', '--amend', '-m', 'dos, mejor'); const { moves, truncated } = await view(await box.open(d), 'refs/heads/main')
    expect(moves.map((m) => m.kind)).toEqual(['amend', 'reset', 'commit', 'commit', 'commit']); expect(moves.find((m) => m.oid === lost)).toMatchObject({ subject: 'perdido', only: true }); expect(moves.at(-1)).toMatchObject({ subject: 'uno', only: false }); expect(truncated).toBe(false); expect(Math.abs(Date.now() / 1000 - moves[0]!.at)).toBeLessThan(120)
  })
  it('encuentra una rama borrada por otro programa y la devuelve a su sitio', async () => {
    const { d } = cloned(); box.git(d, 'switch', '-qc', 'feat/borrada'); box.put(d, 'b', 'x'); const tip = box.commitAll(d, 'su trabajo'); box.git(d, 'switch', '-q', 'main'); box.git(d, 'switch', '-qc', 'temporal'); box.git(d, 'switch', '-q', 'main'); box.git(d, 'branch', '-qD', 'feat/borrada'); box.git(d, 'branch', '-m', 'temporal', 'con-otro-nombre')
    const s = await box.open(d); const { lost } = await view(s); expect(lost.find((b) => b.name === 'feat/borrada')).toMatchObject({ oid: tip, subject: 'su trabajo', only: true }); await s.createBranch(ctx(s), 'feat/borrada', tip, false); expect((await view(s)).lost.map((b) => b.name)).not.toContain('feat/borrada')
  })
  it('sin registro, o con una rama que no existe, lo dice', async () => {
    const d = box.init('v'); expect(await view(await box.open(d))).toEqual({ moves: [], truncated: false, lost: [] }); const { d: e } = ((): { d: string } => { const x = box.init('w'); box.git(x, 'config', 'core.logAllRefUpdates', 'false'); box.put(x, 'a', '1'); box.commitAll(x, 'uno'); return { d: x } })(); const s = await box.open(e); expect((await view(s, 'refs/heads/main')).moves).toEqual([]); expect((await failure(view(s, 'refs/heads/no'))).code).toBe('NOT_FOUND')
  })
})
