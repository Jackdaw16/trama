import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, shots } from './app'

/** Nombres, tags, series a medias y diagnóstico, con la aplicación real y repositorios temporales. */
let t: TramaApp
let d: string
let bare: string
test.beforeEach(() => { t = new TramaApp(); mkdirSync(shots, { recursive: true }) })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (file: string, text: string): void => { writeFileSync(join(d, file), text) }
const read = (file: string): string => readFileSync(join(d, file), 'utf8')
const head = (ref = 'HEAD'): string => t.git(d, 'rev-parse', ref).trim()
const all = (message: string): string => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message); return head() }
const tryGit = (...args: string[]): void => { try { t.git(d, ...args) } catch { /* Con conflictos termina con error, y es lo que se busca. */ } }
function init(): void { d = join(t.base, 'tienda'); mkdirSync(d); t.git(d, 'init', '-q'); t.git(d, 'config', 'core.autocrlf', 'false') }
function share(): void { bare = join(t.base, 'o.git'); t.git(t.base, 'init', '-q', '--bare', '-b', 'main', bare); t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-qu', 'origin', 'main'); t.git(d, 'remote', 'set-head', 'origin', 'main') }
const dialog = (name: string | RegExp) => t.page.getByRole('dialog', typeof name === 'string' ? { name, exact: true } : { name })
const refs = () => t.page.getByRole('navigation', { name: 'Referencias' })
async function palette(text: string): Promise<void> { await t.page.keyboard.press('Control+k'); await expect(t.page.getByRole('combobox', { name: 'Buscar o hacer' })).toBeFocused(); await t.page.keyboard.type(text); await t.page.keyboard.press('Enter') }
async function shot(name: string, where: string): Promise<void> { await t.page.waitForTimeout(250); await t.axe(where); await t.page.screenshot({ path: join(shots, `${name}.png`) }) }

test('una rama se renombra y elige a quién sigue, sin que el remoto cambie', async () => {
  init(); put('a.ts', '1\n'); all('base'); share(); t.git(d, 'switch', '-qc', 'feat/precios'); put('b.ts', '1\n'); all('precios'); t.git(d, 'push', '-qu', 'origin', 'feat/precios'); t.git(d, 'branch', 'feat/iva'); t.git(d, 'push', '-q', 'origin', 'feat/iva'); const server = t.git(bare, 'for-each-ref')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('tab', { name: 'Cambios' }).click(); await page.getByLabel('Asunto del commit').fill('a medias')
  await palette('renombrar'); const rename = dialog('Renombrar feat/precios'); await expect(rename.getByLabel('Nombre nuevo')).toHaveValue('feat/precios'); await expect(rename.getByRole('button', { name: 'Renombrar', exact: true })).toBeDisabled()
  await rename.getByLabel('Nombre nuevo').fill('feat/iva'); await rename.getByRole('button', { name: 'Renombrar', exact: true }).click(); await expect(rename.getByText('Ya existe una rama con ese nombre')).toBeVisible(); await expect(rename.getByRole('radio', { name: /Seguir publicando en origin\/feat\/precios/ })).toBeChecked(); await shot('71-renombrar-rama', 'renombrar una rama')
  await rename.getByLabel('Nombre nuevo').fill('feat/tarifas'); await rename.getByRole('button', { name: 'Renombrar', exact: true }).click(); await expect(page.getByText('feat/precios se llama ahora feat/tarifas')).toBeVisible(); await t.idle()
  // El mensaje a medias sigue con la rama, y sigue publicando donde estaba.
  await expect(page.getByLabel('Asunto del commit')).toHaveValue('a medias'); expect(t.git(d, 'for-each-ref', '--format=%(upstream)', 'refs/heads/feat/tarifas').trim()).toBe('refs/remotes/origin/feat/precios')
  // Una remota con su nombre y sin seguirla: se ve en la lista y se arregla desde ahí.
  const row = refs().getByRole('button', { name: /feat\/iva/ }).first(); await expect(row).toContainText('sin seguir'); await row.click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Elegir a qué rama remota sigue…' }).click(); const track = dialog('Seguimiento de feat/iva')
  await expect(track.getByLabel('Rama remota')).toHaveValue('refs/remotes/origin/feat/iva'); await expect(track).toContainText('Están en el mismo commit'); await track.getByLabel('Rama remota').selectOption({ label: 'origin/main' }); await expect(track).toContainText('Push enviaría tus commits directamente a main'); await shot('72-seguimiento', 'seguimiento de una rama')
  await track.getByLabel('Rama remota').selectOption({ label: 'origin/feat/iva' }); await track.getByRole('button', { name: 'Seguir a esta rama' }).click(); await expect(page.getByText('feat/iva sigue ahora a origin/feat/iva')).toBeVisible(); await expect(row).not.toContainText('sin seguir'); expect(t.git(bare, 'for-each-ref')).toBe(server); expect(t.console).toEqual([])
})

test('un tag se crea desde el grafo, se publica, se elimina de un lado y vuelve', async () => {
  init(); put('a.ts', '1\n'); const first = all('primera versión'); put('a.ts', '2\n'); all('segunda'); share(); t.git(bare, 'tag', 'v0.9', first); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.getByRole('tab', { name: 'Historial' }).click(); await page.getByRole('option', { name: /primera versión/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Crear tag aquí…' }).click(); const create = dialog('Crear tag'); await expect(create).toContainText(first.slice(0, 8)); await create.getByLabel('Nombre').fill('v1.0'); await expect(create.getByRole('button', { name: 'Crear tag' })).toBeDisabled()
  await create.getByLabel('Mensaje').fill('Primera entrega'); await shot('73-crear-tag', 'crear un tag'); await create.getByRole('button', { name: 'Crear tag' }).click(); await page.getByRole('button', { name: 'Publicarlo…' }).click(); const tags = dialog('Tags'); const list = tags.getByRole('list', { name: 'Tags' }); const detail = tags.getByRole('region', { name: 'Tag v1.0' }); await expect(detail).toContainText('Primera entrega'); const oid = head('v1.0')
  await tags.getByRole('button', { name: 'Consultar los de origin' }).click(); await expect(list.getByRole('button', { name: /v0\.9/ })).toContainText('solo en origin'); await expect(list.getByRole('button', { name: /v1\.0/ })).toContainText('solo aquí')
  await detail.getByRole('button', { name: 'Publicar en origin…' }).click(); await expect(detail.getByRole('group', { name: 'Confirmar' })).toContainText('¿Publicar v1.0?'); expect(t.git(bare, 'tag').trim()).toBe('v0.9'); await shot('74-tags', 'tags'); await detail.getByRole('button', { name: 'Publicar', exact: true }).click(); await expect(list.getByRole('button', { name: /v1\.0/ })).toContainText('en los dos'); expect(t.git(bare, 'rev-parse', 'refs/tags/v1.0').trim()).toBe(oid); await t.idle()
  await list.getByRole('button', { name: /v0\.9/ }).click(); const old = tags.getByRole('region', { name: 'Tag v0.9' }); await old.getByRole('button', { name: 'Traer a este clon…' }).click(); await old.getByRole('button', { name: 'Traer', exact: true }).click(); await expect.poll(() => t.git(d, 'tag').trim().split('\n')).toEqual(['v0.9', 'v1.0']); await t.idle()
  await list.getByRole('button', { name: /v1\.0/ }).click(); await detail.getByRole('button', { name: 'Eliminar de aquí…' }).click(); await detail.getByRole('button', { name: 'Eliminar de este clon' }).click(); await expect(list.getByRole('button', { name: /v1\.0/ })).toContainText('solo en origin'); expect(t.git(d, 'tag').trim()).toBe('v0.9'); expect(t.git(bare, 'tag').trim().split('\n')).toEqual(['v0.9', 'v1.0']); await t.idle()
  await page.getByRole('button', { name: 'Recuperar…' }).click(); const points = dialog('Puntos de recuperación'); await expect(points.getByRole('listitem')).toContainText('Se eliminó el tag v1.0'); await points.getByRole('button', { name: 'Volver a crearlo' }).click(); await expect.poll(() => t.git(d, 'for-each-ref', '--format=%(objectname)', 'refs/tags/v1.0').trim()).toBe(oid); expect(t.console).toEqual([])
})

test('un rebase empezado en la terminal se resuelve, se omite o se aborta desde Cambios', async () => {
  init(); put('precio.ts', 'export const precio = 1\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/precios'); put('precio.ts', 'export const precio = 2\n'); all('sube el precio'); put('b.ts', '1\n'); all('añade b'); const original = head(); t.git(d, 'switch', '-q', 'main'); put('precio.ts', 'export const precio = 9\n'); all('precio nuevo en main'); t.git(d, 'switch', '-q', 'feat/precios'); tryGit('rebase', 'main')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.getByRole('tab', { name: 'Historial' }).click(); await expect(page.getByText('Rebase en curso · 1 conflicto. Sigue en Cambios')).toBeVisible(); await page.getByRole('button', { name: 'Ir a Cambios' }).click()
  const panel = page.getByRole('region', { name: 'Rebase en curso' }); await expect(panel).toContainText('paso 1 de 2'); await expect(panel).toContainText('sube el precio'); await expect(panel).toContainText('feat/precios'); await panel.getByText('Falta uno más').click(); await expect(panel).toContainText('añade b')
  const conflict = page.getByRole('region', { name: 'Conflicto en precio.ts' }); await expect(conflict).toContainText('la base nueva con lo ya recolocado'); await shot('75-rebase-a-medias', 'rebase a medias')
  await conflict.getByRole('radio', { name: 'Del commit', exact: true }).click(); await conflict.getByRole('button', { name: 'Guardar en el disco' }).click(); await t.idle(); await panel.getByRole('button', { name: 'Omitir este commit…' }).click(); const skip = dialog('¿Omitir este commit?'); await expect(skip).toContainText('«sube el precio» no estará en feat/precios'); await expect(skip).toContainText('Antes se guarda una copia en un stash'); await shot('76-omitir-commit', 'omitir un commit'); await skip.getByRole('button', { name: 'Seguir con el rebase' }).click()
  await panel.getByRole('button', { name: 'Abortar rebase…' }).click(); const abort = dialog('¿Abortar el rebase?'); await expect(abort).toContainText(`feat/precios vuelve a ${original.slice(0, 8)}`); await abort.getByRole('button', { name: 'Abortar rebase' }).click(); await expect(page.getByText('Rebase abortado. feat/precios está como antes de empezar.')).toBeVisible(); expect(head()).toBe(original); expect(t.git(d, 'stash', 'list')).toContain('Rebase abortado'); await t.idle()
  // Otra vez, ahora hasta el final.
  tryGit('rebase', 'main'); await palette('releer'); await conflict.getByRole('radio', { name: 'Del commit', exact: true }).click(); await conflict.getByRole('button', { name: 'Guardar en el disco' }).click(); await t.idle(); await conflict.getByRole('button', { name: 'Marcar como resuelto' }).click(); await t.idle(); await panel.getByRole('button', { name: 'Continuar el rebase' }).click(); await expect(page.getByText('Rebase terminado en feat/precios')).toBeVisible()
  expect(t.git(d, 'log', '--format=%s', 'main..HEAD').trim().split('\n')).toEqual(['añade b', 'sube el precio']); expect(read('precio.ts')).toBe('export const precio = 2\n'); await expect(panel).toHaveCount(0); expect(t.console).toEqual([])
})

test('con origin/HEAD roto se sigue trabajando, y el diagnóstico dice qué es y cómo arreglarlo', async () => {
  init(); put('a.ts', '1\n'); all('uno'); put('a.ts', '2\n'); all('dos'); share(); const file = join(d, '.git/refs/remotes/origin/HEAD'); writeFileSync(file, 'basura\n'); writeFileSync(join(d, '.git/index.lock'), ''); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.getByRole('tab', { name: 'Historial' }).click(); await expect(page.getByRole('listbox', { name: 'Historial de commits' }).getByRole('option')).toHaveCount(2); await expect(page.getByText('La referencia refs/remotes/origin/HEAD está rota')).toBeVisible(); await page.getByRole('button', { name: 'Ver diagnóstico' }).click(); const health = dialog('Diagnóstico')
  const issue = health.getByRole('region', { name: 'Referencias' }); await expect(issue).toContainText('origin/HEAD está dañada'); await expect(issue).toContainText('.git/refs/remotes/origin/HEAD'); await expect(issue.getByText('git remote set-head origin --auto')).toBeVisible(); await expect(health.getByRole('region', { name: 'Bloqueos' })).toContainText('Bloquea lo preparado (el índice)'); await shot('77-diagnostico', 'diagnóstico'); expect(readFileSync(file, 'utf8')).toBe('basura\n')
  const link = health.getByRole('region', { name: 'Conexión' }); await link.getByRole('button', { name: 'Comprobar acceso' }).click(); await expect(link).toContainText('Contesta y puedes leerlo'); const objects = health.getByRole('region', { name: 'Integridad' }); await objects.getByRole('button', { name: 'Comprobar todos los objetos' }).click(); await expect(objects).toContainText('referencia con problemas'); await objects.scrollIntoViewIfNeeded(); await shot('78-diagnostico-comprobado', 'diagnóstico con comprobaciones'); await page.keyboard.press('Escape')
  // Fetch no dice «problema de red»: lleva al mismo sitio.
  await palette('fetch'); await expect(page.getByText(/refs\/remotes\/origin\/HEAD está rota y Git no puede seguir por ella/)).toBeVisible(); expect(readFileSync(file, 'utf8')).toBe('basura\n'); expect(t.console).toEqual([])
})

test('una rama borrada fuera de Trama se encuentra en los movimientos y vuelve con su nombre', async () => {
  init(); put('a.ts', '1\n'); all('base'); t.git(d, 'switch', '-qc', 'feat/perdida'); put('b.ts', '1\n'); const tip = all('trabajo que se creía perdido'); t.git(d, 'switch', '-q', 'main'); t.git(d, 'branch', '-qD', 'feat/perdida'); await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await palette('movimientos'); const moves = dialog('Movimientos'); const lost = moves.getByRole('region', { name: 'Ramas que ya no están' }); await expect(lost).toContainText('feat/perdida'); await expect(lost).toContainText('Ninguna rama lo contiene'); const list = moves.getByRole('list', { name: 'Movimientos' }); await expect(list.getByRole('listitem')).toHaveCount(4); await shot('79-movimientos', 'movimientos')
  await moves.getByLabel('Acción').selectOption('lost'); await expect(list.getByRole('listitem')).toHaveCount(1); await lost.getByRole('button', { name: 'Recuperar…' }).click(); const branch = dialog('Crear rama'); await expect(branch.getByLabel('Nombre')).toHaveValue('feat/perdida'); await branch.getByRole('checkbox', { name: 'Cambiar a ella' }).click(); await branch.getByRole('button', { name: 'Crear rama' }).click(); await expect.poll(() => t.git(d, 'for-each-ref', '--format=%(objectname)', 'refs/heads/feat/perdida').trim()).toBe(tip); expect(t.console).toEqual([])
})
