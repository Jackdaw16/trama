import { chmodSync, existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Sandbox} from '../fixtures/harness';
import { createDemo, createSandbox, ctx, failure, ids, onlyUtf8, row, windows } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

describe('T03 · prueba de valor de §13', () => {
  it('distingue 1 → 2 de 2 → 3, confirma solo lo preparado y conserva el disco', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const price = row(s, 'price.ts')
    expect([price.index, price.worktree]).toEqual(['M', 'M'])
    const guide = row(s, 'Guía rápida.md')
    expect(guide).toMatchObject({ kind: 'renamed', index: 'R', origPath: 'README.md' })
    expect(s.snapshot.counts).toMatchObject({ staged: 2, unstaged: 1, untracked: 2 })

    const staged = await s.readDiff(ctx(s), { fileId: price.id, side: 'index' })
    const unstaged = await s.readDiff(ctx(s), { fileId: price.id, side: 'worktree' })
    if (staged.kind !== 'patch' || unstaged.kind !== 'patch') throw new Error('se esperaban parches')
    expect(staged.patch).toMatch(/-export const price = 1\n\+export const price = 2\n/)
    expect(unstaged.patch).toMatch(/-export const price = 2\n\+export const price = 3\n/)
    expect(await s.readDiff(ctx(s), { fileId: guide.id, side: 'index' })).toMatchObject({ kind: 'rename-only', origPath: 'README.md' })

    const outcome = await s.commit(ctx(s), 'chore: actualiza el precio y renombra la guía\n\nEl precio pasa de 1 a 2.')
    expect(outcome.contentChanged).toBe(false)
    expect(box.head(dir)).toBe(outcome.oid)
    expect(box.git(dir, 'show', 'HEAD:price.ts')).toBe('export const price = 2\n')
    expect(box.read(dir, 'price.ts')).toBe('export const price = 3\n')
    expect(box.git(dir, 'log', '-1', '--format=%B').trim()).toBe('chore: actualiza el precio y renombra la guía\n\nEl precio pasa de 1 a 2.')
    const tree = box.git(dir, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n')
    expect(tree).toEqual(['Guía rápida.md', 'price.ts', 'tax.ts'])
    expect(box.git(dir, 'status', '--porcelain=v2', '-z', '-uall').split('\0').filter(Boolean).map((r) => r.slice(0, 4))).toEqual(['1 .M', '? -n', '? sa'])

    // «Cierro y vuelvo a abrir»: una sesión nueva ve lo mismo que Git.
    const again = await box.open(dir)
    expect(again.snapshot.files.map((f) => [f.path, f.index, f.worktree])).toEqual([['price.ts', '.', 'M'], ['-nota [1].txt', '.', '?'], ['sample.bin', '.', '?']])
    expect(again.snapshot.upstream).toMatchObject({ name: 'origin/main', ahead: 1, behind: 0 })
  })
})

