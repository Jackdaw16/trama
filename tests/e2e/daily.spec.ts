import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { TramaApp, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp
let d: string
test.beforeEach(() => {
  t = new TramaApp(); d = join(t.base, 'proyecto'); mkdirSync(d); t.git(d, 'init', '-q')
  Object.assign(t.env, { TRAMA_E2E_TRASH: join(t.base, 'papelera'), TRAMA_E2E_OUTSIDE: join(t.base, 'fuera.txt') })
})
test.afterEach(async () => { await t.close(); t.dispose() })
const put = (f: string, text: string): void => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text) }
const read = (f: string): string => readFileSync(join(d, f), 'utf8')
const list = (name: 'Sin preparar' | 'Preparados') => t.page.getByRole('listbox', { name })
const item = (name: 'Sin preparar' | 'Preparados', file: RegExp) => list(name).getByRole('option', { name: file })
const section = (name: 'Sin preparar' | 'Preparados') => t.page.getByRole('region', { name })
const height = async (name: 'Sin preparar' | 'Preparados'): Promise<number> => Math.round((await section(name).boundingBox())!.height)
const splitter = () => t.page.getByRole('separator', { name: 'Reparto entre Sin preparar y Preparados' })
const DOC = 'docs/local-development-authentication.md'

/** HEAD 1, índice 2, disco 3; un archivo nuevo, uno borrado, y otros con nombres que se podrían confundir con un patrón. */
function changes(): void {
  put('src/precio.ts', 'export const precio = 1\n'); put('src/ofertas.ts', 'export const descuento = 0\n'); put('README.md', '# Telas\n'); put('src/viejo.ts', '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base')
  put('src/precio.ts', 'export const precio = 2\n'); t.git(d, 'add', '-A'); put('src/precio.ts', 'export const precio = 3\n')
  put('src/ofertas.ts', 'export const descuento = 0.1\n'); t.git(d, 'rm', '-q', '--cached', 'src/viejo.ts'); t.git(d, 'add', 'src/viejo.ts')
  put(DOC, '# Autenticación en desarrollo\n\n1. Instala las dependencias.\n2. Copia la configuración de ejemplo.\n3. Selecciona el perfil local.\n')
  put('logs/día [1].log', 'uno\n'); put('logs/día 1.log', 'dos\n')
}

