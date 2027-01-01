import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Assistant } from '../../src/main/ai/assistant'
import { LocalEngine } from '../../src/main/ai/local/engine'
import { grounded } from '../../src/main/ai/local/tell'
import type { RepoSession } from '../../src/main/git/session'
import { digestText } from '../../src/shared/digest'
import type { Telling, Told } from '../../src/shared/types'
import { createSandbox, ctx, failure, type Sandbox } from '../fixtures/harness'

/** Contar lo que hay, con reglas y sin modelo; y lo que escribe el modelo local, comprobado contra lo que ha leído. */
let box: Sandbox; let d: string; let engines: LocalEngine[] = []
beforeEach(async () => { box = await createSandbox() })
afterEach(() => { for (const e of engines) e.dispose(); engines = []; box?.dispose() })
const put = (path: string, text: string): void => { mkdirSync(join(d, path, '..'), { recursive: true }); writeFileSync(join(d, path), text) }
const save = (message: string, ...more: string[]): string => { box.git(d, 'add', '-A'); box.git(d, 'commit', '-qm', message, ...more); return box.git(d, 'rev-parse', 'HEAD').trim() }
const init = (...flags: string[]): void => { d = box.init('r', ...flags); box.git(d, 'config', 'core.autocrlf', 'false') }

describe('los hechos de un tramo', () => {
  for (const [label, flags] of [['normal', []], ['reftable y SHA-256', ['--ref-format=reftable', '--object-format=sha256']]] as [string, string[]][]) it(`notas entre dos tags, con su tipo, su ámbito, sus tareas y lo que rompe (${label})`, async () => {
    init(...flags); put('a', '1\n'); save('feat: crea la tienda'); box.git(d, 'tag', 'v1.0.0'); put('src/precio/iva.ts', '21\n'); const iva = save('feat(precio): calcula el IVA (#12)'); put('src/precio/iva.ts', '10\n'); save('fix: corrige el IVA reducido', '-m', 'Cierra AB#345.'); put('api', '2\n'); save('feat(api)!: cambia el formato', '-m', 'BREAKING CHANGE: el precio llega como texto'); put('b', '1\n'); save('# título raro'); box.git(d, 'switch', '-qc', 'otra', 'v1.0.0'); put('c', '1\n'); save('docs: explica la tienda'); box.git(d, 'switch', '-q', 'main'); box.git(d, 'merge', '-q', '--no-edit', 'otra'); box.git(d, 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0')
    const s = await box.open(d); const found = await s.digest(ctx(s), { kind: 'range', from: null, to: 'refs/tags/v1.1.0' }); expect(found).toMatchObject({ total: 5, merges: 1, missing: 0, files: 4, from: { label: 'v1.0.0' }, to: { label: 'v1.1.0', kind: 'tag' } }); expect(found.areas[0]).toMatchObject({ path: '.' }); const notes = digestText(found, 'changelog', 'es'); expect(notes).toMatch(/^## v1\.1\.0 \(\d{4}-\d\d-\d\d\)/); expect(notes).toContain('### Cambios que rompen compatibilidad\n\n- **api:** El precio llega como texto ('); expect(notes).toContain(`- **precio:** Calcula el IVA (#12) (${iva.slice(0, 8)})`); expect(notes).toMatch(/- Corrige el IVA reducido \([0-9a-f]{8}, AB#345\)/); expect(notes).toContain('- \\# título raro'); expect(digestText(found, 'changelog', 'en')).toContain('### Breaking changes')
    const same = await s.digest(ctx(s), { kind: 'range', from: 'refs/heads/main', to: 'refs/tags/v1.1.0' }); expect(same.stop).toContain('mismo commit'); const back = await s.digest(ctx(s), { kind: 'range', from: 'refs/heads/main', to: 'refs/heads/otra' }); expect(back).toMatchObject({ total: 0, missing: 5 }); expect(back.stop).toContain('ningún commit')
  })
  it('comparar dos ramas dice qué aporta una y qué le falta, y la actividad sale por días y solo la tuya si se pide', async () => {
    init(); put('a', '1\n'); save('base'); box.git(d, 'switch', '-qc', 'feat'); put('src/x.ts', '1\n2\n'); save('feat: añade x'); put('src/x.ts', '1\n'); save('fix: quita el dos'); box.git(d, 'switch', '-q', 'main'); put('z', '1\n'); box.git(d, 'add', '-A'); box.git(d, '-c', 'user.name=Otra', '-c', 'user.email=otra@x.invalid', 'commit', '-qm', 'chore: de otra persona'); const s = await box.open(d)
    const range = await s.digest(ctx(s), { kind: 'range', from: 'refs/heads/main', to: 'refs/heads/feat' }); expect(digestText(range, 'compare', 'es')).toContain('`feat` aporta 2 commits a `main`: 1 novedad y 1 corrección. Cambia 1 archivo (+1 −0), sobre todo en `src`. A `feat` le falta 1 de `main`.'); const all = await s.digest(ctx(s), { kind: 'activity', days: 7, mine: false }); expect(all.total).toBe(4); expect(all.authors).toHaveLength(2); expect(digestText(all, 'activity', 'es')).toMatch(/^4 commits: .*\n\n### \S/); const mine = await s.digest(ctx(s), { kind: 'activity', days: 7, mine: true }); expect(mine.total).toBe(3)
  })
})

describe('qué cambios van juntos', () => {
  it('separa por lo que comparten, aparta la documentación y lo que solo es formato, y vale también para un commit', async () => {
    init(); put('src/precio/Precio.java', 'class Precio {\n  int iva() { return 21; }\n}\n'); put('src/precio/PrecioTest.java', 'class PrecioTest {}\n'); put('src/envio/Ruta.java', 'class Ruta {\n  int km = 1;\n}\n'); put('src/envio/Mapa.java', 'class Mapa {}\n'); put('LEEME.md', 'hola\n'); put('src/util/Feo.java', 'class Feo {\n int x = 1;\n}\n'); put('package.json', '{}\n'); put('package-lock.json', '{}\n'); save('base')
    put('src/precio/Precio.java', 'class Precio {\n  int iva() { return ivaReducido ? 10 : 21; }\n}\n'); put('src/precio/PrecioTest.java', 'class PrecioTest { void reducido() {} }\n'); put('src/envio/Ruta.java', 'class Ruta {\n  int distanciaMaxima = 1;\n}\n'); put('src/envio/Mapa.java', 'class Mapa { int distanciaMaxima; }\n'); put('LEEME.md', 'hola a todos\n'); put('src/util/Feo.java', 'class Feo {\n    int x = 1;\n}\n'); put('package.json', '{"a":1}\n'); put('package-lock.json', '{"a":1}\n'); put('src/precio/PrecioIT.java', 'class PrecioIT {}\n')
    const s = await box.open(d); const names = (g: { paths: string[] }[]): string[] => g.map((x) => x.paths.map((p) => p.split('/').at(-1)!).sort().join('+')).sort(); const groups = await s.groups(ctx(s), 'all', 'es'); expect(names(groups)).toEqual(['Feo.java', 'LEEME.md', 'Mapa.java+Ruta.java', 'Precio.java+PrecioIT.java+PrecioTest.java', 'package-lock.json+package.json']); expect(groups.find((g) => g.paths.includes('src/envio/Ruta.java'))!.why).toEqual(['Cambian a la vez «distanciaMaxima».']); expect(groups.find((g) => g.paths.includes('src/util/Feo.java'))!.why[0]).toContain('espacios'); expect(groups.find((g) => g.paths.includes('LEEME.md'))!.title).toBe('docs: actualiza LEEME.md')
    box.git(d, 'add', 'src/precio', 'LEEME.md'); await s.refresh(); expect(names(await s.groups(ctx(s), 'index', 'es'))).toEqual(['LEEME.md', 'Precio.java+PrecioIT.java+PrecioTest.java']); const oid = save('todo junto'); await s.refresh(); expect(await s.groups(ctx(s), oid, 'es')).toHaveLength(5); expect(await s.groups(ctx(s), 'index', 'es')).toEqual([])
  })
})

describe('lo que cuenta el modelo local', () => {
  const ask = (answer: string, guion = ''): { tell: (s: RepoSession, what: Telling) => Promise<Told>; log: () => string } => {
    const file = join(box.base, `ia-${engines.length}.log`); const engine = new LocalEngine({ weight: 0, launch: () => Promise.resolve({ file: process.execPath, args: [resolve(import.meta.dirname, '../fixtures/ia-falsa.mjs')], env: { ...process.env, TRAMA_IA_GUION: guion, TRAMA_IA_REGISTRO: file, TRAMA_IA_RESPUESTA: answer } }) }, { threads: 1, freeMemory: () => 8e9 }); engines.push(engine)
    const ai = new Assistant({ usesAnthropic: () => true, model: () => 'x', language: () => 'es' }, () => Promise.reject(new Error('no se llama a nadie')), { engine, template: 'chatml', name: 'prueba' })
    return { tell: (s, what) => ai.tell(s, ctx(s), what, 'es', new AbortController().signal, () => undefined), log: () => (existsSync(file) ? readFileSync(file, 'utf8') : '') }
  }
  const push: Telling = { kind: 'error', code: 'PUSH_REJECTED', message: 'El servidor ha rechazado el Push.', detail: '! [rejected] main -> main (non-fast-forward)' }
  it('de un error solo quedan las frases que se sostienen, y nunca un consejo', async () => {
    init(); put('a', '1\n'); save('base'); const s = await box.open(d); const good = ask('El servidor ha rechazado el Push de main. Git lo llama «non-fast-forward». Ejecuta git push --force para arreglarlo. El fallo viene de la versión 9.3 del servidor.'); const told = await good.tell(s, push); expect(told.text).toBe('El servidor ha rechazado el Push de main. Git lo llama «non-fast-forward».'); expect(told.seen).toContain('Estado: main no sigue a ninguna rama remota'); const bad = ask('Borra el repositorio y usa git reset --hard para seguir.'); expect((await bad.tell(s, push)).text).toBeNull()
    const secret = ask('x'); expect((await failure(secret.tell(s, { ...push, detail: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' }))).code).toBe('AI_BLOCKED'); expect(secret.log()).not.toContain('generate')
  })
  it('de la actividad quedan los puntos que están en los commits', async () => {
    init(); put('a', '1\n'); save('feat: añade el carrito'); put('a', '2\n'); save('fix: corrige el total del carrito'); const s = await box.open(d); const { text } = await ask('- Añade el carrito y corrige el total.\n- Mejora la versión 4.2 del servidor de pagos.\n- Añade el carrito y corrige el total.\n').tell(s, { kind: 'activity', days: 7, mine: true }); expect(text).toBe('- Añade el carrito y corrige el total.\n')
  })
  it('una propuesta de conflicto solo lleva lo que ya estaba en los dos lados, y el archivo no se toca', async () => {
    init(); put('p.ts', 'function total(a) {\n  return a\n}\n'); save('base'); box.git(d, 'switch', '-qc', 'feat'); put('p.ts', 'function total(a) {\n  return a * iva\n}\n'); save('iva'); box.git(d, 'switch', '-q', 'main'); put('p.ts', 'function total(a) {\n  return a - descuento\n}\n'); save('descuento'); try { box.git(d, 'merge', 'feat') } catch { /* conflicto */ }
    const s = await box.open(d); const row = s.snapshot.files[0]!; const doc = await s.readConflict(ctx(s), row.id); if (doc.kind !== 'text') throw new Error('no es texto'); const before = readFileSync(join(d, 'p.ts'), 'utf8'); const what: Telling = { kind: 'conflict', fileId: row.id, key: doc.key, index: 0 }; expect((await ask('  return (a - descuento) * iva').tell(s, what)).text).toBeNull(); expect((await ask('  return a * iva - descuento').tell(s, what)).text).toBe('  return a * iva - descuento'); expect((await ask('  return a * iva').tell(s, what)).text).toBeNull(); expect((await failure(ask('x').tell(s, { ...what, key: 'otra' }))).code).toBe('STALE_STATE'); expect(readFileSync(join(d, 'p.ts'), 'utf8')).toBe(before)
  })
  it('qué se admite como mezcla', () => {
    const c = { base: ['x = 1'], ours: ['x = 1', 'y = 2'], theirs: ['x = 3'] }; expect(grounded(['x = 3', 'y = 2'], c)).toBe(true); expect(grounded(['x = 3'], c)).toBe(false); expect(grounded(['x = 3', 'y = 2', 'z = 4'], c)).toBe(false); expect(grounded(['<<<<<<< HEAD', 'x = 3', 'y = 2'], c)).toBe(false); expect(grounded([''], c)).toBe(false); expect(grounded(['x = 3 y = 2 y = 2 x = 3 x = 3'], c)).toBe(false)
  })
})
