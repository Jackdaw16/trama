import { afterEach, beforeEach, expect, it } from 'vitest'
import { createSandbox, ctx, row, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

it('no confirma silenciosamente un archivo preparado por otro cliente', async () => {
  const d = box.init()
  box.git(d, 'config', 'core.autocrlf', 'false')
  box.put(d, 'first.txt', '1\n')
  const base = box.commitAll(d, 'base')
  box.put(d, 'first.txt', '2\n')
  box.git(d, 'add', '--', 'first.txt')
  box.put(d, 'other.txt', 'editor\n')
  const runner = box.runner()
  const run = runner.run.bind(runner)
  let armed = false
  let fired = false
  runner.run = async req => {
    if (armed && !fired && req.args[0] === 'diff' && req.args.includes('--raw') && req.args.includes('--cached')) {
      fired = true
      box.git(d, 'add', '--', 'other.txt')
    }
    return run(req)
  }
  const s = await box.open(d, runner)
  expect(box.git(d, 'diff', '--cached', '--name-only').trim()).toBe('first.txt')
  armed = true
  const result = (await Promise.allSettled([s.commit(ctx(s), 'solo first.txt')]))[0]!
  expect(fired).toBe(true)
  expect(box.read(d, 'other.txt')).toBe('editor\n')
  expect(box.git(d, 'show', ':other.txt')).toBe('editor\n')
  if (result.status === 'rejected') {
    expect(box.head(d)).toBe(base)
    expect(result.reason).toMatchObject({ code: 'STALE_STATE' })
    expect(box.git(d, 'show', ':first.txt')).toBe('2\n')
  } else {
    expect(box.head(d)).toBe(result.value.oid)
    expect(box.git(d, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('first.txt')
    expect(box.git(d, 'show', 'HEAD:first.txt')).toBe('2\n')
    expect(box.git(d, 'diff', '--cached', '--name-only').trim()).toBe('other.txt')
  }
})

it.each(['merge', 'diff3'])('identifica bases distintas con ambos lados idénticos en %s', async style => {
  const d = box.init()
  box.git(d, 'config', 'core.autocrlf', 'false')
  box.git(d, 'config', 'merge.conflictStyle', style)
  const lines = (a: string, b: string): string =>
    Array.from({ length: 44 }, (_, i) => i === 4 ? a : i === 32 ? b : 'line ' + i).join('\n') + '\n'
  box.put(d, 'file.txt', lines('original A', 'original B'))
  box.commitAll(d, 'base')
  box.git(d, 'switch', '-c', 'other')
  box.put(d, 'file.txt', lines('other', 'other'))
  box.commitAll(d, 'other')
  box.git(d, 'switch', 'main')
  box.put(d, 'file.txt', lines('mine', 'mine'))
  box.commitAll(d, 'mine')
  expect(box.tryGit(d, 'merge', 'other').code).toBe(1)
  const s = await box.open(d)
  const id = row(s, 'file.txt').id
  const read = async () => {
    const doc = await s.readConflict(ctx(s), id)
    if (doc.kind !== 'text') throw new Error('Se esperaba un conflicto de texto')
    return { key: doc.key, bases: doc.segments.filter(z => z.kind === 'conflict').map(z => z.base) }
  }
  const before = await read()
  await s.saveConflict(ctx(s), id, before.key, [['ok'], null])
  const after = await read()
  expect([before.bases, after.bases]).toEqual([
    [['original A'], ['original B']], [['original B']]
  ])
})
