import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, root, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp
let d: string
/** El auxiliar es de mentira, pero es un proceso aparte que habla el protocolo de verdad. */
const model = (extra: Record<string, string> = {}): void => { Object.assign(t.env, { TRAMA_E2E_NODE: process.execPath, TRAMA_E2E_IA: join(root, 'tests/fixtures/ia-falsa.mjs'), TRAMA_IA_REGISTRO: join(t.base, 'ia.log'), ...extra }) }
const log = (): Record<string, unknown>[] => (existsSync(join(t.base, 'ia.log')) ? readFileSync(join(t.base, 'ia.log'), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as Record<string, unknown>) : [])
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const put = (f: string, text: string): void => { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), text) }
const stars = (page: Page): Promise<void> => page.getByRole('button', { name: 'Sugerir mensaje con IA' }).click()
const subject = (): ReturnType<Page['getByLabel']> => t.page.getByLabel('Asunto del commit')
test.beforeEach(() => { t = new TramaApp(); d = join(t.base, 'telas'); mkdirSync(d); t.git(d, 'init', '-q'); put('src/precio.ts', 'export const precio = 1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base') })
test.afterEach(async () => { await t.close(); t.dispose() })
/** HEAD dice 1, el índice 2 y el disco 3. */
const prices = (): void => { put('src/precio.ts', 'export const precio = 2\n'); t.git(d, 'add', '-A'); put('src/precio.ts', 'export const precio = 3\n'); put('nuevo.ts', 'export const otro = 9\n') }

test('recién instalada: las estrellas proponen un mensaje fiel a lo preparado, sin cuenta ni ajustes, y nada se confirma solo', async () => {
  model({ TRAMA_E2E_AI_DELAY: '700' }); prices(); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const head = t.git(d, 'rev-parse', 'HEAD')
  await stars(page); const dialog = page.getByRole('dialog', { name: 'Propuesta de mensaje' })
  await expect(dialog.getByText('Local · sin conexión')).toBeVisible(); await expect(dialog.getByRole('status')).toHaveText(/Cargando modelo…|Generando…/); await expect(dialog.getByRole('status')).toHaveText('Generando…')
  await expect(dialog.getByRole('group', { name: 'Propuesta' })).toHaveText('fix: ajusta el precio de 1 a 2')
  await dialog.getByText('Lo que ha leído el modelo').click(); const seen = await dialog.getByLabel('Lo que ha leído el modelo').innerText(); expect(seen).toContain('+export const precio = 2'); expect(seen).not.toMatch(/precio = 3|nuevo\.ts/)
  await t.axe('propuesta local'); await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '44-propuesta-commit.png') })
  // En inglés, sin salir. El idioma se recuerda.
  await dialog.getByRole('radio', { name: 'Inglés' }).click(); await expect(dialog.getByRole('group', { name: 'Propuesta' })).toHaveText('fix: change the price from 1 to 2')
  await dialog.getByRole('radio', { name: 'Español' }).click(); await expect(dialog.getByRole('group', { name: 'Propuesta' })).toHaveText('fix: ajusta el precio de 1 a 2')
  await dialog.getByRole('button', { name: 'Usar mensaje' }).click(); await expect(subject()).toHaveValue('fix: ajusta el precio de 1 a 2'); expect(t.git(d, 'rev-parse', 'HEAD')).toBe(head)
  await subject().fill('fix: el precio pasa a 2'); await page.getByRole('button', { name: 'Confirmar 1 archivo en main' }).click(); await expect(page.getByText(/creado en main/)).toBeVisible()
  expect(t.git(d, 'show', 'HEAD:src/precio.ts')).toBe('export const precio = 2\n')
  const pid = log().find((m) => m['event'] === 'start')!['pid'] as number; expect(log().filter((m) => m['event'] === 'start')).toHaveLength(1); expect(alive(pid)).toBe(true)
  await t.close(); await expect.poll(() => alive(pid)).toBe(false); expect(t.console).toEqual([])
})