describe('T02 · rama sin commits', () => {
  it('prepara, retira y crea el commit raíz sin tocar el disco', async () => {
    const dir = box.init()
    box.put(dir, 'uno.txt', 'uno\n')
    box.put(dir, 'dos.txt', 'dos\n')
    const s = await box.open(dir)
    expect(s.snapshot.head).toEqual({ kind: 'unborn', branch: 'main', ref: 'refs/heads/main' })
    await s.stage(ctx(s), ids(s, 'uno.txt', 'dos.txt'), false)
    expect(s.snapshot.counts.staged).toBe(2)
    await s.unstage(ctx(s), ids(s, 'dos.txt'), false)
    expect(row(s, 'dos.txt').kind).toBe('untracked')
    expect(box.read(dir, 'dos.txt')).toBe('dos\n')
    const diff = await s.readDiff(ctx(s), { fileId: row(s, 'uno.txt').id, side: 'index' })
    expect(diff).toMatchObject({ kind: 'patch', from: 'vacío', additions: 1 })
    const outcome = await s.commit(ctx(s), 'primer commit')
    expect(box.git(dir, 'rev-list', '--max-parents=0', 'HEAD').trim()).toBe(outcome.oid)
    expect(box.git(dir, 'ls-tree', '--name-only', 'HEAD').trim()).toBe('uno.txt')
    const details = await s.inspectCommit(ctx(s), outcome.oid, 0)
    expect(details).toMatchObject({ parents: [], missingParents: [], files: [{ path: 'uno.txt', status: 'A', additions: 1 }] })
  })

  it('no retira una versión que solo existe en el índice, ni en AM ni en AD', async () => {
    const dir = box.init()
    box.put(dir, 'a.txt', 'índice\n')
    box.put(dir, 'b.txt', 'índice b\n')
    box.git(dir, 'add', '-A')
    box.put(dir, 'a.txt', 'disco\n')
    rmSync(join(dir, 'b.txt'))
    const s = await box.open(dir)
    const before = box.git(dir, 'ls-files', '--stage')
    expect((await failure(s.unstage(ctx(s), ids(s, 'a.txt'), true))).code).toBe('INDEX_ONLY_CONTENT')
    expect((await failure(s.unstage(ctx(s), ids(s, 'b.txt'), true))).code).toBe('INDEX_ONLY_CONTENT')
    expect(box.git(dir, 'ls-files', '--stage')).toBe(before)
  })
})

describe('T04 · nombres especiales', () => {
  const names = ['con espacios.txt', 'Ñandú ünï.txt', '-guion.txt', '[a-z].txt', '{x}.txt', '#almohadilla', '~tilde', "comilla'simple.txt"]
  if (!windows) names.push('[a-z]*.txt', 'tab\tulador.txt', 'salto\nde línea.txt', ':(glob)**', 'barra\\inversa', 'comillas"dobles', ' espacio inicial', 'final ')

  it('ningún nombre se expande ni arrastra a otro archivo', async () => {
    const dir = box.init()
    box.put(dir, 'base.txt', 'base\n')
    box.commitAll(dir, 'base')
    box.put(dir, 'abc.txt', 'señuelo\n')
    box.put(dir, 'zz/abc.txt', 'señuelo\n')
    for (const n of names) box.put(dir, n, 'contenido\n')
    const s = await box.open(dir)
    for (const name of names) {
      await s.stage(ctx(s), ids(s, name), false)
      expect(box.gitRaw(dir, 'diff', '--cached', '--name-only', '-z').toString('utf8')).toBe(`${name}\0`)
      const diff = await s.readDiff(ctx(s), { fileId: row(s, name).id, side: 'index' })
      expect(diff).toMatchObject({ kind: 'patch', additions: 1, deletions: 0, path: name })
      await s.unstage(ctx(s), ids(s, name), false)
      expect(box.git(dir, 'diff', '--cached', '--name-only')).toBe('')
    }
    await s.stage(ctx(s), ids(s, ...names), false)
    expect(box.gitRaw(dir, 'diff', '--cached', '--name-only', '-z').toString('utf8').split('\0').filter(Boolean).sort()).toEqual([...names].sort())
    const outcome = await s.commit(ctx(s), 'nombres')
    const details = await s.inspectCommit(ctx(s), outcome.oid, 0)
    expect(details.files.map((f) => f.path).sort()).toEqual([...names].sort())
    for (const f of details.files) expect(await s.readCommitDiff(ctx(s), outcome.oid, 0, f.path)).toMatchObject({ kind: 'patch', additions: 1 })
  })

  it.skipIf(onlyUtf8)('un nombre que no es UTF-8 se muestra pero no se modifica', async () => {
    const dir = box.init()
    writeFileSync(Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0x66, 0xff, 0x2e, 0x74])]), 'x\n')
    const s = await box.open(dir)
    const file = s.snapshot.files[0]!
    expect(file.locked).toMatch(/UTF-8/)
    expect((await failure(s.stage(ctx(s), [file.id], false))).code).toBe('UNSUPPORTED_FILE')
    expect(box.git(dir, 'ls-files')).toBe('')
  })
})