test('menú de archivo: descartar conserva lo preparado; restaurar, papelera y rutas', async () => {
  changes(); const { unlinkSync } = await import('node:fs'); unlinkSync(join(d, 'README.md'))
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await item('Sin preparar', /^precio\.ts/).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /Añadir a \.gitignore/ })).toContainText('Git ya sigue este archivo')
  await page.waitForTimeout(250); await page.screenshot({ path: join(shots, '32-menu-de-archivo.png') })
  await page.getByRole('menuitem', { name: 'Descartar cambios sin preparar…' }).click()
  const dialog = page.getByRole('dialog'); await expect(dialog).toContainText('Se conservará lo preparado.'); await expect(dialog).toContainText(`${process.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z'} no lo recupera.`); await expect(dialog).toContainText('src/precio.ts')
  await t.axe('descartar'); await dialog.getByRole('button', { name: 'Cancelar' }).click(); expect(read('src/precio.ts')).toBe('export const precio = 3\n')
  // Con teclado, y si el archivo cambia con la pregunta delante, no se toca.
  await item('Sin preparar', /^precio\.ts/).click(); await list('Sin preparar').focus(); await page.keyboard.press('Shift+F10'); await page.getByRole('menuitem', { name: 'Descartar cambios sin preparar…' }).press('Enter')
  put('src/precio.ts', 'export const precio = 4\n'); await dialog.getByRole('button', { name: 'Descartar cambios' }).click()
  await expect(page.getByText(/El repositorio ha cambiado desde que lo estabas viendo/)).toBeVisible(); expect(read('src/precio.ts')).toBe('export const precio = 4\n')
  await item('Sin preparar', /^precio\.ts/).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Descartar cambios sin preparar…' }).click(); await dialog.getByRole('button', { name: 'Descartar cambios' }).click()
  await expect(page.getByText('Cambios sin preparar descartados')).toBeVisible()
  expect([t.git(d, 'show', 'HEAD:src/precio.ts'), t.git(d, 'show', ':src/precio.ts'), read('src/precio.ts')]).toEqual(['1', '2', '2'].map((n) => `export const precio = ${n}\n`))
  // Una baja sin preparar.
  await item('Sin preparar', /^README\.md/).click({ button: 'right' }); await expect(page.getByRole('menuitem', { name: /Mostrar en/ })).toHaveCount(0); await page.getByRole('menuitem', { name: 'Restaurar archivo…' }).click(); await dialog.getByRole('button', { name: 'Restaurar' }).click()
  await expect(page.getByText('Archivo restaurado')).toBeVisible(); expect(read('README.md')).toBe('# Telas\n')
  // Papelera: solo el elegido, aunque su nombre parezca un patrón.
  await item('Sin preparar', /^día \[1\]\.log/).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Mover a la papelera…' }).click(); await dialog.getByRole('button', { name: 'Mover a la papelera' }).click()
  await expect(page.getByText('Archivo movido a la papelera')).toBeVisible(); expect(readdirSync(join(t.base, 'papelera'))).toEqual(['día [1].log']); expect(readdirSync(join(d, 'logs'))).toEqual(['día 1.log'])
  await item('Sin preparar', /^ofertas\.ts/).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Copiar ruta completa' }).click(); await expect.poll(() => t.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(join(d, 'src/ofertas.ts'))
  await item('Sin preparar', /^ofertas\.ts/).click({ button: 'right' }); await page.getByRole('menuitem', { name: /^Mostrar en/ }).click(); await expect.poll(() => (existsSync(join(t.base, 'fuera.txt')) ? readFileSync(join(t.base, 'fuera.txt'), 'utf8') : '')).toBe(`carpeta ${join(d, 'src/ofertas.ts')}\n`)
  expect(t.console).toEqual([])
})

test('ignorar: vista previa del alcance, la fila se va cuando Git lo confirma y .gitignore queda sin preparar', async () => {
  changes(); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await item('Sin preparar', /^día \[1\]\.log/).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Añadir a .gitignore…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Añadir a .gitignore' })
  await expect(dialog.getByLabel('Regla', { exact: true })).toHaveValue('/logs/día \\[1\\].log'); await expect(dialog.getByText('Oculta el archivo elegido y ninguno más.')).toBeVisible()
  await dialog.getByRole('radio', { name: 'Su extensión' }).click(); await expect(dialog.getByLabel('Regla', { exact: true })).toHaveValue('*.log'); await expect(dialog.getByText('Oculta el archivo elegido y 1 archivo nuevo más:')).toBeVisible(); await expect(dialog.getByText('logs/día 1.log')).toBeVisible()
  await t.axe('ignorar'); await page.screenshot({ path: join(shots, '36-ignorar.png') })
  await dialog.getByLabel('Regla', { exact: true }).fill('*.txt'); await expect(dialog.getByText('No oculta ninguno de los archivos elegidos.')).toBeVisible()
  await dialog.getByRole('radio', { name: 'Solo este archivo' }).click(); await expect(dialog.getByLabel('Regla', { exact: true })).toHaveValue('/logs/día \\[1\\].log'); await dialog.getByRole('button', { name: 'Añadir regla' }).click()
  await expect(page.getByText('Regla añadida a .gitignore, que es nuevo')).toBeVisible(); await expect(item('Sin preparar', /^día \[1\]\.log/)).toHaveCount(0); await expect(item('Sin preparar', /^día 1\.log/)).toHaveCount(1); await expect(item('Sin preparar', /^\.gitignore/)).toHaveCount(1)
  expect(read('.gitignore')).toBe('/logs/día \\[1\\].log\n'); expect(t.git(d, 'diff', '--cached', '--name-only')).not.toContain('.gitignore')
  expect(t.console).toEqual([])
})

