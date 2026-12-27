import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** Volver atrás: deshacer, revertir y limpiar ramas, con la aplicación real y repositorios temporales. */
let t: TramaApp
let d: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { writeFileSync(join(d, file), text) }
const read = (file: string): string => readFileSync(join(d, file), 'utf8')
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return head() }
const head = (ref = 'HEAD'): string => t.git(d, 'rev-parse', ref).trim()
const status = (): string => t.git(d, 'status', '--porcelain').trimEnd()
const heads = (): string[] => t.git(d, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads').trim().split('\n')
function init(): void { d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false') }
const dialog = (name: string) => t.page.getByRole('dialog', { name, exact: true })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }
async function inHistory(subject: RegExp, item: string): Promise<void> { await t.page.getByRole('tab', { name: 'Historial' }).click(); await t.page.getByRole('option', { name: subject }).click({ button: 'right' }); await t.page.getByRole('menuitem', { name: item }).click() }

test('deshacer el último commit deja sus cambios donde se diga, devuelve el mensaje y se puede recuperar', async () => {
  init(); put('precio.ts', 'export const precio = 1\n'); put('iva.ts', 'export const iva = 7\n'); const base = all('base'); t.git(d, 'switch', '-qc', 'feat/precios')
  put('precio.ts', 'export const precio = 2\n'); put('oferta.ts', 'export const oferta = true\n'); const old = all('sube el precio\n\nY abre la oferta.'); put('iva.ts', 'export const iva = 21\n'); t.git(d, 'add', 'iva.ts')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.getByRole('button', { name: 'Más sobre el commit' }).click(); await page.getByRole('menuitem', { name: 'Deshacer el último commit…' }).click(); const ask = dialog('Deshacer el último commit')
  await expect(ask).toContainText('sube el precio'); await expect(ask).toContainText(`La rama vuelve a${base.slice(0, 8)}base`); await expect(ask.getByRole('list', { name: 'Archivos del commit que se deshace' }).getByRole('listitem')).toHaveCount(2); await expect(ask.getByRole('radio', { name: /Dejar los cambios preparados/ })).toBeChecked(); await expect(ask).toContainText('Lo que ya estaba preparado (1 archivo) sigue igual')
  await page.waitForTimeout(250); await t.axe('deshacer el último commit'); await page.screenshot({ path: join(shots, '65-deshacer-commit.png') })
  await ask.getByRole('radio', { name: /Dejarlos sin preparar/ }).click(); await ask.getByRole('button', { name: 'Deshacer el commit en feat/precios' }).click(); await expect(page.getByText(`Commit deshecho: feat/precios vuelve a ${base.slice(0, 8)}`)).toBeVisible(); await t.idle()
  expect(head()).toBe(base); expect(status().split('\n').sort()).toEqual([' M iva.ts', ' M precio.ts', '?? oferta.ts']); expect(read('precio.ts')).toBe('export const precio = 2\n')
  // El mensaje está otra vez en el editor: se vuelve a confirmar sin escribirlo.
  const form = page.getByRole('form', { name: 'Commit' }); await expect(form.getByLabel('Asunto del commit')).toHaveValue('sube el precio'); await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '66-commit-deshecho.png') })
  await palette('puntos de recup'); const points = dialog('Puntos de recuperación'); await expect(points.getByRole('listitem')).toContainText(`Se deshizo el último commit de feat/precios, ahora. La rama volvió a ${base.slice(0, 8)}.`); await points.getByRole('button', { name: 'Abrir en otra rama…' }).click()
  await dialog('Crear rama').getByRole('button', { name: 'Crear rama' }).click(); await expect.poll(() => t.git(d, 'for-each-ref', '--format=%(objectname)', 'refs/heads/rescate').trim()).toBe(old); await t.idle()
  t.git(d, 'add', 'precio.ts', 'oferta.ts'); await palette('releer'); await t.idle(); await form.getByRole('button', { name: /^Confirmar/ }).click(); await expect(page.getByText(/^Commit [0-9a-f]{8} creado/)).toBeVisible(); await t.idle(); expect(t.git(d, 'log', '-1', '--format=%B').trim()).toBe('sube el precio\n\nY abre la oferta.')
  // Con todo limpio, dejarlos preparados es justo lo que había dentro. Lo que se esté escribiendo no se pisa.
  await form.getByLabel('Asunto del commit').fill('a medias'); await palette('deshacer el'); await ask.getByRole('radio', { name: /Dejar los cambios preparados/ }).click(); await ask.getByRole('button', { name: /^Deshacer el commit/ }).click(); await expect(page.getByText('el editor conserva lo que ya tenías escrito')).toBeVisible(); await t.idle()
  expect(status().split('\n').sort()).toEqual([' M iva.ts', 'A  oferta.ts', 'M  precio.ts']); await expect(form.getByLabel('Asunto del commit')).toHaveValue('a medias'); expect(t.console).toEqual([])
})