describe('renombres, copias y cruces', () => {
  it('retira juntos origen y destino, y prepara solo el destino de un RM', async () => {
    const dir = box.init()
    box.put(dir, 'viejo.txt', 'uno\ndos\ntres\ncuatro\ncinco\n')
    box.commitAll(dir, 'base')
    box.git(dir, 'mv', 'viejo.txt', 'nuevo.txt')
    box.put(dir, 'nuevo.txt', 'uno\ndos\ntres\ncuatro\ncinco\nseis\n')
    const s = await box.open(dir)
    expect(row(s, 'nuevo.txt')).toMatchObject({ index: 'R', worktree: 'M', origPath: 'viejo.txt' })
    expect((await failure(s.stage(ctx(s), ids(s, 'nuevo.txt'), false))).code).toBe('OVERWRITES_STAGED')
    await s.stage(ctx(s), ids(s, 'nuevo.txt'), true)
    expect(box.git(dir, 'status', '--porcelain').trim()).toBe('R  viejo.txt -> nuevo.txt')
    await s.unstage(ctx(s), ids(s, 'nuevo.txt'), false)
    expect(box.git(dir, 'diff', '--cached', '--name-only')).toBe('')
    expect(box.read(dir, 'nuevo.txt')).toContain('seis')
    expect(box.exists(dir, 'viejo.txt')).toBe(false)
  })

  it('no prepara un archivo convertido en carpeta ni al revés', async () => {
    const dir = box.init()
    box.put(dir, 'cosa', 'archivo\n')
    box.put(dir, 'dir/hijo', 'hijo\n')
    box.commitAll(dir, 'base')
    rmSync(join(dir, 'cosa')); box.put(dir, 'cosa/dentro', 'nuevo\n')
    rmSync(join(dir, 'dir'), { recursive: true }); box.put(dir, 'dir', 'ahora archivo\n')
    const s = await box.open(dir)
    const before = box.git(dir, 'ls-files', '--stage')
    for (const path of ['cosa', 'cosa/dentro', 'dir']) expect((await failure(s.stage(ctx(s), ids(s, path), false))).code).toBe('UNSUPPORTED_FILE')
    expect(box.git(dir, 'ls-files', '--stage')).toBe(before)
  })
})

describe('deshacer en el índice', () => {
  it('recupera la versión preparada que se sustituyó, sin tocar el disco', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const before = box.git(dir, 'ls-files', '--stage')
    const change = await s.stage(ctx(s), ids(s, 'price.ts', '-nota [1].txt'), true)
    expect(box.git(dir, 'show', ':price.ts')).toBe('export const price = 3\n')
    expect(change.undo?.label).toBe('2 archivos preparados')
    await s.undoIndex(ctx(s), change.undo!.id)
    expect(box.git(dir, 'ls-files', '--stage')).toBe(before)
    expect(box.read(dir, 'price.ts')).toBe('export const price = 3\n')
    expect((await failure(s.undoIndex(ctx(s), change.undo!.id))).code).toBe('UNDO_EXPIRED')
  })
  it('recupera un renombre retirado y caduca si el índice cambia después', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const before = box.git(dir, 'ls-files', '--stage')
    const change = await s.unstage(ctx(s), ids(s, 'Guía rápida.md'), false)
    await s.undoIndex(ctx(s), change.undo!.id)
    expect(box.git(dir, 'ls-files', '--stage')).toBe(before)
    const second = await s.unstage(ctx(s), ids(s, 'Guía rápida.md'), false)
    box.git(dir, 'add', 'sample.bin')
    await s.refresh()
    expect((await failure(s.undoIndex(ctx(s), second.undo!.id))).code).toBe('UNDO_EXPIRED')
    expect(box.git(dir, 'ls-files')).toContain('sample.bin')
  })
})