test('respeta lo escrito, se cancela, y si lo preparado cambia no deja usar la propuesta', async () => {
  model({ TRAMA_E2E_AI_DELAY: '900' }); prices(); const page = await t.launch(); await t.open(d); await subject().fill('mi mensaje')
  await stars(page); const dialog = page.getByRole('dialog', { name: 'Propuesta de mensaje' }); await expect(dialog.getByRole('status')).toHaveText('Generando…'); await dialog.getByRole('button', { name: 'Cancelar' }).click()
  await expect(dialog).toHaveCount(0); await expect(subject()).toHaveValue('mi mensaje'); await expect.poll(() => log().some((m) => m['op'] === 'cancel')).toBe(true)
  await stars(page); await expect(dialog.getByText('Si la usas, sustituirá lo que tienes escrito.')).toBeVisible()
  // Otro programa prepara la versión del disco con la propuesta delante.
  t.git(d, 'add', 'src/precio.ts'); await expect(dialog.getByText(/ya no lo describe/)).toBeVisible({ timeout: 15_000 }); await expect(dialog.getByRole('button', { name: 'Usar mensaje' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Pedir otra' }).click(); await expect(dialog.getByRole('group', { name: 'Propuesta' })).toHaveText('fix: ajusta el precio de 1 a 3')
  await dialog.getByRole('button', { name: 'Descartar' }).click(); await expect(subject()).toHaveValue('mi mensaje'); expect(t.console).toEqual([])
})

test('sigue en su pestaña mientras se trabaja en otra, y cerrar la pestaña la cancela', async () => {
  model({ TRAMA_E2E_AI_DELAY: '1500' }); prices(); const page = await t.launch(); const other = t.demo(); await t.open(other); await t.open(d)
  await stars(page); await expect(page.getByRole('status').filter({ hasText: 'Generando…' })).toBeVisible(); await t.tab('demo con espacios').click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(t.tab('telas')).toContainText('ha terminado algo', { timeout: 8000 }); await expect(subject()).toHaveValue(''); await t.tab('telas').click(); await expect(page.getByRole('group', { name: 'Propuesta' })).toHaveText('fix: ajusta el precio de 1 a 2')
  await page.getByRole('button', { name: 'Pedir otra' }).or(page.getByRole('button', { name: 'Descartar' })).click(); await stars(page); await expect(page.getByRole('status').filter({ hasText: 'Generando…' })).toBeVisible()
  const cancels = (): number => log().filter((m) => m['op'] === 'cancel').length; const before = cancels(); await page.locator('[data-close]').nth(1).click({ force: true }); await expect.poll(cancels).toBe(before + 1)
})

test('sin el modelo se explica y no se ofrece la nube como si nada', async () => {
  prices(); const page = await t.launch(); await t.open(d); await stars(page)
  const dialog = page.getByRole('dialog', { name: 'Propuesta de mensaje' }); await expect(dialog.getByRole('alert')).toContainText('no lleva el modelo local'); await expect(dialog.getByRole('button', { name: /Anthropic/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).last().click(); await page.getByRole('button', { name: 'Ajustes' }).click(); await expect(page.getByText('Esta copia de Trama no lleva el modelo local.')).toBeVisible()
})

test('título y descripción de una PR sin red ni GitHub CLI, respetando lo escrito', async () => {
  model({ TRAMA_E2E_AI_DELAY: '500' }); t.git(d, 'remote', 'add', 'origin', 'https://github.com/acme/telas.git')
  t.git(d, 'switch', '-qc', 'feature/busqueda'); put('src/buscar.ts', 'export const buscar = (q: string) => q\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'feat: busca por nombre'); put('src/indice.ts', 'export const indice = []\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'feat: indexa las telas'); t.git(d, 'switch', '-q', 'main'); prices()
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const branch = (name: string) => page.getByRole('navigation', { name: 'Referencias' }).getByRole('button', { name: new RegExp(`^${name}(\\s|$)`) })
  await branch('feature/busqueda').dragTo(branch('main')); await page.getByRole('menuitem', { name: 'Crear PR en GitHub…' }).click(); const dialog = page.getByRole('dialog', { name: 'Crear PR en GitHub' })
  const section = dialog.getByRole('region', { name: 'Propuesta del modelo local' }); await expect(section).toContainText('No consulta GitHub ni publica nada.')
  await section.getByRole('button', { name: 'Proponer texto' }).click(); await expect(section.getByRole('status')).toHaveText('Generando…')
  await expect(section.getByRole('group', { name: 'Propuesta' })).toContainText('Indexa las telas'); await expect(section.getByRole('group', { name: 'Propuesta' })).toContainText('- busca por nombre')
  await t.axe('propuesta de PR'); await page.waitForTimeout(200); await section.scrollIntoViewIfNeeded(); await page.screenshot({ path: join(shots, '45-propuesta-pr.png') })
  await dialog.getByLabel('Título').fill('Lo mío'); await expect(section.getByText(/Has escrito mientras llegaba/)).toBeVisible(); await expect(dialog.getByLabel('Título')).toHaveValue('Lo mío')
  await section.getByRole('button', { name: 'Sustituir mi texto' }).click(); await expect(dialog.getByLabel('Título')).toHaveValue('Indexa las telas'); await expect(dialog.getByLabel('Descripción')).toHaveValue('## Qué cambia\n\n- busca por nombre')
  const read = JSON.stringify(log()); expect(read).not.toMatch(/precio = [23]|nuevo\.ts/); expect(t.console).toEqual([])
})
