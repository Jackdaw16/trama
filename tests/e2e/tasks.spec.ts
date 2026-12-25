import { expect, test, type Locator } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AZ_FAKE, GH_FAKE, JsonWorld, azureWorld, worldFile, type FakeAzure, type FakeGithub } from '../fixtures/tareas'
import { TramaApp, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp; let hub: JsonWorld<FakeGithub>; let az: JsonWorld<FakeAzure>
const slugs: Record<string, string> = {}; const azure: Record<string, { org: string; project: string; repo: string }> = {}
const outside = (): string => (existsSync(join(t.base, 'fuera.txt')) ? readFileSync(join(t.base, 'fuera.txt'), 'utf8') : '')
/** GitHub y Azure ficticios: dos archivos JSON, y repositorios bare de la prueba en lugar de los suyos. */
test.beforeEach(() => {
  t = new TramaApp()
  hub = new JsonWorld<FakeGithub>(worldFile(t.base, 'github'), { login: 'ana-prueba', repos: {}, pulls: [], next: 60, mode: '', issues: [
    { repo: 'ana-prueba/trama', number: 12, title: 'El diff se corta si falta el último salto de línea', state: 'open', assignees: ['ana-prueba'], user: 'luis-ejemplo', labels: ['bug'], milestone: '1.2', body: 'Pasa con archivos que no terminan en salto de línea.\n\n- Abre el archivo\n- Baja hasta el final', updated_at: '2026-12-24T10:00:00Z', comments: [{ user: 'luis-ejemplo', body: 'Solo lo veo en la vista en paralelo.', created_at: '2026-12-23T10:00:00Z' }] },
    { repo: 'ana-prueba/trama', number: 14, title: 'Atajo para buscar en el historial', state: 'open', updated_at: '2026-12-22T10:00:00Z' }, { repo: 'ana-prueba/trama', number: 9, title: 'Recordar el ancho de las columnas', state: 'closed', state_reason: 'completed', assignees: ['ana-prueba'], updated_at: '2026-12-18T10:00:00Z' }
  ] })
  az = new JsonWorld(worldFile(t.base, 'azure'), azureWorld())
  for (const k of Object.keys(slugs)) delete slugs[k]; for (const k of Object.keys(azure)) delete azure[k]
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'AZURE_DEVOPS_EXT_PAT']) delete t.env[k]
  Object.assign(t.env, { TRAMA_E2E_NODE: process.execPath, TRAMA_E2E_GH: GH_FAKE, TRAMA_E2E_GITHUB: hub.file, TRAMA_E2E_AZ: AZ_FAKE, TRAMA_E2E_AZURE: az.file, TRAMA_E2E_OUTSIDE: join(t.base, 'fuera.txt') })
})
test.afterEach(async () => { await t.close(); t.dispose() })

function repo(name: string, where: string | { org: string; project: string }): string {
  const d = join(t.base, name); const bare = join(t.base, `${name}.git`); mkdirSync(join(d, 'src'), { recursive: true })
  t.git(t.base, 'init', '-q', '--bare', bare); t.git(d, 'init', '-q'); writeFileSync(join(d, 'src/index.ts'), `export const nombre = '${name}'\n`); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'chore: arranca')
  t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-q', '-u', 'origin', 'main')
  if (typeof where === 'string') { slugs[bare] = where; hub.set((h) => { h.repos[where] = { dir: bare, id: Object.keys(h.repos).length + 1 } }) } else azure[bare] = { ...where, repo: name }
  Object.assign(t.env, { TRAMA_E2E_SLUGS: JSON.stringify(slugs), TRAMA_E2E_AZURE_REPOS: JSON.stringify(azure) })
  return d
}
const view = () => t.page.getByRole('tab', { name: 'Tareas' })
const row = (name: string | RegExp): Locator => t.page.getByRole('option', { name })
/** Las filas de la lista. Los desplegables de los filtros también tienen opciones. */
const rows = () => t.page.locator('[role=option]')
const panel = () => t.page.getByRole('region', { name: 'Detalle de la tarea' })
const shot = async (name: string): Promise<void> => { await t.page.waitForTimeout(250); await t.page.screenshot({ path: join(shots, name) }) }

