import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hunkLines, parsePatch, selectLines } from '../../src/main/git/parse-patch'
import { unsafePath } from '../../src/main/git/patches'
import type { RepoSession } from '../../src/main/git/session'
import type { LinePick, StashView } from '../../src/shared/types'
import { createSandbox, ctx, failure, windows, type Sandbox } from '../fixtures/harness'

/** Trabajar con partes: líneas de un bloque, stashes de algunos archivos y parches. Lo no elegido no se mueve. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const row = (s: RepoSession, path: string) => s.snapshot.files.find((f) => f.path === path)!
const index = (d: string, path: string): string => box.gitRaw(d, 'cat-file', 'blob', `:${path}`).toString('latin1')
const disk = (d: string, path: string): string => box.git(d, 'hash-object', '--no-filters', '--', path) && box.gitRaw(d, 'cat-file', 'blob', box.git(d, 'hash-object', '-w', '--no-filters', '--', path).trim()).toString('latin1')
async function patchOf(s: RepoSession, path: string, side: 'index' | 'worktree' = 'worktree'): Promise<string> { await s.refresh(); const doc = await s.readDiff(ctx(s), { fileId: row(s, path).id, side }); if (doc.kind !== 'patch' || !doc.patchId) throw new Error(doc.kind); return doc.patchId }
/** Elige por el texto de la línea: `+x` o `-x`. */
function lines(d: string, path: string, side: 'index' | 'worktree', wanted: string[]): LinePick[] {
  const file = parsePatch(box.gitRaw(d, 'diff', ...(side === 'index' ? ['--cached'] : []), '--', path))!
  return file.hunks.flatMap((h) => { const own = hunkLines(h).flatMap((l, i) => (wanted.includes(l.kind + l.content.toString('utf8').replace(/\r?\n$/, '')) ? [i] : [])); return own.length > 0 ? [{ hunk: h.index, lines: own }] : [] })
}
/** La vista se pide después de leer la diferencia, como hace la interfaz. */
async function take(s: RepoSession, d: string, path: string, side: 'index' | 'worktree', wanted: string[] | LinePick[]): ReturnType<RepoSession['hunks']> {
  const id = await patchOf(s, path, side); return s.hunks(ctx(s), id, [0], side, typeof wanted[0] === 'string' ? lines(d, path, side, wanted as string[]) : wanted as LinePick[])
}
function repo(content: string, flags: string[] = []): string { const d = box.init('r', ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); writeFileSync(join(d, 'f'), content, 'latin1'); box.commitAll(d, 'base'); return d }

