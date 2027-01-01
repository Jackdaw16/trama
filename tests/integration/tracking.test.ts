import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepoSession } from '../../src/main/git/session'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** A quién sigue una rama y cómo se llama. Son ajustes de este clon: el remoto no se entera de ninguno de los dos. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const ref = (name: string): string => `refs/heads/${name}`
const far = (name: string): string => `refs/remotes/origin/${name}`
async function repo(flags: string[] = []): Promise<{ d: string; bare: string; s: RepoSession }> {
  const d = box.init('r', ...flags); box.put(d, 'a', '1\n'); box.commitAll(d, 'base'); const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', ...flags.filter((f) => f.startsWith('--object')), bare)
  box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-qu', 'origin', 'main'); box.git(d, 'switch', '-qc', 'feat/uno'); box.put(d, 'b', '1\n'); box.commitAll(d, 'uno'); box.git(d, 'push', '-q', 'origin', 'feat/uno'); box.git(d, 'remote', 'set-head', 'origin', 'main')
  return { d, bare, s: await box.open(d) }
}
const upstream = (d: string, name: string): string => box.git(d, 'for-each-ref', '--format=%(upstream)', ref(name)).trim()

describe('a quién sigue una rama', () => {
  for (const flags of [[], ['--ref-format=reftable', '--object-format=sha256']]) it(`se elige, se cambia y se quita sin tocar el remoto${flags.length ? ' (reftable y SHA-256)' : ''}`, async () => {
    const { d, bare, s } = await repo(flags); const server = box.git(bare, 'for-each-ref'); const files = box.fingerprint(d)
    let p = await s.planTracking(ctx(s), ref('feat/uno'), far('feat/uno')); expect(p).toMatchObject({ branch: 'feat/uno', now: null, next: { name: 'origin/feat/uno', ahead: 0, behind: 0 }, notes: [], stop: null }); expect(upstream(d, 'feat/uno')).toBe('')
    expect(await s.confirmTracking(p.planId!)).toEqual({ branch: 'feat/uno', follows: 'origin/feat/uno' }); expect(s.snapshot.upstream).toMatchObject({ name: 'origin/feat/uno', ahead: 0, behind: 0 }); expect(upstream(d, 'feat/uno')).toBe(far('feat/uno'))
    // Ya la sigue: no hay nada que confirmar. Y seguir a la principal se explica antes.
    expect((await s.planTracking(ctx(s), ref('feat/uno'), far('feat/uno'))).planId).toBeNull(); p = await s.planTracking(ctx(s), ref('feat/uno'), far('main')); expect(p.next).toMatchObject({ ahead: 1, behind: 0 }); expect(p.notes.join()).toContain('directamente a main')
    p = await s.planTracking(ctx(s), ref('feat/uno'), null); expect(await s.confirmTracking(p.planId!)).toEqual({ branch: 'feat/uno', follows: null }); expect(upstream(d, 'feat/uno')).toBe(''); expect(s.snapshot.upstream).toBeNull()
    expect(box.git(bare, 'for-each-ref')).toBe(server); expect(box.fingerprint(d)).toBe(files)
  })
  it('si otro programa lo cambia o la remota desaparece, no se toca nada', async () => {
    const { d, s } = await repo(); let p = await s.planTracking(ctx(s), ref('feat/uno'), far('feat/uno')); box.git(d, 'branch', '-q', '-u', 'origin/main', 'feat/uno'); expect((await failure(s.confirmTracking(p.planId!))).code).toBe('STALE_STATE'); expect(upstream(d, 'feat/uno')).toBe(far('main'))
    p = await s.planTracking(ctx(s), ref('feat/uno'), far('feat/uno')); box.git(d, 'update-ref', '-d', far('feat/uno')); expect((await failure(s.confirmTracking(p.planId!))).code).toBe('STALE_STATE'); expect(upstream(d, 'feat/uno')).toBe(far('main'))
    expect((await failure(s.planTracking(ctx(s), ref('feat/uno'), far('no-está')))).code).toBe('NOT_FOUND'); expect((await failure(s.confirmTracking(p.planId!))).message).toContain('caducado')
  })
  it('reconoce la que sigue a una que ya no está, y avisa si no tienen nada en común', async () => {
    const { d, s } = await repo(); box.git(d, 'branch', '-q', '-u', 'origin/feat/uno', 'feat/uno'); box.git(d, 'update-ref', '-d', far('feat/uno')); box.git(d, 'update-ref', far('ajena'), box.git(d, 'commit-tree', '-m', 'suelto', 'HEAD^{tree}').trim())
    const p = await s.planTracking(ctx(s), ref('feat/uno'), far('ajena')); expect(p.now).toEqual({ ref: far('feat/uno'), name: 'origin/feat/uno', gone: true }); expect(p.notes.join()).toContain('No comparten')
  })
})

