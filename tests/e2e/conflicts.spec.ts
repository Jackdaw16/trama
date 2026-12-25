import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })

const PRICE = (a: string, b: string): string => ['export interface Linea { metros: number; codigo?: string }', '', '/** Precio por metro de catálogo, sin impuestos. */', a, 'export const minimo = 0.2', '', ...Array.from({ length: 14 }, (_, i) => `// nota de taller ${i + 1}`), '', 'export function total(l: Linea): number {', b, '}', ''].join('\n')

test('resolver una fusión de principio a fin sin que ningún paso arrastre al siguiente', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'tejidos'); mkdirSync(join(d, 'src'), { recursive: true }); t.git(d, 'init', '-q')
  const f = join(d, 'src/precio.ts')
  const commit = (message: string, text: string, other = 'base\n'): void => { writeFileSync(f, text); writeFileSync(join(d, 'src/otro.ts'), other); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message) }
  commit('base', PRICE('export const precio = 12.5', '  return l.metros * precio'))
  t.git(d, 'switch', '-q', '-c', 'feat/rollos'); commit('feat: precio de rollo', PRICE('export const precio = 11.9', '  return l.metros * (l.metros >= 50 ? precio * 0.9 : precio)'), 'suyo\n')
  t.git(d, 'switch', '-q', 'main'); commit('fix: redondea', PRICE('export const precio = 13.2', '  return Math.round(l.metros * precio * 100) / 100'))
  try { t.git(d, 'merge', 'feat/rollos') } catch { /* conflicto esperado */ }
  await t.open(d)
  await expect(page.getByRole('form', { name: 'Terminar la fusión' }).getByText('Fusión en curso · 1 conflicto')).toBeVisible()
  const one = page.getByRole('article', { name: 'Tramo 1 de 2' }); const two = page.getByRole('article', { name: 'Tramo 2 de 2' })
  await expect(one).toContainText('export const precio = 12.5')
  const step = page.getByRole('region', { name: 'Conflicto en src/precio.ts' }).getByRole('status')
  await expect(step).toHaveText('0 de 2 decididos')
  await expect(page.getByRole('button', { name: 'Faltan 2 tramos de precio.ts' })).toHaveAttribute('aria-disabled', 'true')
  const before = readFileSync(f, 'utf8')
  await one.getByRole('radio', { name: 'Actual' }).click()
  await two.getByRole('radio', { name: 'Entrante', exact: true }).click()
  await two.getByLabel(/Resultado de este tramo/).fill('  const bruto = l.metros * (l.metros >= 50 ? precio * 0.9 : precio)\n  return Math.round(bruto * 100) / 100')
  await expect(step).toHaveText('2 de 2 decididos · falta guardar'); await expect(page.getByRole('button', { name: 'Falta guardar precio.ts' })).toBeVisible()
  // Lo escrito a mano no se pierde por mirar otra opción ni por dejarlo para luego.
  await two.getByRole('radio', { name: 'Actual' }).click(); await two.getByRole('button', { name: 'Dejar pendiente' }).click()
  await expect(step).toHaveText('1 de 2 decididos'); await expect(page.getByRole('button', { name: 'Falta un tramo de precio.ts' })).toBeVisible()
  await two.getByRole('radio', { name: 'A mano' }).click()
  await expect(two.getByLabel(/Resultado de este tramo/)).toHaveValue(/const bruto/)
  await two.getByRole('radio', { name: 'A mano' }).focus(); await two.scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '19-conflicto.png') })
  await t.axe('conflicto')
  expect(readFileSync(f, 'utf8')).toBe(before)

  // Alguien edita el archivo mientras tanto: se avisa, no se pisa y las decisiones se conservan.
  writeFileSync(f, before.replace('// nota de taller 7', '// nota cambiada en el editor'))
  await page.getByRole('button', { name: 'Guardar en el disco' }).click()
  await expect(page.getByText(/ha cambiado en el disco|Otro programa ha cambiado este archivo/).first()).toBeVisible()
  expect(readFileSync(f, 'utf8')).toContain('<<<<<<<')
  await expect(step).toHaveText('2 de 2 decididos · falta guardar'); await expect(page.getByRole('button', { name: 'Falta guardar precio.ts' })).toBeVisible()
  await expect(async () => { await page.getByRole('button', { name: 'Guardar en el disco' }).click({ timeout: 500 }); await expect(page.getByRole('button', { name: 'Marcar como resuelto' })).toBeVisible({ timeout: 1500 }) }).toPass()
  expect(readFileSync(f, 'utf8')).toBe(PRICE('export const precio = 13.2', '  const bruto = l.metros * (l.metros >= 50 ? precio * 0.9 : precio)\n  return Math.round(bruto * 100) / 100').replace('// nota de taller 7', '// nota cambiada en el editor'))
  expect(t.git(d, 'ls-files', '-u')).not.toBe('')
  await expect(step).toHaveText('Guardado · falta marcar como resuelto'); await expect(page.getByRole('button', { name: 'Falta marcar precio.ts como resuelto' })).toBeVisible()
  await page.getByRole('button', { name: 'Marcar como resuelto', exact: true }).click()
  await expect(page.getByText('precio.ts marcado como resuelto. La fusión sigue sin terminar.')).toBeVisible()
  expect(t.git(d, 'ls-files', '-u')).toBe(''); expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true)
  expect(t.git(d, 'log', '-1', '--format=%s').trim()).toBe('fix: redondea')
  await expect(page.getByText('Listo para terminar la fusión')).toBeVisible()
  await expect(page.getByLabel('Mensaje de la fusión')).toHaveValue("Merge branch 'feat/rollos'")
  await expect(page.getByLabel('Diferencia de src/precio.ts').getByText('bruto').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retirar todo' })).toHaveCount(0)
  await page.screenshot({ path: join(shots, '20-fusion-lista.png') })
  await page.getByRole('button', { name: 'Terminar la fusión en main' }).click()
  await expect(page.getByText(/Fusión terminada en main/)).toBeVisible()
  expect(t.git(d, 'log', '-1', '--format=%P').trim().split(' ')).toEqual([t.git(d, 'rev-parse', 'HEAD~1').trim(), t.git(d, 'rev-parse', 'feat/rollos').trim()])
  await expect(page.getByText('No hay nada que confirmar')).toBeVisible()
  expect(t.console).toEqual([])
})

