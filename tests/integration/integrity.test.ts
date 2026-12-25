import { chmodSync, existsSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitRequest, GitRunner } from '../../src/main/git/exec'
import { AppError } from '../../src/main/git/app-error'
import type { RepoSession } from '../../src/main/git/session'
import { createSandbox, ctx, failure, ids, onlyUtf8, row, windows, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const lines = Array.from({ length: 40 }, (_, i) => String(i))
const BASE = `${lines.join('\n')}\n`
const WORK = BASE.replace('10\n', 'diez\n').replace('30\n', 'treinta\n')

/** Ejecuta `action` una sola vez, antes o después de la primera orden que cumpla `when`. */
function intercept(runner: GitRunner, when: (r: GitRequest) => boolean, action: () => void, moment: 'before' | 'after' = 'before'): { done: () => boolean } {
  const run = runner.run.bind(runner)
  let fired = false
  runner.run = async (request) => {
    const hit = !fired && when(request)
    if (hit && moment === 'before') { fired = true; action() }
    const result = await run(request)
    if (hit && moment === 'after') { fired = true; action() }
    return result
  }
  return { done: () => fired }
}
const command = (name: string) => (r: GitRequest): boolean => r.args[0] === name
async function patchId(s: RepoSession, path: string, side: 'index' | 'worktree'): Promise<string> {
  const doc = await s.readDiff(ctx(s), { fileId: row(s, path).id, side })
  if (doc.kind !== 'patch' || !doc.patchId) throw new Error(`Falta el parche: ${doc.kind}`)
  return doc.patchId
}

describe('A1 · identidad de los registros de estado', () => {
  async function recreated(): Promise<{ d: string; s: RepoSession; removed: string; fresh: string }> {
    const d = box.init()
    box.put(d, 'f.txt', 'abc\n'); box.put(d, 'g.txt', 'g\n'); box.commitAll(d, 'base')
    box.git(d, 'rm', '-q', '--cached', 'f.txt'); box.put(d, 'f.txt', 'xyz\n')
    const s = await box.open(d)
    const rows = s.snapshot.files.filter((f) => f.path === 'f.txt')
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.twin)).toBe(true)
    return { d, s, removed: rows.find((r) => r.index === 'D')!.id, fresh: rows.find((r) => r.worktree === '?')!.id }
  }
  it('cuenta un archivo con dos apariciones y no confunde sus diferencias', async () => {
    const { s, removed, fresh } = await recreated()
    expect(removed).not.toBe(fresh)
    expect(s.snapshot.counts).toMatchObject({ paths: 1, staged: 1, unstaged: 0, untracked: 1 })
    expect((await s.preflight(ctx(s))).findings).toContainEqual(expect.objectContaining({ code: 'partial', path: 'f.txt' }))
  })
  it('preparar el archivo recreado sustituye la baja, lo dice y se puede deshacer', async () => {
    const { d, s, fresh } = await recreated()
    const before = box.git(d, 'ls-files', '--stage')
    const change = await s.stage(ctx(s), [fresh], false)
    expect(change).toMatchObject({ count: 1, replaced: ['f.txt'], review: [] })
    expect(box.git(d, 'show', ':f.txt')).toBe('xyz\n')
    expect(s.snapshot.files).toMatchObject([{ path: 'f.txt', index: 'M', worktree: '.' }])
    await s.undoIndex(ctx(s), change.undo!.id)
    expect(box.git(d, 'ls-files', '--stage')).toBe(before)
    expect(box.read(d, 'f.txt')).toBe('xyz\n')
  })
  it('una selección con los dos registros no los mezcla, en ningún sentido', async () => {
    const { d, s, removed, fresh } = await recreated()
    await s.stage(ctx(s), [removed, fresh], false)
    expect(box.git(d, 'status', '--short')).toBe('M  f.txt\n')
    box.git(d, 'rm', '-q', '--cached', 'f.txt'); await s.refresh()
    await s.unstage(ctx(s), s.snapshot.files.map((f) => f.id), false)
    expect(box.git(d, 'status', '--short')).toBe(' M f.txt\n')
  })
  it('un identificador de una vista anterior no actúa sobre lo que hay ahora en esa ruta', async () => {
    const { d, s, removed, fresh } = await recreated()
    const old = ctx(s)
    box.git(d, 'add', 'f.txt'); await s.refresh()
    const now = box.fingerprint(d)
    expect((await failure(s.unstage(old, [removed], true))).code).toBe('STALE_STATE')
    expect((await failure(Promise.resolve().then(() => s.stage(ctx(s), [fresh], true)))).code).toBe('STALE_STATE')
    expect(box.fingerprint(d)).toBe(now)
  })
  it('un MM sigue siendo un único registro con dos comparaciones', async () => {
    const d = box.init()
    box.put(d, 'f.txt', '1\n'); box.commitAll(d, 'base')
    box.put(d, 'f.txt', '2\n'); box.git(d, 'add', 'f.txt'); box.put(d, 'f.txt', '3\n')
    const s = await box.open(d)
    expect(s.snapshot.files).toHaveLength(1)
    expect(s.snapshot.files[0]).toMatchObject({ index: 'M', worktree: 'M' })
    expect(s.snapshot.files[0]!.twin).toBeUndefined()
    expect(s.snapshot.counts).toMatchObject({ paths: 1, staged: 1, unstaged: 1 })
    const [a, b] = [await s.readDiff(ctx(s), { fileId: 'f1', side: 'index' }), await s.readDiff(ctx(s), { fileId: 'f1', side: 'worktree' })]
    expect(a).toMatchObject({ kind: 'patch', patch: expect.stringContaining('-1\n+2\n') as string })
    expect(b).toMatchObject({ kind: 'patch', patch: expect.stringContaining('-2\n+3\n') as string })
  })
  it('el stash incluye el archivo recreado y así lo anuncia', async () => {
    const { d, s } = await recreated()
    box.put(d, 'suelto', 'x\n'); await s.refresh()
    expect(s.planStash(ctx(s))).toEqual({ staged: ['f.txt'], unstaged: ['f.txt'], excludedUntracked: 1 })
    const { oid } = await s.saveStash(ctx(s), 'con recreado')
    expect(box.git(d, 'show', `${oid}:f.txt`)).toBe('xyz\n')
  })
  it.skipIf(onlyUtf8)('dos nombres que no son UTF-8 y se ven iguales son registros distintos', async () => {
    const d = box.init()
    for (const byte of [0xe1, 0xe9]) writeFileSync(Buffer.concat([Buffer.from(`${d}/x`), Buffer.from([byte])]), 'x')
    const s = await box.open(d)
    expect(s.snapshot.files.map((f) => f.path)).toEqual(['x�', 'x�'])
    expect(new Set(s.snapshot.files.map((f) => f.id)).size).toBe(2)
  })
})

