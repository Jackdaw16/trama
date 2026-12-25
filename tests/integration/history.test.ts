import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CommitRow } from '../../src/shared/types'
import { HistoryReader } from '../../src/main/git/history'
import { openRepo } from '../../src/main/git/repo'
import type { RepoSession } from '../../src/main/git/session'
import { join } from 'node:path'
import type { Sandbox} from '../fixtures/harness';
import { createDemo, createSandbox, ctx, failure } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

async function all(s: RepoSession): Promise<CommitRow[]> {
  const rows: CommitRow[] = []
  let page = await s.historyStart(ctx(s))
  rows.push(...page.rows)
  while (!page.done) { page = await s.historyNext(page.cursor); rows.push(...page.rows) }
  return rows
}

describe.each(['sha1', 'sha256'] as const)('T08 · historial en %s', (format) => {
  it('merge, octopus, varias raíces, tag anotado y asunto vacío coinciden con Git', async () => {
    const dir = box.init('repo', `--object-format=${format}`)
    box.put(dir, 'a', '1\n'); box.commitAll(dir, 'raíz uno')
    for (const n of ['r1', 'r2', 'r3']) {
      box.git(dir, 'switch', '-q', '-c', n, 'main'); box.put(dir, n, `${n}\n`); box.commitAll(dir, `en ${n}`)
    }
    box.git(dir, 'switch', '-q', 'main'); box.put(dir, 'a', '2\n'); box.commitAll(dir, 'sigue main')
    box.git(dir, 'merge', '-q', '--no-ff', 'r1', '-m', 'une r1'); box.git(dir, 'merge', '-q', 'r2', 'r3', '-m', 'pulpo')
    box.git(dir, 'switch', '-q', '--orphan', 'suelta'); box.put(dir, 'z', 'z\n'); box.commitAll(dir, 'raíz dos')
    box.git(dir, 'commit', '-q', '--allow-empty', '--allow-empty-message', '-m', '')
    box.git(dir, 'tag', '-a', 'v1', '-m', 'uno', 'r1'); box.git(dir, 'tag', '-a', 'v1-doble', '-m', 'anidado', 'v1')
    box.git(dir, 'switch', '-q', 'main')
    const s = await box.open(dir)
    const rows = await all(s)
    const oracle = box.git(dir, 'rev-list', '--topo-order', '--parents', '--branches', '--tags', 'HEAD').trim().split('\n')
    expect(rows.map((r) => [r.oid, ...r.parents].join(' '))).toEqual(oracle)
    expect(rows.every((r) => r.oid.length === (format === 'sha1' ? 40 : 64))).toBe(true)
    expect(rows.filter((r) => r.parents.length === 0)).toHaveLength(2)
    expect(rows.some((r) => r.subject === '')).toBe(true)
    const r1 = box.head(dir, 'r1')
    expect(s.snapshot.tags).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'v1', oid: r1, annotated: true }), expect.objectContaining({ name: 'v1-doble', oid: r1 })]))

    const octopus = rows.find((r) => r.subject === 'pulpo')!
    expect(octopus.parents).toHaveLength(3)
    for (let p = 0; p < 3; p++) {
      const details = await s.inspectCommit(ctx(s), octopus.oid, p)
      const names = box.git(dir, 'diff', '--name-only', octopus.parents[p]!, octopus.oid).trim().split('\n').sort()
      expect(details.files.map((f) => f.path).sort()).toEqual(names)
      const first = details.files[0]!
      const doc = await s.readCommitDiff(ctx(s), octopus.oid, p, first.path)
      expect(doc.kind === 'patch' && doc.patch).toBe(box.git(dir, 'diff', '--no-color', '--unified=3', octopus.parents[p]!, octopus.oid, '--', first.path))
    }
  })
})