describe('renombrar una rama local', () => {
  for (const flags of [[], ['--ref-format=reftable']]) it(`cambia solo aquí y sigue publicando donde estaba${flags.length ? ' (reftable)' : ''}`, async () => {
    const { d, bare, s } = await repo(flags); box.git(d, 'branch', '-q', '-u', 'origin/feat/uno', 'feat/uno'); box.put(d, 'suelto', 'x'); const server = box.git(bare, 'for-each-ref'); const oid = box.head(d)
    const p = await s.planRename(ctx(s), ref('feat/uno')); expect(p).toMatchObject({ branch: 'feat/uno', oid, active: true, follows: { name: 'origin/feat/uno' }, stop: null })
    expect(await s.confirmRename(p.planId!, 'feat/ñandú', false)).toEqual({ from: 'feat/uno', to: 'feat/ñandú', follows: 'origin/feat/uno', untidy: false })
    expect(s.snapshot.head).toMatchObject({ kind: 'branch', branch: 'feat/ñandú', oid }); expect(upstream(d, 'feat/ñandú')).toBe(far('feat/uno')); expect(box.git(bare, 'for-each-ref')).toBe(server); expect(box.read(d, 'suelto')).toBe('x')
    // Su registro viaja con ella.
    expect(box.git(d, 'log', '-g', '--format=%gs', ref('feat/ñandú'))).toContain('commit: uno')
  })
  it('puede dejar de seguir a la antigua para publicarse con el nombre nuevo', async () => {
    const { d, s } = await repo(); box.git(d, 'branch', '-q', '-u', 'origin/feat/uno', 'feat/uno'); const p = await s.planRename(ctx(s), ref('feat/uno')); expect(await s.confirmRename(p.planId!, 'feat/dos', true)).toMatchObject({ follows: null, untidy: false })
    expect(upstream(d, 'feat/dos')).toBe(''); expect(await s.planPush(ctx(s), null)).toMatchObject({ destinationRef: ref('feat/dos'), setUpstream: true })
  })
  it('un nombre que no vale o está ocupado no gasta la revisión', async () => {
    const { d, s } = await repo(); box.git(d, 'branch', 'otra'); const p = await s.planRename(ctx(s), ref('feat/uno'))
    for (const [name, code] of [['', 'INVALID_REF_NAME'], ['con espacio', 'INVALID_REF_NAME'], ['-x', 'INVALID_REF_NAME'], ['Otra', 'REF_EXISTS'], ['otra/dentro', 'REF_EXISTS']] as const) expect((await failure(s.confirmRename(p.planId!, name, false))).code, name).toBe(code)
    expect(await s.confirmRename(p.planId!, 'vale', false)).toMatchObject({ to: 'vale' }); expect((await failure(s.confirmRename(p.planId!, 'dos-veces', false))).code).toBe('STALE_STATE')
  })
  it('no renombra la protegida ni la que está abierta en otra carpeta, ni sigue si se ha movido', async () => {
    const { d, s } = await repo(); expect((await s.planRename(ctx(s), ref('main'))).stop).toContain('protegida'); box.git(d, 'branch', 'aparte'); const p = await s.planRename(ctx(s), ref('aparte')); box.git(d, 'worktree', 'add', '-q', join(box.base, 'w'), 'aparte')
    expect((await failure(s.confirmRename(p.planId!, 'x', false))).message).toContain('otro worktree'); const q = await s.planRename(ctx(s), ref('feat/uno')); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'más'); expect((await failure(s.confirmRename(q.planId!, 'x', false))).code).toBe('STALE_STATE'); expect(box.git(d, 'branch', '--list', 'x')).toBe('')
  })
})
