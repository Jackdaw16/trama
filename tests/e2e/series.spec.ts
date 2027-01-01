import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** Ordenar, unir, dividir y corregir commits propios, y volver al punto de partida después de un conflicto. */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { mkdirSync(join(d, file, '..'), { recursive: true }); writeFileSync(join(d, file), text) }
const head = (ref = 'HEAD'): string => t.git(d, 'rev-parse', ref).trim()
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return head() }
const log = (): string[] => t.git(d, 'log', '--format=%s', 'main..feat/precios').trim().split('\n')
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await expect(t.page.getByRole('combobox', { name: 'Buscar o hacer' })).toBeFocused(); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }
async function shot(name: string, where: string): Promise<void> { await t.page.waitForTimeout(250); await t.axe(where); await t.page.screenshot({ path: join(shots, `${name}.png`) }) }
function init(): void { d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false'); put('base.ts', '1\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/precios') }

test('reordena, une, cambia un mensaje y divide, y enseña el resultado antes de tocar la rama', async () => {
  init(); put('precio.ts', 'export const precio = 1\n'); all('añade el precio'); put('iva.ts', 'export const iva = 21\n'); put('leeme.md', 'hola\n'); all('IVA y léeme'); put('total.ts', 'export const total = 3\n'); all('wip'); put('total.ts', 'export const total = 4\n'); const tip = all('arreglo del total'); const tree = head('HEAD^{tree}')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('tab', { name: 'Historial' }).click(); await page.getByRole('option', { name: /añade el precio/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Ordenar, unir o dividir…' }).click(); const sort = dialog('Ordenar los commits de feat/precios'); const list = sort.getByRole('listbox', { name: /Commits, del más reciente/ }); await expect(list.getByRole('option')).toHaveCount(4); await expect(sort.getByRole('button', { name: 'Aplicar a la rama' })).toBeDisabled()
  await list.getByRole('option', { name: /arreglo del total/ }).click(); await sort.getByRole('button', { name: 'Unir con el anterior' }).click(); await page.getByRole('menuitem', { name: 'Quedarse con el mensaje del anterior' }).click(); await expect(list.getByRole('option')).toHaveCount(3); await sort.getByLabel('Mensaje del commit').fill('calcula el total'); await expect(list).toContainText('une 2'); await expect(sort).toContainText('los archivos quedan exactamente como ahora'); await shot('103-ordenar-commits', 'ordenar commits')
  // Con el teclado: el del IVA pasa a ser el más antiguo.
  await list.getByRole('option', { name: /IVA y léeme/ }).click(); await list.focus(); await page.keyboard.press('Alt+ArrowDown'); await expect(list.getByRole('option').last()).toContainText('IVA y léeme')
  await sort.getByRole('button', { name: 'Más', exact: true }).click(); await page.getByRole('menuitem', { name: 'Dividir en varios…' }).click(); const split = sort.getByRole('region', { name: 'Dividir el commit' }); await split.getByLabel('Mensaje del commit 1').fill('añade el IVA'); await split.getByLabel('Mensaje del commit 2').fill('explica la tienda'); await split.getByLabel('Parte de iva.ts').selectOption({ label: '1. añade el IVA' }); await expect(sort).toContainText('los archivos quedan exactamente como ahora'); await shot('104-dividir-commit', 'dividir un commit')
  await sort.getByRole('radio', { name: 'Antes y después' }).click(); const after = sort.getByRole('region', { name: 'Después' }); await expect(after.getByRole('listitem')).toHaveCount(5); await expect(after).toContainText('explica la tienda'); await shot('105-antes-y-despues', 'antes y después'); expect(head()).toBe(tip); await sort.getByRole('button', { name: 'Aplicar a la rama' }).click(); await expect(page.getByText('feat/precios queda con 4 commits')).toBeVisible()
  expect(log()).toEqual(['calcula el total', 'añade el precio', 'explica la tienda', 'añade el IVA']); expect(head('HEAD^{tree}')).toBe(tree); expect(t.git(d, 'for-each-ref', 'refs/trama')).toContain(tip); expect(t.console).toEqual([])
})

test('una corrección se confirma aparte y se une a su commit con un clic', async () => {
  init(); put('precio.ts', 'export const precio = 1\n'); all('añade el precio'); put('b.ts', '1\n'); all('añade b'); put('precio.ts', 'export const precio = 2\n'); t.git(d, 'add', '-A'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('button', { name: 'Más sobre el commit' }).click(); await page.getByRole('menuitem', { name: 'Confirmar como corrección de otro…' }).click(); const fix = dialog('Confirmar como corrección'); await fix.getByRole('radio', { name: /añade el precio/ }).click(); await shot('106-correccion', 'confirmar como corrección'); await fix.getByRole('button', { name: 'Confirmar corrección' }).click(); await expect.poll(() => log()[0]).toBe('fixup! añade el precio')
  await page.getByRole('button', { name: 'Unirla ahora…' }).click(); const sort = dialog('Ordenar los commits de feat/precios'); await expect(sort.getByRole('region', { name: 'Commits que se unen en este' })).toContainText('fixup! añade el precio'); await sort.getByRole('button', { name: 'Aplicar a la rama' }).click(); await expect.poll(log).toEqual(['añade b', 'añade el precio']); expect(t.git(d, 'show', 'HEAD~1:precio.ts')).toBe('export const precio = 2\n'); expect(t.console).toEqual([])
})

test('un orden que choca se avisa, se para, sobrevive a cerrar Trama y abortar devuelve la misma rama', async () => {
  init(); put('precio.ts', 'const precio = 1\n'); all('precio a 1'); put('precio.ts', 'const precio = 2\n'); const tip = all('precio a 2'); let page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await palette('ordenar mis commits'); const sort = dialog('Ordenar los commits de feat/precios'); const list = () => t.page.getByRole('dialog').getByRole('listbox', { name: /Commits, del más reciente/ }); await list().getByRole('option', { name: /precio a 2/ }).dragTo(list().getByRole('option', { name: /precio a 1/ })); await expect(list()).toContainText('choca en precio.ts'); await expect(sort).toContainText('o abortas y todo vuelve a como está'); await shot('107-orden-que-choca', 'un orden que choca'); await sort.getByRole('button', { name: 'Empezar' }).click(); await expect(page.getByRole('region', { name: 'Rebase en curso' })).toBeVisible(); await t.idle()
  await t.close(); page = await t.launch({ width: 1366, height: 768 }); await page.getByRole('button', { name: /tienda/ }).first().click(); const panel = page.getByRole('region', { name: 'Rebase en curso' }); await expect(panel).toContainText('feat/precios'); await panel.getByRole('button', { name: 'Abortar rebase…' }).click(); await dialog('¿Abortar el rebase?').getByRole('button', { name: 'Abortar rebase' }).click(); await expect.poll(() => t.git(d, 'branch', '--show-current').trim()).toBe('feat/precios'); expect(head()).toBe(tip); expect(readFileSync(join(d, 'precio.ts'), 'utf8')).toBe('const precio = 2\n'); expect(t.console).toEqual([])
})