describe('lectura por lotes', () => {
  function linear(count: number): string {
    const dir = box.init()
    const lines: string[] = []
    for (let i = 1; i <= count; i++) {
      lines.push('commit refs/heads/main', `mark :${i}`, `committer P <p@example.invalid> ${1_700_000_000 + i} +0000`, `data ${Buffer.byteLength(`c${i}`)}`, `c${i}`)
      if (i > 1) lines.push(`from :${i - 1}`)
      lines.push('')
    }
    box.gitInput(dir, lines.join('\n'), 'fast-import', '--quiet')
    return dir
  }
  it('entrega páginas completas y en orden, y se puede cancelar', async () => {
    const dir = linear(2500)
    const s = await box.open(dir)
    const first = await s.historyStart(ctx(s))
    expect(first.rows).toHaveLength(400)
    expect(first.done).toBe(false)
    const second = await s.historyNext(first.cursor)
    expect(second.rows[0]!.subject).toBe('c2100')
    s.historyCancel(first.cursor)
    expect((await failure(s.historyNext(first.cursor))).code).toBe('CURSOR_EXPIRED')
    const rows = await all(s)
    expect(rows.map((r) => r.oid)).toEqual(box.git(dir, 'rev-list', 'HEAD').trim().split('\n'))
    expect(s.runner.activeCount).toBe(0)
  })
  it('libera Git por inactividad y continúa en el mismo punto', async () => {
    const dir = linear(2000)
    const runner = box.runner()
    const reader = new HistoryReader(runner, await openRepo(runner, dir), 40)
    const options = { hasTips: true, hasHead: true, refsKey: 'x', shallow: [] }
    const first = await reader.start(options)
    await expect.poll(() => runner.activeCount).toBe(0)
    const second = await reader.next(first.cursor)
    expect(second.rows[0]!.subject).toBe('c1600')
    await expect.poll(() => runner.activeCount).toBe(0)
    // Si la historia cambió mientras tanto, no se empalman dos lecturas distintas.
    box.git(dir, 'update-ref', 'refs/heads/main', 'HEAD~3')
    expect((await failure(reader.next(first.cursor))).code).toBe('HISTORY_CHANGED')
  })
  it('un cambio de referencias invalida el historial; editar un archivo no', async () => {
    const dir = linear(1200)
    box.git(dir, 'reset', '-q', '--hard')
    const s = await box.open(dir)
    const page = await s.historyStart(ctx(s))
    const { refsKey } = s.snapshot
    box.put(dir, 'nuevo.txt', 'x\n')
    await s.refresh()
    expect(s.snapshot.refsKey).toBe(refsKey)
    expect((await s.historyNext(page.cursor)).rows).toHaveLength(400)
    box.git(dir, 'branch', 'otra', 'HEAD~5')
    await s.refresh()
    expect(s.snapshot.refsKey).not.toBe(refsKey)
    expect((await failure(s.historyNext(page.cursor))).code).toBe('CURSOR_EXPIRED')
  })
  it('un repositorio vacío devuelve historial vacío y los stashes no aparecen como commits', async () => {
    const empty = await box.open(box.init('vacío'))
    expect(await empty.historyStart(ctx(empty))).toMatchObject({ rows: [], done: true })
    const { dir } = createDemo(box)
    box.git(dir, 'stash', '-u')
    const s = await box.open(dir)
    expect((await all(s)).map((r) => r.subject)).toEqual(box.git(dir, 'log', '--topo-order', '--branches', '--tags', '--remotes', '--format=%s').trim().split('\n'))
  })
  it('en un clon poco profundo el límite no se presenta como raíz', async () => {
    const dir = linear(20)
    box.git(box.base, 'clone', '-q', '--depth=3', `file://${dir}`, 'poco')
    const s = await box.open(join(box.base, 'poco'))
    expect(s.snapshot.shallow).toBe(true)
    const rows = await all(s)
    expect(rows).toHaveLength(3)
    const last = await s.inspectCommit(ctx(s), rows[2]!.oid, 0)
    expect(last).toMatchObject({ parents: [], missingParents: [box.head(dir, 'HEAD~3')], files: [] })
  })
  it('OID inexistente, de otro tipo o archivo ajeno al commit', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const blob = box.head(dir, 'HEAD:price.ts')
    expect((await failure(s.inspectCommit(ctx(s), blob, 0))).code).toBe('NOT_FOUND')
    expect((await failure(s.inspectCommit(ctx(s), 'f'.repeat(40), 0))).code).toBe('NOT_FOUND')
    expect((await failure(s.readCommitDiff(ctx(s), box.head(dir), 0, '../../etc/passwd'))).code).toBe('NOT_FOUND')
  })
})
