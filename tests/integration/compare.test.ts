import { existsSync, readdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conflictRegions } from '../../src/main/git/compare'
import { createSandbox, ctx, failure, ids, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const numbers = (edit: Record<number, string> = {}): string => Array.from({ length: 30 }, (_, i) => edit[i] ?? `línea ${i}`).join('\n') + '\n'

/** `main` y dos ramas que divergen de una base común y chocan entre sí. HEAD está en una tercera. */
function diverged(): { d: string; base: string; a: string; b: string } {
  const d = box.init()
  box.put(d, 'común.txt', numbers()); box.put(d, 'viejo.md', 'un documento\ncon varias\nlíneas\n'); box.put(d, 'bin.dat', Buffer.from([0, 1, 2]))
  const base = box.commitAll(d, 'base')
  box.git(d, 'switch', '-q', '-c', 'feat/a'); box.put(d, 'común.txt', numbers({ 4: 'cuatro de a', 20: 'veinte de a' })); box.put(d, 'solo-a', 'a\n')
  const a = box.commitAll(d, 'a')
  box.git(d, 'switch', '-q', '-c', 'feat/b', base); box.put(d, 'común.txt', numbers({ 4: 'cuatro de b' })); renameSync(join(d, 'viejo.md'), join(d, 'nuevo.md')); box.put(d, 'bin.dat', Buffer.from([0, 9, 9, 9]))
  box.commitAll(d, 'b1'); box.git(d, 'rm', '-q', '--cached', 'nada', '--ignore-unmatch'); box.put(d, 'extra', 'x\ny\n')
  const b = box.commitAll(d, 'b2')
  box.git(d, 'switch', '-q', '-c', 'trabajo', base); box.put(d, 'pendiente', 'sin confirmar\n'); box.put(d, 'común.txt', numbers({ 0: 'editando' }))
  box.git(d, 'stash', 'push', '-q', '-m', 'algo'); box.put(d, 'común.txt', numbers({ 0: 'editando' }))
  return { d, base, a, b }
}
/** Todo lo que una comparación no puede tocar: refs, índice (también sus bytes), disco, stashes y objetos. */
function everything(d: string): string {
  const objects: string[] = []
  for (const dir of readdirSync(join(d, '.git/objects'))) for (const f of readdirSync(join(d, '.git/objects', dir))) objects.push(`${dir}/${f}`)
  const index = statSync(join(d, '.git/index'), { bigint: true })
  return [box.git(d, 'for-each-ref'), box.git(d, 'symbolic-ref', 'HEAD'), box.gitRaw(d, 'hash-object', '--no-filters', '.git/index').toString(), String(index.mtimeNs),
    box.git(d, '--no-optional-locks', 'status', '--porcelain=v2', '-uall'), box.git(d, 'stash', 'list'), box.read(d, 'común.txt'), objects.sort().join('\n')].join('\n==\n')
}

describe('comparar dos puntos', () => {
  it('dos ramas divergentes que no son HEAD, en los dos modos y sin tocar nada', async () => {
    const { d, base, a, b } = diverged()
    const runner = box.runner(); const s = await box.open(d, runner); const before = everything(d)
    const run = runner.run.bind(runner); const scratch = new Set<string>()
    runner.run = (r) => { const dir = r.env?.['GIT_OBJECT_DIRECTORY']; if (dir) scratch.add(dir); return run(r) }
    const c = await s.compare(ctx(s), 'refs/heads/feat/a', 'refs/heads/feat/b')
    expect(c).toMatchObject({
      target: { label: 'feat/a', kind: 'branch', oid: a }, source: { label: 'feat/b', oid: b, subject: 'b2' }, bases: [base], relation: 'diverged',
      sourceOnly: { total: 2, rows: [{ subject: 'b2' }, { subject: 'b1' }] }, targetOnly: { total: 1, rows: [{ subject: 'a' }] }, notes: []
    })
    // Qué aporta: desde la base. No aparece lo que solo cambió en el destino.
    const contributes = await s.compareFiles(ctx(s), base, b)
    expect(contributes.files).toEqual([
      { path: 'bin.dat', status: 'M', additions: null, deletions: null }, { path: 'común.txt', status: 'M', additions: 1, deletions: 1 },
      { path: 'extra', status: 'A', additions: 2, deletions: 0 }, { path: 'nuevo.md', origPath: 'viejo.md', status: 'R', score: 100, additions: 0, deletions: 0 }
    ])
    // Comparar estados: los dos árboles tal cual. Aquí sí consta que en B no está `solo-a`.
    const states = await s.compareFiles(ctx(s), a, b)
    expect(states.files.find((f) => f.path === 'solo-a')).toMatchObject({ status: 'D' })
    expect(states.files.find((f) => f.path === 'común.txt')).toMatchObject({ additions: 2, deletions: 2 })
    expect(await s.readCompareDiff(ctx(s), base, b, 'común.txt')).toMatchObject({ kind: 'patch', patch: expect.stringContaining('+cuatro de b') as string, patchId: null })
    expect(await s.readCompareDiff(ctx(s), base, b, 'bin.dat')).toMatchObject({ kind: 'binary' })
    expect(await s.readCompareDiff(ctx(s), base, b, 'nuevo.md')).toMatchObject({ kind: 'rename-only', origPath: 'viejo.md' })
    expect((await failure(s.readCompareDiff(ctx(s), base, b, '../fuera'))).code).toBe('NOT_FOUND')

    const forecast = await s.forecastMerge(ctx(s), 'refs/heads/feat/a', 'refs/heads/feat/b')
    expect(forecast).toMatchObject({ source: 'feat/b', target: 'feat/a', status: 'conflicts', conflicts: ['común.txt'], incoming: 2, outgoing: 1 })
    expect(forecast.details).toEqual([{ path: 'común.txt', kind: 'content', regions: [{
      line: 5, before: ['línea 2', 'línea 3'], target: ['cuatro de a'], base: ['línea 4'], source: ['cuatro de b'], after: ['línea 5', 'línea 6'], clipped: false
    }] }])
    // Con HEAD el resultado es otro: el pronóstico no se puede reutilizar.
    expect(await s.forecastMerge(ctx(s), 'refs/heads/trabajo', 'refs/heads/feat/b')).toMatchObject({ target: 'trabajo', status: 'fast-forward' })
    expect(everything(d)).toBe(before)
    expect(scratch.size).toBe(1)
    expect([...scratch].filter((f) => existsSync(f))).toEqual([])
  })
  it('invertir los extremos cambia la pregunta, no los datos', async () => {
    const { d } = diverged(); const s = await box.open(d)
    const one = await s.compare(ctx(s), 'refs/heads/feat/a', 'refs/heads/feat/b')
    const two = await s.compare(ctx(s), 'refs/heads/feat/b', 'refs/heads/feat/a')
    expect(two.sourceOnly).toEqual(one.targetOnly); expect(two.targetOnly).toEqual(one.sourceOnly); expect(two.bases).toEqual(one.bases)
  })
  it('un extremo fijado no se mueve aunque la rama avance', async () => {
    const { d, base, a } = diverged(); const s = await box.open(d)
    const c = await s.compare(ctx(s), 'refs/heads/trabajo', 'refs/heads/feat/a')
    box.git(d, 'branch', '-f', 'feat/a', base); await s.refresh()
    expect((await s.compareFiles(ctx(s), base, c.source.oid)).files.map((f) => f.path)).toContain('solo-a')
    expect(await s.compare(ctx(s), base, a)).toMatchObject({ target: { kind: 'commit', ref: null, label: base.slice(0, 8) }, relation: 'ahead' })
    expect((await s.compare(ctx(s), 'refs/heads/trabajo', 'refs/heads/feat/a')).relation).toBe('same')
  })
  it('etiquetas, ausencia de base, varias bases y referencias que no son commits', async () => {
    const { d, base } = diverged()
    box.git(d, 'tag', '-a', 'v1', '-m', 'uno', base); box.git(d, 'tag', 'árbol', `${base}^{tree}`)
    box.git(d, 'switch', '-q', '-f', '--orphan', 'suelta'); box.put(d, 'común.txt', 'x\n'); box.commitAll(d, 'huérfana')
    // Fusión cruzada: dos bases igual de cercanas.
    for (const [name, from, other] of [['x1', 'feat/a', 'feat/b~1'], ['x2', 'feat/b~1', 'feat/a']] as const) {
      box.git(d, 'switch', '-q', '-c', name, from); box.tryGit(d, 'merge', '-q', '--no-edit', '-X', 'ours', other)
    }
    const s = await box.open(d)
    expect(await s.compare(ctx(s), 'refs/tags/v1', 'refs/heads/feat/a')).toMatchObject({ target: { kind: 'tag', label: 'v1', oid: base }, relation: 'ahead' })
    expect(await s.compare(ctx(s), 'refs/heads/feat/a', 'refs/heads/suelta')).toMatchObject({ bases: [], relation: 'unrelated' })
    expect(await s.forecastMerge(ctx(s), 'refs/heads/feat/a', 'refs/heads/suelta')).toMatchObject({ status: 'unrelated' })
    const crossed = await s.compare(ctx(s), 'refs/heads/x1', 'refs/heads/x2')
    expect(crossed.bases).toHaveLength(2)
    expect(crossed.notes[0]).toContain('2 bases comunes')
    expect((await failure(s.compare(ctx(s), 'refs/tags/árbol', 'refs/heads/feat/a'))).code).toBe('NOT_FOUND')
    expect((await failure(s.compare(ctx(s), 'refs/heads/no-existe', 'refs/heads/feat/a'))).code).toBe('NOT_FOUND')
  })
  it('un clon parcial sin objetos lo dice y no sale a buscarlos', async () => {
    const { d, base, a } = diverged()
    box.git(d, 'config', 'uploadpack.allowFilter', 'true')
    const partial = join(box.base, 'parcial'); box.git(box.base, 'clone', '-q', '--no-checkout', '--filter=blob:none', `file://${d}`, partial)
    box.git(partial, 'branch', 'a', a)
    const s = await box.open(partial)
    const missing = (): string => box.git(partial, 'rev-list', '--objects', '--all', '--missing=print').split('\n').filter((l) => l.startsWith('?')).sort().join()
    const before = missing()
    expect(before).not.toBe('')
    expect((await s.compare(ctx(s), 'refs/heads/trabajo', 'refs/heads/a')).sourceOnly.total).toBe(1)
    expect((await failure(s.compareFiles(ctx(s), base, a).then((f) => { if (f.files.some((x) => x.additions === null)) throw Object.assign(new Error(), { code: 'SIN_RECUENTO' }) }))).code).toMatch(/OBJECTS_MISSING|SIN_RECUENTO/)
    expect(missing()).toBe(before)
  })
  it('otros choques: borrado contra modificado y alta contra alta', async () => {
    const d = box.init(); box.put(d, 'x', numbers()); box.commitAll(d, 'base')
    box.git(d, 'switch', '-q', '-c', 'borra'); box.git(d, 'rm', '-q', 'x'); box.put(d, 'n', 'uno\n'); box.commitAll(d, 'borra')
    box.git(d, 'switch', '-q', 'main'); box.put(d, 'x', numbers({ 3: 'tres' })); box.put(d, 'n', 'dos\n'); box.commitAll(d, 'cambia')
    const s = await box.open(d)
    const f = await s.forecastMerge(ctx(s), 'refs/heads/main', 'refs/heads/borra')
    expect(f.details.map((c) => [c.path, c.kind, c.regions.length])).toEqual([['n', 'add/add', 1], ['x', 'modify/delete', 0]])
  })
  it('una comparación nueva cancela las lecturas de la anterior y Cambios no la caduca', async () => {
    const { d } = diverged(); const s = await box.open(d); const old = ctx(s)
    const first = s.compare(old, 'refs/heads/feat/a', 'refs/heads/feat/b').then(() => 'bien', (e: { code: string }) => e.code)
    const second = s.compare(old, 'refs/heads/feat/b', 'refs/heads/feat/a')
    expect(['bien', 'CANCELLED']).toContain(await first)
    box.put(d, 'otro', 'x\n'); await s.refresh(); await s.stage(ctx(s), ids(s, 'otro'), false)
    expect((await second).relation).toBe('diverged')
    expect((await s.compare(old, 'refs/heads/feat/a', 'refs/heads/feat/b')).relation).toBe('diverged')
  })
})

it('los tramos en conflicto se leen con y sin base, y un marcador suelto no inventa ninguno', () => {
  const regions = conflictRegions('a\n<<<<<<< x\nb\nc\n||||||| base\nd\n=======\ne\n>>>>>>> y\nf\n<<<<<<< x\n=======\ng\n>>>>>>> y\n')
  expect(regions).toMatchObject([{ line: 2, target: ['b', 'c'], base: ['d'], source: ['e'], before: ['a'], after: ['f'] }, { line: 5, target: [], base: null, source: ['g'] }])
  expect(conflictRegions('<<<<<<< x\nsin cerrar\n')).toEqual([])
})