describe('preparar y retirar líneas', () => {
  for (const [name, eol, flags] of [['LF', '\n', []], ['CRLF', '\r\n', []], ['reftable y SHA-256', '\n', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string, string[]][]) it(`dos líneas de un mismo bloque, y el resto sigue sin preparar (${name})`, async () => {
    const t = (...l: string[]): string => l.map((x) => x + eol).join(''); const d = repo(t('a', 'b', 'c', 'd'), flags); const next = t('a', 'B', 'c', 'nueva 1', 'nueva 2', 'd'); writeFileSync(join(d, 'f'), next, 'latin1'); const s = await box.open(d)
    const out = await take(s, d, 'f', 'worktree', ['+nueva 1', '+nueva 2']); expect(out.undo!.label).toBe('2 líneas preparadas'); expect(index(d, 'f')).toBe(t('a', 'b', 'c', 'nueva 1', 'nueva 2', 'd')); expect(disk(d, 'f')).toBe(next)
    // Retirar una de las dos devuelve el índice a como estaba en esa línea, y nada más.
    await take(s, d, 'f', 'index', ['+nueva 2']); expect(index(d, 'f')).toBe(t('a', 'b', 'c', 'nueva 1', 'd')); const last = await take(s, d, 'f', 'worktree', ['-b', '+B']); expect(index(d, 'f')).toBe(t('a', 'B', 'c', 'nueva 1', 'd')); await s.undoIndex(ctx(s), last.undo!.id); expect(index(d, 'f')).toBe(t('a', 'b', 'c', 'nueva 1', 'd')); expect(disk(d, 'f')).toBe(next); box.git(d, 'fsck', '--strict')
  })
  it('con Unicode, líneas vacías y bytes que no son UTF-8', async () => {
    const d = repo('uno\n\nñandú 🦤\nlatin\xe9\n'); writeFileSync(join(d, 'f'), 'uno\n\n\nÑANDÚ 🦤\nlatin\xe8\n', 'latin1'); const s = await box.open(d); const file = parsePatch(box.gitRaw(d, 'diff', '--', 'f'))!; const all = hunkLines(file.hunks[0]!); const pick = all.flatMap((l, i) => (l.content.toString('latin1').startsWith('latin') && l.kind !== ' ' ? [i] : []))
    await take(s, d, 'f', 'worktree', [{ hunk: 0, lines: pick }]); expect(index(d, 'f')).toBe(Buffer.from('uno\n\nñandú 🦤\n', 'latin1').toString('latin1') + 'latin\xe8\n')
  })
  it('sin salto final no toca una línea que no se ha elegido: lo explica', async () => {
    const d = repo('a\nb'); writeFileSync(join(d, 'f'), 'a\nb\nc\n'); const s = await box.open(d); const before = box.fingerprint(d); const e = await failure(take(s, d, 'f', 'worktree', ['+c'])); expect(e.code).toBe('PATCH_REJECTED'); expect(e.message).toContain('no termina en salto'); expect(box.fingerprint(d)).toBe(before)
    await take(s, d, 'f', 'worktree', ['-b', '+b']); expect(index(d, 'f')).toBe('a\nb\n')
  })
  it('elegir todas las líneas es lo mismo que elegir el bloque, y una que no es un cambio se rechaza', async () => {
    const d = repo('a\nb\nc\n'); writeFileSync(join(d, 'f'), 'A\nb\n'); const file = parsePatch(box.gitRaw(d, 'diff', '--', 'f'))!; const all = hunkLines(file.hunks[0]!); const picks = new Map([[0, new Set(all.flatMap((l, i) => (l.kind === ' ' ? [] : [i])))]]); for (const way of ['forward', 'reverse'] as const) expect(selectLines(file, picks, way).hunks[0]!.body.toString()).toBe(file.hunks[0]!.body.toString())
    const s = await box.open(d); expect((await failure(take(s, d, 'f', 'worktree', [{ hunk: 0, lines: [all.findIndex((l) => l.kind === ' ')] }]))).code).toBe('BAD_REQUEST'); expect((await failure(take(s, d, 'f', 'worktree', [{ hunk: 0, lines: [999] }]))).code).toBe('BAD_REQUEST')
  })
  it('cualquier combinación de líneas da lo que da git apply', async () => {
    const d = repo('1\n2\n3\n4\n5\n6\n'); writeFileSync(join(d, 'f'), '1\nx\n3\ny\nz\n6\n7\n'); const s = await box.open(d); const all = hunkLines(parsePatch(box.gitRaw(d, 'diff', '--', 'f'))!.hunks[0]!); const changes = all.flatMap((l, i) => (l.kind === ' ' ? [] : [i]))
    for (let mask = 1; mask < 1 << changes.length; mask += 7) { const own = changes.filter((_, i) => mask & (1 << i)); await take(s, d, 'f', 'worktree', [{ hunk: 0, lines: own }]); const expected = all.flatMap((l, i) => (l.kind === ' ' || (l.kind === '+' ? own.includes(i) : !own.includes(i)) ? [l.content.toString()] : [])).join(''); expect(index(d, 'f'), own.join()).toBe(expected); box.git(d, 'reset', '-q') }
  })
})

describe('stash por partes', () => {
  const view = async (s: RepoSession, oid: string, use: 'all' | 'disk' | null = null): Promise<StashView> => { await s.refresh(); return s.viewStash(ctx(s), oid, use) }
  function many(): string { const d = box.init('r'); for (const f of ['a', 'b', 'c']) box.put(d, f, `${f}1\n${f}2\n${f}3\n`); box.commitAll(d, 'base'); return d }
  it('prepara dos líneas de un bloque, guarda el resto y lo recupera sin mezclar el índice', async () => {
    const d = repo('a\nb\nc\nd\n'); const next = 'a\nB\nc\nn1\nn2\nd\n'; writeFileSync(join(d, 'f'), next); const s = await box.open(d); await take(s, d, 'f', 'worktree', ['+n1', '+n2']); const staged = index(d, 'f'); await s.refresh()
    const { oid } = await s.saveStashFiles(ctx(s), [row(s, 'f').id], 'disk', 'el resto'); expect(index(d, 'f')).toBe(staged); expect(disk(d, 'f')).toBe(staged); const v = await view(s, oid); expect(v).toMatchObject({ use: 'disk', split: true, title: expect.stringContaining('el resto'), stop: null }); expect(v.files).toEqual([expect.objectContaining({ path: 'f', problem: null })])
    expect(await s.applyStashFiles(v.planId!, ['f'])).toEqual({ count: 1 }); expect(disk(d, 'f')).toBe(next); expect(index(d, 'f')).toBe(staged); expect(s.snapshot.stashes.map((x) => x.oid)).toEqual([oid]); box.git(d, 'fsck', '--strict')
  })
  it('guarda solo los archivos elegidos: lo preparado de los demás no entra', async () => {
    const d = many(); box.put(d, 'a', 'a1\nA\na3\n'); box.git(d, 'add', 'a'); box.put(d, 'a', 'a1\nA\na3\na4\n'); box.put(d, 'b', 'B\n'); box.git(d, 'add', 'b'); box.put(d, 'nuevo', 'n\n'); box.put(d, 'otro', 'o\n'); const s = await box.open(d); const { oid } = await s.saveStashFiles(ctx(s), [row(s, 'a').id, row(s, 'nuevo').id], 'all', '')
    expect(box.git(d, 'status', '--porcelain').trim().split('\n').sort()).toEqual(['?? otro', 'M  b']); expect(box.git(d, 'diff', '--name-only', `${oid}^1`, `${oid}^2`).trim()).toBe('a'); expect(box.git(d, 'show', `${oid}^2:a`)).toBe('a1\nA\na3\n'); expect(box.git(d, 'ls-tree', '--name-only', `${oid}^3`).trim()).toBe('nuevo')
    // Git lo entiende como propio: lo aplica con su índice.
    box.git(d, 'reset', '-q', '--hard'); box.git(d, 'stash', 'apply', '--index', '-q', oid); expect(box.git(d, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual(['?? nuevo', '?? otro', 'MM a'])
  })
  it('altas, bajas, renombrados y permisos vuelven como estaban', async () => {
    const d = many(); box.git(d, 'mv', 'a', 'a-bis'); box.git(d, 'rm', '-q', 'b'); box.put(d, 'alta', '1\n'); box.git(d, 'add', 'alta'); box.put(d, 'c', 'c\n'); const s = await box.open(d); const before = box.git(d, 'status', '--porcelain'); const { oid } = await s.saveStashFiles(ctx(s), s.snapshot.files.map((f) => f.id), 'all', 'todo'); expect(box.git(d, 'status', '--porcelain')).toBe(''); box.git(d, 'stash', 'apply', '--index', '-q', oid); expect(box.git(d, 'status', '--porcelain')).toBe(before)
  })
  it('aparta un bloque o unas líneas sin tocar lo demás', async () => {
    const d = repo(Array.from({ length: 20 }, (_, i) => `${i}\n`).join('')); const put = (...c: [number, string][]): string => Array.from({ length: 20 }, (_, i) => `${c.find(([at]) => at === i)?.[1] ?? i}\n`).join(''); writeFileSync(join(d, 'f'), put([2, 'x'], [3, 'y'], [17, 'z'])); const s = await box.open(d); const first = await patchOf(s, 'f'); const { oid } = await s.saveStashHunks(ctx(s), first, [0], null, 'bloque'); expect(disk(d, 'f')).toBe(put([17, 'z'])); expect(box.git(d, 'show', `${oid}:f`)).toBe(put([2, 'x'], [3, 'y']))
    await s.refresh(); const two = lines(d, 'f', 'worktree', ['-17', '+z']); const second = await patchOf(s, 'f'); const again = await s.saveStashHunks(ctx(s), second, [0], two, 'líneas'); expect(disk(d, 'f')).toBe(put()); for (const id of [oid, again.oid]) { const v = await view(s, id); await s.applyStashFiles(v.planId!, ['f']) } expect(disk(d, 'f')).toBe(put([2, 'x'], [3, 'y'], [17, 'z'])); expect(box.git(d, 'diff', '--cached', '--name-only')).toBe('')
  })
  it('trae solo lo elegido sobre un árbol con cambios, y lo que choca se queda en el stash', async () => {
    const d = many(); box.put(d, 'a', 'a1\na2\nA3\n'); box.put(d, 'b', 'b1\nB2\nb3\n'); box.put(d, 'nuevo', 'n\n'); const s = await box.open(d); const { oid } = await s.saveStashFiles(ctx(s), s.snapshot.files.map((f) => f.id), 'all', 'x'); box.put(d, 'a', 'AHORA\na2\na3\n'); box.put(d, 'b', 'b1\notro\nb3\n'); box.put(d, 'nuevo', 'el mío\n')
    const v = await view(s, oid); expect(v.files.map((f) => [f.path, f.fresh, f.problem !== null])).toEqual([['a', false, false], ['b', false, true], ['nuevo', true, true]]); expect((await failure(s.applyStashFiles(v.planId!, ['b']))).code).toBe('BAD_REQUEST'); const w = await view(s, oid); await s.applyStashFiles(w.planId!, ['a']); expect(box.read(d, 'a')).toBe('AHORA\na2\nA3\n'); expect(box.read(d, 'b')).toBe('b1\notro\nb3\n'); expect(box.read(d, 'nuevo')).toBe('el mío\n'); expect(box.git(d, 'stash', 'list').trim().split('\n')).toHaveLength(1)
  })
  it('con CRLF en el disco y LF en Git', async () => {
    const d = box.init('r'); box.put(d, '.gitattributes', '* text=auto eol=crlf\n'); box.put(d, 'f', 'a\r\nb\r\nc\r\n'); box.commitAll(d, 'base'); box.put(d, 'f', 'a\r\nB\r\nc\r\nd\r\n'); const s = await box.open(d); const id = await patchOf(s, 'f'); const { oid } = await s.saveStashHunks(ctx(s), id, [0], lines(d, 'f', 'worktree', ['+d']), 'd'); expect(box.read(d, 'f')).toBe('a\r\nB\r\nc\r\n'); const v = await view(s, oid); await s.applyStashFiles(v.planId!, ['f']); expect(box.read(d, 'f')).toBe('a\r\nB\r\nc\r\nd\r\n')
  })
  it('abre una rama donde se guardó, con todo como estaba', async () => {
    const d = many(); box.put(d, 'a', 'A\n'); box.git(d, 'add', 'a'); box.put(d, 'b', 'B\n'); box.put(d, 'nuevo', 'n\n'); const base = box.head(d); const s = await box.open(d); const { oid } = await s.saveStashFiles(ctx(s), s.snapshot.files.map((f) => f.id), 'all', 'x'); box.put(d, 'a', 'ya es otra cosa\n'); box.commitAll(d, 'sigue'); await s.refresh()
    await s.branchStash(ctx(s), oid, 'feat/rescatada'); expect(box.head(d)).toBe(base); expect(box.git(d, 'status', '--porcelain').split('\n').filter(Boolean)).toEqual(['M  a', ' M b', '?? nuevo']); expect(s.snapshot.stashes).toHaveLength(1)
  })
  it('quitar uno quita ese y no otro, y puede volver', async () => {
    const d = many(); const s = await box.open(d); const oids: string[] = []; for (const t of ['uno', 'dos', 'tres']) { box.put(d, 'a', `${t}\n`); await s.refresh(); oids.push((await s.saveStashFiles(ctx(s), [row(s, 'a').id], 'all', t)).oid) }
    await s.dropStash(ctx(s), oids[1]!); expect(s.snapshot.stashes.map((x) => x.oid)).toEqual([oids[2], oids[0]]); const [point] = await s.recoveryPoints(ctx(s)); expect(point).toMatchObject({ operation: 'stash', oid: oids[1] }); await s.restoreStash(ctx(s), oids[1]!, point!.branch!); expect(s.snapshot.stashes.map((x) => x.oid)).toContain(oids[1])
  })
  it('si un archivo cambia entre medias no guarda ni retira nada', async () => {
    const d = many(); box.put(d, 'a', 'A\n'); const s = await box.open(d); const id = row(s, 'a').id; const seen = ctx(s); box.put(d, 'a', 'otra cosa\n'); expect((await failure(s.saveStashFiles(seen, [id], 'all', 'x'))).code).toBe('STALE_STATE'); expect(box.read(d, 'a')).toBe('otra cosa\n'); expect(box.git(d, 'stash', 'list')).toBe('')
  })
})

describe('parches', () => {
  it('unos commits salen en orden y entran en otro repositorio', async () => {
    const d = box.init('r'); box.put(d, 'a', '1\n'); box.commitAll(d, 'base'); box.put(d, 'a', '2\n'); const x = box.commitAll(d, 'cambia a\n\nCon cuerpo y ñ.'); box.put(d, 'b bin', Buffer.from([0, 1, 2, 255])); const y = box.commitAll(d, 'añade binario'); const s = await box.open(d); const data = await s.exportCommits(ctx(s), [x, y]); expect(data.toString()).toContain('Con cuerpo y ñ.')
    box.git(box.base, 'clone', '-q', d, 'otro'); const o = join(box.base, 'otro'); box.git(o, 'reset', '-q', '--hard', 'HEAD~2'); box.put(o, 'suelto', 'x'); const t = await box.open(o); const before = box.fingerprint(o); const p = await t.planPatch(ctx(t), data, 's.patch'); expect(p).toMatchObject({ stop: null, problems: [], mixed: [] }); expect(p.files!.files.map((f) => [f.path, f.status])).toEqual([['a', 'M'], ['b bin', 'A']]); expect(box.fingerprint(o)).toBe(before); expect(await t.readPatchDiff(ctx(t), p.planId!, 'a')).toMatchObject({ kind: 'patch', additions: 1, deletions: 1 })
    expect(await t.confirmPatch(p.planId!)).toEqual({ count: 2 }); expect(box.git(o, 'diff', '--no-index', join(d, 'a'), 'a')).toBe(''); expect(box.git(o, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([' M a', '?? "b bin"', '?? suelto']); expect(box.git(o, 'diff', '--cached', '--name-only')).toBe('')
  })
  it('los cambios sin confirmar se exportan por lado', async () => {
    const d = box.init('r'); box.put(d, 'a', '1\n'); box.commitAll(d, 'base'); box.put(d, 'a', '2\n'); box.git(d, 'add', 'a'); box.put(d, 'a', '3\n'); box.put(d, 'nuevo', 'n'); const s = await box.open(d); const ids = s.snapshot.files.map((f) => f.id); expect((await s.exportChanges(ctx(s), ids, 'index')).toString()).toContain('+2\n'); expect((await s.exportChanges(ctx(s), ids, 'worktree')).toString()).toContain('+3\n'); expect((await failure(Promise.resolve().then(() => s.exportChanges(ctx(s), [row(s, 'nuevo').id], 'worktree')))).code).toBe('NOTHING_SELECTED')
  })
  it('lo que no encaja se dice archivo a archivo, y no se aplica a medias', async () => {
    const d = box.init('r'); box.put(d, 'a', '1\n'); box.put(d, 'b', '1\n'); box.commitAll(d, 'base'); box.put(d, 'a', '2\n'); box.put(d, 'b', '2\n'); box.put(d, 'c', 'c\n'); const x = box.commitAll(d, 'todo'); const s = await box.open(d); const data = await s.exportCommits(ctx(s), [x]); box.git(d, 'reset', '-q', '--hard', 'HEAD~1'); box.put(d, 'b', 'otra cosa\n'); box.put(d, 'c', 'ocupado\n'); await s.refresh(); const before = box.fingerprint(d)
    const p = await s.planPatch(ctx(s), data, 'x.patch'); expect(p.planId).toBeNull(); expect(p.problems.map((q) => q.path).sort()).toEqual(['b', 'c']); expect(p.problems.find((q) => q.path === 'c')!.text).toBe('Ya existe.'); expect(box.fingerprint(d)).toBe(before)
  })
  it('rechaza rutas de fuera, de .git y a través de enlaces, y lo que no es un parche', async () => {
    for (const bad of ['../fuera', 'a/../../b', '/etc/passwd', 'C:\\x', 'C:/x', '.git/hooks/x', 'a/.GIT/config', '.git./x', 'git~1/x', '..\\x', '']) expect(unsafePath(bad), bad).toBe(true); for (const good of ['a', '.gitignore', 'src/git/a.ts', 'a..b', '.github/x', 'ñ/…']) expect(unsafePath(good), good).toBe(false)
    const d = box.init('r'); box.put(d, 'a', '1\n'); box.commitAll(d, 'base'); const s = await box.open(d); const plan = (t: string) => s.planPatch(ctx(s), Buffer.from(t), 'x'); const add = (p: string): string => `diff --git a/${p} b/${p}\nnew file mode 100644\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1 @@\n+x\n`
    for (const p of ['../fuera', '.git/hooks/post-commit', 'x/../../fuera']) { const r = await plan(add(p)); expect(r.planId, p).toBeNull(); expect(r.stop, p).not.toBeNull() } expect(box.exists(box.base, 'fuera')).toBe(false); expect((await plan('hola, esto no es un parche\n')).stop).toContain('No es un parche'); expect((await plan(add('bien').slice(0, -6))).planId).toBeNull()
    if (windows) return
    box.git(box.base, 'init', '-q', 'fuera-de-aquí'); box.git(d, 'config', 'core.symlinks', 'true'); const { symlinkSync } = await import('node:fs'); symlinkSync(join(box.base, 'fuera-de-aquí'), join(d, 'enlace')); box.commitAll(d, 'enlace'); await s.refresh(); expect((await plan(add('enlace/dentro'))).planId).toBeNull(); expect(box.exists(box.base, 'fuera-de-aquí/dentro')).toBe(false)
  })
  it('avisa si toca un archivo que ya tiene cambios tuyos, y no aplica si cambian después', async () => {
    const d = repo(Array.from({ length: 30 }, (_, i) => `${i}\n`).join('')); writeFileSync(join(d, 'f'), box.read(d, 'f').replace('2\n', 'dos\n')); const x = box.commitAll(d, 'x'); const s = await box.open(d); const data = await s.exportCommits(ctx(s), [x]); box.git(d, 'reset', '-q', '--hard', 'HEAD~1'); writeFileSync(join(d, 'f'), box.read(d, 'f').replace('\n28\n', '\nmío\n')); await s.refresh(); const p = await s.planPatch(ctx(s), data, 'x'); expect(p).toMatchObject({ mixed: ['f'], stop: null }); box.put(d, 'g', 'x'); expect((await failure(s.confirmPatch(p.planId!))).code).toBe('STALE_STATE')
    await s.refresh(); const q = await s.planPatch(ctx(s), data, 'x'); await s.confirmPatch(q.planId!); expect(box.read(d, 'f')).toContain('dos\n'); expect(box.read(d, 'f')).toContain('\nmío\n')
  })
})