test('varios elegidos: cada opción dice a cuántos afecta y el filtro no esconde a ninguno', async () => {
  changes(); for (const n of [1, 2, 3]) put(`relleno-${n}`, 'x\n'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await item('Sin preparar', /^precio\.ts/).click(); await item('Sin preparar', /^ofertas\.ts/).click({ modifiers: ['ControlOrMeta'] }); await item('Sin preparar', /^local-dev/).click({ modifiers: ['ControlOrMeta'] })
  await item('Sin preparar', /^ofertas\.ts/).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Descartar cambios sin preparar (2)…' })).toBeVisible(); await expect(page.getByRole('menuitem', { name: 'Mover a la papelera (1)…' })).toBeVisible(); await page.keyboard.press('Escape')
  // Con un filtro que oculta uno de los elegidos, ese deja de contar.
  await page.getByRole('button', { name: 'Filtrar archivos' }).click(); await page.getByPlaceholder('Filtrar archivos').fill('ofertas')
  await item('Sin preparar', /^ofertas\.ts/).click({ button: 'right' }); await expect(page.getByRole('menuitem', { name: 'Descartar cambios sin preparar…' })).toBeVisible(); await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Quitar filtro' }).click()
  await item('Sin preparar', /^precio\.ts/).click(); await item('Sin preparar', /^ofertas\.ts/).click({ modifiers: ['ControlOrMeta'] }); await item('Sin preparar', /^ofertas\.ts/).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Descartar cambios sin preparar (2)…' }).click()
  await expect(page.getByRole('dialog')).toContainText('Se conservará lo preparado en 1 archivo.'); await page.getByRole('dialog').getByRole('button', { name: 'Descartar cambios' }).click()
  await expect(page.getByText('Cambios sin preparar descartados en 2 archivos')).toBeVisible()
  expect([read('src/precio.ts'), read('src/ofertas.ts')]).toEqual(['export const precio = 2\n', 'export const descuento = 0\n']); expect(existsSync(join(d, DOC))).toBe(true)
})

test('textos de estado: el archivo nuevo de la captura, y al prepararlo cambia al instante', async () => {
  changes(); put('pendiente.ts', '1\n'); t.git(d, 'add', '-N', 'pendiente.ts'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await item('Sin preparar', /^local-development-authentication\.md/).click()
  const state = page.getByText('Archivo nuevo · Sin seguimiento'); await expect(state).toBeVisible()
  await expect(page.getByText('no está', { exact: true })).toHaveCount(0); await expect(page.getByText('igual', { exact: true })).toHaveCount(0)
  await state.focus(); await expect(page.getByRole('tooltip')).toContainText('Solo existe en disco. No entrará en el próximo commit')
  await page.waitForTimeout(250); await page.screenshot({ path: join(shots, '34-archivo-nuevo.png') })
  await item('Sin preparar', /^local-development/).dblclick(); await item('Preparados', /^local-development/).click(); await expect(page.getByText('Nuevo · Preparado')).toBeVisible()
  await item('Sin preparar', /^pendiente\.ts/).click(); await expect(page.getByText('Alta pendiente · Sin preparar')).toBeVisible()
  await item('Sin preparar', /^ofertas\.ts/).click(); const rail = page.getByRole('group', { name: 'Comparación' }); await expect(rail.getByRole('button')).toHaveText(['Sin preparar'])
  await item('Sin preparar', /^precio\.ts/).click(); await expect(rail.getByRole('button')).toHaveText(['Preparado', 'Sin preparar']); await expect(rail.getByRole('button', { name: 'Sin preparar' })).toHaveAttribute('aria-pressed', 'true')
  await rail.getByRole('button', { name: 'Preparado', exact: true }).click(); await expect(rail.getByRole('button', { name: 'Preparado', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('reparto entre las dos listas: ratón, teclado, plegar, centrar, y sobrevive a filtros, recuentos y reinicio', async () => {
  changes(); for (let i = 0; i < 30; i++) put(`muchos/archivo-${i}.ts`, `${i}\n`)
  for (const b of ['develop', 'feature/auth/login', 'feature/auth/registro', 'feature/catálogo/precios', 'fix/iva', 'release/2.4']) t.git(d, 'branch', b)
  t.git(d, 'switch', '-q', 'feature/catálogo/precios'); for (const f of ['tarifas', 'impuestos', 'monedas', 'redondeo', 'cupones', 'portes']) put(`src/precios/${f}.ts`, `export const ${f} = 1\n`); t.git(d, 'add', 'src/precios')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await splitter().waitFor()
  // El aviso llega un instante después y sube el divisor: medir antes sería arrastrar donde ya no está.
  await page.getByText('Solo se incluirá lo preparado').waitFor()
  const automatic = await height('Preparados'); expect(await height('Sin preparar')).toBeGreaterThan(automatic)
  const box = (await splitter().boundingBox())!; await page.mouse.move(box.x + 120, box.y); await page.mouse.down(); await page.mouse.move(box.x + 120, box.y - 150, { steps: 8 }); await page.mouse.up()
  await expect.poll(() => height('Preparados')).toBeGreaterThan(automatic + 120); const chosen = await height('Preparados'); const close = (n: number) => async (): Promise<boolean> => Math.abs((await height('Preparados')) - n) <= 3
  await item('Preparados', /^cupones\.ts/).click(); await page.waitForTimeout(400); await page.screenshot({ path: join(shots, '33-preparados-ampliado.png') })
  // El divisor se deja ver al acercarse, no solo justo encima de su único píxel, y también con el teclado.
  const grip = () => splitter().evaluate((e) => { const s = getComputedStyle(e, '::after'); return `${s.width} ${s.height} ${s.backgroundColor === getComputedStyle(e).backgroundColor ? 'encendido' : 'en reposo'}` })
  await page.mouse.move(5, 5); await expect.poll(grip).toBe('28px 3px en reposo'); const line = (await splitter().boundingBox())!
  await page.mouse.move(line.x + 60, line.y - 4, { steps: 3 }); await expect.poll(grip).toBe('48px 7px encendido')
  await page.screenshot({ path: join(shots, '43-divisor.png'), clip: { x: line.x, y: line.y - 90, width: line.width, height: 180 } }); await page.mouse.move(5, 5); await expect.poll(grip).toBe('28px 3px en reposo')
  await page.keyboard.press('Tab'); await splitter().focus(); await expect.poll(grip).toBe('48px 7px encendido'); await splitter().blur()
  await expect(page.getByRole('button', { name: 'precio.ts · Solo se incluirá lo preparado' })).toHaveAttribute('title', 'src/precio.ts')
  // Ni un filtro, ni un recuento distinto, ni cambiar de vista lo mueven.
  await page.getByRole('button', { name: 'Filtrar archivos' }).click(); await page.getByPlaceholder('Filtrar archivos').fill('zzz'); await expect(page.getByText('Ningún archivo coincide con el filtro.').first()).toBeVisible()
  await page.getByRole('button', { name: 'Quitar filtro' }).click(); await expect.poll(close(chosen)).toBe(true)
  // Doble clic justo después de desplazar la lista: prepara ese archivo, no el que quedaría debajo del puntero si la lista se moviera.
  await item('Sin preparar', /^archivo-1\.ts/).dblclick(); await expect(item('Preparados', /^archivo-1\.ts/)).toBeVisible(); await expect(section('Preparados').getByRole('heading')).toContainText('8'); await expect.poll(close(chosen)).toBe(true)
  await page.keyboard.press('Control+1'); await page.keyboard.press('Control+2'); await expect.poll(close(chosen)).toBe(true)
  // Centrar y volver.
  await page.getByRole('button', { name: 'Centrar en preparados' }).click(); await expect.poll(() => height('Sin preparar')).toBe(36); await expect(section('Sin preparar').getByRole('button', { name: /^Sin preparar/ })).toHaveAttribute('aria-expanded', 'false'); await expect(section('Sin preparar').getByRole('heading')).toContainText(/3\d/)
  await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '40-centrar-en-preparados.png') })
  await page.getByRole('button', { name: 'Volver al reparto anterior' }).click(); await expect.poll(close(chosen)).toBe(true)
  await section('Preparados').getByRole('button', { name: /^Preparados/ }).click(); await expect.poll(() => height('Preparados')).toBe(36); await section('Preparados').getByRole('button', { name: /^Preparados/ }).click(); await expect.poll(close(chosen)).toBe(true)
  // Teclado.
  await splitter().focus(); await page.keyboard.press('ArrowUp'); await expect.poll(() => height('Preparados')).toBeGreaterThan(chosen + 5); const typed = await height('Preparados')
  await page.waitForTimeout(300); await t.close(); await t.launch({ width: 1366, height: 768 }); await t.page.getByRole('button', { name: /^proyecto/ }).click(); await splitter().waitFor()
  await expect.poll(async () => Math.abs((await height('Preparados')) - typed) <= 3).toBe(true)
  // Doble clic: vuelve a repartirse solo.
  await splitter().dblclick(); await expect.poll(() => height('Preparados')).toBeLessThan(typed - 60)
  for (const size of [{ width: 1024, height: 640 }, { width: 1366, height: 768 }]) {
    await t.resize(size)
    if (size.width === 1024) {
      const side = t.page.getByRole('button', { name: 'Ramas y stashes' }); await side.click(); await expect(t.page.getByRole('navigation', { name: 'Referencias' })).toBeVisible()
      await t.page.keyboard.press('Control+1'); await expect(side).toHaveAttribute('aria-expanded', 'false'); await t.page.keyboard.press('Control+2'); await expect(side).toHaveAttribute('aria-expanded', 'false')
    }
    await t.page.getByRole('button', { name: 'Centrar en preparados' }).click()
    await expect(t.page.getByLabel('Asunto del commit')).toBeInViewport({ ratio: 1 }); await expect(t.page.getByRole('button', { name: /^Confirmar/ })).toBeInViewport({ ratio: 1 }); expect(await list('Preparados').evaluate((e) => getComputedStyle(e).overflowY)).toBe('auto')
    await t.page.getByRole('button', { name: 'Volver al reparto anterior' }).click(); expect(await height('Preparados')).toBeGreaterThanOrEqual(60); expect(await height('Sin preparar')).toBeGreaterThanOrEqual(60)
  }
  await t.close(); await t.launch({ width: 1093, height: 614 }, [], 1.25); await t.page.getByRole('button', { name: /^proyecto/ }).click(); await expect(t.page.getByRole('button', { name: /^Confirmar/ })).toBeInViewport({ ratio: 1 }); await t.page.waitForTimeout(600); await t.page.screenshot({ path: join(shots, '41-escala-125.png') })
  expect(t.console).toEqual([])
})

test('ramas por carpetas: mil ramas, activa a la vista, plegar, buscar por ruta y recordar', async () => {
  put('a', '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'base'); const oid = t.git(d, 'rev-parse', 'HEAD').trim()
  const teams = ['catálogo', 'pagos', 'envíos', 'auth']; const names = Array.from({ length: 1000 }, (_, i) => `feature/${teams[i % 4]!}/tarea-${i}`)
  const { execFileSync } = await import('node:child_process'); execFileSync('git', ['update-ref', '--stdin'], { cwd: d, env: t.env, input: [...names.map((n) => `create refs/heads/${n} ${oid}`), `create refs/remotes/origin/feature/auth/login ${oid}`, `create refs/remotes/origin/main ${oid}`, `create refs/remotes/mi/fork/main ${oid}`].join('\n') + '\n' })
  t.git(d, 'remote', 'add', 'origin', 'https://github.com/acme/x.git'); t.git(d, 'remote', 'add', 'mi/fork', 'https://github.com/yo/x.git'); t.git(d, 'switch', '-q', 'feature/pagos/tarea-501')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const nav = page.getByRole('navigation', { name: 'Referencias' })
  const folder = (title: string) => nav.locator(`button[aria-expanded][title="${title}"]`)
  await expect(nav.getByRole('button', { name: /^feature\/pagos\/tarea-501/ })).toBeInViewport(); expect(await nav.locator('[data-nav]').count()).toBeLessThan(70)
  const top = () => nav.locator('.overflow-y-auto').evaluate((e) => { e.scrollTop = 0 })
  await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '42-mil-ramas.png') }); await top(); await expect(nav.getByRole('button', { name: /^Ramas/ })).toHaveText(/1001$/)
  // Una carpeta no es una rama: no se arrastra, no recibe, y cuenta ramas. Con una sola dentro no hay carpeta: sobra.
  await nav.getByLabel('Filtrar referencias').fill('auth/tarea-7'); await expect(nav.getByRole('button', { name: /^feature\/auth\/tarea-7\b/ })).toBeVisible(); await expect(folder('feature/pagos')).toHaveCount(0)
  await nav.getByLabel('Filtrar referencias').fill('origin/feature'); await expect(nav.getByRole('button', { name: /^origin\/feature\/auth\/login/ })).toBeVisible(); await expect(folder('origin')).toBeVisible(); await expect(folder('origin/feature')).toHaveCount(0); await nav.getByRole('button', { name: 'Quitar filtro' }).click()
  await top()
  await expect(folder('feature')).toHaveAttribute('aria-expanded', 'true'); await expect(folder('feature/auth')).toHaveAttribute('aria-expanded', 'false'); await expect(folder('feature/auth')).toContainText('250'); expect(await folder('feature/auth').getAttribute('draggable')).toBeNull()
  // Plegar a mano la que contiene la activa se respeta, también al reiniciar. Con teclado.
  await folder('feature').focus(); await page.keyboard.press('ArrowLeft'); await expect(folder('feature')).toHaveAttribute('aria-expanded', 'false'); const far = nav.getByRole('button', { name: /^Remotas/ }); await expect(far).toHaveAttribute('aria-expanded', 'false'); await far.click(); await expect(nav.getByTitle('mi/fork/main')).toBeVisible()
  await t.axe('árbol de ramas'); await page.waitForTimeout(300); await t.close(); await t.launch({ width: 1366, height: 768 }); await t.page.getByRole('button', { name: /^proyecto/ }).click()
  const again = t.page.getByRole('navigation', { name: 'Referencias' }); await expect(again.locator('button[title="feature"]')).toHaveAttribute('aria-expanded', 'false'); await expect(again.getByTitle('mi/fork/main')).toBeVisible()
  const see = async (how: string) => { await t.page.getByRole('button', { name: 'Ajustes' }).click(); await t.page.getByRole('radio', { name: how }).click(); await t.page.getByRole('button', { name: 'Listo' }).click() }
  await see('En una lista'); await expect(again.getByRole('button', { name: /^feature\/pagos\/tarea-501/ })).toBeVisible(); await expect(again.locator('button[title="feature"]')).toHaveCount(0); await expect(again.getByRole('button', { name: /^feature\/pagos\/tarea-501/ })).toContainText('activa')
  await see('Por carpetas'); await expect(again.locator('button[title="feature"]')).toHaveAttribute('aria-expanded', 'false')
  expect(t.console).toEqual([])
})
