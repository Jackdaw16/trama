import { chmodSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rewrite, splitConflicts } from '../../src/main/git/conflicts'
import type { RepoSession } from '../../src/main/git/session'
import type { ConflictDoc } from '../../src/shared/types'
import { createSandbox, ctx, failure, row, windows, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const lines = (edit: Record<number, string> = {}, eol = '\n'): string => Array.from({ length: 30 }, (_, i) => edit[i] ?? `línea ${i}`).join(eol) + eol
/** Una fusión real, lanzada con Git, con dos tramos en disputa y un archivo que encaja solo. */
function merging(eol = '\n', setup?: (d: string) => void): string {
  const d = box.init(); box.git(d, 'config', 'core.autocrlf', 'false'); setup?.(d)
  box.put(d, 'f.txt', lines({}, eol)); box.put(d, 'otro', 'base\n'); box.commitAll(d, 'base')
  box.git(d, 'switch', '-q', '-c', 'feat/x'); box.put(d, 'f.txt', lines({ 4: 'cuatro suyo', 20: 'veinte suyo' }, eol)); box.put(d, 'otro', 'suyo\n'); box.commitAll(d, 'suyo')
  box.git(d, 'switch', '-q', 'main'); box.put(d, 'f.txt', lines({ 4: 'cuatro mío', 20: 'veinte mío' }, eol)); box.commitAll(d, 'mío')
  expect(box.tryGit(d, 'merge', 'feat/x').code).toBe(1)
  return d
}
async function read(s: RepoSession, path = 'f.txt'): Promise<Extract<ConflictDoc, { kind: 'text' }>> {
  const doc = await s.readConflict(ctx(s), row(s, path).id)
  if (doc.kind !== 'text') throw new Error(doc.reason)
  return doc
}

describe('resolver un conflicto de texto', () => {
  it('guardar, marcar y terminar son tres pasos, y cada uno hace solo lo suyo', async () => {
    const d = merging(); const s = await box.open(d); const { id } = row(s, 'f.txt')
    const doc = await read(s)
    expect(doc.labels).toEqual({ ours: 'main', theirs: 'feat/x' })
    expect(doc.segments.filter((x) => x.kind === 'conflict')).toEqual([
      { kind: 'conflict', ours: ['cuatro mío'], base: ['línea 4'], theirs: ['cuatro suyo'] }, { kind: 'conflict', ours: ['veinte mío'], base: ['línea 20'], theirs: ['veinte suyo'] }
    ])
    const stages = box.git(d, 'ls-files', '-u')
    // Una decisión y otra pendiente: el segundo tramo conserva sus marcas.
    await s.saveConflict(ctx(s), id, doc.key, [['los dos', 'a la vez'], null])
    expect(box.read(d, 'f.txt').split('\n').slice(3, 8)).toEqual(['línea 3', 'los dos', 'a la vez', 'línea 5', 'línea 6'])
    expect(box.read(d, 'f.txt')).toContain('<<<<<<< HEAD\nveinte mío\n=======\nveinte suyo\n>>>>>>> feat/x\n')
    expect(box.git(d, 'ls-files', '-u')).toBe(stages)
    const half = await read(s)
    expect((await failure(s.resolveConflict(ctx(s), id, half.key))).code).toBe('CONFLICTS')
    await s.saveConflict(ctx(s), id, half.key, [[]])
    expect(box.git(d, 'ls-files', '-u')).toBe(stages)
    const done = await read(s)
    expect(done.segments.every((x) => x.kind === 'same')).toBe(true)
    expect((await failure(s.finishPending(ctx(s), 'antes de tiempo'))).code).toBe('CONFLICTS')
    expect(await s.resolveConflict(ctx(s), id, done.key)).toEqual({ review: [] })
    expect(box.git(d, 'ls-files', '-u')).toBe('')
    expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true)
    expect(box.git(d, 'log', '-1', '--format=%s').trim()).toBe('mío')
    // Con todo resuelto lo demás sigue bloqueado hasta terminar.
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('OPERATION_IN_PROGRESS')
    const info = await s.pendingInfo(ctx(s))
    expect(info).toEqual({ kind: 'merge', heads: [box.head(d, 'feat/x')], message: "Merge branch 'feat/x'", remaining: 0 })
    const parents = [box.head(d), box.head(d, 'feat/x')]
    const outcome = await s.finishPending(ctx(s), info.message)
    expect(outcome).toMatchObject({ branch: 'main', contentChanged: false })
    expect(box.git(d, 'log', '-1', '--format=%P').trim().split(' ')).toEqual(parents)
    expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(false)
    expect(box.git(d, 'show', 'HEAD:otro')).toBe('suyo\n')
    expect(s.snapshot.operation).toBeNull()
  })
  it('una edición hecha en otro programa se detecta al guardar y al marcar, y no se pisa', async () => {
    const d = merging(); const s = await box.open(d); const { id } = row(s, 'f.txt'); const doc = await read(s)
    const edited = box.read(d, 'f.txt').replace('línea 10', 'editado fuera'); box.put(d, 'f.txt', edited)
    expect((await failure(s.saveConflict(ctx(s), id, doc.key, [['a'], ['b']]))).code).toBe('STALE_STATE')
    expect(box.read(d, 'f.txt')).toBe(edited)
    box.put(d, 'f.txt', lines()); await s.refresh(); const resolved = await read(s)
    box.put(d, 'f.txt', lines({ 1: 'otra vez' }))
    expect((await failure(s.resolveConflict(ctx(s), id, resolved.key))).code).toBe('STALE_STATE')
    expect(box.git(d, 'ls-files', '-u')).not.toBe('')
  })
  it('respeta CRLF, permisos y una fusión con diff3', async () => {
    const d = merging('\r\n', (r) => box.git(r, 'config', 'merge.conflictStyle', 'diff3')); if (!windows) chmodSync(join(d, 'f.txt'), 0o755)
    const s = await box.open(d); const doc = await read(s)
    expect(doc.segments.find((x) => x.kind === 'conflict')).toMatchObject({ base: ['línea 4'] })
    await s.saveConflict(ctx(s), row(s, 'f.txt').id, doc.key, [['uno', 'dos'], ['veinte']])
    expect(box.read(d, 'f.txt')).toBe(lines({ 4: 'uno\r\ndos', 20: 'veinte' }, '\r\n'))
    if (!windows) expect(statSync(join(d, 'f.txt')).mode & 0o777).toBe(0o755)
  })
  it('una terminación sin diferencias frente a HEAD también crea la fusión', async () => {
    const d = box.init(); box.put(d, 'f', 'a\n'); box.commitAll(d, 'base')
    box.git(d, 'switch', '-q', '-c', 'x'); box.put(d, 'f', 'b\n'); box.commitAll(d, 'b'); box.git(d, 'switch', '-q', 'main'); box.put(d, 'f', 'c\n'); box.commitAll(d, 'c')
    box.tryGit(d, 'merge', 'x'); const s = await box.open(d); const doc = await read(s, 'f')
    await s.saveConflict(ctx(s), row(s, 'f').id, doc.key, [['c']]); await s.resolveConflict(ctx(s), row(s, 'f').id, (await read(s, 'f')).key)
    expect(s.snapshot.files).toEqual([])
    await s.finishPending(ctx(s), 'se queda lo nuestro')
    expect(box.git(d, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
  })
  it('un hook que rechaza la fusión la deja como estaba', async () => {
    const d = merging(); box.put(d, '.git/hooks/pre-merge-commit', ''); box.put(d, '.git/hooks/commit-msg', '#!/bin/sh\necho no >&2\nexit 1\n'); if (!windows) chmodSync(join(d, '.git/hooks/commit-msg'), 0o755)
    const s = await box.open(d); const doc = await read(s); const { id } = row(s, 'f.txt')
    await s.saveConflict(ctx(s), id, doc.key, [['a'], ['b']]); await s.resolveConflict(ctx(s), id, (await read(s)).key)
    expect((await failure(s.finishPending(ctx(s), 'x'))).code).toBe('HOOK_REJECTED')
    expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true)
    expect(s.snapshot.operation).toBe('merge')
  })
})

describe('escribir sin arriesgar lo que había', () => {
  const file = (start: string, room: number) => {
    let data = Buffer.from(start)
    let budget = Infinity
    const handle = {
      write: (b: Buffer, from: number, length: number, at: number) => {
        const n = Math.min(length, 3, budget)
        // Crecer necesita espacio; escribir sobre lo ya reservado, no.
        if (n === 0 || at + n > room) return Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
        budget -= n
        if (at + n > data.length) data = Buffer.concat([data, Buffer.alloc(at + n - data.length)])
        b.copy(data, at, from, from + n); return Promise.resolve({ bytesWritten: n, buffer: b })
      },
      truncate: (n: number) => { data = data.subarray(0, n); return Promise.resolve() }, sync: () => Promise.resolve()
    }
    return { handle: handle as unknown as Parameters<typeof rewrite>[0], text: () => data.toString(), limit: (n: number) => { budget = n } }
  }
  it('acorta y alarga', async () => {
    const f = file('contenido largo', 100); await rewrite(f.handle, Buffer.from('contenido largo'), Buffer.from('corto')); expect(f.text()).toBe('corto')
    await rewrite(f.handle, Buffer.from('corto'), Buffer.from('otra vez más largo')); expect(f.text()).toBe('otra vez más largo')
  })
  it('con el disco lleno, el archivo queda como estaba', async () => {
    const f = file('lo que había', 16)
    expect((await failure(rewrite(f.handle, Buffer.from('lo que había'), Buffer.from('algo bastante más largo que no cabe')))).code).toBe('PERMISSION_DENIED')
    expect(f.text()).toBe('lo que había')
  })
  it('si tampoco se puede volver atrás, lo dice y explica cómo recuperarlo', async () => {
    const f = file('lo que había', 100); f.limit(6)
    const error = await failure(rewrite(f.handle, Buffer.from('lo que había'), Buffer.from('algo nuevo')))
    expect(error.code).toBe('RESULT_UNKNOWN'); expect(error.message).toContain('git checkout --merge')
  })
})

describe('lo que no se resuelve aquí se explica', () => {
  const reason = async (s: RepoSession, path: string): Promise<string> => { const doc = await s.readConflict(ctx(s), row(s, path).id); return doc.kind === 'unsupported' ? doc.reason : 'texto' }
  it('borrado contra modificado, binario, otra codificación, marcas rotas y marcas de otro tamaño', async () => {
    const d = box.init(); const put = (v: string): void => { for (const f of ['roto', 'grande']) box.put(d, f, `${v}\n`); box.put(d, 'bin', Buffer.from([0, v.charCodeAt(0)])); box.put(d, 'latin', Buffer.from([0xe9, v.charCodeAt(0), 10])); box.put(d, 'borrado', `${v}\n`) }
    box.put(d, '.gitattributes', 'grande conflict-marker-size=20\n'); put('base'); box.commitAll(d, 'base')
    box.git(d, 'switch', '-q', '-c', 'x'); put('x'); box.git(d, 'rm', '-qf', 'borrado'); box.commitAll(d, 'x'); box.git(d, 'switch', '-q', 'main'); put('m'); box.commitAll(d, 'm')
    box.tryGit(d, 'merge', 'x'); box.put(d, 'roto', '<<<<<<< HEAD\nm\n=======\nx\n')
    const s = await box.open(d)
    expect(await reason(s, 'borrado')).toContain('elimina o renombra'); expect(await reason(s, 'bin')).toContain('binario'); expect(await reason(s, 'latin')).toContain('UTF-8')
    expect(await reason(s, 'roto')).toContain('incompletas'); expect(await reason(s, 'grande')).toContain('conflict-marker-size')
    const before = box.fingerprint(d)
    expect((await failure(s.resolveConflict(ctx(s), row(s, 'bin').id, 'x'))).code).toBe('UNSUPPORTED_FILE')
    expect(box.fingerprint(d)).toBe(before)
  })
  it('un rebase o un cherry-pick se inspeccionan, no se resuelven', async () => {
    const d = merging(); box.git(d, 'merge', '--abort'); box.tryGit(d, 'cherry-pick', 'feat/x')
    const s = await box.open(d)
    expect(s.snapshot.operation).toBe('cherry-pick')
    expect(await reason(s, 'f.txt')).toContain('otra operación')
    expect((await failure(s.pendingInfo(ctx(s)))).code).toBe('NOT_FOUND')
  })
  it('las marcas solo se aceptan completas', () => {
    expect(splitConflicts('a\n<<<<<<< x\nb\n=======\nc\n>>>>>>> y\n')?.segments).toEqual([{ kind: 'same', lines: ['a'] }, { kind: 'conflict', ours: ['b'], base: null, theirs: ['c'] }, { kind: 'same', lines: [''] }])
    for (const bad of ['<<<<<<< x\nb\n', '>>>>>>> y\n', '<<<<<<< x\n<<<<<<< x\n=======\n>>>>>>> y\n', '||||||| z\n']) expect(splitConflicts(bad), bad).toBeNull()
    expect(splitConflicts('Título\n=======\n')?.segments).toHaveLength(1)
  })
})
