import { expect, test } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })

const lines = (n: number, edit: Record<number, string> = {}): string => Array.from({ length: n }, (_, i) => edit[i] ?? `línea ${i}`).join('\n') + '\n'
const list = (name: 'Preparados' | 'Sin preparar') => t.page.getByRole('listbox', { name, exact: true })
const subject = () => t.page.getByLabel('Asunto del commit')
const code = async (): Promise<string> => (await t.page.locator('diffs-container [data-line]').allInnerTexts()).map((l) => l.trimEnd()).join('\n')
/** Desplazamiento del visor de diferencias. */
const diffScroll = (top?: number): Promise<number> => t.page.locator('diffs-container').first().evaluate((e, to) => {
  let box = e.parentElement
  while (box && !(box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY === 'auto')) box = box.parentElement
  if (!box) return -1
  if (to !== undefined) box.scrollTop = to
  return box.scrollTop
}, top)

/** Dos proyectos con el mismo nombre de carpeta y un archivo igual de nombre. `uno` publica en un remoto propio. */
function twins(): { uno: string; dos: string; bare: string } {
  const bare = join(t.base, 'uno.git'); t.git(t.base, 'init', '-q', '--bare', bare)
  const make = (parent: string): string => {
    const d = join(t.base, parent, 'tienda'); mkdirSync(d, { recursive: true }); t.git(d, 'init', '-q')
    writeFileSync(join(d, 'largo.txt'), lines(160)); writeFileSync(join(d, 'solo.txt'), `${parent}\n`); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', `base de ${parent}`)
    writeFileSync(join(d, 'largo.txt'), lines(160, { 5: `cinco de ${parent}`, 60: `sesenta de ${parent}`, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [120 + i, `${120 + i} de ${parent}`])) }))
    return d
  }
  const [uno, dos] = [make('uno'), make('dos')]
  t.git(uno, 'remote', 'add', 'origin', bare); t.git(uno, 'push', '-q', '-u', 'origin', 'main')
  t.git(dos, 'switch', '-q', '-c', 'feat/a'); t.git(dos, 'commit', '-qam', 'cambia tres sitios'); t.git(dos, 'switch', '-q', '-c', 'feat/b', 'main')
  writeFileSync(join(dos, 'largo.txt'), lines(160, { 60: 'sesenta de otra forma' })); t.git(dos, 'commit', '-qam', 'cambia el sesenta'); t.git(dos, 'switch', '-q', 'main')
  writeFileSync(join(dos, 'largo.txt'), lines(160, { 5: 'cinco de dos' }))
  return { uno, dos, bare }
}

