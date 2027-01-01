import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitRunner } from '../../src/main/git/exec'
import { RECOVERY_SPACE } from '../../src/main/git/recovery'
import type { RepoSession } from '../../src/main/git/session'
import type { CleanPlan } from '../../src/shared/types'
import { createSandbox, ctx, failure, windows, type Sandbox } from '../fixtures/harness'

/** Limpiar ramas: solo lo que ya está entero en otra, y nunca algo que alguien tenga entre manos. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

/** main con dos ramas ya fusionadas (una con commit de fusión, otra por avance), una con trabajo propio y una recién creada. */
function repo(name = 'r', flags: string[] = []): string {
  const d = box.init(name, ...flags); box.put(d, 'a', '1\n'); box.commitAll(d, 'base')
  const branch = (b: string, file: string): void => { box.git(d, 'switch', '-qc', b, 'main'); box.put(d, file, `${b}\n`); box.commitAll(d, `hace ${b}`) }
  branch('feat/fusionada', 'b'); branch('avanzada', 'c'); box.git(d, 'switch', '-q', 'main'); box.git(d, 'merge', '-q', '--ff-only', 'avanzada'); box.git(d, 'merge', '-q', '--no-ff', '-m', 'fusión', 'feat/fusionada')
  branch('con-trabajo', 'd'); box.git(d, 'branch', 'recién', 'main'); box.git(d, 'switch', '-q', 'main')
  return d
}
const heads = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads').split('\n').filter(Boolean)
const points = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(objectname)', RECOVERY_SPACE).split('\n').filter(Boolean)
const view = (p: CleanPlan): Record<string, string | null> => Object.fromEntries(p.branches.map((b) => [b.name, b.keep?.code ?? null]))
const refs = (...names: string[]): string[] => names.map((n) => `refs/heads/${n}`)
const plan = async (s: RepoSession, reference: string | null = null): Promise<CleanPlan> => { await s.refresh(); return s.planClean(ctx(s), reference) }
function shared(d: string): string { const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', 'origin', 'main'); return bare }
function before(runner: GitRunner, act: () => void): void { const run = runner.run.bind(runner); let fired = false; runner.run = (r) => { if (!fired && typeof r.stdin === 'string' && r.stdin.includes('\ndelete refs/heads/')) { fired = true; act() } return run(r) } }

describe('limpiar ramas', () => {
  it('ofrece solo las que están enteras en la referencia y dice por qué se quedan las demás', async () => {
    const d = repo(); const s = await box.open(d); const p = await plan(s)
    expect(p.reference).toMatchObject({ ref: 'refs/heads/main', label: 'main', remote: false }); expect(view(p)).toEqual({ avanzada: null, 'con-trabajo': 'own', 'feat/fusionada': null, main: 'reference', 'recién': null })
    expect(p.branches.find((b) => b.name === 'con-trabajo')).toMatchObject({ own: 1, same: false, keep: { text: 'Tiene un commit que no está en main' } }); expect(p.branches.find((b) => b.name === 'recién')).toMatchObject({ own: 0, same: true }); expect(p.branches.find((b) => b.name === 'avanzada')).toMatchObject({ own: 0, same: false, subject: 'hace avanzada' })
    // Con otra referencia cambia la respuesta: main tiene commits que «avanzada» no tiene, y además está protegida.
    expect(view(await plan(s, 'refs/heads/avanzada'))).toEqual({ avanzada: 'reference', 'con-trabajo': 'own', 'feat/fusionada': 'own', main: 'active', 'recién': 'own' })
  })
  it('borra las elegidas y ninguna más, olvida a quién seguían y guarda cada una', async () => {
    const d = repo(); const bare = shared(d); box.git(d, 'push', '-qu', 'origin', 'avanzada', 'con-trabajo', 'feat/fusionada'); box.git(d, 'config', 'branch.feat/fusionada.description', 'nota'); const s = await box.open(d)
    const [a, f] = [box.head(d, 'avanzada'), box.head(d, 'feat/fusionada')]; const remote = box.git(bare, 'for-each-ref'); const p = await plan(s, 'refs/heads/main')
    const out = await s.confirmClean(p.planId!, refs('avanzada', 'feat/fusionada')); expect(out).toMatchObject({ deleted: [{ name: 'avanzada', oid: a }, { name: 'feat/fusionada', oid: f }], untidy: [] })
    expect(heads(d)).toEqual(['con-trabajo', 'main', 'recién']); expect(box.tryGit(d, 'config', '--get-regexp', '^branch\\.(avanzada|feat/fusionada)\\.').stdout).toBe(''); expect(box.git(d, 'config', 'branch.con-trabajo.merge').trim()).toBe('refs/heads/con-trabajo')
    expect(box.git(bare, 'for-each-ref')).toBe(remote); expect(box.git(d, 'for-each-ref', '--format=%(refname)', 'refs/remotes').split('\n')).toContain('refs/remotes/origin/avanzada'); expect(points(d).sort()).toEqual([a, f].sort())
    expect(await s.recoveryPoints(ctx(s))).toEqual(expect.arrayContaining([expect.objectContaining({ operation: 'clean', branch: 'feat/fusionada', oid: f, after: box.head(d), only: false })])); expect(s.snapshot.branches.map((b) => b.name)).toEqual(['con-trabajo', 'main', 'recién'])
    await s.createBranch(ctx(s), 'feat/fusionada', f, false); expect(box.head(d, 'feat/fusionada')).toBe(f); box.git(d, 'fsck', '--strict')
  })
  it('que su remota ya no exista es una pista: no hace borrable lo que tiene trabajo propio', async () => {
    const d = repo(); const bare = shared(d); box.git(d, 'push', '-qu', 'origin', 'avanzada', 'con-trabajo'); box.git(bare, 'update-ref', '-d', 'refs/heads/con-trabajo'); box.git(bare, 'update-ref', '-d', 'refs/heads/avanzada'); box.git(d, 'fetch', '-q', '--prune'); const s = await box.open(d)
    const p = await plan(s); const of = (n: string): unknown => { const b = p.branches.find((x) => x.name === n)!; return [b.gone, b.keep?.code ?? null] }
    expect([of('con-trabajo'), of('avanzada'), of('feat/fusionada')]).toEqual([[true, 'own'], [true, null], [false, null]])
    expect(await failure(Promise.resolve().then(() => s.confirmClean(p.planId!, refs('con-trabajo'))))).toMatchObject({ code: 'BAD_REQUEST' }); expect(heads(d)).toContain('con-trabajo')
  })
  it('si el remoto dice cuál es su rama principal, se mira contra ella', async () => {
    const d = repo(); shared(d); box.git(d, 'remote', 'set-head', 'origin', 'main'); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'sin publicar'); box.git(d, 'branch', 'de-aquí'); const s = await box.open(d); const p = await plan(s)
    expect(p.reference).toMatchObject({ ref: 'refs/remotes/origin/main', label: 'origin/main', remote: true }); expect(view(p)).toMatchObject({ 'de-aquí': 'own', main: 'active', avanzada: null })
    // La predeterminada del remoto está protegida aunque se llame de otra forma y esté fusionada.
    box.git(d, 'branch', 'estable', 'avanzada'); box.git(d, 'update-ref', 'refs/remotes/origin/estable', 'avanzada'); box.git(d, 'remote', 'set-head', 'origin', 'estable'); expect(view(await plan(s, 'refs/heads/main'))).toMatchObject({ estable: 'protected' })
  })
  it('no ofrece la que está abierta, a medio rebase o con un bisect en otro worktree', async () => {
    const d = repo(); const s = await box.open(d); const add = (b: string): string => { const w = join(box.base, `w-${b.replace('/', '-')}`); box.git(d, 'worktree', 'add', '-q', w, b); return w }
    add('avanzada'); const w = add('feat/fusionada'); box.put(d, 'b', 'choca\n'); box.commitAll(d, 'cambia b'); box.git(w, 'commit', '-q', '--allow-empty', '-m', 'propio'); box.put(w, 'b', 'otro\n'); box.commitAll(w, 'también b'); expect(box.tryGit(w, 'rebase', 'main').code).toBe(1)
    const x = add('recién'); box.git(x, 'bisect', 'start'); box.git(x, 'checkout', '-q', '--detach')
    // Las tres están enteras en `todo`: si alguna se queda es por estar en uso.
    box.git(d, 'branch', 'todo', 'main'); box.git(d, 'update-ref', 'refs/heads/feat/fusionada', box.head(d, 'main~1')); const p = await plan(s, 'refs/heads/todo')
    expect(view(p)).toMatchObject({ avanzada: 'worktree', 'feat/fusionada': 'worktree', 'recién': 'worktree' }); expect(p.branches.find((b) => b.name === 'feat/fusionada')!.keep!.text).toContain('rebase')
  })
  it('si algo cambia entre la revisión y la confirmación no se borra ninguna, ni queda rastro', async () => {
    const d = repo(); const s = await box.open(d); const all = heads(d); const chosen = refs('avanzada', 'feat/fusionada')
    let p = await plan(s); const old = box.head(d, 'avanzada'); box.git(d, 'update-ref', 'refs/heads/avanzada', box.head(d, 'con-trabajo')); expect((await failure(s.confirmClean(p.planId!, chosen))).message).toContain('avanzada se ha movido'); box.git(d, 'update-ref', 'refs/heads/avanzada', old)
    p = await plan(s); const main = box.head(d); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'más'); expect((await failure(s.confirmClean(p.planId!, chosen))).message).toContain('main se ha movido'); box.git(d, 'reset', '-q', '--soft', main)
    p = await plan(s); box.git(d, 'worktree', 'add', '-q', join(box.base, 'w'), 'avanzada'); expect((await failure(s.confirmClean(p.planId!, chosen))).message).toContain('abierta en otro worktree'); box.git(d, 'worktree', 'remove', join(box.base, 'w'))
    expect(heads(d)).toEqual(all); expect(points(d)).toEqual([]); expect(() => s.confirmClean(p.planId!, chosen)).toThrow('caducado')
  })
  it('y si alguien confirma en una justo al borrarlas, tampoco', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); const all = heads(d); const p = await plan(s); before(runner, () => { box.git(d, 'update-ref', 'refs/heads/avanzada', box.head(d, 'con-trabajo')) })
    expect((await failure(s.confirmClean(p.planId!, refs('feat/fusionada', 'avanzada')))).code).toBe('STALE_STATE'); expect(heads(d)).toEqual(all); expect(box.head(d, 'avanzada')).toBe(box.head(d, 'con-trabajo')); expect(points(d)).toEqual([])
  })
  it('con una operación a medias se mira, pero no se borra', async () => {
    const d = repo(); box.put(d, 'd', 'choca\n'); box.commitAll(d, 'choca'); expect(box.tryGit(d, 'merge', 'con-trabajo').code).toBe(1); const p = await plan(await box.open(d)); expect(p.planId).toBeNull(); expect(p.stop).toContain('fusión en curso'); expect(view(p)['avanzada']).toBeNull()
    const e = box.init('vacio'); expect(await plan(await box.open(e))).toMatchObject({ planId: null, reference: null, branches: [] })
  })
  // Sin reftable cada rama es un archivo, y en Windows ninguno puede llevar comillas dobles: ni Git crea una rama así.
  it.each([['reftable', ['--ref-format=reftable'], 'a.b/ñ"c'], ['sha256', ['--object-format=sha256'], windows ? "a.b/ñ'c" : 'a.b/ñ"c']])('también con %s y con nombres raros', async (_, flags, odd) => {
    const d = repo('f', flags); box.git(d, 'branch', odd, 'main~1'); box.git(d, 'config', `branch.${odd}.remote`, 'x'); const s = await box.open(d); const p = await plan(s); const names = p.branches.filter((b) => b.keep === null).map((b) => b.name); expect(names).toContain(odd)
    await s.confirmClean(p.planId!, refs(...names)); expect(heads(d)).toEqual(['con-trabajo', 'main']); expect(box.tryGit(d, 'config', '--get-regexp', '^branch\\.').stdout).toBe(''); expect(points(d)).toHaveLength(names.length)
  })
})
