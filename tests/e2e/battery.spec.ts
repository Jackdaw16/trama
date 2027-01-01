import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, root } from './app'

/** Lo que docs/PRUEBAS-MANUALES.md promete de los repositorios de prueba tiene que ser verdad antes de pedírselo a nadie. */
let t: TramaApp
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await expect(t.page.getByRole('combobox', { name: 'Buscar o hacer' })).toBeFocused(); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }

test('los repositorios de la batería manual enseñan lo que dice la tabla', async () => {
  const base = execFileSync(process.execPath, [join(root, 'scripts/demo-pruebas.mjs')], { env: t.env, encoding: 'utf8' }).trim(); const d = join(base, 'tienda'); const page = await t.launch({ width: 1366, height: 900 }); await t.open(d)
  // B1
  await palette('es un solo cambio'); const groups = dialog('¿Es un solo cambio?').getByRole('list', { name: 'Grupos' }); await expect(groups.getByText('api/precio.test.js')).toBeVisible(); await expect(groups.locator('> li')).toHaveCount(3); await expect(groups.locator('> li').filter({ hasText: 'web/estilos.css' })).toContainText('espacios'); await page.keyboard.press('Escape')
  // C5
  await palette('notas de una versión'); const notes = dialog('Contar lo hecho'); await notes.getByLabel('Desde').selectOption({ label: 'v1.0.0' }); await notes.getByLabel('Hasta').selectOption({ label: 'v1.1.0' }); await expect(notes.getByRole('textbox', { name: 'Texto' })).toHaveValue(/### Cambios que rompen compatibilidad[\s\S]*### Correcciones\n\n- \*\*precio:\*\*[^\n]*#12/); await page.keyboard.press('Escape')
  // D2
  t.git(d, 'stash', '-u', '-q'); await t.idle(); await palette('ordenar mis commits'); const sort = dialog(/Ordenar los commits/); await sort.getByRole('option', { name: /página del carrito y léeme/ }).click(); await sort.getByRole('button', { name: 'Más', exact: true }).click(); await page.getByRole('menuitem', { name: 'Dividir en varios…' }).click(); await sort.getByRole('button', { name: 'Proponer un reparto' }).click(); await expect(sort.getByLabel('Mensaje del commit 1')).toHaveValue('docs: actualiza LEEME.md'); await sort.getByRole('button', { name: 'Cancelar' }).click()
  // F1
  await palette('limpiar ramas'); const clean = page.getByRole('dialog'); await expect(clean).toContainText('feat/ya-fusionada'); await expect(clean).toContainText('feat/integrada-con-squash'); await expect(clean).toContainText('squash'); await page.keyboard.press('Escape')
  // E1 y E2
  t.git(d, 'switch', '-q', 'choca-b'); await expect(page.getByRole('button', { name: 'Rama activa: choca-b' })).toBeVisible(); await t.idle(); await palette('fusionar choca-a'); const merge = page.getByRole('dialog'); await expect(merge).toContainText('1 conflicto previsto'); await merge.getByRole('button', { name: 'Fusionar en choca-b' }).click(); const parts = page.getByRole('article', { name: /^Tramo \d de \d$/ }); await expect(parts).toHaveCount(3); await expect(parts.nth(0)).toContainText('Son importaciones'); await expect(parts.nth(1).getByText(/^Propuesta:/)).toHaveCount(0); await expect(parts.nth(2)).toContainText('Cada lado cambia una parte distinta')
  for (const other of ['regresion-maven', 'regresion-dotnet']) expect(existsSync(join(base, other, '.git'))).toBe(true); expect(t.console).toEqual([])
})