test('un borrado contra una modificación se explica y no ofrece botones que no sirven', async () => {
  const page = await t.launch()
  const d = join(t.base, 'borrado'); mkdirSync(d); t.git(d, 'init', '-q')
  writeFileSync(join(d, 'a.txt'), '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'uno'); t.git(d, 'switch', '-q', '-c', 'x'); t.git(d, 'rm', '-q', 'a.txt'); t.git(d, 'commit', '-qm', 'borra')
  t.git(d, 'switch', '-q', 'main'); writeFileSync(join(d, 'a.txt'), '2\n'); t.git(d, 'commit', '-qam', 'dos')
  try { t.git(d, 'merge', 'x') } catch { /* conflicto esperado */ }
  await t.open(d)
  await expect(page.getByText(/La rama entrante elimina o renombra este archivo/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Marcar como resuelto' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Guardar en el disco' })).toHaveCount(0)
})

test('dos tramos iguales con bases distintas: cada uno enseña la suya, también al guardar solo el primero', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'iguales'); mkdirSync(d); t.git(d, 'init', '-q'); const f = join(d, 'tarifa.txt')
  const text = (a: string, b: string): string => Array.from({ length: 44 }, (_, i) => (i === 4 ? a : i === 32 ? b : `tela ${i}`)).join('\n') + '\n'
  const commit = (m: string, a: string, b: string): void => { writeFileSync(f, text(a, b)); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', m) }
  commit('base', 'precio = 10', 'precio = 25'); t.git(d, 'switch', '-q', '-c', 'x'); commit('x', 'precio = 12', 'precio = 12'); t.git(d, 'switch', '-q', 'main'); commit('m', 'precio = 11', 'precio = 11')
  try { t.git(d, 'merge', 'x') } catch { /* conflicto esperado */ }
  await t.open(d)
  const one = page.getByRole('article', { name: 'Tramo 1 de 2' }); const two = page.getByRole('article', { name: 'Tramo 2 de 2' })
  await expect(one).toContainText('precio = 10'); await expect(two).toContainText('precio = 25'); await expect(two).not.toContainText('precio = 10')
  await one.getByRole('radio', { name: 'Actual' }).click(); await two.getByRole('radio', { name: 'Entrante', exact: true }).click()
  // Otra herramienta toca una línea cualquiera: cada decisión tiene que seguir en su tramo, aunque sean iguales.
  writeFileSync(f, readFileSync(f, 'utf8').replace('tela 40', 'tela cuarenta')); await page.keyboard.press('Control+r')
  await expect(page.getByText(/Se conservan tus decisiones/)).toBeVisible()
  await expect(one.getByRole('radio', { name: 'Actual' })).toBeChecked(); await expect(two.getByRole('radio', { name: 'Entrante', exact: true })).toBeChecked()
  await two.getByRole('button', { name: 'Dejar pendiente' }).click()
  await page.getByRole('button', { name: 'Guardar en el disco' }).click()
  const only = page.getByRole('article', { name: 'Tramo 1 de 1' })
  await expect(only).toBeVisible()
  // Con el contexto tocado por fuera y dos bases posibles, no se inventa ninguna.
  await expect(only).toContainText('Base no identificada'); await expect(only).not.toContainText('precio = 10')
  writeFileSync(f, readFileSync(f, 'utf8').replace('tela cuarenta', 'tela 40')); await page.keyboard.press('Control+r')
  await expect(only).toContainText('precio = 25'); await expect(only).not.toContainText('precio = 10')
  await only.scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '24-tramos-iguales.png') })
  await t.axe('tramos iguales')
  expect(t.console).toEqual([])
})