describe('A2 · escribir en el índice sin pisar a otro cliente', () => {
  function repo(): string {
    const d = box.init()
    box.put(d, 'f.txt', BASE); box.put(d, 'g.txt', 'g\n'); box.commitAll(d, 'base')
    box.put(d, 'f.txt', WORK)
    return d
  }
  /** Otro cliente prepara `content` en `path` sin cambiar el disco. */
  function external(d: string, path: string, content: string): void {
    const now = box.exists(d, path) ? box.read(d, path) : null
    box.put(d, path, content); box.git(d, 'add', '--', path)
    if (now !== null) box.put(d, path, now)
  }

  it.each([['la misma ruta', 'f.txt'], ['una ruta ajena', 'g.txt']])('al retirar un bloque, otro cliente cambia %s y su versión se queda', async (_name, path) => {
    const d = repo(); box.git(d, 'add', 'f.txt')
    const runner = box.runner(); const s = await box.open(d, runner)
    const id = await patchId(s, 'f.txt', 'index')
    const hit = intercept(runner, command('apply'), () => external(d, path, 'externo\n'), 'after')
    expect((await failure(s.hunks(ctx(s), id, [0], 'index'))).code).toBe('STALE_STATE')
    expect(hit.done()).toBe(true)
    expect(box.git(d, 'show', `:${path}`)).toBe('externo\n')
    if (path !== 'f.txt') expect(box.git(d, 'show', ':f.txt')).toBe(WORK)
    expect(box.read(d, 'f.txt')).toBe(WORK)
    expect(s.snapshot.files.some((f) => f.path === path)).toBe(true)
  })
  it('al preparar un bloque, un cambio ajeno en otra ruta tampoco se pierde ni se da por bueno', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    const id = await patchId(s, 'f.txt', 'worktree')
    intercept(runner, command('apply'), () => external(d, 'g.txt', 'externo\n'), 'after')
    expect((await failure(s.hunks(ctx(s), id, [0], 'worktree'))).code).toBe('STALE_STATE')
    expect(box.git(d, 'show', ':g.txt')).toBe('externo\n')
    expect(box.git(d, 'show', ':f.txt')).toBe(BASE)
  })
  it.each([['preparar', 'add'], ['retirar', 'reset'], ['deshacer', 'update-index']])('%s archivos enteros compara antes de instalar', async (_name, verb) => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    let change = verb === 'add' ? null : await s.stage(ctx(s), ids(s, 'f.txt'), false)
    if (verb === 'reset') change = null
    intercept(runner, command(verb), () => external(d, 'f.txt', 'externo\n'), 'after')
    const attempt = verb === 'add' ? s.stage(ctx(s), ids(s, 'f.txt'), false) : verb === 'reset' ? s.unstage(ctx(s), ids(s, 'f.txt'), true) : s.undoIndex(ctx(s), change!.undo!.id)
    expect((await failure(attempt)).code).toBe('STALE_STATE')
    expect(box.git(d, 'show', ':f.txt')).toBe('externo\n')
    expect(box.read(d, 'f.txt')).toBe(WORK)
  })
  it('un cambio posterior a la escritura se conserva, se señala y anula el deshacer', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    const id = await patchId(s, 'f.txt', 'worktree')
    let applied = false
    intercept(runner, command('apply'), () => { applied = true }, 'after')
    intercept(runner, (r) => applied && r.args[0] === 'status', () => external(d, 'f.txt', 'externo\n'))
    const change = await s.hunks(ctx(s), id, [0], 'worktree')
    expect(change).toMatchObject({ undo: null, review: ['f.txt'] })
    expect(box.git(d, 'show', ':f.txt')).toBe('externo\n')
  })
  it('un git status ajeno que solo refresca el índice no estropea la operación', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    const id = await patchId(s, 'f.txt', 'worktree')
    const index = (): string => box.gitRaw(d, 'hash-object', '--no-filters', '.git/index').toString()
    let moved = false
    intercept(runner, command('apply'), () => {
      const before = index()
      utimesSync(join(d, 'g.txt'), new Date(1e12), new Date(1e12)); box.git(d, 'status')
      moved = index() !== before
    }, 'after')
    const change = await s.hunks(ctx(s), id, [0], 'worktree')
    expect(moved).toBe(true)
    expect(change.undo).not.toBeNull()
    expect(box.git(d, 'show', ':f.txt')).toBe(BASE.replace('10\n', 'diez\n'))
  })
  it('si no se puede releer tras escribir, no hay éxito falso, ni deshacer, ni segundo intento', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    const id = await patchId(s, 'f.txt', 'worktree')
    const run = runner.run.bind(runner)
    let applies = 0
    runner.run = async (r) => {
      if (r.args[0] === 'apply') applies++
      if (applies > 0 && r.args[0] === 'status') throw new AppError('TIMEOUT', 'Git no responde')
      return run(r)
    }
    expect((await failure(s.hunks(ctx(s), id, [0], 'worktree'))).code).toBe('RESULT_UNKNOWN')
    expect(applies).toBe(1)
    expect(box.git(d, 'show', ':f.txt')).toBe(BASE.replace('10\n', 'diez\n'))
    runner.run = run
    await s.refresh()
    expect(row(s, 'f.txt')).toMatchObject({ index: 'M', worktree: 'M' })
  })
  it('no prepara un contenido que el editor guardó mientras tanto', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    intercept(runner, command('add'), () => box.put(d, 'f.txt', `${WORK}recién guardado\n`))
    expect((await failure(s.stage(ctx(s), ids(s, 'f.txt'), false))).code).toBe('STALE_STATE')
    expect(box.git(d, 'show', ':f.txt')).toBe(BASE)
  })
  it('no deja bloqueos ni borradores propios, y respeta un bloqueo ajeno', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    const run = runner.run.bind(runner); const drafts = new Set<string>()
    runner.run = (r) => { const file = r.env?.['GIT_INDEX_FILE']; if (file) drafts.add(dirname(file)); return run(r) }
    await s.stage(ctx(s), ids(s, 'f.txt'), false)
    expect(existsSync(join(d, '.git/index.lock'))).toBe(false)
    box.put(d, '.git/index.lock', 'ajeno')
    expect((await failure(s.unstage(ctx(s), ids(s, 'f.txt'), false))).code).toBe('INDEX_LOCKED')
    expect(box.read(d, '.git/index.lock')).toBe('ajeno')
    expect(drafts.size).toBe(2)
    expect([...drafts].filter((f) => existsSync(f))).toEqual([])
  })
  it('Git sigue detectando un archivo cambiado en el mismo instante en que se preparó', async () => {
    const d = box.init(); box.put(d, 'f', 'aaaa\n'); box.commitAll(d, 'base')
    const s = await box.open(d)
    for (let i = 0; i < 12; i++) {
      box.put(d, 'f', `b${String(i).padStart(3, '0')}\n`); await s.refresh()
      await s.stage(ctx(s), ids(s, 'f'), true)
      box.put(d, 'f', `c${String(i).padStart(3, '0')}\n`)
      expect(box.git(d, 'status', '--short')).toBe('MM f\n')
    }
  })
  it.each([['índice dividido', ['core.splitIndex', 'true']], ['caché de no rastreados', ['core.untrackedCache', 'true']], ['índice v4', ['index.version', '4']]] as [string, [string, string]][])('funciona con %s', async (_name, [key, value]) => {
    const d = repo(); box.git(d, 'config', key, value); box.git(d, 'update-index', '--force-write-index')
    const s = await box.open(d)
    const change = await s.hunks(ctx(s), await patchId(s, 'f.txt', 'worktree'), [1], 'worktree')
    expect(box.git(d, 'show', ':f.txt')).toBe(BASE.replace('30\n', 'treinta\n'))
    await s.undoIndex(ctx(s), change.undo!.id)
    expect(box.git(d, 'show', ':f.txt')).toBe(BASE)
    expect(box.tryGit(d, 'fsck', '--strict').code).toBe(0)
  })
  // Hasta rc.2 esta prueba daba por bueno que g.txt entrara en el commit con un aviso. No basta con avisar.
  it('confirmar mientras otro cliente prepara algo lo deja fuera, en el índice, y lo dice', async () => {
    const d = repo(); box.git(d, 'add', 'f.txt'); const runner = box.runner(); const s = await box.open(d, runner)
    intercept(runner, command('commit'), () => external(d, 'g.txt', 'externo\n'))
    const outcome = await s.commit(ctx(s), 'uno')
    expect(outcome).toMatchObject({ contentChanged: false, aside: [{ path: 'g.txt', committed: false }] })
    expect(box.git(d, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('f.txt')
    expect(box.git(d, 'show', ':g.txt')).toBe('externo\n')
  })
})