describe('preparar por bloques', () => {
  const lines = (n: number, edit: Record<number, string | null> = {}): string =>
    Array.from({ length: n }, (_, i) => i + 1).flatMap((i) => (i in edit ? (edit[i] === null ? [] : [edit[i]!]) : [`línea ${i % 7}`])).join('\n') + '\n'

  it('cada subconjunto deja el índice exactamente como Git lo calcularía', async () => {
    const dir = box.init()
    box.put(dir, 'f.txt', lines(80))
    box.commitAll(dir, 'base')
    // Contexto repetido a propósito: si las posiciones no fueran exactas, el bloque caería en otro sitio.
    box.put(dir, 'f.txt', lines(80, { 5: 'CINCO', 25: null, 26: null, 45: 'a\nb\nc', 70: 'SETENTA' }))
    const s = await box.open(dir)
    const total = await s.readDiff(ctx(s), { fileId: row(s, 'f.txt').id, side: 'worktree' })
    if (total.kind !== 'patch') throw new Error('se esperaba un parche')
    expect(total.hunks).toHaveLength(4)
    const all = [0, 1, 2, 3]
    const expected: Record<number, Record<number, string | null>> = { 0: { 5: 'CINCO' }, 1: { 25: null, 26: null }, 2: { 45: 'a\nb\nc' }, 3: { 70: 'SETENTA' } }
    for (let mask = 1; mask < 16; mask++) {
      const chosen = all.filter((i) => mask & (1 << i))
      const doc = await s.readDiff(ctx(s), { fileId: row(s, 'f.txt').id, side: 'worktree' })
      if (doc.kind !== 'patch') throw new Error('se esperaba un parche')
      const change = await s.hunks(ctx(s), doc.patchId!, chosen, 'worktree')
      expect(box.git(dir, 'show', ':f.txt')).toBe(lines(80, Object.assign({}, ...chosen.map((i) => expected[i]))))
      expect(box.read(dir, 'f.txt')).toContain('SETENTA')
      await s.undoIndex(ctx(s), change.undo!.id)
      expect(box.git(dir, 'diff', '--cached', '--name-only')).toBe('')
    }
    // Y al revés: retirar bloques de un archivo preparado entero.
    await s.stage(ctx(s), ids(s, 'f.txt'), false)
    for (let mask = 1; mask < 15; mask++) {
      const removed = all.filter((i) => mask & (1 << i))
      const doc = await s.readDiff(ctx(s), { fileId: row(s, 'f.txt').id, side: 'index' })
      if (doc.kind !== 'patch') throw new Error('se esperaba un parche')
      const change = await s.hunks(ctx(s), doc.patchId!, removed, 'index')
      expect(box.git(dir, 'show', ':f.txt')).toBe(lines(80, Object.assign({}, ...all.filter((i) => !removed.includes(i)).map((i) => expected[i]))))
      await s.undoIndex(ctx(s), change.undo!.id)
    }
  })

  it('respeta el final sin salto de línea, CRLF y bytes que no son UTF-8', async () => {
    const dir = box.init()
    const body = Array.from({ length: 30 }, (_, i) => `fila ${i}`)
    const latin = (first: string, last: string): Buffer => Buffer.from([first, ...body, last].join('\r\n'), 'latin1')
    box.put(dir, 'l.txt', latin('señal', 'fin'))
    box.commitAll(dir, 'base')
    box.put(dir, 'l.txt', latin('SEÑAL', 'FIN'))
    const s = await box.open(dir)
    const doc = await s.readDiff(ctx(s), { fileId: row(s, 'l.txt').id, side: 'worktree' })
    if (doc.kind !== 'patch') throw new Error('se esperaba un parche')
    expect(doc.encoding).toBe('windows-1252')
    expect(doc.patch).toContain('SEÑAL')
    await s.hunks(ctx(s), doc.patchId!, [1], 'worktree')
    expect(box.gitRaw(dir, 'show', ':l.txt').equals(latin('señal', 'FIN'))).toBe(true)
  })

  it('rechaza un bloque calculado sobre una versión anterior', async () => {
    const dir = box.init()
    box.put(dir, 'f.txt', lines(40)); box.commitAll(dir, 'base')
    box.put(dir, 'f.txt', lines(40, { 3: 'X', 30: 'Y' }))
    const s = await box.open(dir)
    const doc = await s.readDiff(ctx(s), { fileId: row(s, 'f.txt').id, side: 'worktree' })
    if (doc.kind !== 'patch') throw new Error('se esperaba un parche')
    box.put(dir, 'f.txt', lines(40, { 3: 'OTRA COSA', 30: 'Y' }))
    expect((await failure(s.hunks(ctx(s), doc.patchId!, [0], 'worktree'))).code).toBe('STALE_STATE')
    await s.refresh()
    expect((await failure(s.hunks(ctx(s), doc.patchId!, [0], 'worktree'))).code).toBe('STALE_STATE')
    expect(box.git(dir, 'diff', '--cached', '--name-only')).toBe('')
  })
})

