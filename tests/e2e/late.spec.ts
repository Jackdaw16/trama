import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp } from './app'

/**
 * Entre elegir otra cosa y saber qué haría pasa un rato, y en ese rato lo que hay revisado es lo anterior. Si se pudiera confirmar,
 * se haría lo que ya no está elegido: por ejemplo, seguir a `main` cuando en pantalla pone otra rama.
 */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text = '1\n'): void => { mkdirSync(join(d, file, '..'), { recursive: true }); writeFileSync(join(d, file), text) }
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return t.git(d, 'rev-parse', 'HEAD').trim() }
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
const refs = () => t.page.getByRole('navigation', { name: 'Referencias' })
function init(): void { d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false'); put('a.ts'); all('base') }
const merged = (ref: string): string[] => t.git(d, 'for-each-ref', '--format=%(refname:short)', `--merged=${ref}`, 'refs/heads').trim().split('\n')

test('al cambiar de rama remota o de referencia, no se puede confirmar lo que se revisó para la anterior', async () => {
  init(); const bare = join(t.base, 'o.git'); t.git(t.base, 'init', '-q', '--bare', '-b', 'main', bare); t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-qu', 'origin', 'main'); t.git(d, 'branch', 'feat/iva'); t.git(d, 'push', '-q', 'origin', 'feat/iva')
  t.git(d, 'switch', '-qc', 'feat/precios'); put('b.ts'); all('precios'); t.git(d, 'branch', 'feat/hecha'); t.git(d, 'switch', '-q', 'main')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await refs().getByRole('button', { name: /feat\/iva/ }).first().click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Elegir a qué rama remota sigue…' }).click()
  const track = dialog('Seguimiento de feat/iva'); const follow = track.getByRole('button', { name: 'Seguir a esta rama' }); const remote = track.getByLabel('Rama remota')
  await remote.selectOption({ label: 'origin/main' }); await expect(track).toContainText('Push enviaría tus commits directamente a main'); await expect(follow).toBeEnabled()
  const answer = await t.hold('planTracking'); await remote.selectOption({ label: 'origin/feat/iva' }); await expect(follow).toBeDisabled(); await expect(track).not.toContainText('directamente a main'); await answer()
  await follow.click(); await expect(page.getByText('feat/iva sigue ahora a origin/feat/iva')).toBeVisible(); expect(t.git(d, 'for-each-ref', '--format=%(upstream)', 'refs/heads/feat/iva').trim()).toBe('refs/remotes/origin/feat/iva'); await t.idle()

  // feat/hecha está entera en feat/precios, pero no en main: lo que vale para una referencia no vale para la otra.
  expect([merged('feat/precios').includes('feat/hecha'), merged('main').includes('feat/hecha')]).toEqual([true, false])
  await refs().getByRole('button', { name: 'Limpiar ramas' }).click(); const clean = dialog('Limpiar ramas'); const against = clean.getByLabel('Que ya estén enteras en'); await against.selectOption({ label: 'feat/precios' })
  await clean.getByRole('checkbox', { name: 'Borrar feat/hecha' }).click(); const erase = clean.getByRole('button', { name: 'Borrar 1 rama local' }); await expect(erase).toBeEnabled()
  const list = await t.hold('planClean'); await against.selectOption({ label: 'main' }); await expect(erase).toBeDisabled(); await expect(against).toHaveValue('refs/heads/main'); await list()
  await expect(clean.getByRole('button', { name: 'Borrar', exact: true })).toBeDisabled(); await expect(clean.getByRole('checkbox', { name: 'Borrar feat/hecha' })).toHaveCount(0); expect(t.git(d, 'branch', '--list', 'feat/hecha')).toContain('feat/hecha'); expect(t.console).toEqual([])
})

test('al cambiar el destino, el alcance o las carpetas, tampoco', async () => {
  init(); t.git(d, 'branch', 'feat/uno'); t.git(d, 'branch', 'feat/dos'); put('api/b.ts'); put('web/c.ts'); all('añade b')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.getByRole('tab', { name: 'Historial' }).click(); await page.getByRole('option', { name: /añade b/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Llevar a otra rama…' }).click(); const copy = dialog(/^Llevar 1 commit/); const target = copy.getByRole('combobox', { name: 'Destino' })
  await target.selectOption({ label: 'feat/uno' }); await expect(copy.getByRole('button', { name: 'Copiar a feat/uno' })).toBeEnabled()
  const answer = await t.hold('planCopy'); await target.selectOption({ label: 'feat/dos' }); await expect(copy.getByRole('button', { name: 'Copiar a feat/dos' })).toBeDisabled(); await answer(); await expect(copy.getByRole('button', { name: 'Copiar a feat/dos' })).toBeEnabled(); await page.keyboard.press('Escape')

  await page.keyboard.press('Control+k'); await page.keyboard.type('submódulos'); await page.keyboard.press('Enter'); const box = dialog('Contenido del repositorio'); await box.getByRole('radio', { name: 'Carpetas en el disco' }).click(); const tree = box.getByRole('group', { name: 'Carpetas del repositorio' })
  await tree.getByRole('checkbox', { name: 'api' }).click(); await expect(box.getByRole('button', { name: 'Dejar solo 1 carpeta' })).toBeEnabled()
  const folders = await t.hold('planSparse'); await tree.getByRole('checkbox', { name: 'web' }).click(); await expect(box.getByRole('button', { name: 'Dejar solo 2 carpetas' })).toBeDisabled(); await folders()
  await tree.getByRole('checkbox', { name: 'api' }).click(); await tree.getByRole('checkbox', { name: 'web' }).click(); await expect(box).toContainText('Elige al menos una carpeta'); await expect(box.getByRole('button', { name: 'Dejar solo 0 carpetas' })).toBeDisabled(); await page.keyboard.press('Escape')

  put('notas/x.log'); await page.getByRole('tab', { name: 'Cambios' }).click(); await page.getByRole('option', { name: /x\.log/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Añadir a .gitignore…' }).click(); const ignore = dialog('Añadir a .gitignore'); const add = ignore.getByRole('button', { name: 'Añadir regla' }); await expect(add).toBeEnabled()
  const rule = await t.hold('planIgnore'); await ignore.getByRole('radio', { name: 'Su extensión' }).click(); await expect(add).toBeDisabled(); await rule(); await expect(ignore.getByLabel('Regla', { exact: true })).toHaveValue('*.log'); await expect(add).toBeEnabled(); expect(t.console).toEqual([])
})
