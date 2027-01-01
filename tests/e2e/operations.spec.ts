import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** Qué se ha hecho, cómo se vuelve atrás en cada caso y qué va a pasar antes de hacerlo. */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { mkdirSync(join(d, file, '..'), { recursive: true }); writeFileSync(join(d, file), text) }
const head = (ref = 'HEAD'): string => t.git(d, 'rev-parse', ref).trim()
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return head() }
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await expect(t.page.getByRole('combobox', { name: 'Buscar o hacer' })).toBeFocused(); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }
async function shot(name: string, where: string): Promise<void> { await t.page.waitForTimeout(250); await t.axe(where); await t.page.screenshot({ path: join(shots, `${name}.png`) }) }
function init(): void { d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false') }

test('descartar guarda una copia, y el historial ofrece la salida que toca en cada caso', async () => {
  init(); put('precio.ts', 'export const precio = 1\n'); all('crea la tienda'); const bare = join(t.base, 'o.git'); t.git(t.base, 'init', '-q', '--bare', '-b', 'main', bare); t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-q', '-u', 'origin', 'main'); t.git(d, 'switch', '-qc', 'feat/iva'); put('iva.ts', '21\n'); all('añade el IVA'); t.git(d, 'push', '-q', '-u', 'origin', 'feat/iva'); put('total.ts', '1\n'); const tip = all('calcula el total'); put('precio.ts', 'export const precio = 2 // a medias\n')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('tab', { name: 'Cambios' }).click(); await page.getByRole('option', { name: /precio\.ts/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: /Descartar/ }).click(); const ask = page.getByRole('dialog'); await expect(ask).toContainText('Trama guarda antes una copia'); await ask.getByRole('button', { name: 'Descartar cambios' }).click(); await page.getByRole('button', { name: 'Recuperar…' }).click(); expect(readFileSync(join(d, 'precio.ts'), 'utf8')).toBe('export const precio = 1\n')
  const ops = dialog('Historial de operaciones'); const rows = ops.getByRole('list', { name: 'Operaciones' }).getByRole('listitem'); await expect(rows.first()).toContainText('Descartado: precio.ts'); await expect(rows.nth(1)).toContainText('calcula el total'); await expect(rows.nth(1).getByRole('button', { name: 'Deshacer…' })).toBeVisible(); await expect(rows.nth(2)).toContainText('Está publicado'); await expect(rows.nth(2).getByRole('button', { name: 'Revertir…' })).toBeVisible(); await shot('117-historial-de-operaciones', 'historial de operaciones')
  await rows.first().getByRole('button', { name: 'Recuperar archivos…' }).click(); const stash = page.getByRole('dialog'); await expect(stash).toContainText('precio.ts'); await stash.getByRole('button', { name: /^Traer|^Aplicar|^Recuperar/ }).last().click(); await expect.poll(() => readFileSync(join(d, 'precio.ts'), 'utf8')).toBe('export const precio = 2 // a medias\n'); expect(head()).toBe(tip); expect(t.console).toEqual([])
})

test('la misma simulación al deshacer, revertir y fusionar, y distingue lo comprobado de lo estimado', async () => {
  init(); put('precio.ts', 'const precio = 1\n'); put('b.ts', '1\n'); all('crea la tienda'); t.git(d, 'switch', '-qc', 'feat/iva'); put('precio.ts', 'const precio = 3\n'); all('sube el precio'); put('c.ts', '1\n'); all('añade c'); t.git(d, 'switch', '-qc', 'feat/otra', 'main'); put('precio.ts', 'const precio = 2\n'); all('baja el precio'); put('b.ts', '2\n'); const tip = all('cambia b')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await palette('historial de operaciones'); await dialog('Historial de operaciones').getByRole('button', { name: 'Deshacer…' }).click(); const undo = page.getByRole('dialog'); await undo.getByText('Simulación').click(); await expect(undo.getByRole('img', { name: /Cómo queda/ })).toBeVisible(); await expect(undo).toContainText('Comprobado'); await expect(undo).toContainText('este clon no tiene remotos'); await shot('118-simulacion-deshacer', 'simulación al deshacer'); await undo.getByRole('button', { name: 'Cancelar' }).click()
  // Abierta una vez, sigue abierta en las demás.
  await page.getByRole('tab', { name: 'Historial' }).click(); await page.getByRole('option', { name: /baja el precio/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: /^Revertir/ }).click(); const revert = page.getByRole('dialog'); await expect(revert).toContainText('Un commit nuevo en feat/otra'); await shot('119-simulacion-revertir', 'simulación al revertir'); await revert.getByRole('button', { name: 'Cancelar' }).click()
  await palette('fusionar feat/iva'); const merge = page.getByRole('dialog'); await expect(merge).toContainText('conflicto'); await expect(merge).toContainText('precio.ts'); await expect(merge.getByRole('img', { name: /Cómo queda/ })).toBeVisible(); await expect(merge).toContainText('Estimado'); await shot('120-simulacion-fusionar', 'simulación al fusionar'); expect(head()).toBe(tip); expect(t.console).toEqual([])
})