test('lo que otro programa prepara durante un hook no entra en el commit, y se dice', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'ajeno'); mkdirSync(d); t.git(d, 'init', '-q')
  for (const f of ['mío.txt', 'ajeno.txt']) writeFileSync(join(d, f), '1\n')
  t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base'); writeFileSync(join(d, 'mío.txt'), '2\n'); t.git(d, 'add', 'mío.txt')
  mkdirSync(join(d, '.git/hooks'), { recursive: true }); writeFileSync(join(d, '.git/hooks/pre-commit'), '#!/bin/sh\ntouch .git/en-marcha; while [ ! -f .git/sigue ]; do sleep 0.05; done\n', { mode: 0o755 })
  await t.open(d)
  await page.getByLabel('Asunto del commit').fill('solo lo mío'); await page.keyboard.press('Control+Enter')
  await expect.poll(() => existsSync(join(d, '.git/en-marcha'))).toBe(true)
  writeFileSync(join(d, 'ajeno.txt'), 'ajeno\n'); t.git(d, 'add', 'ajeno.txt'); writeFileSync(join(d, '.git/sigue'), '')
  await expect(page.getByText(/Otro programa ha cambiado el índice mientras confirmabas: ajeno.txt/)).toBeVisible()
  expect(t.git(d, '-c', 'core.quotePath=false', 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('mío.txt'); expect(t.git(d, 'diff', '--cached', '--name-only').trim()).toBe('ajeno.txt')
  await page.screenshot({ path: join(shots, '25-commit-con-ajeno.png') })
  expect(t.console).toEqual([])
})

test('un commit que acaba en otra rama no se anuncia como éxito y lleva hasta él', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'desviado'); mkdirSync(d); t.git(d, 'init', '-q'); const f = join(d, 'f.txt')
  writeFileSync(f, '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base'); t.git(d, 'branch', 'otra'); writeFileSync(f, '2\n'); t.git(d, 'add', 'f.txt')
  mkdirSync(join(d, '.git/hooks'), { recursive: true })
  const wait = (flag: string): string => `#!/bin/sh\ntouch .git/${flag}; while [ ! -f .git/${flag}-sigue ]; do sleep 0.05; done\n`
  writeFileSync(join(d, '.git/hooks/pre-commit'), wait('antes'), { mode: 0o755 }); writeFileSync(join(d, '.git/hooks/post-commit'), wait('fin'), { mode: 0o755 })
  await t.open(d)
  await page.getByLabel('Asunto del commit').fill('revisado para main'); await page.keyboard.press('Control+Enter')
  for (const [flag, branch] of [['antes', 'otra'], ['fin', 'main']] as const) {
    await expect.poll(() => existsSync(join(d, '.git', flag))).toBe(true); t.git(d, 'switch', '-q', branch); writeFileSync(join(d, `.git/${flag}-sigue`), '')
  }
  const oid = t.git(d, 'rev-parse', 'otra').trim()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText(`El commit ${oid.slice(0, 8)} existe, pero no está en main. Está en otra.`)
  await expect(page.getByText(/creado en main/)).toHaveCount(0)
  // El mensaje se conserva y nada invita a repetir: el índice está limpio.
  await expect(page.getByText('No hay nada que confirmar')).toBeVisible()
  await page.screenshot({ path: join(shots, '26-commit-en-otra-rama.png') })
  await t.axe('commit en otra rama')
  await alert.getByRole('button', { name: 'Ver en el historial' }).click()
  await expect(page.getByRole('option', { name: /revisado para main/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText(oid)).toBeVisible()
  await page.screenshot({ path: join(shots, '27-commit-en-otra-rama-historial.png') })
  expect(t.git(d, 'log', '--format=%s', 'main').trim()).toBe('base'); expect(t.git(d, 'log', '-1', '--format=%s', 'otra').trim()).toBe('revisado para main')
  expect(t.console).toEqual([])
})

test('dos versiones del mismo archivo a la vez: se dice cuál entró y cuál quedó', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'versiones'); mkdirSync(d); t.git(d, 'init', '-q'); const f = join(d, 'f.txt')
  writeFileSync(f, '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base'); writeFileSync(f, '2\n'); t.git(d, 'add', 'f.txt')
  mkdirSync(join(d, '.git/hooks'), { recursive: true }); writeFileSync(join(d, '.git/hooks/pre-commit'), '#!/bin/sh\ntouch .git/en-marcha; while [ ! -f .git/sigue ]; do sleep 0.05; done\n', { mode: 0o755 })
  await t.open(d)
  await page.getByLabel('Asunto del commit').fill('la dos'); await page.keyboard.press('Control+Enter')
  await expect.poll(() => existsSync(join(d, '.git/en-marcha'))).toBe(true); writeFileSync(f, '3\n'); t.git(d, 'add', 'f.txt'); writeFileSync(join(d, '.git/sigue'), '')
  await expect(page.getByText('Otro programa ha preparado otra versión mientras confirmabas: f.txt. El commit lleva la que revisaste; la nueva sigue en el índice, sin confirmar.')).toBeVisible()
  expect([t.git(d, 'show', 'HEAD:f.txt'), t.git(d, 'show', ':f.txt')]).toEqual(['2\n', '3\n'])
  await page.screenshot({ path: join(shots, '28-dos-versiones.png') })
})