describe('A3 · publicar exactamente lo revisado', () => {
  function remote(format: 'sha1' | 'sha256' = 'sha1'): { d: string; bare: string; oid: string } {
    const flags = [`--object-format=${format}`]
    const bare = join(box.base, 'origin.git')
    box.git(box.base, 'init', '-q', '--bare', '-b', 'main', ...flags, bare)
    const d = box.init('repo', ...flags)
    box.git(d, 'remote', 'add', 'origin', bare)
    box.put(d, 'f', '1\n')
    return { d, bare, oid: box.commitAll(d, 'uno') }
  }
  const advance = (d: string): string => { box.put(d, 'f', `${Math.random()}\n`); return box.commitAll(d, 'no revisado') }

  it.each(['sha1', 'sha256'] as const)('primera publicación con %s: el OID aprobado y el seguimiento', async (format) => {
    const { d, bare, oid } = remote(format)
    const s = await box.open(d)
    const plan = await s.planPush(ctx(s), null)
    expect(plan).toMatchObject({ oid, setUpstream: true, readsFrom: null })
    expect(await s.confirmPush(plan.planId, {})).toMatchObject({ oid, created: true, tracking: 'configured' })
    expect(box.head(bare, 'refs/heads/main')).toBe(oid)
    expect(box.git(d, 'config', '--get-regexp', '^branch\\.')).toBe('branch.main.remote origin\nbranch.main.merge refs/heads/main\n')
    expect(s.snapshot.upstream).toMatchObject({ name: 'origin/main', ahead: 0, behind: 0 })
    const next = advance(d); await s.refresh()
    const second = await s.planPush(ctx(s), null)
    expect(await s.confirmPush(second.planId, {})).toMatchObject({ oid: next, tracking: 'unchanged' })
    expect(box.head(bare, 'refs/heads/main')).toBe(next)
  })
  it('si la rama avanza durante la primera publicación, lo nuevo queda por enviar', async () => {
    const { d, bare, oid } = remote(); const runner = box.runner(); const s = await box.open(d, runner)
    const plan = await s.planPush(ctx(s), null)
    let later = ''
    intercept(runner, command('push'), () => { later = advance(d) })
    expect(await s.confirmPush(plan.planId, {})).toMatchObject({ oid, tracking: 'configured' })
    expect(box.head(bare, 'refs/heads/main')).toBe(oid)
    expect(box.head(d)).toBe(later)
    expect(s.snapshot.upstream).toMatchObject({ ahead: 1, behind: 0 })
  })
  it('si la rama local desaparece o alguien configura el seguimiento, queda publicado y pendiente', async () => {
    const { d, bare, oid } = remote(); const runner = box.runner(); const s = await box.open(d, runner)
    const plan = await s.planPush(ctx(s), null)
    intercept(runner, command('push'), () => box.git(d, 'branch', '-m', 'main', 'otra'))
    const outcome = await s.confirmPush(plan.planId, {})
    expect(outcome).toMatchObject({ oid, tracking: 'pending' })
    expect(outcome.trackingReason).toContain('ya no existe')
    expect(box.head(bare, 'refs/heads/main')).toBe(oid)
    expect(box.tryGit(d, 'config', '--get-regexp', '^branch\\.').stdout).toBe('')
  })
  it('un plan vale para un envío, también con doble clic', async () => {
    const { d, bare, oid } = remote(); const runner = box.runner(); const s = await box.open(d, runner)
    const plan = await s.planPush(ctx(s), null)
    let pushes = 0
    const run = runner.run.bind(runner)
    runner.run = (r) => { if (r.args[0] === 'push') pushes++; return run(r) }
    const twice = await Promise.allSettled([s.confirmPush(plan.planId, {}), Promise.resolve().then(() => s.confirmPush(plan.planId, {}))])
    expect(twice.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect((await failure(Promise.resolve().then(() => s.confirmPush(plan.planId, {})))).code).toBe('STALE_STATE')
    expect(pushes).toBe(1)
    expect(box.head(bare, 'refs/heads/main')).toBe(oid)
  })
  it('cambiar el destino justo al enviar no desvía el commit', async () => {
    const { d, bare, oid } = remote(); const other = join(box.base, 'otro.git')
    box.git(box.base, 'init', '-q', '--bare', '-b', 'main', other)
    const runner = box.runner(); const s = await box.open(d, runner)
    const plan = await s.planPush(ctx(s), null)
    intercept(runner, command('push'), () => box.git(d, 'remote', 'set-url', 'origin', other))
    const outcome = await s.confirmPush(plan.planId, {})
    expect(box.head(bare, 'refs/heads/main')).toBe(oid)
    expect(box.tryGit(other, 'rev-parse', '--verify', 'refs/heads/main').code).not.toBe(0)
    expect(outcome).toMatchObject({ tracking: 'pending' })
  })
  it('una reescritura encadenada de direcciones no se envía a ciegas', async () => {
    const { d, bare } = remote()
    box.git(d, 'remote', 'set-url', 'origin', 'corto:'); box.git(d, 'config', `url.${bare}.insteadOf`, 'corto:')
    const s = await box.open(d)
    const plan = await s.planPush(ctx(s), null)
    expect(plan.destination).toBe(bare)
    box.git(d, 'config', `url.${bare}x.insteadOf`, bare)
    expect((await failure(s.confirmPush(plan.planId, {}))).code).toBe('REMOTE_UNSUPPORTED')
    expect(box.tryGit(bare, 'rev-parse', '--verify', 'refs/heads/main').code).not.toBe(0)
  })
  it.skipIf(windows)('un rechazo del servidor no cambia el destino ni permite reutilizar el plan', async () => {
    const { d, bare } = remote()
    box.put(bare, 'hooks/pre-receive', '#!/bin/sh\necho "rama protegida" >&2\nexit 1\n'); chmodSync(join(bare, 'hooks/pre-receive'), 0o755)
    const s = await box.open(d)
    const plan = await s.planPush(ctx(s), null)
    const error = await failure(s.confirmPush(plan.planId, {}))
    expect(error.code).toBe('PUSH_REJECTED')
    expect(error.detail).toContain('rama protegida')
    expect(box.git(bare, 'for-each-ref')).toBe('')
    expect(s.snapshot.upstream).toBeNull()
    expect((await failure(Promise.resolve().then(() => s.confirmPush(plan.planId, {})))).code).toBe('STALE_STATE')
    expect(await s.verifyPush(plan.planId)).toMatchObject({ status: 'absent', published: false, remoteOid: null })
  })
})

describe('A4 · comprobar un envío incierto en el destino aprobado', () => {
  /** Lectura y escritura en servidores distintos; el envío se pierde antes de llegar o después. */
  async function lost(when: 'before' | 'after'): Promise<{ d: string; s: RepoSession; source: string; target: string; planId: string; oid: string; base: string; args: string[] }> {
    const d = box.init()
    const source = join(box.base, 'lectura.git'); const target = join(box.base, 'escritura.git')
    for (const dir of [source, target]) box.git(box.base, 'init', '-q', '--bare', '-b', 'main', dir)
    box.git(d, 'remote', 'add', 'origin', source); box.put(d, 'x', 'base\n')
    const base = box.commitAll(d, 'base')
    for (const dir of [source, target]) box.git(d, 'push', '-q', dir, 'main')
    box.git(d, 'fetch', '-q', 'origin'); box.git(d, 'branch', '-q', '-u', 'origin/main')
    box.git(d, 'remote', 'set-url', '--push', 'origin', target)
    box.put(d, 'x', 'nuevo\n'); const oid = box.commitAll(d, 'nuevo')
    const runner = box.runner(); const run = runner.run.bind(runner); const args: string[] = []
    runner.run = async (r) => {
      args.push(...r.args)
      if (r.args[0] !== 'push') return run(r)
      if (when === 'after') await run(r)
      throw new AppError('TIMEOUT', 'Respuesta perdida')
    }
    const s = await box.open(d, runner)
    const plan = await s.planPush(ctx(s), null)
    expect(plan).toMatchObject({ destination: target, readsFrom: source })
    expect((await failure(s.confirmPush(plan.planId, {}))).code).toBe('RESULT_UNKNOWN')
    return { d, s, source, target, planId: plan.planId, oid, base, args }
  }
  it('falso positivo inverso: el commit solo está en el servidor de lectura', async () => {
    const { d, s, source, planId, oid, base } = await lost('before')
    box.git(d, 'push', '-q', source, 'main')
    expect(box.head(source, 'refs/heads/main')).toBe(oid)
    expect(await s.verifyPush(planId)).toMatchObject({ status: 'different', published: null, remoteOid: base })
  })
  it('una punta que ya avanzó: incluida si se puede demostrar, incierta si no', async () => {
    const { d, s, target, planId } = await lost('after')
    const other = join(box.base, 'otra-persona'); box.git(box.base, 'clone', '-q', target, other)
    box.put(other, 'y', 'y\n'); const later = box.commitAll(other, 'después'); box.git(other, 'push', '-q')
    expect(await s.verifyPush(planId)).toMatchObject({ status: 'different', published: null, remoteOid: later })
    box.git(d, 'fetch', '-q', target)
    expect(await s.verifyPush(planId)).toMatchObject({ status: 'contained', published: true, remoteOid: later })
  })
  it('rama ausente y consulta fallida no son lo mismo', async () => {
    const { s, target, planId } = await lost('before')
    box.git(target, 'update-ref', '-d', 'refs/heads/main')
    expect(await s.verifyPush(planId)).toMatchObject({ status: 'absent', published: false })
    renameSync(target, `${target}.fuera`)
    expect(await s.verifyPush(planId)).toMatchObject({ status: 'unknown', published: null })
    renameSync(`${target}.fuera`, target)
  })
  it('si la configuración cambia, pregunta al destino aprobado y no al nuevo', async () => {
    const { d, s, planId, oid } = await lost('after')
    const nuevo = join(box.base, 'nuevo.git'); box.git(box.base, 'init', '-q', '--bare', nuevo)
    box.git(d, 'remote', 'set-url', '--push', 'origin', nuevo)
    expect(await s.verifyPush(planId)).toMatchObject({ status: 'confirmed', published: true, remoteOid: oid })
  })
  it('las credenciales de una dirección no llegan a argv, a la interfaz ni al registro', async () => {
    const d = box.init(); box.put(d, 'x', 'x\n'); box.commitAll(d, 'x')
    box.git(d, 'remote', 'add', 'origin', 'https://ana:clave-ficticia@127.0.0.1:9/r.git')
    const runner = box.runner('https:ssh'); const run = runner.run.bind(runner); const seen: string[] = []
    runner.run = (r) => { seen.push(...r.args); return run(r) }
    const s = await box.open(d, runner)
    const plan = await s.planPush(ctx(s), null)
    const error = await failure(s.confirmPush(plan.planId, {}))
    const check = await s.verifyPush(plan.planId)
    expect(check).toMatchObject({ status: 'unknown', published: null })
    expect(JSON.stringify([plan, error.toInfo(), check, seen])).not.toContain('clave-ficticia')
    expect(plan.destination).toBe('https://•••@127.0.0.1:9/r.git')
  })
})

describe('una ruta que nadie eligió no cambia en el índice', () => {
  it('retirar la baja de un archivo no expulsa lo preparado en la carpeta que lo sustituye', async () => {
    const d = box.init(); box.put(d, 'df', 'uno\n'); box.commitAll(d, 'base')
    rmSync(join(d, 'df')); box.put(d, 'df/dentro.txt', 'solo en el índice\n'); box.git(d, 'add', '-A'); box.put(d, 'df/dentro.txt', 'otra cosa en el disco\n')
    const s = await box.open(d); const before = box.git(d, 'ls-files', '-s')
    const error = await failure(s.unstage(ctx(s), ids(s, 'df'), true))
    expect(error.code).toBe('UNSUPPORTED_FILE'); expect(error.message).toContain('df/dentro.txt')
    expect(box.git(d, 'ls-files', '-s')).toBe(before)
    // Las dos juntas sí: es lo que el usuario ha pedido, y vuelve exactamente a HEAD.
    await s.unstage(ctx(s), ids(s, 'df', 'df/dentro.txt'), true)
    expect(box.git(d, 'diff', '--cached', '--name-only')).toBe('')
    expect(box.read(d, 'df/dentro.txt')).toBe('otra cosa en el disco\n')
  })
})
