import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { escapeRule, rulesFor } from '../../src/main/git/ignore'
import type { RepoSession } from '../../src/main/git/session'
import type { IgnoreRequest } from '../../src/shared/types'
import { createSandbox, ctx, failure, ids, row, windows, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const three = (d: string, f: string): string[] => [box.git(d, 'show', `HEAD:${f}`), box.git(d, 'show', `:${f}`), box.read(d, f)].map((s) => s.trim())
/** HEAD 1, índice 2, disco 3. */
function layered(f = 'f.txt'): string {
  const d = box.init(); box.git(d, 'config', 'core.autocrlf', 'false')
  box.put(d, f, '1\n'); box.put(d, 'otro', 'otro\n'); box.commitAll(d, 'base'); box.put(d, f, '2\n'); box.git(d, 'add', '--', f); box.put(d, f, '3\n')
  return d
}
const index = (d: string): string => box.git(d, 'ls-files', '--stage')

describe('descartar lo que falta por preparar', () => {
  it('HEAD 1, índice 2 y disco 3 pasan a ser 1, 2 y 2', async () => {
    const d = layered(); const s = await box.open(d); const before = index(d)
    expect(three(d, 'f.txt')).toEqual(['1', '2', '3'])
    expect(await s.discard(ctx(s), ids(s, 'f.txt'))).toMatchObject({ done: 1, failed: [] })
    expect(three(d, 'f.txt')).toEqual(['1', '2', '2']); expect(index(d)).toBe(before)
    expect(row(s, 'f.txt')).toMatchObject({ index: 'M', worktree: '.' })
  })
  it('recupera un archivo borrado del disco, también si ha desaparecido su carpeta', async () => {
    const d = layered('a/b/f.txt'); box.git(d, 'rm', '-q', '-r', '--cached', '--', 'otro'); const { rmSync } = await import('node:fs'); rmSync(join(d, 'a'), { recursive: true })
    const s = await box.open(d); expect(row(s, 'a/b/f.txt')).toMatchObject({ index: 'M', worktree: 'D' })
    await s.discard(ctx(s), ids(s, 'a/b/f.txt'))
    expect(three(d, 'a/b/f.txt')).toEqual(['1', '2', '2'])
  })
  it('las rutas son literales: un comodín en el nombre no arrastra a nadie', async () => {
    const d = box.init(); const names = ['*.txt', 'a.txt', '[a].md', 'a.md', 'con espacio y ñ.txt', ':(top)x', '-f', ...(windows ? [] : ['ba\\rra'])].filter((n) => !windows || !/[*:]/.test(n))
    for (const n of names) box.put(d, n, 'v1\n')
    box.commitAll(d, 'base'); for (const n of names) box.put(d, n, 'editado\n')
    const s = await box.open(d)
    for (const [i, n] of names.entries()) {
      await s.discard(ctx(s), ids(s, n))
      expect(names.map((x) => box.read(d, x).trim())).toEqual(names.map((_, j) => (j <= i ? 'v1' : 'editado')))
    }
  })
  it('actúa sobre la selección y sobre nada más', async () => {
    const d = box.init(); for (const n of ['a', 'b', 'c']) box.put(d, n, '1\n')
    box.commitAll(d, 'base'); for (const n of ['a', 'b', 'c']) box.put(d, n, '2\n')
    box.put(d, 'nuevo', 'x\n'); const s = await box.open(d)
    expect(await s.discard(ctx(s), ids(s, 'a', 'c'))).toMatchObject({ done: 2, failed: [] })
    expect(['a', 'b', 'c', 'nuevo'].map((n) => box.read(d, n).trim())).toEqual(['1', '2', '1', 'x'])
  })
  it('si el archivo, su índice o su ruta ya no son los revisados, no hace nada', async () => {
    const d = layered(); const s = await box.open(d); const seen = ctx(s); const list = ids(s, 'f.txt')
    box.put(d, 'f.txt', 'recién escrito\n')
    expect((await failure(s.discard(seen, list))).code).toBe('STALE_STATE'); expect(box.read(d, 'f.txt')).toBe('recién escrito\n')
    const again = ctx(s); box.git(d, 'reset', '-q', '--', 'f.txt')
    expect((await failure(s.discard(again, list))).code).toBe('STALE_STATE'); expect(box.read(d, 'f.txt')).toBe('recién escrito\n')
    // Pero que cambie otro archivo no estorba.
    const other = ctx(s); const mine = ids(s, 'f.txt'); box.put(d, 'otro', 'editado\n')
    await s.discard(other, mine); expect(box.read(d, 'otro')).toBe('editado\n'); expect(box.read(d, 'f.txt')).toBe('1\n')
  })
  it('un alta pendiente, un archivo nuevo o un conflicto se explican y no se tocan', async () => {
    const d = layered(); box.put(d, 'n', 'x\n'); box.git(d, 'add', '-N', 'n'); box.put(d, 'nuevo', 'y\n'); const s = await box.open(d)
    expect((await failure(s.discard(ctx(s), ids(s, 'n')))).message).toMatch(/alta pendiente/)
    expect((await failure(s.discard(ctx(s), ids(s, 'nuevo')))).message).toMatch(/Es nuevo/)
    expect([box.read(d, 'n'), box.read(d, 'nuevo')]).toEqual(['x\n', 'y\n'])
  })
  it('si falla parte del lote, lo demás se hace y se dice cuáles no', async () => {
    const d = layered(); box.put(d, 'n', 'x\n'); box.git(d, 'add', '-N', 'n'); const s = await box.open(d)
    expect(await s.discard(ctx(s), ids(s, 'f.txt', 'n'))).toMatchObject({ done: 1, failed: [{ path: 'n', reason: expect.stringContaining('alta pendiente') as string }] })
    expect(box.read(d, 'f.txt')).toBe('2\n'); expect(box.read(d, 'n')).toBe('x\n')
  })
  it.skipIf(windows || process.getuid?.() === 0)('una carpeta sin permiso no se cuenta como descartada', async () => {
    const d = layered('c/f.txt'); box.put(d, 'otro', '2\n'); const s = await box.open(d); chmodSync(join(d, 'c'), 0o555)
    try { expect(await s.discard(ctx(s), ids(s, 'c/f.txt', 'otro'))).toMatchObject({ done: 1, failed: [{ path: 'c/f.txt' }] }) } finally { chmodSync(join(d, 'c'), 0o755) }
  })
})

describe.skipIf(windows)('el sitio del archivo ya no es lo que era', () => {
  it('Git borraría una carpeta entera con --force: comprobado con Git directamente', () => {
    const d = layered(); renameSync(join(d, 'f.txt'), join(d, 'g')); mkdirSync(join(d, 'f.txt')); box.put(d, 'f.txt/suelto', 'perdido\n')
    box.gitInput(d, 'f.txt\0', 'checkout-index', '--force', '-z', '--stdin')
    expect(existsSync(join(d, 'f.txt/suelto'))).toBe(false)
  })
  it('una carpeta en el lugar del archivo se queda con todo lo que tiene', async () => {
    const d = layered(); renameSync(join(d, 'f.txt'), join(d, 'g')); mkdirSync(join(d, 'f.txt')); box.put(d, 'f.txt/suelto', 'mío\n')
    const s = await box.open(d)
    expect((await failure(s.discard(ctx(s), ids(s, 'f.txt')))).message).toMatch(/carpeta/)
    expect(box.read(d, 'f.txt/suelto')).toBe('mío\n')
  })
  it('una carpeta cambiada por un enlace no lleva la escritura fuera del repositorio ni pierde el enlace', async () => {
    const d = layered('a/f.txt'); const fuera = join(box.base, 'fuera'); mkdirSync(fuera); writeFileSync(join(fuera, 'f.txt'), 'de fuera\n')
    renameSync(join(d, 'a'), join(box.base, 'a')); symlinkSync(fuera, join(d, 'a'))
    const s = await box.open(d)
    expect((await failure(s.discard(ctx(s), ids(s, 'a/f.txt')))).message).toMatch(/enlace/)
    expect(readFileSync(join(fuera, 'f.txt'), 'utf8')).toBe('de fuera\n'); expect(lstatSync(join(d, 'a')).isSymbolicLink()).toBe(true)
  })
  it('un enlace modificado se restaura como enlace, sin seguirlo', async () => {
    const d = box.init(); const fuera = join(box.base, 'fuera'); writeFileSync(fuera, 'de fuera\n'); symlinkSync('uno', join(d, 'e')); box.commitAll(d, 'base')
    const { unlinkSync, readlinkSync } = await import('node:fs'); unlinkSync(join(d, 'e')); symlinkSync(fuera, join(d, 'e')); const s = await box.open(d)
    await s.discard(ctx(s), ids(s, 'e')); expect(readlinkSync(join(d, 'e'))).toBe('uno'); expect(readFileSync(fuera, 'utf8')).toBe('de fuera\n')
  })
})

describe('mover a la papelera', () => {
  const bin = (): { move: (p: string) => Promise<void>; dir: string } => {
    const dir = join(box.base, 'papelera'); mkdirSync(dir)
    return { dir, move: (p) => { renameSync(p, join(dir, basename(p))); return Promise.resolve() } }
  }
  it('mueve solo los elegidos', async () => {
    const d = layered(); box.put(d, 'docs/a [1].md', 'uno\n'); box.put(d, 'docs/a1.md', 'dos\n'); const s = await box.open(d); const { move, dir } = bin(); const before = index(d)
    expect(await s.trash(ctx(s), ids(s, 'docs/a [1].md'), move)).toEqual({ done: 1, failed: [] })
    expect(readFileSync(join(dir, 'a [1].md'), 'utf8')).toBe('uno\n'); expect(box.read(d, 'docs/a1.md')).toBe('dos\n'); expect(index(d)).toBe(before)
  })
  it('si el sistema no puede, el archivo se queda donde está: no se borra', async () => {
    const d = layered(); box.put(d, 'n1', '1\n'); box.put(d, 'n2', '2\n'); const s = await box.open(d); const { move } = bin()
    expect((await failure(s.trash(ctx(s), ids(s, 'n1'), () => Promise.reject(new Error('sin papelera'))))).message).toMatch(/Sigue en su sitio/)
    expect(await s.trash(ctx(s), ids(s, 'n1', 'n2'), (p) => (p.endsWith('n1') ? Promise.reject(new Error('en uso')) : move(p)))).toMatchObject({ done: 1, failed: [{ path: 'n1' }] })
    expect(box.read(d, 'n1')).toBe('1\n'); expect(box.exists(d, 'n2')).toBe(false)
  })
  it('un archivo seguido, el que sustituye a una baja preparada y un repositorio anidado no van a la papelera', async () => {
    const d = layered(); box.git(d, 'rm', '-q', '--cached', 'otro'); mkdirSync(join(d, 'anidado')); box.git(join(d, 'anidado'), 'init', '-q'); box.put(d, 'anidado/x', '1\n'); box.commitAll(join(d, 'anidado'), 'x')
    const s = await box.open(d); const { move, dir } = bin()
    const recreated = s.snapshot.files.find((f) => f.path === 'otro' && f.kind === 'untracked')!
    for (const id of [row(s, 'f.txt').id, recreated.id, row(s, 'anidado/').id]) expect((await failure(s.trash(ctx(s), [id], move))).code).toBe('UNSUPPORTED_FILE')
    expect((await import('node:fs')).readdirSync(dir)).toEqual([]); expect(box.read(d, 'otro')).toBe('otro\n')
  })
  it('editado después de revisarlo: se queda', async () => {
    const d = layered(); box.put(d, 'n', '1\n'); const s = await box.open(d); const seen = ctx(s); const list = ids(s, 'n'); box.put(d, 'n', 'más largo\n')
    expect((await failure(s.trash(seen, list, bin().move))).code).toBe('STALE_STATE'); expect(box.read(d, 'n')).toBe('más largo\n')
  })
})

describe('añadir a .gitignore', () => {
  const ignored = (d: string, path: string): boolean => box.tryGit(d, 'check-ignore', '-q', '--', `./${path}`).code === 0
  const add = async (s: RepoSession, paths: string[], request: IgnoreRequest = { scope: 'file' }) => { const p = await s.planIgnore(ctx(s), ids(s, ...paths), request); return { p, o: await s.confirmIgnore(p.planId) } }

  it('por defecto oculta ese archivo y ninguno más, se llame como se llame', async () => {
    const d = box.init(); box.put(d, 'base', '1\n'); box.commitAll(d, 'base')
    const pairs = [['docs/a [1].md', 'docs/a 1.md'], ['x/#almohadilla', 'almohadilla'], ['!importante', 'importante'], ['ñandú/árbol.txt', 'árbol.txt'], ['raíz', 'sub/raíz'], ['[ab]', 'a'],
      ...(windows ? [] : [['*.log', 'otro.log'], ['fin  ', 'fin'], ['ba\\rra', 'barra'], ['qu?', 'que'], [':(glob)z', 'z']])] as [string, string][]
    for (const [a, b] of pairs) { box.put(d, a, '1\n'); box.put(d, b, '1\n') }
    const s = await box.open(d)
    for (const [a, b] of pairs) {
      const { p, o } = await add(s, [a])
      expect(p).toMatchObject({ hidden: [a], visible: [], alsoTotal: 0 }); expect(o).toMatchObject({ hidden: 1, visible: [] })
      expect(ignored(d, a), a).toBe(true); expect(ignored(d, b), b).toBe(false)
      const left = s.snapshot.files.map((f) => f.path); expect(left).not.toContain(a); expect(left).toContain(b)
    }
    // No se prepara solo.
    expect(row(s, '.gitignore')).toMatchObject({ kind: 'untracked' })
  })
  it('enseña el alcance antes de escribir nada', async () => {
    const d = box.init(); box.put(d, 'seguido.log', '1\n'); box.commitAll(d, 'base'); box.put(d, 'logs/uno.log', '1\n'); box.put(d, 'logs/dos.log', '1\n'); box.put(d, 'logs/nota.md', '1\n'); const s = await box.open(d); const before = box.fingerprint(d)
    const chosen = ids(s, 'logs/uno.log')
    expect(await s.planIgnore(ctx(s), chosen, { scope: 'file' })).toMatchObject({ rules: ['/logs/uno.log'], also: [], tracked: [], scopes: ['file', 'folder', 'extension'], creates: true })
    expect(await s.planIgnore(ctx(s), chosen, { scope: 'extension' })).toMatchObject({ rules: ['*.log'], also: ['logs/dos.log'], tracked: ['seguido.log'] })
    expect(await s.planIgnore(ctx(s), chosen, { scope: 'folder' })).toMatchObject({ rules: ['/logs/'], also: ['logs/dos.log', 'logs/nota.md'], tracked: [] })
    expect(await s.planIgnore(ctx(s), chosen, { rules: '# comentario\n/logs/*\n!/logs/nota.md' })).toMatchObject({ hidden: ['logs/uno.log'], also: ['logs/dos.log'] })
    expect((await failure(s.planIgnore(ctx(s), chosen, { rules: '  \n' }))).code).toBe('BAD_REQUEST')
    expect(box.fingerprint(d)).toBe(before)
  })
  it('una negación más cercana gana, y se dice cuál antes y después', async () => {
    const d = box.init(); box.put(d, '.gitignore', '*.tmp\n'); box.put(d, 'docs/.gitignore', '# notas\n!*.md\n'); box.commitAll(d, 'base'); box.put(d, 'docs/x.md', '1\n'); box.put(d, 'x.md', '1\n'); const s = await box.open(d)
    const p = await s.planIgnore(ctx(s), ids(s, 'docs/x.md', 'x.md'), { scope: 'file' })
    expect(p).toMatchObject({ hidden: ['x.md'], visible: [{ path: 'docs/x.md', reason: 'Lo vuelve a incluir docs/.gitignore, línea 2: !*.md' }] })
    expect(await s.confirmIgnore(p.planId)).toMatchObject({ hidden: 1, visible: [{ path: 'docs/x.md' }] })
    // La fila sigue ahí porque Git la sigue mostrando.
    expect(s.snapshot.files.map((f) => f.path).sort()).toEqual(['.gitignore', 'docs/x.md'])
  })
  it('conserva contenido, saltos de línea y lo que hubiera preparado', async () => {
    const d = box.init(); box.git(d, 'config', 'core.autocrlf', 'false'); box.put(d, '.gitignore', Buffer.from('\ufeff# caché\r\nuno\r\nsin salto', 'utf8')); box.commitAll(d, 'base')
    box.put(d, '.gitignore', Buffer.from('\ufeff# caché\r\nuno\r\nsin salto\r\npreparado', 'utf8')); box.git(d, 'add', '.gitignore'); const staged = index(d)
    box.put(d, 'n.txt', '1\n'); const s = await box.open(d); await add(s, ['n.txt'])
    expect(box.read(d, '.gitignore')).toBe('\ufeff# caché\r\nuno\r\nsin salto\r\npreparado\r\n/n.txt\r\n'); expect(index(d)).toBe(staged)
    expect(row(s, '.gitignore')).toMatchObject({ index: 'M', worktree: 'M' })
  })
  it('no repite una regla que ya está', async () => {
    const d = box.init(); box.put(d, '.gitignore', '/a.md\n!/a.md\n'); box.commitAll(d, 'base'); box.put(d, 'a.md', '1\n'); const s = await box.open(d)
    const { p } = await add(s, ['a.md'])
    expect(p).toMatchObject({ duplicated: ['/a.md'], hidden: [], visible: [{ reason: 'Lo vuelve a incluir .gitignore, línea 2: !/a.md' }] })
    expect(box.read(d, '.gitignore')).toBe('/a.md\n!/a.md\n')
  })
  it('si otro programa cambia .gitignore entre medias, no se pisa', async () => {
    const d = box.init(); box.put(d, 'base', '1\n'); box.commitAll(d, 'base'); box.put(d, 'n', '1\n'); const s = await box.open(d)
    const p = await s.planIgnore(ctx(s), ids(s, 'n'), { scope: 'file' }); box.put(d, '.gitignore', 'ajeno\n')
    expect((await failure(s.confirmIgnore(p.planId))).code).toBe('STALE_STATE'); expect(box.read(d, '.gitignore')).toBe('ajeno\n')
  })
  it('un archivo seguido se explica y no se deja de seguir', async () => {
    const d = layered(); const s = await box.open(d); const before = index(d)
    expect((await failure(s.planIgnore(ctx(s), ids(s, 'f.txt'), { scope: 'file' }))).message).toContain('Git ya sigue este archivo.'); expect(index(d)).toBe(before)
  })
  it('un .gitignore que es un enlace no se toca', async () => {
    if (windows) return
    const d = box.init(); writeFileSync(join(box.base, 'reglas'), 'x\n'); symlinkSync(join(box.base, 'reglas'), join(d, '.gitignore')); box.put(d, 'n', '1\n'); const s = await box.open(d)
    expect((await failure(s.planIgnore(ctx(s), ids(s, 'n'), { scope: 'file' }))).code).toBe('UNSUPPORTED_FILE'); expect(readFileSync(join(box.base, 'reglas'), 'utf8')).toBe('x\n')
  })
  it('las reglas propuestas', () => {
    expect(rulesFor(['a/b.txt', 'a/c.txt', 'd.md'], 'folder')).toEqual(['/a/']); expect(rulesFor(['a/b.txt', 'c.txt', '.env', 'Makefile'], 'extension')).toEqual(['*.txt'])
    expect(escapeRule('a*b?[c]\\ ')).toBe('a\\*b\\?\\[c\\]\\\\\\ ')
  })
})

for (const change of ['edición', 'carpeta', 'preparación']) {
  it(`omite el segundo archivo si hay ${change} durante el primer traslado`, async () => {
    const d = box.init('lote')
    box.put(d, 'a.log', 'uno\n')
    box.put(d, 'b.log', 'dos\n')
    const s = await box.open(d)
    const bin = join(box.base, 'papelera')
    mkdirSync(bin)
    const moved: string[] = []
    const result = await s.trash(ctx(s), ids(s, 'a.log', 'b.log'), (path) => {
      const name = basename(path)
      moved.push(name)
      renameSync(path, join(bin, name))
      if (name === 'a.log') {
        if (change === 'edición') box.put(d, 'b.log', 'edición nueva\n')
        if (change === 'carpeta') {
          renameSync(join(d, 'b.log'), join(box.base, 'original'))
          box.put(d, 'b.log/conservar.txt', 'nuevo\n')
        }
        if (change === 'preparación') box.git(d, 'add', '--', 'b.log')
      }
      return Promise.resolve()
    })
    expect(moved).toEqual(['a.log'])
    expect(result).toMatchObject({ done: 1, failed: [{ path: 'b.log' }] })
    if (change === 'carpeta') expect(box.read(d, 'b.log/conservar.txt')).toBe('nuevo\n')
    if (change === 'edición') expect(box.read(d, 'b.log')).toBe('edición nueva\n')
    if (change === 'preparación') {
      expect(box.read(d, 'b.log')).toBe('dos\n')
      expect(box.git(d, 'show', ':b.log')).toBe('dos\n')
    }
  })
}

describe('lo que se cuenta de un traslado es lo que consta', () => {
  it('un registro que otro programa vuelve a crear al momento cuenta como movido', async () => {
    const d = box.init('vuelve'); box.put(d, 'a.log', 'viejo\n'); const s = await box.open(d); const bin = join(box.base, 'papelera'); mkdirSync(bin)
    expect(await s.trash(ctx(s), ids(s, 'a.log'), (path) => { renameSync(path, join(bin, 'a.log')); box.put(d, 'a.log', 'nuevo\n'); return Promise.resolve() })).toEqual({ done: 1, failed: [] })
    expect([box.read(d, 'a.log'), box.read(bin, 'a.log')]).toEqual(['nuevo\n', 'viejo\n'])
  })
  it('si el sistema da un error y el archivo ya no está, no se afirma que esté en la papelera', async () => {
    const d = box.init('error'); box.put(d, 'a.log', 'a\n'); box.put(d, 'b.log', 'b\n'); const s = await box.open(d); const bin = join(box.base, 'papelera'); mkdirSync(bin)
    const broken = (path: string): Promise<void> => { renameSync(path, join(bin, basename(path))); return Promise.reject(new Error('0x80004005')) }
    const error = await failure(s.trash(ctx(s), ids(s, 'a.log'), broken)); expect(error).toMatchObject({ code: 'RESULT_UNKNOWN' }); expect(error.message).toBe('El sistema ha dado un error y ya no está en su sitio: a.log. Búscalo en la papelera.')
  })
  it('si no se puede preguntar a Git, no se mueve nada', async () => {
    const d = box.init('mudo'); box.put(d, 'a.log', 'a\n'); const runner = box.runner(); const s = await box.open(d, runner); const run = runner.run.bind(runner); const moved: string[] = []
    runner.run = (r) => (r.args[0] === 'status' && r.args.at(-1) === 'a.log' ? Promise.reject(new Error('sin respuesta')) : run(r))
    const error = await failure(s.trash(ctx(s), ids(s, 'a.log'), (path) => { moved.push(path); return Promise.resolve() })); expect(error.message).toContain('No se ha podido comprobar el archivo.'); expect(moved).toEqual([])
  })
  it('una regla nueva de .gitignore, o un repositorio nuevo alrededor, también detienen los siguientes', async () => {
    const cases: [string, (d: string) => void][] = [['ignorado', (d) => { box.put(d, '.gitignore', 'b.log\n') }], ['anidado', (d) => { box.git(join(d, 'x'), 'init', '-q'); box.git(join(d, 'x'), 'add', 'b.log') }]]
    for (const [name, act] of cases) {
      const d = box.init(name); box.put(d, 'a.log', 'a\n'); box.put(d, 'x/b.log', 'b\n'); const s = await box.open(d); const bin = join(box.base, `bin-${name}`); mkdirSync(bin)
      expect(await s.trash(ctx(s), ids(s, 'a.log', 'x/b.log'), (path) => { renameSync(path, join(bin, basename(path))); act(d); return Promise.resolve() })).toMatchObject({ done: 1, failed: [{ path: 'x/b.log' }] }); expect(box.read(d, 'x/b.log')).toBe('b\n')
    }
  })
})
it('si otro programa vuelve a guardar justo después de descartar, no se culpa a Git', async () => {
  const d = layered(); const runner = box.runner(); const run = runner.run.bind(runner); const s = await box.open(d, runner)
  runner.run = async (r) => { const out = await run(r); if (r.args[0] === 'checkout-index') box.put(d, 'f.txt', '4\n'); return out }
  expect((await failure(s.discard(ctx(s), ids(s, 'f.txt')))).message).toBe('No se ha descartado f.txt. Otro programa lo ha vuelto a cambiar al momento.'); expect(three(d, 'f.txt')).toEqual(['1', '2', '4'])
})
