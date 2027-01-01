import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RECOVERY_SPACE } from '../../src/main/git/recovery'
import type { RepoSession } from '../../src/main/git/session'
import type { TagAction } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** Tags: el de aquí y el del remoto son dos, y ninguno se sustituye nunca. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

async function repo(flags: string[] = []): Promise<{ d: string; bare: string; s: RepoSession }> {
  const d = box.init('r', ...flags); for (const n of ['uno', 'dos']) { box.put(d, 'a', `${n}\n`); box.commitAll(d, n) }
  const bare = join(box.base, 'o.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', ...flags.filter((f) => f.startsWith('--object')), bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-qu', 'origin', 'main'); return { d, bare, s: await box.open(d) }
}
const run = async (s: RepoSession, action: TagAction, name: string): ReturnType<RepoSession['confirmTag']> => s.confirmTag((await s.planTag(ctx(s), action, name, action === 'delete-local' ? null : 'origin', {})).planId, {})
const tags = (dir: string): string[] => box.git(dir, 'for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', 'refs/tags').split('\n').filter(Boolean)
const points = (d: string): string[] => box.git(d, 'for-each-ref', '--format=%(objectname)', RECOVERY_SPACE).split('\n').filter(Boolean)

describe('crear tags', () => {
  for (const flags of [[], ['--ref-format=reftable', '--object-format=sha256']]) it(`ligeros y anotados, en cualquier commit${flags.length ? ' (reftable y SHA-256)' : ''}`, async () => {
    const { d, s } = await repo(flags); const [first, last] = [box.head(d, 'HEAD~1'), box.head(d)]; const before = box.fingerprint(d)
    expect(await s.createTag(ctx(s), 'ligero', first, null)).toEqual({ name: 'ligero', oid: first }); expect(box.git(d, 'cat-file', '-t', 'ligero').trim()).toBe('commit')
    const { oid } = await s.createTag(ctx(s), 'v1.0', last, '# Primera versión\n\nCon «comillas» y ñ\n'); expect(box.git(d, 'cat-file', '-t', 'v1.0').trim()).toBe('tag'); expect(box.head(d, 'v1.0')).toBe(oid); expect(box.head(d, 'v1.0^{commit}')).toBe(last)
    expect(await s.readTag(ctx(s), 'v1.0')).toMatchObject({ name: 'v1.0', oid, target: last, targetType: 'commit', annotated: true, signed: false, message: '# Primera versión\n\nCon «comillas» y ñ' }); expect((await s.readTag(ctx(s), 'v1.0')).tagger).toContain('Prueba')
    expect(await s.readTag(ctx(s), 'ligero')).toMatchObject({ target: first, annotated: false, message: null, tagger: null }); expect(s.snapshot.tags.map((t) => t.name).sort()).toEqual(['ligero', 'v1.0']); expect(box.fingerprint(d)).toBe(before)
  })
  it('no mueve uno que ya existe, ni acepta nombres que confunden', async () => {
    const { d, s } = await repo(); await s.createTag(ctx(s), 'v1', box.head(d, 'HEAD~1'), null); const all = tags(d)
    for (const [name, code] of [['v1', 'REF_EXISTS'], ['V1', 'REF_EXISTS'], ['main', 'REF_EXISTS'], ['v1/rc', 'REF_EXISTS'], ['', 'INVALID_REF_NAME'], ['a b', 'INVALID_REF_NAME'], ['-d', 'INVALID_REF_NAME'], ['a..b', 'INVALID_REF_NAME'], ['abcdef1', 'INVALID_REF_NAME']] as const) expect((await failure(s.createTag(ctx(s), name, box.head(d), null))).code, name).toBe(code)
    expect((await failure(s.createTag(ctx(s), 'v2', box.head(d), '  \n'))).code).toBe('EMPTY_MESSAGE'); expect(tags(d)).toEqual(all)
  })
  it('respeta la firma: falla si no se puede firmar y el ligero no la pide', async () => {
    const { d, s } = await repo(); box.git(d, 'config', 'tag.gpgSign', 'true'); box.git(d, 'config', 'gpg.program', join(box.base, 'no-existe')); expect((await failure(s.createTag(ctx(s), 'v1', box.head(d), 'firmado'))).code).toBe('SIGNING_FAILED'); expect(tags(d)).toEqual([])
    await s.createTag(ctx(s), 'ligero', box.head(d), null); expect(tags(d)).toHaveLength(1)
  })
})

describe('publicar, traer y eliminar', () => {
  it('publica el mismo objeto, y una segunda vez dice que ya está', async () => {
    const { d, bare, s } = await repo(); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'tres'); await s.refresh(); const { oid } = await s.createTag(ctx(s), 'v1', box.head(d), 'uno')
    expect(await s.remoteTags(ctx(s), 'origin', {})).toEqual([]); const p = await s.planTag(ctx(s), 'publish', 'v1', 'origin', {}); expect(p).toMatchObject({ oid, commits: 1, remote: 'origin' }); expect(tags(bare)).toEqual([])
    await s.confirmTag(p.planId, {}); expect(tags(bare)).toEqual([`v1 ${oid}`]); expect(box.git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads').trim()).toBe('refs/heads/main'); expect(await s.remoteTags(ctx(s), 'origin', {})).toEqual([{ name: 'v1', oid, target: box.head(d) }])
    expect((await failure(s.planTag(ctx(s), 'publish', 'v1', 'origin', {}))).message).toContain('es el mismo')
  })
  it('si en el remoto hay otro con ese nombre, no lo sustituye ni lo pisa aquí', async () => {
    const { d, bare, s } = await repo(); const other = box.head(d, 'HEAD~1'); await s.createTag(ctx(s), 'v1', box.head(d), null); const p = await s.planTag(ctx(s), 'publish', 'v1', 'origin', {}); box.git(bare, 'update-ref', 'refs/tags/v1', other)
    expect((await failure(s.confirmTag(p.planId, {}))).message).toContain('No se ha sustituido'); expect((await failure(s.planTag(ctx(s), 'publish', 'v1', 'origin', {}))).message).toContain('es otro'); expect((await failure(s.planTag(ctx(s), 'fetch', 'v1', 'origin', {}))).code).toBe('REF_EXISTS'); expect(tags(bare)).toEqual([`v1 ${other}`]); expect(box.head(d, 'v1')).toBe(box.head(d))
  })
  it('trae uno que solo está allí, sin traer los demás', async () => {
    const { d, bare, s } = await repo(); box.git(bare, 'update-ref', 'refs/tags/a', box.head(d)); box.git(bare, 'update-ref', 'refs/tags/b', box.head(d)); expect(await run(s, 'fetch', 'a')).toMatchObject({ name: 'a', oid: box.head(d) }); expect(tags(d)).toEqual([`a ${box.head(d)}`])
  })
  it('eliminar el de aquí no toca el remoto, y se vuelve a crear con su mensaje', async () => {
    const { d, bare, s } = await repo(); const { oid } = await s.createTag(ctx(s), 'v1', box.head(d), 'con mensaje'); await run(s, 'publish', 'v1'); const out = await run(s, 'delete-local', 'v1'); expect(tags(d)).toEqual([]); expect(tags(bare)).toEqual([`v1 ${oid}`])
    const [point] = await s.recoveryPoints(ctx(s)); expect(point).toMatchObject({ id: out.pointId, operation: 'tag', branch: 'v1', oid, commit: box.head(d), subject: 'dos', only: false }); expect(await s.restoreTag(ctx(s), 'v1', oid)).toEqual({ name: 'v1', oid }); expect((await s.readTag(ctx(s), 'v1')).message).toBe('con mensaje')
    expect((await failure(s.restoreTag(ctx(s), 'v1', oid))).code).toBe('REF_EXISTS')
  })
  it('eliminar el del remoto deja el de aquí, y solo si allí sigue el que se revisó', async () => {
    const { d, bare, s } = await repo(); const { oid } = await s.createTag(ctx(s), 'v1', box.head(d), 'm'); await run(s, 'publish', 'v1'); const p = await s.planTag(ctx(s), 'delete-remote', 'v1', 'origin', {}); box.git(bare, 'update-ref', 'refs/tags/v1', box.head(d, 'HEAD~1'))
    expect((await failure(s.confirmTag(p.planId, {}))).code).toBe('STALE_STATE'); expect(tags(bare)).toEqual([`v1 ${box.head(d, 'HEAD~1')}`]); box.git(bare, 'update-ref', 'refs/tags/v1', oid); await run(s, 'delete-remote', 'v1'); expect(tags(bare)).toEqual([]); expect(tags(d)).toEqual([`v1 ${oid}`]); expect(points(d)).toEqual([])
  })
  it('si aquí no hay copia, primero pide traerlo; si la hay sin tag, la guarda', async () => {
    const { d, bare, s } = await repo(); box.git(bare, 'config', 'user.name', 'x'); box.git(bare, 'config', 'user.email', 'x@example.invalid');
    box.git(bare, 'tag', '-a', '-m', 'solo allí', 'raro', 'main'); expect((await failure(s.planTag(ctx(s), 'delete-remote', 'raro', 'origin', {}))).code).toBe('OBJECTS_MISSING'); await run(s, 'fetch', 'raro'); const oid = box.head(d, 'raro'); await run(s, 'delete-local', 'raro')
    const p = await s.planTag(ctx(s), 'delete-remote', 'raro', 'origin', {}); expect(p.notes.join()).toContain('Puntos de recuperación'); await s.confirmTag(p.planId, {}); expect(tags(bare)).toEqual([]); expect(points(d)).toEqual([oid, oid])
  })
  it('si el servidor lo rechaza, se dice y no queda rastro', async () => {
    const { d, bare, s } = await repo(); await s.createTag(ctx(s), 'v1', box.head(d), 'm'); box.put(bare, 'hooks/pre-receive', '#!/bin/sh\necho "los tags los pone la CI" >&2\nexit 1\n'); chmodSync(join(bare, 'hooks/pre-receive'), 0o755)
    const e = await failure(run(s, 'publish', 'v1')); expect(e).toMatchObject({ code: 'PUSH_REJECTED' }); expect(e.detail).toContain('los tags los pone la CI'); expect(tags(bare)).toEqual([]); expect((await failure(s.planTag(ctx(s), 'delete-local', 'no-está', null, {}))).code).toBe('NOT_FOUND')
  })
})