test('A → B → A: selección, diff, desplazamiento y borrador intactos; se confirma y publica solo lo revisado', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const { uno, dos, bare } = twins()
  await t.open(uno)
  await list('Sin preparar').getByRole('option', { name: /^largo\.txt/ }).click()
  await page.getByRole('button', { name: 'Preparar bloque' }).first().click()
  await expect(list('Preparados').getByRole('option')).toHaveCount(1)
  await subject().fill('feat: solo el cinco')
  await list('Sin preparar').getByRole('option', { name: /^largo\.txt/ }).click()
  await expect.poll(code).toContain('120 de uno')
  await expect(page.getByRole('checkbox', { name: /Elegir el bloque/ })).toHaveCount(2)
  await page.getByRole('checkbox', { name: 'Elegir el bloque 2' }).click()
  await expect(page.getByText('1 bloque elegido')).toBeVisible()
  await t.resize({ width: 1366, height: 620 })
  await diffScroll(140); await expect.poll(() => diffScroll()).toBe(140)

  await t.open(dos)
  // Mismo nombre de carpeta: las dos pestañas dicen de dónde es cada una.
  await expect(t.tab('uno/tienda')).toBeVisible()
  await expect(t.tab('dos/tienda')).toHaveAttribute('aria-selected', 'true')
  await expect(subject()).toHaveValue('')
  await expect.poll(code).toContain('cinco de dos')
  await subject().fill('mensaje de dos')
  const before = [t.git(dos, 'for-each-ref'), t.git(dos, 'status', '--porcelain'), t.git(dos, 'rev-parse', 'HEAD')].join()
  await page.getByRole('button', { name: /^feat\/a/ }).dragTo(page.getByRole('button', { name: /^feat\/b/ }))
  await page.getByRole('menuitem', { name: 'Comparar' }).click()
  await expect(page.getByRole('region', { name: 'Qué aporta feat/a a feat/b' })).toBeVisible()
  await expect(page.getByText('Chocaría en 1 archivo')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Dónde chocaría' })).toContainText('sesenta de otra forma')
  await page.waitForTimeout(300); await page.screenshot({ path: join(shots, '12-pestanas-comparar.png') })
  expect([t.git(dos, 'for-each-ref'), t.git(dos, 'status', '--porcelain'), t.git(dos, 'rev-parse', 'HEAD')].join()).toBe(before)

  await page.keyboard.press('Control+Tab')
  await expect(t.tab('uno/tienda')).toHaveAttribute('aria-selected', 'true')
  await expect(subject()).toHaveValue('feat: solo el cinco')
  await expect(list('Sin preparar').getByRole('option', { name: /^largo\.txt/ })).toHaveAttribute('aria-selected', 'true')
  await expect.poll(code).toContain('120 de uno')
  await expect.poll(() => diffScroll()).toBe(140)
  await expect(page.getByRole('checkbox', { name: 'Elegir el bloque 2' })).toBeChecked()
  await page.screenshot({ path: join(shots, '13-vuelta-a-la-primera.png') })

  await page.getByRole('button', { name: 'Confirmar 1 archivo en main' }).click()
  await expect(page.getByText(/Commit \w{8} creado en main/)).toBeVisible()
  expect(t.git(uno, 'show', 'HEAD:largo.txt')).toBe(lines(160, { 5: 'cinco de uno' }))
  const reviewed = t.git(uno, 'rev-parse', 'HEAD').trim()
  await page.getByRole('button', { name: /^Push/ }).click()
  await expect(page.getByRole('dialog').getByText(reviewed.slice(0, 8)).first()).toBeVisible()
  await page.getByRole('button', { name: 'Enviar a origin/main' }).click()
  await expect(page.getByText('main publicada en origin')).toBeVisible()
  expect(t.git(bare, 'rev-parse', 'refs/heads/main').trim()).toBe(reviewed)

  await page.keyboard.press('Control+Shift+Tab')
  await expect(page.getByRole('region', { name: 'Qué aporta feat/a a feat/b' })).toBeVisible()
  await page.keyboard.press('Control+2')
  await expect(subject()).toHaveValue('mensaje de dos')
  expect(t.git(dos, 'rev-list', '--count', 'HEAD').trim()).toBe('1')
  expect(t.console).toEqual([])
})