test('lo publicado no se deshace, se revierte: se ve antes cómo queda cada archivo', async () => {
  init(); put('precio.ts', Array.from({ length: 12 }, (_, i) => `export const p${i} = ${i}\n`).join('')); all('base'); put('precio.ts', read('precio.ts').replace('p2 = 2', 'p2 = 200')); put('oferta.ts', 'export const oferta = true\n'); const bad = all('abre la oferta'); put('precio.ts', read('precio.ts').replace('p10 = 10', 'p10 = 11')); all('ajusta p10')
  const bare = join(t.base, 'o.git'); t.git(t.base, 'init', '-q', '--bare', bare); t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-qu', 'origin', 'main')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await inHistory(/ajusta p10/, 'Deshacer este commit…'); const no = dialog('Deshacer el último commit'); await expect(no).toContainText('main está protegida'); await expect(no).toContainText('Ya está publicado en origin/main'); await expect(no.getByRole('button', { name: /^Deshacer/ })).toHaveCount(0)
  await no.getByRole('button', { name: 'Revertir este commit…' }).click(); const ask = dialog('Revertir un commit'); await expect(ask).toContainText('ajusta p10'); await ask.getByRole('button', { name: 'Cancelar' }).click()
  await inHistory(/abre la oferta/, 'Revertir con otro commit…'); await expect(ask).toContainText('Sin conflictos'); await expect(ask.getByRole('option')).toHaveCount(2); await expect(ask.getByLabel('Mensaje del commit')).toHaveValue(`Revert "abre la oferta"\n\nThis reverts commit ${bad}.`)
  await ask.getByRole('option', { name: /precio\.ts/ }).click(); await expect.poll(async () => (await ask.locator('diffs-container [data-line]').allInnerTexts()).join('')).toContain('p2 = 200'); await page.waitForTimeout(250); await t.axe('revertir'); await page.screenshot({ path: join(shots, '67-revertir.png') })
  // Con algo sin confirmar se enseña igual, pero no se empieza.
  put('suelto.ts', '1\n'); await expect(ask).toContainText('Hay cambios sin confirmar', { timeout: 15_000 }); await expect(ask.getByRole('button', { name: 'Revertir en main' })).toBeDisabled(); t.git(d, 'clean', '-fq'); await expect(ask.getByRole('button', { name: 'Revertir en main' })).toBeEnabled({ timeout: 15_000 })
  await ask.getByLabel('Mensaje del commit').fill('cierra la oferta'); await ask.getByRole('button', { name: 'Revertir en main' }).click(); await expect(page.getByText(`Revertido ${bad.slice(0, 8)} en main`)).toBeVisible(); await t.idle()
  expect(t.git(d, 'log', '-1', '--format=%s').trim()).toBe('cierra la oferta'); expect(t.git(d, 'show', '--format=', '--name-status', 'HEAD').trim()).toBe('D\toferta.ts\nM\tprecio.ts'); expect(read('precio.ts')).toContain('p10 = 11'); expect(status()).toBe('')
  await inHistory(/abre la oferta/, 'Revertir con otro commit…'); await expect(ask).toContainText('no queda nada que revertir'); expect(t.console).toEqual([])
})