describe('T05 · estado obsoleto y concurrencia', () => {
  it('rechaza el commit si otro proceso cambia el índice justo antes', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const view = ctx(s)
    box.git(dir, 'add', 'sample.bin')
    const head = box.head(dir)
    expect((await failure(s.commit(view, 'no debería entrar'))).code).toBe('STALE_STATE')
    expect(box.head(dir)).toBe(head)
    expect(row(s, 'sample.bin').index).toBe('A')
  })
  it('rechaza preparar un archivo editado después de verlo, pero no por otros archivos', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const view = ctx(s)
    box.put(dir, 'price.ts', 'export const price = 4\n')
    expect((await failure(s.stage(view, ids(s, 'price.ts'), true))).code).toBe('STALE_STATE')
    expect(box.git(dir, 'show', ':price.ts')).toBe('export const price = 2\n')
    const later = ctx(s)
    box.put(dir, 'otro.txt', 'ajeno\n')
    await s.stage(later, ids(s, 'price.ts'), true)
    expect(box.git(dir, 'show', ':price.ts')).toBe('export const price = 4\n')
  })
  it('un doble clic no duplica el commit', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const view = ctx(s)
    const results = await Promise.allSettled([s.commit(view, 'uno'), s.commit(view, 'uno'), s.commit(view, 'uno')])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
    expect(box.git(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('5')
  })
  it('una sesión cerrada descarta sus respuestas lentas', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const pending = failure(s.historyStart(ctx(s)))
    s.close()
    expect(['CURSOR_EXPIRED', 'CANCELLED']).toContain((await pending).code)
    expect((await failure(Promise.resolve().then(() => s.readDiff(ctx(s), { fileId: 'x', side: 'index' })))).code).toBe('NOT_FOUND')
    expect((await failure(Promise.resolve().then(() => s.stage(ctx(s), ['f1'], false)))).code).toBe('STALE_STATE')
  })
  it('si nada cambia, la generación se conserva', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const { generation } = s.snapshot
    await Promise.all([s.refresh(), s.refresh(), s.refresh()])
    expect(s.snapshot.generation).toBe(generation)
  })
})