test('un diff y una sugerencia lentos de A no tocan B, y esperan en A', async () => {
  t.env['TRAMA_E2E_AI_DELAY'] = '1500'
  const page = await t.launch()
  const { uno, dos } = twins()
  // Un filtro `clean` lento, como el de LFS: Git tarda de verdad en calcular este diff.
  t.git(uno, 'config', 'filter.lento.clean', 'sleep 1.2; cat'); writeFileSync(join(uno, '.git/info/attributes'), 'solo.txt filter=lento\n'); writeFileSync(join(uno, 'solo.txt'), 'uno cambiado\n')
  t.git(dos, 'add', '-A')
  await t.open(dos); await t.open(uno)
  await list('Sin preparar').getByRole('option', { name: /^solo\.txt/ }).click()
  await page.waitForTimeout(150)
  await t.tab('dos/tienda').click()
  await list('Preparados').getByRole('option', { name: /^largo\.txt/ }).click()
  await expect.poll(code).toContain('cinco de dos')
  await page.waitForTimeout(1800)
  expect(await code()).toContain('cinco de dos'); expect(await code()).not.toContain('uno')
  await expect(page.getByRole('region', { name: 'Diferencia de largo.txt' })).toBeVisible()

  // La sugerencia se pide en B y se espera en A.
  await page.getByRole('button', { name: 'Ajustes' }).click()
  await page.getByRole('radio', { name: 'Anthropic', exact: true }).click()
  await page.getByLabel('Clave de API').fill('clave-ficticia-de-prueba-0001'); await page.getByRole('button', { name: 'Usar', exact: true }).click()
  await expect(page.getByText('Hay una clave en memoria', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Listo' }).click()
  await page.getByRole('button', { name: 'Sugerir mensaje con IA' }).click()
  await page.getByRole('button', { name: 'Enviar a Anthropic' }).click()
  // Con el diálogo abierto se puede ir a otro proyecto: el diálogo se queda en el suyo.
  await t.tab('uno/tienda').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Diferencia de solo.txt' })).toBeVisible()
  await expect.poll(code).toBe('uno\nuno cambiado')
  await subject().fill('escribo en uno mientras tanto')
  await expect(t.tab('dos/tienda')).toContainText('ha terminado algo', { timeout: 5000 })
  await expect(subject()).toHaveValue('escribo en uno mientras tanto')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await t.tab('dos/tienda').click()
  await expect(page.getByRole('dialog', { name: 'Propuesta de mensaje' })).toBeVisible()
  await page.getByRole('button', { name: 'Usar mensaje' }).click()
  await expect(subject()).toHaveValue('chore: actualiza el precio y renombra la guía')
  await page.keyboard.press('Control+Tab')
  await expect(subject()).toHaveValue('escribo en uno mientras tanto')
})

test('un envío lento sigue en su pestaña; Ctrl+W y cerrar la ventana protegen lo que se perdería', async () => {
  const page = await t.launch()
  const { uno, dos, bare } = twins()
  t.git(uno, 'commit', '-qam', 'para enviar')
  mkdirSync(join(uno, '.git/hooks'), { recursive: true }); writeFileSync(join(uno, '.git/hooks/pre-push'), '#!/bin/sh\nsleep 1.5\n'); chmodSync(join(uno, '.git/hooks/pre-push'), 0o755)
  await t.open(dos); await t.open(uno)
  await page.getByRole('button', { name: /^Push/ }).click()
  await page.getByRole('button', { name: 'Enviar a origin/main' }).click()
  await t.tab('dos/tienda').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await subject().fill('borrador de dos')
  // Intentar cerrar la que envía avisa de lo que pasaría.
  await page.locator('[data-close]').nth(1).click({ force: true })
  await expect(page.getByRole('dialog', { name: '¿Cerrar tienda?' })).toContainText('no sabrás si el remoto lo recibió')
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await expect(t.tab('uno/tienda')).toContainText('ha terminado algo', { timeout: 6000 })
  await expect(page.getByText('publicada en origin')).toHaveCount(0)
  expect(t.git(bare, 'rev-parse', 'refs/heads/main')).toBe(t.git(uno, 'rev-parse', 'HEAD'))
  await t.tab('uno/tienda').click()
  await expect(page.getByText('main publicada en origin')).toBeVisible()
  await page.keyboard.press('Control+2'); await subject().fill('borrador de uno')

  await t.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() })
  await expect(page.getByRole('dialog', { name: '¿Cerrar con 2 mensajes a medias?' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await page.keyboard.press('Control+w')
  await expect(page.getByRole('dialog', { name: '¿Cerrar tienda?' })).toContainText('mensaje de commit sin usar')
  await page.getByRole('button', { name: 'Cerrar y perderlo' }).click()
  await expect(subject()).toHaveValue('borrador de dos')
  // Con una sola pestaña el nombre ya no necesita la carpeta.
  await expect(t.tab('tienda')).toHaveCount(1)
  await page.keyboard.press('Control+w'); await page.getByRole('button', { name: 'Cerrar y perderlo' }).click()
  await expect(page.getByRole('button', { name: 'Abrir repositorio' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Recientes' })).toBeVisible()
  // Al reabrir no queda nada del borrador anterior.
  await page.getByRole('button', { name: /^tienda/ }).first().click(); await page.getByRole('tab', { name: /^Cambios/ }).click()
  await expect(subject()).toHaveValue('')
})

test('recientes y subcarpetas van a la pestaña abierta; dos worktrees son dos; una carpeta sustituida no hereda nada', async () => {
  const page = await t.launch()
  const { uno, dos } = twins()
  mkdirSync(join(uno, 'src')); const linked = join(t.base, 'tienda-enlazada'); t.git(uno, 'worktree', 'add', '-q', '-b', 'otra', linked)
  await t.open(uno); await t.open(dos); await t.open(linked)
  await expect(page.getByRole('tablist', { name: 'Proyectos abiertos' }).getByRole('tab')).toHaveCount(3)
  await t.answerFolder(join(uno, 'src')); await page.keyboard.press('Control+o')
  await expect(t.tab('uno/tienda')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tablist', { name: 'Proyectos abiertos' }).getByRole('tab')).toHaveCount(3)
  // Los dos worktrees escriben en el mismo repositorio, cada uno en su rama.
  await subject().fill('en main'); await list('Sin preparar').getByRole('option', { name: /^largo/ }).dblclick(); await page.getByRole('button', { name: 'Confirmar 1 archivo en main' }).click()
  await expect(page.getByText(/creado en main/)).toBeVisible()
  writeFileSync(join(linked, 'nuevo.txt'), 'x\n'); await t.tab('tienda-enlazada').click(); await page.keyboard.press('Control+2')
  await expect(page.getByText('worktree enlazado')).toBeVisible()
  await list('Sin preparar').getByRole('option', { name: /^nuevo/ }).dblclick(); await subject().fill('en otra'); await page.getByRole('button', { name: 'Confirmar 1 archivo en otra' }).click()
  await expect(page.getByText(/creado en otra/)).toBeVisible()
  expect(t.git(uno, 'log', '-1', '--format=%s', 'main').trim()).toBe('en main'); expect(t.git(uno, 'log', '-1', '--format=%s', 'otra').trim()).toBe('en otra')

  await t.tab('dos/tienda').click(); await subject().fill('de la carpeta vieja'); await t.tab('uno/tienda').click()
  // En Windows una carpeta no se puede renombrar mientras un proceso trabaja en ella: Trama tiene que soltarla sola.
  await expect.poll(() => { try { renameSync(dos, `${dos}-antes`); return 'libre' } catch (error) { return (error as { code?: string }).code } }).toBe('libre'); mkdirSync(dos); t.git(dos, 'init', '-q'); writeFileSync(join(dos, 'ajeno.txt'), 'x\n')
  await t.tab('dos/tienda').click()
  await expect(page.getByText(/hay ahora otra carpeta u otro repositorio/)).toBeVisible()
  await page.getByRole('button', { name: 'Cerrar y volver a abrir' }).click()
  await page.getByRole('button', { name: 'Confiar y abrir' }).click()
  await expect(list('Sin preparar').getByRole('option', { name: /^ajeno\.txt/ })).toBeVisible()
  await expect(subject()).toHaveValue('')
})

test('el mensaje de una rama no se arrastra a otra, y al volver se cuenta lo que cambió fuera', async () => {
  const page = await t.launch()
  const { uno, dos } = twins()
  t.git(uno, 'stash'); t.git(uno, 'branch', 'feat/x')
  await t.open(dos); await t.open(uno)
  await page.keyboard.press('Control+2')
  await subject().fill('empezado en main')
  await page.getByRole('button', { name: /^feat\/x/ }).dblclick()
  await expect(page.getByText('Ahora estás en feat/x')).toBeVisible()
  await page.keyboard.press('Control+2')
  await expect(subject()).toHaveValue('')
  await expect(page.getByText(/mensaje a medias de main/)).toBeVisible()
  await page.getByRole('button', { name: 'Traerlo a esta rama' }).click()
  await expect(subject()).toHaveValue('empezado en main')
  await t.tab('dos/tienda').click()
  writeFileSync(join(uno, 'fuera.txt'), 'x\n'); t.git(uno, 'add', 'fuera.txt'); t.git(uno, 'commit', '-qm', 'hecho en otra ventana'); writeFileSync(join(uno, 'solo.txt'), 'tocado\n')
  await t.tab('uno/tienda').click()
  await expect(page.getByText('Mientras estabas en tienda, feat/x se ha movido y un archivo es distinto.')).toBeVisible()
  await page.getByRole('button', { name: 'Ver qué ha entrado' }).click()
  await expect(page.getByRole('button', { name: /^hecho en otra ventana/ })).toBeVisible()
  await expect(page.getByRole('listbox', { name: 'Archivos de la comparación' }).getByRole('option', { name: /^fuera\.txt/ })).toBeVisible()
})

test('una baja preparada y el archivo recreado: dos filas, dos diffs y una explicación', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'ruta'); mkdirSync(d); t.git(d, 'init', '-q'); writeFileSync(join(d, 'f.txt'), 'abc\n'); writeFileSync(join(d, 'mm.txt'), '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base')
  unlinkSync(join(d, 'f.txt')); t.git(d, 'add', '-A'); writeFileSync(join(d, 'f.txt'), 'xyz\n')
  writeFileSync(join(d, 'mm.txt'), '2\n'); t.git(d, 'add', 'mm.txt'); writeFileSync(join(d, 'mm.txt'), '3\n')
  await t.open(d)
  await expect(page.getByRole('tab', { name: 'Cambios 2' })).toBeVisible()
  // Un clon corriente no lleva pie. Que los números de las listas no sumen lo mismo se explica en la propia vista.
  await expect(page.getByRole('contentinfo')).toHaveCount(0); await page.getByRole('tab', { name: 'Cambios 2' }).hover(); await expect(page.getByRole('tooltip')).toContainText('2 aparecen en las dos listas')
  await list('Preparados').getByRole('option', { name: /^f\.txt.*recreado en el disco/ }).click()
  await expect.poll(code).toBe('abc')
  await expect(page.getByText('Eliminación preparada · Archivo en disco')).toBeVisible()
  await list('Sin preparar').getByRole('option', { name: /^f\.txt.*sustituye a una eliminación/ }).click()
  await expect.poll(code).toBe('xyz')
  await page.screenshot({ path: join(shots, '14-una-ruta-dos-estados.png') })
  await list('Sin preparar').getByRole('option', { name: /^mm\.txt/ }).click(); await expect.poll(code).toBe('2\n3')
  await page.getByRole('button', { name: 'Preparado', exact: true }).click(); await expect.poll(code).toBe('1\n2')
  // Selección múltiple: las dos apariciones a la vez.
  await list('Sin preparar').getByRole('option', { name: /^f\.txt/ }).dblclick()
  await expect(page.getByText('Archivo preparado. Sustituye a la eliminación que estaba preparada')).toBeVisible()
  expect(t.git(d, 'status', '--short')).toBe('M  f.txt\nMM mm.txt\n')
  await page.getByRole('button', { name: 'Deshacer' }).click()
  await expect.poll(() => t.git(d, 'status', '--short')).toBe('D  f.txt\nMM mm.txt\n?? f.txt\n'); await t.idle()
  await list('Preparados').getByRole('option', { name: /^f\.txt/ }).dblclick()
  await expect.poll(() => t.git(d, 'status', '--short')).toBe(' M f.txt\nMM mm.txt\n')
  expect(t.git(d, 'show', ':f.txt')).toBe('abc\n')
  expect(existsSync(join(d, '.git/index.lock'))).toBe(false)
})