test('GitHub Issues: elegir el origen, leer con el teclado y escribir cada cosa por separado', async () => {
  const d = repo('trama', 'ana-prueba/trama'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await page.keyboard.press('Control+4'); await expect(view()).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('heading', { name: '¿De dónde salen las tareas de trama?' })).toBeVisible(); expect(hub.calls()).toEqual([]); await t.axe('sin origen')
  await page.getByRole('button', { name: 'ana-prueba/trama GitHub Issues, según el remoto origin' }).click()
  await expect(row(/#12/)).toBeVisible(); await expect(page.getByText('con ana-prueba')).toBeVisible(); await expect(row(/#9/)).toHaveCount(0)
  await page.getByRole('radio', { name: 'Mis tareas' }).click(); await expect(row(/#14/)).toHaveCount(0); await expect(row(/#12/)).toBeVisible(); await t.idle()
  await page.getByRole('radio', { name: 'Espacio actual' }).click(); await expect(row(/#14/)).toBeVisible(); await t.idle()
  // Buscar, bajar a la lista y leer, sin soltar el teclado.
  await page.getByLabel('Buscar en las tareas cargadas').fill('diff'); await expect(row(/#14/)).toHaveCount(0); await page.getByLabel('Buscar en las tareas cargadas').fill('')
  await page.getByLabel('Buscar en las tareas cargadas').press('ArrowDown'); await expect(row(/#12/)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown'); await expect(row(/#14/)).toHaveAttribute('aria-selected', 'true'); await page.keyboard.press('Home'); await expect(panel().getByText('Solo lo veo en la vista en paralelo.')).toBeVisible()
  await page.keyboard.press('Enter'); await expect(panel()).toBeFocused(); await expect(panel().getByText('ana-prueba/trama#12')).toBeVisible(); await expect(panel().getByText('luis-ejemplo').first()).toBeVisible()
  await page.keyboard.press('Escape'); await expect(page.getByRole('listbox', { name: 'Tareas de ana-prueba/trama' })).toBeFocused()
  await t.idle(); await t.axe('tareas'); await shot('50-tareas-github.png')

  // Comentar: el texto aguanta un cambio de vista y no se envía dos veces.
  await panel().getByLabel('Comentario para ana-prueba/trama#12').fill('Lo miro hoy.'); await page.keyboard.press('Control+2'); await page.keyboard.press('Control+4'); await expect(panel().getByLabel('Comentario para ana-prueba/trama#12')).toHaveValue('Lo miro hoy.')
  await panel().getByRole('button', { name: 'Comentar' }).dblclick(); await expect(panel().getByRole('listitem').filter({ hasText: 'Lo miro hoy.' })).toBeVisible(); await t.idle(); expect(hub.load().issues[0]!.comments).toHaveLength(2)
  // Asignar y mover piden confirmación, cada una la suya.
  await panel().getByRole('button', { name: 'Quitármela' }).click(); await expect(page.getByRole('dialog', { name: '¿Quitarte ana-prueba/trama#12?' }).getByText('El estado no cambia.')).toBeVisible(); await page.keyboard.press('Escape'); expect(hub.load().issues[0]!.assignees).toEqual(['ana-prueba'])
  await panel().getByRole('button', { name: 'Cambiar estado' }).click(); await page.getByRole('menuitem', { name: 'Closed', exact: true }).click(); await page.getByRole('button', { name: 'Pasar a Closed' }).click()
  await expect(panel().getByText('Closed', { exact: true })).toBeVisible(); await t.idle(); expect(hub.load().issues[0]).toMatchObject({ state: 'closed', assignees: ['ana-prueba'] })

  // Editar una que otra persona ha cambiado: no la pisa y no pierde lo escrito.
  await row(/#14/).click(); await expect(panel().getByText('Sin descripción.')).toBeVisible(); await t.idle()
  await panel().getByRole('button', { name: 'Editar…' }).click(); const edit = page.getByRole('dialog', { name: 'Editar ana-prueba/trama#14' }); await edit.getByLabel('Título').fill('Atajo: buscar en el historial')
  hub.set((h) => { Object.assign(h.issues[1]!, { title: 'Atajo de búsqueda', updated_at: '2026-12-25T08:00:00Z' }) }); await edit.getByRole('button', { name: 'Guardar en GitHub' }).click()
  await expect(edit.getByText('Ahora se llama «Atajo de búsqueda»')).toBeVisible(); await expect(edit.getByLabel('Título')).toHaveValue('Atajo: buscar en el historial'); await shot('51-tarea-cambiada.png')
  await edit.getByRole('button', { name: 'Guardar en GitHub' }).click(); await expect(edit).toHaveCount(0); expect(hub.load().issues[1]!.title).toBe('Atajo: buscar en el historial'); await t.idle()

  // Crear, con la respuesta perdida por el camino.
  hub.set((h) => { h.mode = 'tarea sin crear' }); await page.getByRole('button', { name: 'Nueva' }).click(); const make = page.getByRole('dialog', { name: 'Nueva tarea' }); await make.getByLabel('Título').fill('Exportar el registro'); await make.getByLabel('Descripción').fill('En **texto**.'); await expect(make.getByRole('button', { name: 'Crear tarea' })).toBeEnabled(); await t.axe('nueva')
  await make.getByRole('button', { name: 'Crear tarea' }).click(); await expect(make.getByText('no se sabe si ha llegado')).toBeVisible(); await expect(make.getByLabel('Título')).toHaveValue('Exportar el registro'); hub.set((h) => { h.mode = '' })
  await make.getByRole('button', { name: 'Comprobar y crear' }).click(); await expect(make).toHaveCount(0); await expect(row(/Exportar el registro/)).toBeVisible(); expect(hub.load().issues.filter((i) => i.title === 'Exportar el registro')).toHaveLength(1)
  await t.idle(); await row(/Exportar/).click(); await panel().getByRole('button', { name: 'Abrir en GitHub' }).click(); await expect.poll(outside).toBe('abrir https://github.com/ana-prueba/trama/issues/60\n')
  // En claro y en la ventana más pequeña, todo sigue en su sitio.
  await page.keyboard.press('Control+k'); await page.getByRole('combobox', { name: 'Buscar o hacer' }).fill('tema claro'); await page.keyboard.press('Enter'); await t.resize({ width: 900, height: 600 }); await expect(view()).toBeInViewport({ ratio: 1 }); await expect(page.getByRole('button', { name: 'Nueva' })).toBeInViewport({ ratio: 1 }); await t.idle(); await t.axe('tareas en claro'); await shot('52-tareas-claro-900.png')
  expect(t.console).toEqual([])
})

test('Empresa: tres repositorios con un tablero de Azure, y al ir a Trama están sus Issues', async () => {
  const at = { org: 'contoso', project: 'Comisiones' }; const [api, web, worker, trama] = [repo('api', at), repo('web', at), repo('worker', at), repo('trama', 'ana-prueba/trama')]
  t.git(web, 'branch', 'desarrollo'); const page = await t.launch({ width: 1440, height: 900 }); for (const d of [trama, worker, web, api]) await t.open(d)
  await page.keyboard.press('Control+4'); await page.getByRole('button', { name: 'Elegir otro origen…' }).click()
  const space = page.getByRole('dialog', { name: 'Espacio de tareas' }); await space.getByLabel('Nombre').fill('Empresa'); for (const n of ['web', 'worker']) await space.getByRole('checkbox', { name: n, exact: true }).check()
  await space.getByRole('button', { name: 'Azure Boards…' }).click(); await expect(space.getByLabel('Organización de Azure DevOps')).toHaveValue('contoso'); await space.getByRole('button', { name: 'Ver proyectos' }).click()
  await expect(space.getByLabel('Proyecto', { exact: true })).toHaveValue('Comisiones'); await space.getByLabel('Qué tareas').selectOption({ label: 'Equipo Núcleo' }); await t.axe('espacio'); await shot('53-espacio-empresa.png')
  await space.getByRole('button', { name: 'Añadir', exact: true }).click(); await expect(space.getByText('Azure Boards, equipo Equipo Núcleo')).toBeVisible(); await space.getByRole('button', { name: 'Guardar' }).click()
  await expect(row(/AB#4521/)).toHaveCount(1); await expect(row(/AB#4522/)).toContainText('Nueva'); await expect(row(/AB#4600/)).toHaveCount(0)
  // Desde otro repositorio del espacio, lo mismo y una sola vez.
  await t.tab('worker').click(); await page.keyboard.press('Control+4'); await page.getByRole('radio', { name: 'Espacio actual' }).click(); await expect(row(/AB#4521/)).toHaveCount(1)
  // Trama es otro espacio.
  await t.tab('trama').click(); await page.keyboard.press('Control+4'); await expect(row(/AB#4521/)).toBeVisible(); await page.getByRole('radio', { name: 'Espacio actual' }).click()
  await page.getByRole('button', { name: /^ana-prueba\/trama GitHub Issues/ }).click(); await expect(row(/#12/)).toBeVisible(); await expect(row(/AB#/)).toHaveCount(0); await t.idle()
  await page.getByRole('radio', { name: 'Mis tareas' }).click(); await expect(row(/#12/)).toBeVisible(); await expect(row(/AB#4521/)).toHaveCount(1); await t.idle(); await shot('54-mis-tareas.png')
  await page.getByLabel('Proveedor').selectOption('github'); await expect(row(/AB#/)).toHaveCount(0)

  // Empezar en dos repositorios, cada uno con su base. En el segundo algo falla: el primero se queda y se repite solo lo pendiente.
  await t.tab('api').click(); await row(/AB#4521/).click(); await expect(panel().getByText('El redondeo es a dos decimales.')).toBeVisible(); await t.idle()
  await panel().getByRole('button', { name: 'Empezar…' }).click(); const start = page.getByRole('dialog', { name: 'Empezar AB#4521' }); await start.getByRole('checkbox', { name: 'Rama en web' }).check()
  await expect(start.getByLabel('Nombre').first()).toHaveValue('feature/4521-calculo-comisiones-tramo'); const inWeb = start.getByRole('listitem').filter({ hasText: 'web' }); await inWeb.getByLabel('Desde').selectOption({ label: 'desarrollo' })
  await start.getByRole('checkbox', { name: 'Cambiar a ella en api' }).uncheck(); await expect(start.getByText(/la punta de desarrollo/)).toBeVisible(); await expect(start.getByText('trama', { exact: true })).toHaveCount(0); await t.idle(); await t.axe('empezar'); await shot('55-empezar-tarea.png')
  const lock = join(web, '.git/refs/heads/feature'); writeFileSync(lock, 'estorbo'); await start.getByRole('button', { name: 'Crear 2 ramas' }).click()
  await expect(start.getByText('feature/4521-calculo-comisiones-tramo, creada')).toBeVisible(); await expect(start.getByRole('button', { name: 'Reintentar 1 pendiente' })).toBeEnabled(); expect(t.git(api, 'branch', '--list', 'feature/*')).toContain('4521'); await shot('56-empezar-parcial.png')
  rmSync(lock); await start.getByRole('button', { name: 'Reintentar 1 pendiente' }).click(); await expect(start.getByText(', creada')).toHaveCount(2); expect(t.git(web, 'branch', '--list', 'feature/*')).toContain('4521')
  // Nada se ha escrito en Azure hasta pedirlo, y mover no asigna.
  expect(az.load().orgs['contoso']!.items[0]!.rev ?? 1).toBe(1); await start.getByLabel('Estado nuevo').selectOption('Lista para probar'); await start.getByRole('button', { name: 'Cambiar estado' }).click(); await expect.poll(() => az.load().orgs['contoso']!.items[0]!.state).toBe('Lista para probar'); await expect(start.getByText('Está en')).toContainText('Lista para probar'); await t.idle()
  await start.getByRole('button', { name: 'Cerrar' }).last().click(); await expect(panel().getByText('web, desde desarrollo')).toBeVisible()

  // La PR de Azure Repos: encontrarla no es que conste. Asociarla sí, y se comprueba.
  az.set((a) => { a.orgs['contoso']!.pulls = [{ id: 31, repo: 'api', branch: 'feature/4521-calculo-comisiones-tramo', title: 'Comisiones por tramo', description: 'Para AB#4521' }] })
  const link = panel().getByRole('listitem').filter({ hasText: 'api, desde main' }); await link.getByRole('button', { name: 'Buscar su PR' }).click(); await expect(link.getByText('PR !31')).toBeVisible(); await expect(link.getByText('La nombra')).toBeVisible(); await expect(link.getByText('No consta')).toBeVisible()
  await link.getByRole('button', { name: 'Asociar en Azure' }).click(); await expect(link.getByText('Sí, consta')).toBeVisible(); expect(az.load().orgs['contoso']!.pulls![0]!.linked).toEqual([4521]); await t.idle(); await t.axe('vínculos'); await shot('57-tarea-azure.png')
  expect(az.calls<{ words: string }>().map((c) => c.words).filter((w) => /login|configure|extension add/.test(w))).toEqual([]); expect(t.console).toEqual([])
})

test('una respuesta lenta no cae en otra pestaña, y sin conexión queda lo último', async () => {
  const [trama, otra] = [repo('trama', 'ana-prueba/trama'), repo('otra', 'ana-prueba/otra')]; hub.set((h) => { h.issues.push({ repo: 'ana-prueba/otra', number: 1, title: 'Tarea de la otra', state: 'open' }) })
  const page = await t.launch({ width: 1280, height: 800 }); for (const d of [otra, trama]) { await t.open(d); await page.keyboard.press('Control+4'); if (d === trama) await page.getByRole('button', { name: 'Elegir origen…' }).click(); await page.getByRole('button', { name: /GitHub Issues/ }).click(); await expect(rows().first()).toBeVisible(); await t.idle() }
  hub.set((h) => { h.repos['ana-prueba/trama']!.tarda = 2500 }); await page.getByRole('button', { name: 'Actualizar tareas' }).click(); await t.tab('otra').click()
  await expect(row(/Tarea de la otra/)).toBeVisible(); await expect(row(/#12/)).toHaveCount(0); await page.waitForTimeout(3000); await expect(row(/#12/)).toHaveCount(0); await expect(rows()).toHaveCount(1)
  await t.tab('trama').click(); await page.getByRole('button', { name: 'Actualizar tareas' }).click(); await page.getByRole('button', { name: 'Cancelar' }).click(); await t.idle(); await expect(row(/#12/)).toBeVisible(); await t.tab('otra').click()
  // Cambiar de filtro mientras llega la anterior: vale la última que se ha pedido.
  await t.tab('trama').click(); await page.getByRole('button', { name: 'Actualizar tareas' }).click(); await page.getByLabel('Estado', { exact: true }).selectOption('closed'); await expect(row(/#9/)).toBeVisible(); await t.idle(); await expect(rows()).toHaveCount(1)
  await page.getByLabel('Estado', { exact: true }).selectOption('open'); await expect(row(/#12/)).toBeVisible(); await t.idle()

  hub.set((h) => { h.mode = 'sin red' }); await page.getByRole('button', { name: 'Actualizar tareas' }).click(); await expect(page.getByText('No se ha podido hablar con GitHub.')).toBeVisible(); await expect(page.getByText(/^Guardada/)).toBeVisible(); await expect(row(/#14/)).toBeVisible(); await t.idle(); await t.axe('sin conexión'); await shot('58-tareas-sin-conexion.png')
  await row(/#14/).click(); await panel().getByRole('button', { name: 'Empezar…' }).click(); const start = page.getByRole('dialog', { name: 'Empezar ana-prueba/trama#14' }); await start.getByRole('button', { name: 'Crear la rama' }).click(); await expect(start.getByText('feature/14-atajo-buscar-historial, creada')).toBeVisible(); expect(t.git(trama, 'branch', '--show-current').trim()).toBe('feature/14-atajo-buscar-historial')
  await start.getByRole('button', { name: 'Cerrar' }).last().click()
  // Otra cuenta en el mismo equipo no ve lo que se guardó para la primera.
  hub.set((h) => { h.login = 'luis-ejemplo' }); await page.getByRole('button', { name: 'Actualizar tareas' }).click(); await expect(rows()).toHaveCount(0); expect(t.console).toEqual([])
})

test('sin sesión dice qué hacer, y al crear la PR nombrar y cerrar son dos decisiones', async () => {
  const d = repo('trama', 'ana-prueba/trama'); hub.set((h) => { h.login = null }); t.git(d, 'switch', '-qc', 'fix/12-diff'); writeFileSync(join(d, 'src/index.ts'), 'export const nombre = 2\n'); t.git(d, 'commit', '-qam', 'fix: lee el último salto'); t.git(d, 'push', '-q', '-u', 'origin', 'fix/12-diff'); t.git(d, 'branch', 'desarrollo', 'main'); t.git(d, 'push', '-q', 'origin', 'desarrollo')
  const page = await t.launch({ width: 1100, height: 700 }); await t.open(d); await page.keyboard.press('Control+4'); await page.getByRole('button', { name: /GitHub Issues/ }).click()
  await expect(page.getByText('Inicia sesión en GitHub CLI')).toBeVisible(); await expect(page.getByText('gh auth login --hostname github.com --web')).toBeVisible(); await t.idle(); await t.axe('sin sesión'); await shot('59-tareas-sin-sesion.png')
  hub.set((h) => { h.login = 'ana-prueba' }); await page.getByRole('button', { name: 'Comprobar de nuevo' }).click(); await row(/#12/).click(); await t.idle()
  // La rama ya existía: se vincula sin moverla.
  await panel().getByRole('button', { name: 'Empezar…' }).click(); const start = page.getByRole('dialog', { name: 'Empezar ana-prueba/trama#12' }); await start.getByLabel('Qué hacer en trama').selectOption('link'); await expect(start.getByLabel('Rama de trama')).toHaveValue('fix/12-diff'); const oid = t.git(d, 'rev-parse', 'HEAD'); await start.getByRole('button', { name: 'Vincular la rama' }).click(); await expect(start.getByText('fix/12-diff, vinculada')).toBeVisible(); expect(t.git(d, 'rev-parse', 'HEAD')).toBe(oid); await start.getByRole('button', { name: 'Cerrar' }).last().click()

  const pr = async (to: string): Promise<Locator> => { await page.keyboard.press('Control+k'); await page.getByRole('combobox', { name: 'Buscar o hacer' }).fill(`crear pr fix/12-diff hacia ${to}`); await page.keyboard.press('Enter'); const dialog = page.getByRole('dialog', { name: 'Crear PR en GitHub' }); await expect(dialog.getByRole('region', { name: 'Tareas de esta rama' })).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Crear PR', exact: true })).toBeEnabled(); return dialog }
  const other = await pr('desarrollo'); await expect(other.getByRole('checkbox', { name: 'Cerrar ana-prueba/trama#12 al fusionar' })).toBeDisabled(); await expect(other.getByText('la rama predeterminada')).toBeVisible(); await page.keyboard.press('Escape')
  const dialog = await pr('main'); const text = dialog.getByRole('textbox', { name: 'Descripción' }); const before = await text.inputValue(); expect(before).not.toContain('#12')
  await dialog.getByRole('checkbox', { name: 'Nombrar ana-prueba/trama#12 en la descripción' }).check(); await expect(text).toHaveValue(/\n\nTarea: ana-prueba\/trama#12$/); await dialog.getByRole('checkbox', { name: 'Cerrar ana-prueba/trama#12 al fusionar' }).check(); await expect(text).toHaveValue(/\n\nCloses ana-prueba\/trama#12$/); await t.axe('PR con tarea')
  await dialog.getByRole('region', { name: 'Tareas de esta rama' }).scrollIntoViewIfNeeded(); await shot('60-pr-con-tarea.png'); await dialog.getByRole('button', { name: 'Crear PR', exact: true }).click(); await expect(page.getByRole('dialog', { name: 'PR #60 creada' })).toBeVisible(); expect(hub.load().pulls[0]!.body).toContain('Closes ana-prueba/trama#12'); await page.keyboard.press('Escape')
  await panel().getByRole('button', { name: 'Buscar su PR' }).click(); await expect(panel().getByText('PR #60')).toBeVisible(); await expect(panel().getByText('Dice que la cierra')).toBeVisible(); await expect(panel().getByText('Sí, consta')).toBeVisible()
  expect(t.console).toEqual([])
})