describe('T06 · fallos al confirmar', () => {
  const hook = (dir: string, name: string, body: string): void => {
    box.put(dir, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`)
    chmodSync(join(dir, `.git/hooks/${name}`), 0o755)
  }
  it('respeta un pre-commit que rechaza y enseña su salida sin credenciales', async () => {
    const { dir } = createDemo(box)
    hook(dir, 'pre-commit', 'echo "formato incorrecto https://ana:clave123@example.com" >&2; exit 1')
    const s = await box.open(dir)
    const head = box.head(dir)
    const error = await failure(s.commit(ctx(s), 'x'))
    expect(error.code).toBe('HOOK_REJECTED')
    expect(error.detail).toContain('formato incorrecto')
    expect(error.detail).not.toContain('clave123')
    expect(box.head(dir)).toBe(head)
  })
  it('avisa si un hook cambia lo que se confirma', async () => {
    const { dir } = createDemo(box)
    hook(dir, 'pre-commit', 'echo generado > generado.txt; git add generado.txt')
    const s = await box.open(dir)
    const outcome = await s.commit(ctx(s), 'con hook')
    expect(outcome.contentChanged).toBe(true)
    expect(box.git(dir, 'show', '--name-only', '--format=', 'HEAD')).toContain('generado.txt')
  })
  it('identidad ausente, bloqueo ajeno y firma imposible', async () => {
    const { dir } = createDemo(box)
    const s = await box.open(dir)
    const head = box.head(dir)
    box.git(dir, 'config', '--unset', 'user.name'); box.git(dir, 'config', '--unset', 'user.email')
    writeFileSync(join(box.home, 'gitconfig'), '[user]\n\tuseConfigOnly = true\n')
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('IDENTITY_MISSING')
    box.git(dir, 'config', 'user.name', 'Demo'); box.git(dir, 'config', 'user.email', 'demo@example.invalid')

    box.put(dir, '.git/index.lock', '')
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('INDEX_LOCKED')
    expect((await failure(s.stage(ctx(s), ids(s, 'sample.bin'), false))).code).toBe('INDEX_LOCKED')
    expect(existsSync(join(dir, '.git/index.lock'))).toBe(true)
    rmSync(join(dir, '.git/index.lock'))

    box.git(dir, 'config', 'commit.gpgSign', 'true'); box.git(dir, 'config', 'gpg.program', 'programa-de-firma-que-no-existe')
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('SIGNING_FAILED')
    expect(box.head(dir)).toBe(head)
    expect((await failure(s.commit(ctx(s), '  \n '))).code).toBe('EMPTY_MESSAGE')
  })
  it('no confirma con el índice vacío', async () => {
    const dir = box.init()
    box.put(dir, 'a', 'a\n'); box.commitAll(dir, 'a')
    const s = await box.open(dir)
    expect((await failure(s.commit(ctx(s), 'nada'))).code).toBe('NOTHING_STAGED')
  })
})

describe('T09 · representaciones', () => {
  it('binario, vacío, modo, enorme, línea larga y enlace exterior', async () => {
    const dir = box.init()
    box.put(dir, 'bin', Buffer.from([1, 0, 2])); box.put(dir, 'script.sh', '#!/bin/sh\n'); box.put(dir, 'grande.txt', 'x\n')
    box.commitAll(dir, 'base')
    box.put(dir, 'bin', Buffer.from([1, 0, 3]))
    box.put(dir, 'grande.txt', `${'una línea cualquiera '.repeat(12)}\n`.repeat(12_000))
    box.put(dir, 'larga.txt', 'x'.repeat(40_000) + '\n')
    box.put(dir, 'muchas.txt', 'a\n'.repeat(20_001))
    box.put(dir, 'vacio.txt', '')
    box.put(dir, 'nuevo.bin', Buffer.from([0, 1]))
    box.put(box.base, 'secreto.txt', 'NO SE DEBE LEER\n')
    if (!windows) { chmodSync(join(dir, 'script.sh'), 0o755); symlinkSync(join(box.base, 'secreto.txt'), join(dir, 'enlace')); symlinkSync(box.base, join(dir, 'carpeta')) }
    const s = await box.open(dir)
    const read = (path: string): ReturnType<typeof s.readDiff> => s.readDiff(ctx(s), { fileId: row(s, path).id, side: 'worktree' })
    expect(await read('bin')).toMatchObject({ kind: 'binary' })
    expect(await read('nuevo.bin')).toMatchObject({ kind: 'binary', newSize: 2 })
    expect(await read('grande.txt')).toMatchObject({ kind: 'too-large', limit: 'bytes' })
    expect(await read('larga.txt')).toMatchObject({ kind: 'too-large', limit: 'line-length' })
    expect(await read('muchas.txt')).toMatchObject({ kind: 'too-large', limit: 'lines' })
    expect(await read('vacio.txt')).toMatchObject({ kind: 'empty' })
    if (!windows) {
      expect(await read('script.sh')).toMatchObject({ kind: 'mode-only', oldMode: '100644', newMode: '100755' })
      for (const link of ['enlace', 'carpeta']) {
        const doc = await read(link)
        expect(doc.kind).toBe('metadata')
        expect(JSON.stringify(doc)).not.toContain('NO SE DEBE LEER')
      }
      await s.stage(ctx(s), ids(s, 'enlace'), false)
      const staged = await s.readDiff(ctx(s), { fileId: row(s, 'enlace').id, side: 'index' })
      expect(staged.kind === 'patch' && staged.patch).toContain(join(box.base, 'secreto.txt'))
      expect(JSON.stringify(staged)).not.toContain('NO SE DEBE LEER')
    }
  })
  it('las imágenes se reconocen por su contenido y enseñan ambas versiones', async () => {
    const png = (n: number): Buffer => Buffer.concat([Buffer.from('89504e470d0a1a0a0000', 'hex'), Buffer.alloc(n)])
    const dir = box.init()
    box.put(dir, 'logo.png', png(10)); box.put(dir, 'falsa.png', Buffer.from([0, 1, 2, 3])); box.commitAll(dir, 'base')
    box.put(dir, 'logo.png', png(20)); box.git(dir, 'add', '-A'); box.put(dir, 'logo.png', png(30)); box.put(dir, 'falsa.png', Buffer.from([0, 1, 2])); box.put(dir, 'nueva.png', png(5))
    const s = await box.open(dir)
    const read = (path: string, side: 'index' | 'worktree'): ReturnType<typeof s.readDiff> => s.readDiff(ctx(s), { fileId: row(s, path).id, side })
    expect(await read('logo.png', 'index')).toMatchObject({ kind: 'image', before: { size: 20, mime: 'image/png' }, after: { size: 30 } })
    expect(await read('logo.png', 'worktree')).toMatchObject({ kind: 'image', before: { size: 30 }, after: { size: 40 } })
    expect(await read('nueva.png', 'worktree')).toMatchObject({ kind: 'image', before: null, after: { size: 15 } })
    expect(await read('falsa.png', 'worktree')).toMatchObject({ kind: 'binary' })
    const { oid } = await s.commit(ctx(s), 'logo')
    expect(await s.readCommitDiff(ctx(s), oid, 0, 'logo.png')).toMatchObject({ kind: 'image', before: { size: 20 }, after: { size: 30 } })
    rmSync(join(dir, 'logo.png')); await s.refresh()
    expect(await read('logo.png', 'worktree')).toMatchObject({ kind: 'image', before: { size: 30 }, after: null })
  })
  it('un submódulo se inspecciona, no se modifica, y bloquea el commit si está preparado', async () => {
    const sub = box.init('sub'); box.put(sub, 'a', 'a\n'); box.commitAll(sub, 'a')
    const dir = box.init(); box.put(dir, 'b', 'b\n'); box.commitAll(dir, 'b')
    box.git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'lib')
    const s = await box.open(dir)
    expect(row(s, 'lib').locked).toMatch(/submódulo/)
    expect((await failure(s.unstage(ctx(s), ids(s, 'lib'), true))).code).toBe('UNSUPPORTED_FILE')
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('UNSUPPORTED_FILE')
  })
})

describe('revisión previa', () => {
  it('señala conflictos, secretos y cambios que no entran', async () => {
    const dir = box.init()
    box.put(dir, 'a.ts', 'const a = 1\n'); box.commitAll(dir, 'a')
    box.put(dir, 'a.ts', 'const a = 1\n<<<<<<< HEAD\n=======\n>>>>>>> otra\n')
    box.put(dir, 'conf.ts', 'const dbPassword = "hunter2hunter2"\n')
    box.put(dir, 'suma.test.ts', 'it.only("x", () => {})\n')
    box.put(dir, '.env.local', 'A=1\n')
    box.git(dir, 'add', '-A')
    box.put(dir, 'a.ts', 'const a = 2\n')
    const s = await box.open(dir)
    const report = await s.preflight(ctx(s))
    const codes = report.findings.map((f) => f.code)
    expect(codes).toEqual(expect.arrayContaining(['conflict-marker', 'secret-assignment', 'sensitive-file', 'partial']))
    expect(report.findings.find((f) => f.code === 'conflict-marker')).toMatchObject({ path: 'a.ts', line: 2, level: 'block' })
    expect(report.findings.some((f) => f.path === 'suma.test.ts')).toBe(true)
    expect(report.files).toBe(4)
  })
})
