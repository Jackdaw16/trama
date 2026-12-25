import { AppError } from '../../src/main/git/app-error'
import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createSandbox, ctx, ids, row, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

it('una baja preparada y una alta sin seguimiento comparten ruta', async () => {
  const d = box.init()
  box.put(d, 'f.txt', 'abc\n')
  box.commitAll(d, 'base')
  unlinkSync(join(d, 'f.txt'))
  const s = await box.open(d)
  await s.stage(ctx(s), ids(s, 'f.txt'), false)
  box.put(d, 'f.txt', 'xyz\n')
  await s.refresh()
  const removed = s.snapshot.files.find(f => f.path === 'f.txt' && f.index === 'D')!
  const fresh = s.snapshot.files.find(f => f.path === 'f.txt' && f.worktree === '?')!
  const a = await s.readDiff(ctx(s), { fileId: removed.id, side: 'index' })
  const b = await s.readDiff(ctx(s), { fileId: fresh.id, side: 'worktree' })
  if (a.kind !== 'patch' || b.kind !== 'patch') throw new Error([a.kind, b.kind].join('/'))
  expect(a.patch).toContain('-abc')
  expect(b.patch).toContain('+xyz')
  await s.unstage(ctx(s), [removed.id], false)
  expect(box.git(d, 'show', ':f.txt')).toBe('abc\n')
  expect(box.read(d, 'f.txt')).toBe('xyz\n')
  expect(box.git(d, 'status', '--short')).toBe(' M f.txt\n')
})

it('un segundo cliente prepara otra versión justo después de apply', async () => {
  const d = box.init()
  const base = Array.from({length: 40}, (_, i) => String(i)).join('\n') + '\n'
  const work = base.replace('10\n', 'diez\n').replace('30\n', 'treinta\n')
  box.put(d, 'f.txt', base)
  box.commitAll(d, 'base')
  box.put(d, 'f.txt', work)
  const runner = box.runner()
  const run = runner.run.bind(runner)
  let injected = false
  runner.run = async req => {
    const result = await run(req)
    if (!injected && req.args[0] === 'apply' && req.args.includes('--cached') && result.code === 0) {
      injected = true
      box.put(d, 'f.txt', 'externo\n')
      box.git(d, 'add', '--', 'f.txt')
      box.put(d, 'f.txt', work)
    }
    return result
  }
  const s = await box.open(d, runner)
  const p = await s.readDiff(ctx(s), { fileId: row(s, 'f.txt').id, side: 'worktree' })
  if (p.kind !== 'patch' || !p.patchId) throw new Error('Falta el parche')
  const result = (await Promise.allSettled([s.hunks(ctx(s), p.patchId, [0], 'worktree')]))[0]!
  expect(injected).toBe(true)
  expect(box.git(d, 'show', ':f.txt')).toBe('externo\n')
  expect(box.read(d, 'f.txt')).toBe(work)
  expect(result.status).toBe('rejected')
})

it('el push nunca publica un commit posterior al revisado', async () => {
  const d = box.init()
  const bare = join(box.base, 'origin.git')
  box.git(box.base, 'init', '--bare', '-b', 'main', bare)
  box.git(d, 'remote', 'add', 'origin', bare)
  box.put(d, 'f.txt', '1\n')
  const start = box.commitAll(d, 'base')
  box.git(d, 'push', '-u', 'origin', 'main')
  box.put(d, 'f.txt', '2\n')
  const approved = box.commitAll(d, 'revisado')
  const runner = box.runner()
  const run = runner.run.bind(runner)
  let external = ''
  runner.run = async req => {
    if (!external && req.args[0] === 'push') {
      box.put(d, 'f.txt', '3\n')
      external = box.commitAll(d, 'no revisado')
    }
    return run(req)
  }
  const s = await box.open(d, runner)
  const plan = await s.planPush(ctx(s), null)
  expect(plan.oid).toBe(approved)
  const result = (await Promise.allSettled([s.confirmPush(plan.planId, {})]))[0]!
  const actual = box.head(bare, 'refs/heads/main')
  expect(external).not.toBe('')
  expect(actual).not.toBe(external)
  expect([start, approved]).toContain(actual)
  if (result.status === 'fulfilled') {
    expect(result.value.oid).toBe(approved)
    expect(actual).toBe(approved)
  }
})

it('al perder la respuesta de push verifica el destino de escritura', async () => {
  const d = box.init()
  const source = join(box.base, 'source.git')
  const target = join(box.base, 'target.git')
  for (const dir of [source, target]) box.git(box.base, 'init', '--bare', '-b', 'main', dir)
  box.git(d, 'remote', 'add', 'origin', source)
  box.put(d, 'x', 'base\n')
  const base = box.commitAll(d, 'base')
  box.git(d, 'push', '-u', 'origin', 'main')
  box.git(d, 'remote', 'set-url', '--push', 'origin', target)
  box.put(d, 'x', 'nuevo\n')
  const approved = box.commitAll(d, 'nuevo')
  const runner = box.runner()
  const run = runner.run.bind(runner)
  let attempts = 0
  runner.run = async req => {
    const result = await run(req)
    if (req.args[0] === 'push' && result.code === 0) {
      attempts++
      throw new AppError('TIMEOUT', 'Respuesta perdida después del envío')
    }
    return result
  }
  const s = await box.open(d, runner)
  const plan = await s.planPush(ctx(s), null)
  const result = (await Promise.allSettled([s.confirmPush(plan.planId, {})]))[0]!
  expect(result.status).toBe('rejected')
  if (result.status === 'rejected') expect(result.reason).toMatchObject({code: 'RESULT_UNKNOWN'})
  expect(box.head(source, 'refs/heads/main')).toBe(base)
  expect(box.head(target, 'refs/heads/main')).toBe(approved)
  const verified = await s.verifyPush(plan.planId)
  expect(attempts).toBe(1)
  expect(verified).toMatchObject({published: true, remoteOid: approved})
})