test('una reversión con conflictos se resuelve en Cambios, se termina o se aborta', async () => {
  init(); put('precio.ts', 'export const precio = 1\n'); all('base'); put('precio.ts', 'export const precio = 2\n'); const bad = all('sube el precio'); put('precio.ts', 'export const precio = 3\n'); all('lo sube más'); const before = head()
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const ask = dialog('Revertir un commit'); const start = async (): Promise<void> => { await inHistory(/^(?!.*más).*sube el precio/, 'Revertir con otro commit…'); await expect(ask).toContainText('1 conflicto previsto'); await ask.getByLabel('Mensaje del commit').fill('vuelve al precio de antes'); await ask.getByRole('button', { name: 'Empezar a revertir en main' }).click() }
  await start(); const conflict = page.getByRole('region', { name: 'Conflicto en precio.ts' }); await expect(conflict).toContainText('Revertido, como antes de'); await expect(conflict).toContainText('Base, como lo dejó el commit que se revierte'); await expect(page.getByRole('form', { name: 'Terminar la reversión' })).toContainText('Reversión en curso · 1 conflicto'); await expect(page.getByLabel('Mensaje de la reversión')).toHaveValue('vuelve al precio de antes')
  await page.waitForTimeout(250); await t.axe('reversión con conflictos'); await page.screenshot({ path: join(shots, '68-reversion-con-conflictos.png') })
  await page.getByRole('button', { name: 'Abortar reversión…' }).click(); const abort = page.getByRole('dialog', { name: `¿Abortar la reversión de ${bad.slice(0, 8)}?` }); await abort.getByRole('button', { name: 'Abortar reversión' }).click(); await expect(page.getByText('Reversión abortada. main está como antes de empezarla.')).toBeVisible(); await t.idle(); expect(head()).toBe(before); expect(status()).toBe('')
  await start(); await conflict.getByRole('radio', { name: 'Revertido', exact: true }).click(); await conflict.getByRole('button', { name: 'Guardar en el disco' }).click(); await conflict.getByRole('button', { name: 'Marcar como resuelto' }).click(); await page.getByRole('button', { name: 'Terminar la reversión en main' }).click(); await expect(page.getByText(/Reversión terminada en main/)).toBeVisible(); await t.idle()
  expect(t.git(d, 'log', '-1', '--format=%s').trim()).toBe('vuelve al precio de antes'); expect(read('precio.ts')).toBe('export const precio = 1\n'); expect(status()).toBe(''); expect(t.console).toEqual([])
})

test('al revertir una fusión hay que elegir qué se conserva', async () => {
  init(); put('a.ts', '1\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/informes'); put('informes.ts', '1\n'); all('añade los informes'); t.git(d, 'switch', '-q', 'main'); put('b.ts', '1\n'); all('otra cosa en main'); t.git(d, 'merge', '-q', '--no-ff', '-m', 'Merge de informes', 'feat/informes')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await inHistory(/Merge de informes/, 'Revertir con otro commit…'); const ask = dialog('Revertir un commit'); await expect(ask).toContainText('Es un commit de fusión'); const go = ask.getByRole('button', { name: 'Revertir en main' }); await expect(go).toBeDisabled(); await expect(ask.getByRole('radio', { checked: true })).toHaveCount(0)
  await ask.getByRole('radio', { name: /La rama que se fusionó/ }).click(); await expect(ask.getByRole('option')).toHaveText([/b\.ts/]); await ask.getByRole('radio', { name: /La rama que recibió la fusión/ }).click(); await expect(ask.getByRole('option')).toHaveText([/informes\.ts/]); await expect(ask).toContainText('habrá que revertir esta reversión')
  await page.waitForTimeout(250); await t.axe('revertir una fusión'); await page.screenshot({ path: join(shots, '69-revertir-fusion.png') }); await go.click(); await expect(page.getByText(/^Revertido/)).toBeVisible(); await t.idle(); expect(t.git(d, 'ls-files').trim()).toBe('a.ts\nb.ts'); expect(t.console).toEqual([])
})

