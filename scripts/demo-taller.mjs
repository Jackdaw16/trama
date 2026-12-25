// Repositorio ficticio con más historia, para revisar la interfaz y medir. Solo crea datos temporales nuevos.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const base = mkdtempSync(join(tmpdir(), 'trama-taller-'))
const dir = join(base, 'tienda-telas')
mkdirSync(dir)
const env = { ...process.env }
for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k]
Object.assign(env, { HOME: base, USERPROFILE: base, XDG_CONFIG_HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base, 'empty.config'), GIT_TERMINAL_PROMPT: '0' })
writeFileSync(env.GIT_CONFIG_GLOBAL, '')
const PEOPLE = [['Ana Cabrera', 'ana'], ['Luis Marrero', 'luis'], ['Inés Quintana', 'ines'], ['Yeray Santana', 'yeray']]
let clock = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 38
let turn = 0
const git = (...args) => {
  const [name, user] = PEOPLE[turn % PEOPLE.length]
  const date = `${clock} +0000`
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: `${user}@example.invalid`, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: `${user}@example.invalid`, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
}
const put = (file, text) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text) }
const files = new Map()
const edit = (file, line) => { files.set(file, [...(files.get(file) ?? []), line]); put(file, `${files.get(file).join('\n')}\n`) }
const tick = () => { clock += 3600 * (3 + ((turn * 7) % 19)); turn++ }
const save = (message, file, line) => { tick(); if (file) edit(file, line); git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', message) }
const branch = (name, from) => git('switch', '-q', '-c', name, ...(from ? [from] : []))
const main = () => git('switch', '-q', 'main')
const merge = (name, message) => { tick(); git('merge', '-q', '--no-ff', name, '-m', message) }

git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Ana Cabrera'); git('config', 'user.email', 'ana@example.invalid')
save('chore: estructura inicial del proyecto', 'README.md', '# Tienda de telas')
save('feat(catálogo): modelo de tejido con composición y gramaje', 'src/catalogo/tejido.ts', 'export interface Tejido { id: string; nombre: string; gramaje: number }')
save('test(catálogo): casos de composición mixta', 'src/catalogo/tejido.test.ts', "it('suma el 100 %', () => {})")
git('tag', '-a', 'v0.1.0', '-m', 'Primera entrega')
branch('feat/carrito')
save('feat(carrito): añade líneas por metros', 'src/carrito/carrito.ts', 'export const lineas: string[] = []')
save('fix(carrito): redondea a centímetros, no a metros', 'src/carrito/carrito.ts', 'export const redondeo = 0.01')
main()
save('docs: explica cómo arrancar en local', 'README.md', 'npm run dev')
branch('feat/busqueda')
save('feat(búsqueda): filtra por color y fibra', 'src/busqueda/filtro.ts', "export const filtros = ['color', 'fibra']")
main()
merge('feat/carrito', "Integra 'feat/carrito'")
save('refactor(catálogo): extrae el precio por metro', 'src/catalogo/precio.ts', 'export const precioPorMetro = 12.5')
git('switch', '-q', 'feat/busqueda')
save('perf(búsqueda): índice invertido en memoria', 'src/busqueda/indice.ts', 'export const indice = new Map<string, string[]>()')
save('test(búsqueda): acentos y mayúsculas', 'src/busqueda/filtro.test.ts', "it('ignora acentos', () => {})")
main()
branch('fix/iva')
save('fix(precio): aplica IGIC al 7 % en Canarias', 'src/catalogo/impuesto.ts', 'export const igic = 0.07')
main()
save('build: actualiza dependencias menores', 'package.json', '{ "name": "tienda-telas" }')
merge('fix/iva', "Integra 'fix/iva'")
merge('feat/busqueda', "Integra 'feat/busqueda'")
git('tag', '-a', 'v0.2.0', '-m', 'Búsqueda y carrito')
for (const n of ['a', 'b', 'c']) { branch(`dep/${n}`, 'main'); save(`build(deps): sube el paquete ${n} a su última versión`, `deps/${n}.txt`, n) }
main(); tick(); git('merge', '-q', 'dep/a', 'dep/b', 'dep/c', '-m', 'Integra tres actualizaciones de dependencias')
branch('feat/muestras')
save('feat(muestras): pide hasta cinco muestras gratis', 'src/muestras/pedido.ts', 'export const maximo = 5')
save('feat(muestras): valida la dirección de envío', 'src/muestras/direccion.ts', 'export const valida = (d: string) => d.length > 5')
main()
save('style: ordena importaciones', 'src/catalogo/tejido.ts', '// orden')
save('fix(carrito): evita líneas duplicadas al recargar', 'src/carrito/carrito.ts', 'export const unicas = new Set<string>()')
branch('exp/recomendador')
save('feat(recomendador): prueba con tejidos parecidos', 'src/recomendador/similitud.ts', 'export const similitud = 0.8')
save('refactor(recomendador): separa el cálculo de distancias', 'src/recomendador/distancia.ts', 'export const distancia = (a: number, b: number) => Math.abs(a - b)')
git('switch', '-q', 'feat/muestras')
save('test(muestras): direcciones de Lanzarote y La Graciosa', 'src/muestras/direccion.test.ts', "it('acepta La Graciosa', () => {})")
main()
const LONG = Array.from({ length: 46 }, (_, i) => ['import { precioPorMetro } from "./precio"', '', 'export interface Oferta {', '  codigo: string', '  descuento: number', '  desde: Date', '  hasta: Date', '}', '', 'const OFERTAS: Oferta[] = []'][i] ?? (i === 12 ? 'export function vigente(oferta: Oferta, hoy = new Date()): boolean {' : i === 13 ? '  return oferta.desde <= hoy && hoy <= oferta.hasta' : i === 14 ? '}' : i === 30 ? 'export function precioFinal(metros: number, codigo?: string): number {' : i === 31 ? '  const oferta = OFERTAS.find((o) => o.codigo === codigo)' : i === 32 ? '  const bruto = metros * precioPorMetro' : i === 33 ? '  return oferta ? bruto * (1 - oferta.descuento) : bruto' : i === 34 ? '}' : `// ${['urdimbre', 'trama', 'orillo', 'bies'][i % 4]} ${i}`))
put('src/catalogo/ofertas.ts', `${LONG.join('\n')}\n`)
save('feat(ofertas): descuentos por código y fecha')
// Dos ramas que chocan entre sí y con main, para comparar y simular sin que ninguna sea HEAD.
const withLines = (changes) => `${LONG.map((l, i) => changes[i] ?? l).join('\n')}\n`
branch('feat/rollos-y-retales-con-descuento-por-volumen')
put('src/catalogo/ofertas.ts', withLines({ 32: '  const bruto = metros >= 50 ? metros * precioPorMetro * 0.9 : metros * precioPorMetro', 41: '// a partir de 50 metros se cobra el rollo' }))
save('feat(ofertas): precio de rollo a partir de 50 metros')
save('feat(carrito): vende retales por debajo de un metro', 'src/carrito/carrito.ts', 'export const minimo = 0.2')
branch('feat/temporada', 'main')
put('src/catalogo/ofertas.ts', withLines({ 13: '  return oferta.desde <= hoy && hoy <= finDeTemporada(oferta)', 32: '  const bruto = Math.max(1, metros) * precioPorMetro' }))
save('feat(ofertas): cierra las ofertas al acabar la temporada')
git('rm', '-q', 'src/catalogo/tejido.test.ts'); save('test(catálogo): retira los casos de composición mixta')
main()
git('branch', 'release/2026.12'); git('tag', 'v0.3.0-rc.1'); git('tag', 'entrega-interna-de-diciembre')
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(base, 'origin.git')], { env })
git('remote', 'add', 'origin', join(base, 'origin.git'))
git('push', '-q', '-u', 'origin', 'main', 'feat/muestras', 'feat/busqueda')
git('push', '-q', 'origin', '--tags')
save('fix(ofertas): incluye el último día de la oferta', 'src/catalogo/notas.md', 'El último día cuenta entero.')
save('docs: guía de tallas de aguja', 'docs/agujas.md', '70/10 para gasa, 100/16 para vaquero')
put('src/temporal.ts', 'export const idea = 1\n'); git('stash', '-u'); put('README.md', '# Tienda de telas\n\nEn pruebas.\n'); git('stash', 'push', '-m', 'texto nuevo de portada')
// Estado de trabajo: dos bloques separados en un archivo, otro preparado y a medias, uno nuevo y un renombre.
const NEXT = [...LONG]; NEXT[4] = '  descuento: number // entre 0 y 1'; NEXT[13] = '  return oferta.desde <= hoy && hoy < siguienteDia(oferta.hasta)'; NEXT.splice(15, 0, '', 'function siguienteDia(fecha: Date): Date {', '  return new Date(fecha.getTime() + 86_400_000)', '}'); NEXT[35] = '  const oferta = OFERTAS.find((o) => o.codigo === codigo?.trim().toUpperCase())'; NEXT[37] = '  return redondear(oferta ? bruto * (1 - oferta.descuento) : bruto)'
put('src/catalogo/ofertas.ts', `${NEXT.join('\n')}\n`)
put('src/catalogo/precio.ts', 'export const precioPorMetro = 13.2\n'); git('add', 'src/catalogo/precio.ts'); put('src/catalogo/precio.ts', 'export const precioPorMetro = 13.9\nexport const redondear = (n: number) => Math.round(n * 100) / 100\n')
git('mv', 'docs/agujas.md', 'docs/guía de agujas.md')
put('src/catalogo/ofertas.test.ts', "import { expect, it } from 'vitest'\n\nit('incluye el último día', () => {\n  expect(true).toBe(true)\n})\n")
put('docs/muestrario.png', Buffer.from([137, 80, 78, 71, 0, 1, 2, 3]))
console.log(dir)
