import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** De dónde viene un archivo, una línea o una serie, y cómo traer una versión anterior. */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { mkdirSync(join(d, file, '..'), { recursive: true }); writeFileSync(join(d, file), text) }
const read = (file: string): string => readFileSync(join(d, file), 'utf8')
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return t.git(d, 'rev-parse', 'HEAD').trim() }
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await expect(t.page.getByRole('combobox', { name: 'Buscar o hacer' })).toBeFocused(); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }
async function shot(name: string, where: string): Promise<void> { await t.page.waitForTimeout(250); await t.axe(where); await t.page.screenshot({ path: join(shots, `${name}.png`) }) }
const CODE = (uno: string, dos: string): string => `export function conIva(precio: number): number {\n  return ${uno}\n}\n\nexport function sinIva(precio: number): number {\n  return ${dos}\n}\n`
function init(): void {
  d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false')
  put('precio.ts', CODE('precio * 1.16', 'precio / 1.16')); put('leeme.md', 'uno\n'); all('calcula el IVA'); put('precio.ts', CODE('precio * 1.18', 'precio / 1.16')); all('sube el IVA al 18'); mkdirSync(join(d, 'src')); t.git(d, 'mv', 'precio.ts', 'src/precio.ts'); all('ordena las carpetas'); put('src/precio.ts', CODE('precio * 1.21', 'precio / 1.21')); all('IVA al 21'); put('leeme.md', 'dos\n'); all('actualiza el léeme')
}

test('un cambio anterior al renombrado se encuentra desde su línea, y solo ese archivo se recupera', async () => {
  init(); put('leeme.md', 'a medias\n'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await palette('historial de un archivo'); const pick = dialog('Historial de un archivo'); await pick.getByRole('combobox', { name: 'Archivo' }).fill('precio'); await expect(pick.getByRole('option')).toHaveCount(1); await page.keyboard.press('Enter')
  const file = dialog('Historial de precio.ts'); const versions = file.getByRole('listbox', { name: 'Versiones del archivo' }); await expect(versions.getByRole('option')).toHaveCount(4); await expect(versions).toContainText('antes precio.ts'); await versions.getByRole('option', { name: /sube el IVA/ }).click(); await expect(file.getByText('return precio * 1.18')).toBeVisible(); await shot('89-historial-de-archivo', 'historial de un archivo')
  await versions.getByRole('option', { name: /IVA al 21/ }).click(); await file.getByRole('radio', { name: 'Quién escribió cada línea' }).click(); const lines = file.getByRole('listbox', { name: 'Líneas del archivo' }); await lines.getByRole('option', { name: /^Línea 2,/ }).click(); await expect(file.getByText('IVA al 21').last()).toBeVisible(); await shot('90-quien-escribio', 'quién escribió cada línea')
  await file.getByRole('button', { name: 'Historial de esta línea' }).click(); const changes = file.getByRole('listbox', { name: 'Cambios en esas líneas' }); await expect(changes.getByRole('option')).toHaveCount(3); await expect(changes.getByRole('option').last()).toContainText('calcula el IVA'); await changes.getByRole('option', { name: /sube el IVA/ }).click(); await expect(file.getByText('return precio * 1.18')).toBeVisible(); await shot('91-historial-de-lineas', 'historial de unas líneas')
  await file.getByRole('button', { name: 'Recuperar esta versión…' }).click(); await expect(file).toContainText('Entonces se llamaba precio.ts'); await expect(file.getByText('return precio * 1.21')).toBeVisible(); await shot('92-recuperar-version', 'recuperar una versión'); await file.getByRole('button', { name: 'Recuperar esta versión', exact: true }).click(); await expect(page.getByText('precio.ts recuperado, sin preparar')).toBeVisible()
  expect(read('src/precio.ts')).toBe(CODE('precio * 1.18', 'precio / 1.16')); expect(read('leeme.md')).toBe('a medias\n'); expect(t.git(d, 'diff', '--cached', '--name-only')).toBe(''); expect(t.console).toEqual([])
})

test('buscar por contenido en todo el historial lleva al commit, y al volver la búsqueda sigue ahí', async () => {
  init(); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('button', { name: 'Buscar en todo el historial' }).click(); const search = dialog('Buscar en todo el historial'); await expect(search.getByRole('button', { name: 'Buscar', exact: true })).toBeDisabled(); await search.getByLabel('Contenido', { exact: true }).fill('1.18'); await search.getByLabel('Archivo o carpeta').fill('precio.ts'); await page.keyboard.press('Enter')
  const found = search.getByRole('listbox', { name: 'Commits encontrados' }); await expect(found.getByRole('option')).toHaveCount(2); await expect(found).toContainText('sube el IVA al 18'); await shot('93-buscar', 'buscar en todo el historial'); await search.getByLabel('Cómo se busca el contenido').selectOption('pattern'); await search.getByLabel('Contenido', { exact: true }).fill('('); await page.keyboard.press('Enter'); await expect(search.getByRole('alert')).toContainText('no es válida')
  await search.getByLabel('Contenido', { exact: true }).fill('1\\.1[68]'); await page.keyboard.press('Enter'); await expect(found.getByRole('option').first()).toBeVisible(); await found.getByRole('option', { name: /sube el IVA/ }).dblclick(); await expect(page.getByRole('option', { name: /sube el IVA/ })).toHaveAttribute('aria-selected', 'true'); await page.getByRole('button', { name: 'Buscar en todo el historial' }).click(); await expect(found.getByRole('option').first()).toBeVisible(); await expect(search.getByLabel('Contenido', { exact: true })).toHaveValue('1\\.1[68]'); expect(t.console).toEqual([])
})

test('dos versiones de una rama se emparejan commit a commit', async () => {
  init(); t.git(d, 'switch', '-qc', 'feat/a'); put('b.ts', 'export const b = 1\n'.repeat(6)); all('añade b'); put('c.ts', 'export const c = 1\n'.repeat(6)); all('añade c'); t.git(d, 'branch', 'feat/antes'); put('c.ts', `${'export const c = 1\n'.repeat(6)}export const extra = 2\n`); t.git(d, 'add', '-A'); t.git(d, 'commit', '-q', '--amend', '--no-edit'); put('n.ts', '1\n'); all('añade n'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.getByRole('button', { name: 'feat/antes' }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Ver qué aporta a feat/a' }).click(); await page.getByRole('button', { name: 'Comparar las dos series de commits…' }).click(); const series = dialog('Comparar dos series de commits'); await series.getByRole('button', { name: 'Invertir' }).click(); await expect(series.getByRole('listbox')).toContainText('nuevo'); await expect(series.getByRole('listbox').getByRole('option')).toHaveCount(3); await expect(series).toContainText('++export const extra = 2'); await shot('94-dos-series', 'dos series'); expect(t.console).toEqual([])
})
