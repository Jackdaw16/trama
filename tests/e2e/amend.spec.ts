import { expect, test } from '@playwright/test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** Corregir el último commit y recuperar el que había, con la aplicación real y un repositorio temporal. */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { writeFileSync(join(d, file), text) }
const all = (message: string): void => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message) }
const head = (ref = 'HEAD'): string => t.git(d, 'rev-parse', ref).trim()
const staged = (): string => t.git(d, 'diff', '--cached').trim()
function project(): void {
  d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false')
  put('precio.ts', 'export const precio = 1\n'); put('iva.ts', 'export const iva = 7\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/precios')
  put('precio.ts', 'export const precio = 2\n'); all('sube el prezio')
}
const dialog = () => t.page.getByRole('dialog', { name: 'Corregir el último commit' })
async function fromMenu(item: string): Promise<void> { await t.page.getByRole('button', { name: 'Más sobre el commit' }).click(); await t.page.getByRole('menuitem', { name: item }).click() }

test('corregir solo el mensaje conserva lo preparado, y tras reiniciar el original se abre en otra rama', async () => {
  project(); const old = head(); put('iva.ts', 'export const iva = 21\n'); t.git(d, 'add', 'iva.ts'); put('precio.ts', 'export const precio = 3\n'); const index = staged()
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await expect(page.getByRole('form', { name: 'Commit' })).toContainText('Irá a')
  await fromMenu('Corregir el último commit…'); await expect(dialog()).toContainText('Corriges en'); await expect(dialog().getByTitle('feat/precios')).toBeVisible()
  // Con algo preparado, se propone añadirlo; el botón y la lista dicen qué va a pasar.
  await expect(dialog().getByRole('radio', { name: /El mensaje y lo preparado/ })).toBeChecked(); await expect(dialog().getByRole('option')).toHaveText([/iva\.ts.*preparado/, /^(?!.*preparado).*precio\.ts/]); await expect(dialog().getByRole('button', { name: 'Corregir con 1 archivo preparado en feat/precios' })).toBeEnabled()
  await expect.poll(async () => (await dialog().locator('diffs-container [data-line]').allInnerTexts()).join('').includes('iva = 21')).toBe(true); await page.waitForTimeout(250); await t.axe('corregir el último commit'); await page.screenshot({ path: join(shots, '60-corregir-commit.png') })
  await dialog().getByRole('radio', { name: /Solo el mensaje/ }).click(); await expect(dialog().getByRole('option')).toHaveCount(1); await expect(dialog().getByRole('button', { name: 'Corregir solo el mensaje en feat/precios' })).toBeDisabled(); await expect(dialog()).toContainText('1 archivo preparado sigue preparado')
  await dialog().getByLabel('Asunto corregido').fill('sube el precio'); await dialog().getByRole('button', { name: 'Corregir solo el mensaje en feat/precios' }).click()
  await expect(page.getByText('Último commit de feat/precios corregido')).toBeVisible(); await t.idle()
  expect(t.git(d, 'log', '--format=%s').trim()).toBe('sube el precio\nbase'); expect(staged()).toBe(index); expect(readFileSync(join(d, 'precio.ts'), 'utf8')).toBe('export const precio = 3\n'); expect(t.git(d, 'show', 'HEAD:iva.ts')).toBe('export const iva = 7\n'); const now = head()

  await t.close(); await t.launch({ width: 1366, height: 768 }); await t.page.getByRole('button', { name: /^tienda/ }).click(); await t.page.getByRole('tablist', { name: 'Vista' }).waitFor()
  await t.page.keyboard.press('Control+k'); await t.page.keyboard.type('puntos de recup'); await t.page.keyboard.press('Enter')
  const points = t.page.getByRole('dialog', { name: 'Puntos de recuperación' }); await expect(points.getByRole('listitem')).toHaveCount(1); await expect(points.getByRole('listitem')).toContainText('sube el prezio'); await expect(points.getByRole('listitem')).toContainText(`Corrección del último commit de feat/precios, ahora. Pasó a ${now.slice(0, 8)}.`)
  await t.page.waitForTimeout(250); await t.axe('puntos de recuperación'); await t.page.screenshot({ path: join(shots, '61-puntos-de-recuperacion.png') })
  await points.getByRole('button', { name: 'Abrir en otra rama…' }).click(); const create = t.page.getByRole('dialog', { name: 'Crear rama' }); await expect(create.getByLabel('Nombre')).toHaveValue(`rescate/feat/precios-${old.slice(0, 8)}`)
  await create.getByRole('button', { name: 'Crear rama' }).click(); await expect(t.page.getByText(/Rama rescate\/feat\/precios-.* creada/)).toBeVisible(); await t.idle()
  expect(head(`rescate/feat/precios-${old.slice(0, 8)}`)).toBe(old); expect(head()).toBe(now); expect(staged()).toBe(index)
  // Quitar un punto se pregunta y se puede dejar; después de quitarlo, el commit sigue en su rama.
  await t.page.keyboard.press('Control+k'); await t.page.keyboard.type('puntos de recup'); await t.page.keyboard.press('Enter'); await points.getByRole('checkbox').click(); await points.getByRole('button', { name: 'Quitar 1 punto…' }).click()
  const ask = t.page.getByRole('dialog', { name: '¿Quitar este punto de recuperación?' }); await expect(ask).toContainText('no se pierde ninguno'); await ask.getByRole('button', { name: 'Cancelar' }).click(); await expect(points.getByRole('listitem')).toHaveCount(1)
  await points.getByRole('checkbox').click(); await points.getByRole('button', { name: 'Quitar 1 punto…' }).click(); await ask.getByRole('button', { name: 'Quitar' }).click(); await expect(points.getByText('Todavía no hay ninguno')).toBeVisible(); expect(t.git(d, 'for-each-ref', 'refs/trama').trim()).toBe('')
  expect(t.console).toEqual([])
})