test('limpiar ramas borra las elegidas, explica las que se quedan y las devuelve con su nombre', async () => {
  init(); put('a.ts', '1\n'); all('base'); const branch = (name: string, file: string, merge: boolean): string => { t.git(d, 'switch', '-qc', name, 'main'); put(file, `${name}\n`); const oid = all(`hace ${name}`); t.git(d, 'switch', '-q', 'main'); if (merge) t.git(d, 'merge', '-q', '--no-ff', '-m', `Merge de ${name}`, name); return oid }
  const oid = branch('feat/informes', 'informes.ts', true); branch('feat/exportar', 'exportar.ts', true); branch('fix/redondeo', 'redondeo.ts', true); branch('feat/a-medias', 'medias.ts', false); t.git(d, 'worktree', 'add', '-q', join(t.base, 'aparte'), 'fix/redondeo'); t.git(d, 'branch', 'nueva')
  const bare = join(t.base, 'o.git'); t.git(t.base, 'init', '-q', '--bare', bare); t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-qu', 'origin', 'feat/informes', 'feat/a-medias'); t.git(bare, 'update-ref', '-d', 'refs/heads/feat/informes'); t.git(bare, 'update-ref', '-d', 'refs/heads/feat/a-medias'); t.git(d, 'fetch', '-q', '--prune')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const refs = page.getByRole('navigation', { name: 'Referencias' }); const clean = dialog('Limpiar ramas'); const list = clean.getByRole('list', { name: 'Ramas que se pueden borrar' })
  await refs.getByRole('button', { name: 'Limpiar ramas' }).click(); await expect(list.getByRole('listitem')).toHaveCount(3); await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(0); await expect(clean.getByRole('button', { name: 'Borrar', exact: true })).toBeDisabled()
  await expect(list.getByRole('listitem').filter({ hasText: 'feat/informes' })).toContainText('remota borrada'); await expect(list.getByRole('listitem').filter({ hasText: 'nueva' })).toContainText('Sin commits propios')
  await clean.getByText('3 ramas se quedan').click(); const kept = clean.getByRole('list', { name: 'Ramas que se quedan' }); await expect(kept.getByRole('listitem').filter({ hasText: 'feat/a-medias' })).toContainText('Tiene un commit que no está en main'); await expect(kept.getByRole('listitem').filter({ hasText: 'fix/redondeo' })).toContainText('Abierta en otro worktree')
  await list.getByRole('checkbox', { name: 'Borrar feat/informes' }).click(); await list.getByRole('checkbox', { name: 'Borrar feat/exportar' }).click(); await page.waitForTimeout(250); await t.axe('limpiar ramas'); await page.screenshot({ path: join(shots, '70-limpiar-ramas.png') })
  await clean.getByRole('button', { name: 'Borrar 2 ramas locales' }).click(); await expect(page.getByText('2 ramas locales borradas')).toBeVisible(); await t.idle(); expect(heads()).toEqual(['feat/a-medias', 'fix/redondeo', 'main', 'nueva'])
  await page.getByRole('button', { name: 'Recuperar…' }).click(); const points = dialog('Puntos de recuperación'); await expect(points.getByRole('listitem')).toHaveCount(2); await points.getByRole('listitem').filter({ hasText: 'Se borró la rama feat/informes' }).getByRole('button', { name: 'Recuperar la rama…' }).click(); const create = dialog('Crear rama'); await expect(create.getByLabel('Nombre')).toHaveValue('feat/informes'); await create.getByRole('button', { name: 'Crear rama' }).click(); await expect.poll(heads).toContain('feat/informes'); expect(head('feat/informes')).toBe(oid); await t.idle()
  // Desde una rama concreta: se abre con ella, y si no se puede se dice por qué.
  await refs.getByRole('button', { name: /a-medias/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Borrar esta rama…' }).click(); await expect(clean).toContainText('feat/a-medias se queda. Tiene un commit que no está en main.'); expect(heads()).toContain('feat/a-medias'); await clean.getByRole('button', { name: 'Cancelar' }).click()
  await refs.getByRole('button', { name: /^nueva/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Borrar esta rama…' }).click(); await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(1); await clean.getByRole('button', { name: 'Borrar 1 rama local' }).click(); await expect(page.getByText('Rama local nueva borrada')).toBeVisible(); expect(t.console).toEqual([])
})
