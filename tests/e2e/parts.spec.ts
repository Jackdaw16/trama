import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** Trabajar con partes: líneas, commits sueltos, stashes de algunos archivos y parches. */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { writeFileSync(join(d, file), text) }
const read = (file: string): string => readFileSync(join(d, file), 'utf8')
const head = (ref = 'HEAD'): string => t.git(d, 'rev-parse', ref).trim()
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return head() }
function init(): void { d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false') }
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await expect(t.page.getByRole('combobox', { name: 'Buscar o hacer' })).toBeFocused(); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }
async function shot(name: string, where: string, menu = false): Promise<void> { await t.page.waitForTimeout(250); await t.axe(where, { menu }); await t.page.screenshot({ path: join(shots, `${name}.png`) }) }
const answerSave = (path: string): Promise<void> => t.app.evaluate(({ dialog: native }, p) => { native.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: p }) }, path)

test('se preparan dos líneas de un bloque, el resto se aparta y vuelve sin mezclar el índice', async () => {
  init(); put('precio.ts', 'const a = 1\nconst b = 2\nconst c = 3\n'); all('base'); put('precio.ts', 'const a = 10\nconst b = 2\nconst c = 30\nconst d = 4\n')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('option', { name: /^precio\.ts/ }).click()
  await page.getByRole('button', { name: 'Elegir líneas…' }).click(); const lines = dialog('Preparar líneas de precio.ts'); await expect(lines.getByRole('button', { name: 'Preparar', exact: true })).toBeDisabled()
  await lines.getByRole('checkbox', { name: 'Quitada: const a = 1' }).click(); await lines.getByRole('checkbox', { name: 'Añadida: const a = 10' }).click(); await shot('80-elegir-lineas', 'elegir líneas'); await lines.getByRole('button', { name: 'Preparar 2 líneas' }).click(); await expect(page.getByText('2 líneas preparadas')).toBeVisible()
  expect(t.git(d, 'show', ':precio.ts')).toBe('const a = 10\nconst b = 2\nconst c = 3\n'); await t.idle()
  // Lo que falta por preparar, aparte. El índice se queda con lo elegido.
  await page.getByRole('button', { name: 'Guardar en un stash' }).click(); const save = dialog('Guardar en un stash'); await save.getByRole('radio', { name: /Solo lo que falta por preparar/ }).click(); await save.getByLabel('Título').fill('lo de después'); await shot('81-stash-por-partes', 'guardar parte en un stash'); await save.getByRole('button', { name: 'Guardar stash' }).click()
  await expect(page.getByText('Stash guardado con 1 archivo')).toBeVisible(); expect(read('precio.ts')).toBe('const a = 10\nconst b = 2\nconst c = 3\n'); expect(t.git(d, 'diff', '--cached', '--stat')).toContain('precio.ts'); await t.idle()
  await page.getByRole('navigation', { name: 'Referencias' }).getByRole('button', { name: /lo de después/ }).click(); const view = dialog('lo de después'); await expect(view.getByText('const d = 4')).toBeVisible(); await expect(view.getByRole('list', { name: 'Archivos del stash' })).toContainText('precio.ts'); await shot('82-ver-stash', 'ver un stash')
  await view.getByRole('button', { name: 'Traer 1 archivo' }).click(); await expect(page.getByText('1 archivo recuperado del stash, sin preparar')).toBeVisible(); expect(read('precio.ts')).toBe('const a = 10\nconst b = 2\nconst c = 30\nconst d = 4\n'); expect(t.git(d, 'show', ':precio.ts')).toBe('const a = 10\nconst b = 2\nconst c = 3\n'); await t.idle()
  // Se elimina de la lista, y vuelve desde los puntos de recuperación.
  await page.getByRole('navigation', { name: 'Referencias' }).getByRole('button', { name: /lo de después/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Eliminar de la lista…' }).click(); await dialog('¿Eliminar este stash?').getByRole('button', { name: 'Eliminar' }).click(); await expect.poll(() => t.git(d, 'stash', 'list')).toBe(''); await page.getByRole('button', { name: 'Recuperar…' }).click()
  await dialog('Puntos de recuperación').getByRole('button', { name: 'Devolver a la lista' }).click(); await expect.poll(() => t.git(d, 'stash', 'list')).toContain('lo de después'); expect(t.console).toEqual([])
})

test('varios commits se copian a otra rama, y los últimos se mueven a una nueva', async () => {
  init(); put('a.ts', '1\n'); all('base'); t.git(d, 'branch', 'feat/destino'); put('b.ts', '1\n'); const b = all('añade b'); put('c.ts', '1\n'); all('añade c'); put('e.ts', '1\n'); all('añade e'); const tip = head()
  t.git(d, 'branch', '-m', 'main', 'trabajo'); t.git(d, 'branch', 'main', b); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.getByRole('option', { name: /añade b/ }).click(); await page.getByRole('option', { name: /añade e/ }).click({ modifiers: ['Control'] }); await expect(page.getByText('2 commits elegidos')).toBeVisible(); await page.getByRole('option', { name: /añade e/ }).click({ button: 'right' }); await shot('83-varios-commits', 'varios commits elegidos', true); await page.getByRole('menuitem', { name: 'Llevar a otra rama…' }).click()
  const copy = dialog('Llevar 2 commits a otra rama'); await expect(copy.getByRole('radio', { name: /^Mover/ })).toBeDisabled(); await copy.getByRole('combobox', { name: 'Destino' }).selectOption({ label: 'feat/destino' }); await expect(copy).toContainText('Encajan sin conflictos'); const order = copy.getByRole('list', { name: 'Commits que se llevan' }); await expect(order.getByRole('listitem').first()).toContainText('añade b')
  await order.getByRole('button', { name: /^Bajar/ }).first().click(); await expect(order.getByRole('listitem').first()).toContainText('añade e'); await expect(copy).toContainText('Encajan sin conflictos'); await expect(copy.getByText('e.ts').first()).toBeVisible(); await shot('84-copiar-commits', 'copiar commits'); await copy.getByRole('button', { name: 'Copiar a feat/destino' }).click()
  await expect(page.getByText('2 commits copiados a feat/destino')).toBeVisible(); expect(t.git(d, 'log', '--format=%s', 'feat/destino').trim().split('\n')).toEqual(['añade b', 'añade e', 'base']); expect(head('trabajo')).toBe(tip); await t.idle()
  // De vuelta en la rama de trabajo: los dos últimos, a una rama nueva.
  t.git(d, 'switch', '-q', 'trabajo'); await palette('releer'); await page.getByRole('option', { name: /añade c/ }).click(); await page.getByRole('listbox', { name: 'Historial de commits' }).press('Shift+ArrowUp'); await expect(page.getByText('2 commits elegidos')).toBeVisible(); await page.getByRole('button', { name: 'Llevar a otra rama…' }).click()
  await copy.getByRole('radio', { name: 'Mover desde trabajo' }).click(); await expect(copy).toContainText('Son los mismos commits'); await copy.getByLabel('Nombre').fill('feat/aparte'); await shot('85-mover-commits', 'mover commits'); await copy.getByRole('button', { name: 'Mover a feat/aparte' }).click()
  await expect(page.getByText('2 commits movidos de trabajo a feat/aparte')).toBeVisible(); expect(head('feat/aparte')).toBe(tip); expect(head('trabajo')).toBe(b); expect(t.git(d, 'for-each-ref', 'refs/trama/')).toContain(tip); expect(t.console).toEqual([])
})

test('una copia que choca se para en Cambios, y abortarla deja el destino como estaba', async () => {
  init(); put('precio.ts', 'const precio = 1\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/uno'); put('precio.ts', 'const precio = 2\n'); all('sube el precio'); put('b.ts', '1\n'); all('añade b'); t.git(d, 'switch', '-q', 'main'); put('precio.ts', 'const precio = 9\n'); const before = all('otro precio'); t.git(d, 'switch', '-q', 'feat/uno')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('option', { name: /sube el precio/ }).click(); await page.getByRole('option', { name: /añade b/ }).click({ modifiers: ['Shift'] }); await page.getByRole('button', { name: 'Llevar a otra rama…' }).click(); const copy = dialog('Llevar 2 commits a otra rama'); await copy.getByRole('combobox', { name: 'Destino' }).selectOption({ label: 'main' }); await expect(copy).toContainText('choca en precio.ts'); await shot('86-copiar-con-conflicto', 'copiar con conflicto')
  await copy.getByRole('button', { name: 'Empezar a copiar a main' }).click(); await expect(page.getByRole('region', { name: 'Conflicto en precio.ts' })).toBeVisible(); await t.idle(); const panel = page.getByRole('region', { name: /en curso/ }); await panel.getByRole('button', { name: /^Abortar/ }).click(); await page.getByRole('dialog').getByRole('button', { name: /^Abortar/ }).click(); await expect.poll(() => t.git(d, 'status', '--porcelain')).toBe(''); expect(head('main')).toBe(before); expect(t.console).toEqual([])
})

test('un parche sale de los commits, se revisa antes de entrar y se rechaza lo que no encaja', async () => {
  init(); put('precio.ts', 'const precio = 1\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/uno'); put('precio.ts', 'const precio = 2\n'); put('b.ts', '1\n'); all('sube el precio'); const file = join(t.base, 'sube.patch')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await answerSave(file); await page.getByRole('option', { name: /sube el precio/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Más' }).hover(); await page.getByRole('menuitem', { name: 'Exportar como parche…' }).click(); await expect(page.getByText('Parche guardado en sube.patch')).toBeVisible(); expect(existsSync(file)).toBe(true); expect(readFileSync(file, 'utf8')).toContain('Subject: [PATCH] sube el precio')
  t.git(d, 'switch', '-q', 'main'); await palette('releer'); await t.idle(); await t.answerFolder(file); await palette('aplicar un parche'); const patch = dialog('Aplicar sube.patch'); await expect(patch).toContainText('Cambia 2 archivos'); await patch.getByText('precio.ts', { exact: true }).click(); await expect(patch.getByText('const precio = 2')).toBeVisible(); await shot('87-aplicar-parche', 'aplicar un parche'); expect(read('precio.ts')).toBe('const precio = 1\n')
  await patch.getByRole('button', { name: 'Aplicar al disco' }).click(); await expect(page.getByText('Parche aplicado en 2 archivos')).toBeVisible(); expect(read('precio.ts')).toBe('const precio = 2\n'); expect(t.git(d, 'diff', '--cached', '--name-only')).toBe(''); await t.idle()
  const bad = join(t.base, 'fuera.patch'); writeFileSync(bad, '--- /dev/null\n+++ b/../fuera.txt\n@@ -0,0 +1 @@\n+x\n'); await t.answerFolder(bad); await palette('aplicar un parche'); const no = dialog('No se puede aplicar fuera.patch'); await expect(no).toContainText('../fuera.txt'); await shot('88-parche-rechazado', 'parche rechazado'); expect(existsSync(join(t.base, 'fuera.txt'))).toBe(false); expect(t.console).toEqual([])
})
