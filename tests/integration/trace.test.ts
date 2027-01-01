import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { searchArgs } from '../../src/main/git/search'
import { parseRangeDiff } from '../../src/main/git/series'
import type { RepoSession } from '../../src/main/git/session'
import type { SearchQuery } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** De dónde viene un archivo, una línea o una serie, y cómo traer una versión anterior sin tocar lo demás. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const put = (d: string, path: string, text: string): void => { mkdirSync(join(d, path, '..'), { recursive: true }); writeFileSync(join(d, path), text) }
const save = (d: string, message: string): string => { box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', message); return box.git(d, 'rev-parse', 'HEAD').trim() }
const JS = (uno: string, dos: string): string => `function uno() {\n  return ${uno}\n}\n\nfunction dos() {\n  return ${dos}\n}\n`
function moved(flags: string[] = []): { d: string; c: string[] } {
  const d = box.init('r', ...flags); box.git(d, 'config', 'core.autocrlf', 'false'); const c: string[] = []
  put(d, 'precio.js', JS('1', '2')); put(d, 'otro.txt', 'x\n'); c.push(save(d, 'crea precio')); put(d, 'precio.js', JS('1', '22')); c.push(save(d, 'cambia dos')); mkdirSync(join(d, 'src')); box.git(d, 'mv', 'precio.js', 'src/tarifa.js'); c.push(save(d, 'mueve el archivo')); put(d, 'otro.txt', 'y\n'); c.push(save(d, 'toca otro')); put(d, 'src/tarifa.js', JS('11', '22')); c.push(save(d, 'cambia uno')); return { d, c }
}
const query = (q: Partial<SearchQuery>): SearchQuery => ({ message: '', author: '', since: '', until: '', path: '', content: '', by: 'text', exact: false, from: null, ...q })

describe('historial de un archivo y de sus líneas', () => {
  for (const [name, flags] of [['normal', []], ['reftable y SHA-256', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string[]][]) it(`sigue el archivo por su nombre anterior, y cada línea hasta quien la escribió (${name})`, async () => {
    const { d, c } = moved(flags); const s = await box.open(d); const before = box.fingerprint(d)
    const log = await s.fileLog(ctx(s), c[4]!, 'src/tarifa.js', 50); expect(log.done).toBe(true); expect(log.rows.map((r) => [r.subject, r.status, r.path])).toEqual([['cambia uno', 'M', 'src/tarifa.js'], ['mueve el archivo', 'R', 'src/tarifa.js'], ['cambia dos', 'M', 'precio.js'], ['crea precio', 'A', 'precio.js']]); expect(log.rows[1]!.origPath).toBe('precio.js')
    expect((await s.fileLog(ctx(s), c[4]!, 'src/tarifa.js', 2)).done).toBe(false); expect(await s.readCommitDiff(ctx(s), c[1]!, 0, 'precio.js')).toMatchObject({ kind: 'patch', additions: 1 })
    const blame = await s.blame(ctx(s), c[4]!, 'src/tarifa.js'); const who = (n: number): string => blame.commits[blame.lines[n - 1]!.commit]!.subject; expect([who(1), who(2), who(6)]).toEqual(['crea precio', 'cambia uno', 'cambia dos']); expect(blame.lines[5]!.text).toBe('  return 22'); expect(blame.commits[blame.lines[5]!.commit]!.path).toBe('precio.js')
    const lines = await s.lineLog(ctx(s), c[4]!, 'src/tarifa.js', { start: 5, end: 7 }); expect(lines.rows.map((r) => [r.subject, r.path])).toEqual([['cambia dos', 'precio.js'], ['crea precio', 'precio.js']]); const doc = lines.rows[0]!.doc!; expect(doc.kind === 'patch' && doc.patch).toContain('-  return 2\n+  return 22\n'); expect(await s.trackedFiles(ctx(s))).toEqual(['otro.txt', 'src/tarifa.js'])
    expect(await s.lineLog(ctx(s), c[4]!, 'src/tarifa.js', { name: 'uno' })).toMatchObject({ start: 1, rows: [{ subject: 'cambia uno' }, { subject: 'crea precio' }] }); expect(box.fingerprint(d)).toBe(before)
  })
  it('dice por qué no puede: función que no está, líneas de más, binario y archivo que no existía', async () => {
    const { d, c } = moved(); put(d, 'foto.bin', 'a\0b'); const tip = save(d, 'binario'); const s = await box.open(d); expect((await failure(s.lineLog(ctx(s), tip, 'src/tarifa.js', { name: 'tres.*' }))).message).toContain('no encuentra «tres.*»'); expect((await failure(s.lineLog(ctx(s), tip, 'src/tarifa.js', { start: 90, end: 91 }))).code).toBe('BAD_REQUEST')
    expect((await s.blame(ctx(s), tip, 'foto.bin')).stop).toContain('binario'); expect((await s.blame(ctx(s), c[0]!, 'src/tarifa.js')).stop).toContain('no existe')
  })
  it('un asunto raro o un archivo con texto de parche dentro no confunden la lectura', async () => {
    const d = box.init('r'); box.git(d, 'config', 'core.autocrlf', 'false'); put(d, 'ñ e.md', 'uno\n'); save(d, 'M\tfalso'); put(d, 'ñ e.md', 'uno\n+++ b/falso\n'); const tip = save(d, '\u0001raro\u{1f9a4}'); const s = await box.open(d); const log = await s.fileLog(ctx(s), tip, 'ñ e.md', 9); expect(log.rows.map((r) => r.path)).toEqual(['ñ e.md', 'ñ e.md']); expect(log.rows[1]!.subject).toBe('M\tfalso'); const l = await s.lineLog(ctx(s), tip, 'ñ e.md', { start: 1, end: 2 }); expect(l.rows).toHaveLength(2); const own = l.rows[0]!.doc!; expect(own).toMatchObject({ kind: 'patch', path: 'ñ e.md', additions: 1 }); expect(own.kind === 'patch' && own.patch).toContain('++++ b/falso')
  })
})

describe('recuperar una versión', () => {
  it('antes de un renombrado, sobre el nombre de ahora, sin preparar nada ni tocar los demás', async () => {
    const { d, c } = moved(); put(d, 'otro.txt', 'sin guardar\n'); const s = await box.open(d); const head = box.git(d, 'rev-parse', 'HEAD'); const plan = await s.planRestore(ctx(s), c[0]!, 'precio.js', 'src/tarifa.js'); expect(plan).toMatchObject({ exists: true, backup: null, stop: null }); const doc = await s.readRestoreDiff(ctx(s)); expect(doc.kind === 'patch' && doc.patch).toContain('-  return 11\n+  return 1\n')
    expect(readFileSync(join(d, 'src/tarifa.js'), 'utf8')).toBe(JS('11', '22')); expect(await s.confirmRestore(plan.planId!)).toEqual({ path: 'src/tarifa.js', saved: null }); expect(readFileSync(join(d, 'src/tarifa.js'), 'utf8')).toBe(JS('1', '2')); expect(box.git(d, 'diff', '--cached', '--name-only')).toBe(''); expect(readFileSync(join(d, 'otro.txt'), 'utf8')).toBe('sin guardar\n'); expect(box.git(d, 'rev-parse', 'HEAD')).toBe(head); expect(box.git(d, 'stash', 'list')).toBe('')
  })
  it('lo que no estaba guardado va antes a un stash, también si Git no lo seguía', async () => {
    const { d, c } = moved(); put(d, 'src/tarifa.js', 'a medias\n'); const s = await box.open(d); const plan = await s.planRestore(ctx(s), c[1]!, 'precio.js', 'src/tarifa.js'); expect(plan.backup).toBe('Antes de recuperar tarifa.js'); const out = await s.confirmRestore(plan.planId!); expect(box.git(d, 'show', `${out.saved!.oid}:src/tarifa.js`)).toBe('a medias\n'); expect(readFileSync(join(d, 'src/tarifa.js'), 'utf8')).toBe(JS('1', '22'))
    put(d, 'precio.js', 'nuevo\n'); await s.refresh(); const again = await s.planRestore(ctx(s), c[0]!, 'precio.js', 'precio.js'); expect(again.backup).not.toBeNull(); const two = await s.confirmRestore(again.planId!); expect(box.git(d, 'show', `${two.saved!.oid}:precio.js`)).toBe('nuevo\n'); expect(readFileSync(join(d, 'precio.js'), 'utf8')).toBe(JS('1', '2'))
  })
  it('un archivo eliminado vuelve; uno ignorado, un cambio de última hora y una ruta de fuera se rechazan', async () => {
    const { d, c } = moved(); rmSync(join(d, 'otro.txt')); save(d, 'quita otro'); const s = await box.open(d); const back = await s.planRestore(ctx(s), c[3]!, 'otro.txt', 'otro.txt'); expect(back.exists).toBe(false); await s.confirmRestore(back.planId!); expect(readFileSync(join(d, 'otro.txt'), 'utf8')).toBe('y\n'); rmSync(join(d, 'otro.txt'))
    put(d, '.gitignore', 'secreto.env\n'); put(d, 'secreto.env', 'vale mucho\n'); await s.refresh(); expect((await s.planRestore(ctx(s), c[0]!, 'precio.js', 'secreto.env')).stop).toContain('Git ignora'); expect((await s.planRestore(ctx(s), c[0]!, 'src/tarifa.js', 'src/tarifa.js')).stop).toContain('no existe en esa versión')
    const late = await s.planRestore(ctx(s), c[1]!, 'precio.js', 'src/tarifa.js'); put(d, 'src/tarifa.js', 'otra cosa\n'); expect((await failure(s.confirmRestore(late.planId!))).code).toBe('STALE_STATE'); expect(readFileSync(join(d, 'src/tarifa.js'), 'utf8')).toBe('otra cosa\n'); expect((await failure(s.planRestore(ctx(s), c[1]!, 'precio.js', '../fuera.js'))).code).toBe('BAD_REQUEST'); expect(existsSync(join(d, '../fuera.js'))).toBe(false)
  })
  it('respeta los finales de línea de la ruta', async () => {
    const d = box.init('r'); box.git(d, 'config', 'core.autocrlf', 'false'); put(d, '.gitattributes', '*.txt text eol=crlf\n'); put(d, 'a.txt', 'uno\r\n'); const first = save(d, 'uno'); put(d, 'a.txt', 'dos\r\n'); save(d, 'dos'); const s = await box.open(d); const plan = await s.planRestore(ctx(s), first, 'a.txt', 'a.txt'); await s.confirmRestore(plan.planId!); expect(readFileSync(join(d, 'a.txt'), 'utf8')).toBe('uno\r\n')
  })
})

describe('buscar en todo el historial', () => {
  const all = async (s: RepoSession, q: Partial<SearchQuery>): Promise<string[]> => { let page = await s.searchStart(ctx(s), query(q)); const out = page.rows.map((r) => r.subject); while (!page.done) { page = await s.searchNext(page.cursor); out.push(...page.rows.map((r) => r.subject)) } return out }
  it('combina autor, mensaje, ruta, fecha y contenido, y distingue apariciones de líneas que encajan', async () => {
    const { d } = moved(); put(d, 'src/tarifa.js', `${JS('11', '22')}// return 22\n`); save(d, 'copia la línea'); put(d, 'src/tarifa.js', `${JS('11', '22')}  // return 22 movida\n`); save(d, 'la mueve (revisado)'); box.git(d, 'commit', '-q', '--allow-empty', '--author=Beatriz <b@x.invalid>', '--date=2001-02-03T10:00:00Z', '-m', 'de otra persona'); const s = await box.open(d)
    expect(await all(s, { message: 'CAMBIA' })).toEqual(['cambia uno', 'cambia dos']); expect(await all(s, { message: 'CAMBIA', exact: true })).toEqual([]); expect(await all(s, { message: '(revisado)' })).toEqual(['la mueve (revisado)']); expect(await all(s, { author: 'beatriz' })).toEqual(['de otra persona'])
    // La última solo cambia la línea, no cuántas veces aparece.
    expect(await all(s, { content: 'return 22' })).toEqual(['copia la línea', 'cambia dos']); expect(await all(s, { content: 'return 2{2}', by: 'pattern' })).toEqual(['la mueve (revisado)', 'copia la línea', 'cambia dos']); expect(await all(s, { content: 'return 22', path: 'src' })).toContain('copia la línea'); expect(await all(s, { path: './otro.txt' })).toEqual(['toca otro', 'crea precio']); expect(await all(s, { until: '2000-01-01' })).toEqual([]); expect(await all(s, { since: '2002-01-01', message: 'crea' })).toEqual(['crea precio'])
    expect((await failure(all(s, { content: '(', by: 'pattern' }))).message).toContain('no es válida'); expect((await failure(all(s, {}))).code).toBe('BAD_REQUEST'); expect((await failure(all(s, { path: '../x' }))).code).toBe('BAD_REQUEST')
  })
  it('pagina más allá de lo que enseña el grafo, se puede cancelar y nada de lo escrito es una opción', async () => {
    const d = box.init('r'); box.git(d, 'config', 'core.autocrlf', 'false'); const lines: string[] = []; for (let i = 0; i < 250; i++) lines.push(`commit refs/heads/main\ncommitter A <a@x.invalid> ${1700000000 + i} +0000\ndata 4\npaso`); box.gitInput(d, lines.join('\n') + '\n', 'fast-import', '--quiet')
    const s = await box.open(d); const one = await s.searchStart(ctx(s), query({ message: 'paso' })); expect(one.rows).toHaveLength(100); const two = await s.searchNext(one.cursor); const three = await s.searchNext(two.cursor); expect([two.rows.length, three.rows.length, three.done]).toEqual([100, 50, true]); const other = await s.searchStart(ctx(s), query({ message: 'paso' })); s.searchCancel(); expect((await failure(s.searchNext(other.cursor))).code).toBe('CURSOR_EXPIRED')
    expect(searchArgs(query({ message: '--output=x', content: '--all', path: '-x' }), ['HEAD'])).toEqual(expect.arrayContaining(['--grep=--output=x', '-S--all', '--', '-x']))
  })
})

describe('emparejar dos series', () => {
  it('después de un rebase: iguales, modificados, retirados y nuevos', async () => {
    const d = box.init('r'); box.git(d, 'config', 'core.autocrlf', 'false'); put(d, 'a', '1\n'); save(d, 'base'); box.git(d, 'switch', '-qc', 'feat'); for (const f of ['b', 'c', 'e']) { put(d, f, `${f}\n`.repeat(8)); save(d, `añade ${f}`) } box.git(d, 'branch', 'antes'); box.git(d, 'switch', '-q', 'main'); put(d, 'z', '1\n'); save(d, 'avanza main'); box.git(d, 'switch', '-q', 'feat'); box.git(d, 'reset', '-q', '--hard', 'main'); const tips = box.git(d, 'log', '--reverse', '--format=%H', 'main..antes').trim().split('\n'); box.git(d, 'cherry-pick', tips[0]!); box.git(d, 'cherry-pick', tips[1]!); put(d, 'c', `${'c\n'.repeat(8)}más\n`); box.git(d, 'commit', '-qam', 'añade c', '--amend'); put(d, 'n', '1\n'); save(d, 'nuevo')
    const s = await box.open(d); const before = box.fingerprint(d); const r = await s.compareSeries(ctx(s), 'refs/heads/antes', 'refs/heads/feat'); expect(r).toMatchObject({ base: 'main', counts: [3, 3], stop: null }); expect(r.pairs.map((p) => [p.kind, p.subject])).toEqual([['same', 'añade b'], ['changed', 'añade c'], ['removed', 'añade e'], ['added', 'nuevo']]); expect(r.pairs[1]!.diff).toContain('++más'); expect(r.pairs[0]!.before!.oid).toBe(tips[0]); expect(box.fingerprint(d)).toBe(before)
  })
  it('sin nada en común lo dice, y la lectura no depende del contenido', async () => {
    const d = box.init('r'); put(d, 'a', '1\n'); save(d, 'uno'); box.git(d, 'switch', '-q', '--orphan', 'otra'); put(d, 'b', '1\n'); save(d, 'dos'); const s = await box.open(d); expect((await failure(s.compareSeries(ctx(s), 'refs/heads/otra', 'refs/heads/main'))).message).toContain('en común')
    const oid = 'a'.repeat(40); expect(parseRangeDiff(`1:  ${oid} ! 1:  ${oid} asunto\n    @@ x\n      1:  ${oid} = 1:  ${oid} dentro\n-:  ${'-'.repeat(40)} > 2:  ${oid} \n`)).toEqual([{ kind: 'changed', before: { n: 1, oid }, after: { n: 1, oid }, subject: 'asunto', diff: `@@ x\n  1:  ${oid} = 1:  ${oid} dentro` }, { kind: 'added', before: null, after: { n: 2, oid }, subject: '', diff: null }])
  })
})