test('un hook que se niega y un cambio ajeno no pierden lo escrito, y lo que se confirma es lo último que se ve', async () => {
  project(); put('iva.ts', 'export const iva = 21\n'); t.git(d, 'add', 'iva.ts'); writeFileSync(join(d, '.git/hooks/commit-msg'), '#!/bin/sh\ngrep -q "#" "$1" || { echo "falta el número de tarea" >&2; exit 1; }\n'); if (process.platform !== 'win32') chmodSync(join(d, '.git/hooks/commit-msg'), 0o755)
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const old = head()
  await page.getByRole('tab', { name: 'Historial' }).click(); await page.getByRole('option', { name: /sube el prezio/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Corregir este commit…' }).click()
  const subject = dialog().getByLabel('Asunto corregido'); await subject.fill('sube el precio'); await subject.press('Control+Enter'); await expect(dialog().getByRole('alert')).toContainText('falta el número de tarea'); await t.idle()
  expect(head()).toBe(old); expect(t.git(d, 'for-each-ref', 'refs/trama').trim()).toBe(''); await expect(subject).toHaveValue('sube el precio')
  // Otro programa prepara algo más con el diálogo abierto: la propuesta se actualiza sola y dice cuántos son.
  put('nuevo.ts', '1\n'); t.git(d, 'add', 'nuevo.ts'); await expect(dialog().getByRole('button', { name: 'Corregir con 2 archivos preparados en feat/precios' })).toBeEnabled({ timeout: 15_000 }); await expect(dialog().getByRole('alert').filter({ hasText: 'Lo preparado ha cambiado' })).toBeVisible(); await expect(subject).toHaveValue('sube el precio')
  // Otro commit encima: lo escrito era para el anterior y no se le pone a este.
  t.git(d, 'commit', '-qnm', 'ajeno', '--allow-empty', '--only', '--no-verify'); await expect(dialog().getByRole('alert').filter({ hasText: 'era para el otro' })).toContainText('«sube el precio»', { timeout: 15_000 }); await expect(subject).toHaveValue('ajeno'); t.git(d, 'reset', '-q', '--soft', 'HEAD^'); await expect(subject).toHaveValue('sube el precio', { timeout: 15_000 })
  await subject.fill('sube el precio #12'); await dialog().getByRole('button', { name: /^Corregir con 2/ }).click(); await expect(page.getByText('Último commit de feat/precios corregido')).toBeVisible(); await t.idle()
  expect(t.git(d, 'log', '-1', '--format=%s').trim()).toBe('sube el precio #12'); expect(t.git(d, 'show', '--format=', '--name-only', 'HEAD').trim().split('\n')).toEqual(['iva.ts', 'nuevo.ts', 'precio.ts']); expect(t.git(d, 'status', '--porcelain').trim()).toBe('')
  // El aviso lleva a la versión anterior sin buscarla.
  await page.getByRole('button', { name: 'Abrir la anterior en otra rama…' }).click(); await page.getByRole('dialog', { name: 'Crear rama' }).getByRole('button', { name: 'Crear rama' }).click(); await expect.poll(() => t.git(d, 'for-each-ref', '--format=%(objectname)', 'refs/heads/rescate').trim()).toBe(old)
  expect(t.console).toEqual([])
})

test('lo publicado y lo protegido no se corrigen: se dice por qué y se ofrece una rama', async () => {
  project(); const bare = join(t.base, 'origen.git'); t.git(t.base, 'init', '-q', '--bare', bare); t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-q', 'origin', 'main', 'feat/precios')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const old = head()
  await page.getByRole('tab', { name: 'Historial' }).click(); await page.getByRole('option', { name: /sube el prezio/ }).click(); await page.getByRole('button', { name: 'Corregir…' }).click()
  await expect(dialog()).toContainText('Ya está publicado en origin/feat/precios'); await expect(dialog().getByRole('button', { name: /^Corregir/ })).toHaveCount(0); await t.axe('no se puede corregir'); await page.screenshot({ path: join(shots, '62-no-se-puede-corregir.png') })
  await dialog().getByRole('button', { name: 'Crear rama desde aquí…' }).click(); await page.getByLabel('Nombre').fill('feat/otra'); await page.getByRole('dialog').getByRole('button', { name: 'Crear rama' }).click(); await expect(page.getByText(/Rama feat\/otra creada/)).toBeVisible(); expect(head('feat/precios')).toBe(old)
  t.git(d, 'switch', '-q', 'main'); t.git(d, 'commit', '-q', '--allow-empty', '-m', 'privado en main'); await page.keyboard.press('Control+r'); await t.idle(); await page.keyboard.press('Control+k'); await page.keyboard.type('amend'); await page.keyboard.press('Enter'); await expect(dialog()).toContainText('main está protegida')
})
