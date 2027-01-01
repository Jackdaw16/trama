import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { TramaApp, root, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp
let d: string
let github: string
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })

const put = (f: string, text: string): void => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text) }
const all = (message: string): void => { t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', message) }
const nav = () => t.page.getByRole('navigation', { name: 'Referencias' })
const branch = (name: string) => nav().getByRole('button', { name: new RegExp(`^${name.replace(/[/.]/g, '\\$&')}(\\s|$)`) })
const at = (): string => t.git(d, 'branch', '--show-current').trim()
/** HEAD, referencias, registro, índice y archivos: todo lo que un gesto no puede tocar. */
const everything = (): string => [readFileSync(join(d, '.git/HEAD'), 'utf8'), t.git(d, 'for-each-ref'), t.git(d, 'reflog', '--all'), readFileSync(join(d, '.git/index')).toString('base64'), t.git(d, '--no-optional-locks', 'status', '--porcelain=v2', '-uall'), t.git(d, 'stash', 'list')].join('\n==\n')
const PRICE = (n: string): string => `export const precio = ${n}\nexport const iva = 21\nexport const moneda = 'EUR'\n`

/** Una tienda con ramas agrupadas y un «GitHub» que es un bare local, consultado con un `gh` de mentira. */
function shop({ login = 'ada-dev' as string | null, gh = true } = {}): void {
  d = join(t.base, 'tienda-telas'); const bare = join(t.base, 'tienda-telas.git'); mkdirSync(d)
  t.git(t.base, 'init', '-q', '--bare', bare); t.git(d, 'init', '-q')
  put('src/catalogo/precio.ts', PRICE('12.5')); put('src/catalogo/ofertas.ts', 'export const descuento = 0\n'); put('README.md', '# Tienda de telas\n'); all('chore: arranca la tienda')
  t.git(d, 'remote', 'add', 'origin', bare); t.git(d, 'push', '-q', '-u', 'origin', 'main')
  for (const b of ['feature/auth/login', 'feature/auth/registro', 'fix/iva', 'develop']) { t.git(d, 'switch', '-qc', b, 'main'); put(`src/${b.replaceAll('/', '-')}.ts`, `export const rama = '${b}'\n`); all(`feat: ${b.split('/').at(-1)}`); t.git(d, 'push', '-q', '-u', 'origin', b) }
  t.git(d, 'switch', '-qc', 'feature/carrito', 'main'); put('src/catalogo/precio.ts', PRICE('11.9')); all('feat: precio de rollo en el carrito')
  t.git(d, 'switch', '-qc', 'feature/busqueda', 'main'); put('src/busqueda/indice.ts', 'export const indice = []\n'); all('feat: indexa las telas'); put('src/busqueda/buscar.ts', 'export const buscar = () => []\n'); all('feat: busca por nombre y color')
  t.git(d, 'switch', '-q', 'main'); put('src/catalogo/precio.ts', PRICE('13.2')); all('fix: actualiza el precio'); t.git(d, 'push', '-q'); t.git(d, 'switch', '-q', 'feature/busqueda')
  github = join(t.base, 'github.json'); writeFileSync(github, JSON.stringify({ login, repos: { 'acme/tienda-telas': { dir: bare } }, pulls: [], next: 42, mode: '' }))
  Object.assign(t.env, { ...(gh ? { TRAMA_E2E_NODE: process.execPath, TRAMA_E2E_GH: join(root, 'tests/fixtures/gh-falso.mjs'), TRAMA_E2E_GITHUB: github } : {}), TRAMA_E2E_SLUGS: JSON.stringify({ [bare]: 'acme/tienda-telas' }), TRAMA_E2E_OUTSIDE: join(t.base, 'fuera.txt') })
}
const requests = (): { args: string[]; input: Record<string, unknown> | null }[] => (existsSync(`${github}.log`) ? readFileSync(`${github}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; input: Record<string, unknown> | null }) : [])
const opened = (): string => (existsSync(join(t.base, 'fuera.txt')) ? readFileSync(join(t.base, 'fuera.txt'), 'utf8') : '')

test('arrastrar la rama activa a main: revisar, cambiar y fusionar; soltar, invertir y Esc no tocan nada', async () => {
  shop(); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); await page.keyboard.press('Control+1')
  const before = everything()
  const from = (await branch('feature/busqueda').boundingBox())!; const to = (await branch('main').boundingBox())!
  await page.mouse.move(from.x + 60, from.y + 12); await page.mouse.down(); await page.mouse.move(from.x + 70, from.y + 2, { steps: 4 }); await page.mouse.move(to.x + 80, to.y + 12, { steps: 6 })
  await expect(page.getByRole('status').filter({ hasText: 'Suelta para elegir qué hacer' })).toHaveText(/feature\/busqueda.*main/)
  await page.mouse.up()
  const menu = page.getByRole('menu', { name: 'De feature/busqueda a main' })
  await expect(menu).toBeVisible(); await expect(menu.getByRole('menuitem')).toHaveText(['Fusionar en main…', 'Crear PR en GitHub…', 'Comparar', 'Invertir dirección'])
  await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '29-menu-al-soltar.png') })
  await menu.getByRole('menuitem', { name: 'Invertir dirección' }).click()
  await expect(page.getByRole('menu', { name: 'De main a feature/busqueda' }).getByRole('menuitem').first()).toHaveText('Fusionar en feature/busqueda…')
  await page.keyboard.press('Escape'); await expect(page.getByRole('menu')).toHaveCount(0)
  expect(everything()).toBe(before); expect(requests()).toEqual([])

  await branch('feature/busqueda').dragTo(branch('main')); await page.getByRole('menuitem', { name: 'Fusionar en main…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Fusionar en main' })
  await expect(dialog.getByText('Sin conflictos', { exact: true })).toBeVisible(); await expect(dialog.getByRole('heading', { name: '2 commits' })).toBeVisible(); await expect(dialog.getByRole('heading', { name: '2 archivos' })).toBeVisible()
  await expect(dialog.getByText('Pasarás de feature/busqueda a main y te quedarás ahí. No se publica nada.')).toBeVisible()
  await expect(dialog.getByLabel('Mensaje de la fusión')).toHaveValue("Merge branch 'feature/busqueda'")
  await t.axe('fusión'); await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '30-fusion.png') })
  expect(everything()).toBe(before)

  // main se mueve con la revisión delante: se actualiza y hace falta mirarla otra vez.
  const moved = t.git(d, 'commit-tree', '-p', 'main', '-m', 'ajeno', 'main^{tree}').trim(); t.git(d, 'update-ref', 'refs/heads/main', moved)
  await dialog.getByRole('button', { name: 'Cambiar a main y fusionar' }).click()
  await expect(dialog.getByRole('alert')).toContainText(/main .*se ha movido.*La propuesta se ha actualizado/); expect(at()).toBe('feature/busqueda')
  await expect(dialog.getByRole('button', { name: /Destino/ })).toContainText(moved.slice(0, 8))
  await dialog.getByRole('button', { name: 'Cambiar a main y fusionar' }).click()
  await expect(page.getByText('feature/busqueda fusionada en main')).toBeVisible(); await expect(page.getByText('Ahora estás en main. No se ha publicado nada.')).toBeVisible()
  expect(at()).toBe('main'); expect(t.git(d, 'log', '-1', '--format=%P').trim()).toBe(`${moved} ${t.git(d, 'rev-parse', 'feature/busqueda').trim()}`)
  expect(t.git(d, 'status', '--porcelain')).toBe(''); expect(requests()).toEqual([])
  await page.getByRole('button', { name: 'Ver en historial' }).click()
  await expect(page.getByRole('option', { name: /Merge branch 'feature\/busqueda'/ })).toHaveAttribute('aria-selected', 'true')
  await page.waitForTimeout(400); await page.screenshot({ path: join(shots, '37-fusionada.png') })
  expect(t.console).toEqual([])
})

test('avance rápido con teclado, y sobre origin/main se ofrece la rama local que la sigue', async () => {
  shop(); t.git(d, 'switch', '-q', 'main'); t.git(d, 'switch', '-qc', 'feature/nueva'); put('n.ts', '1\n'); all('feat: nueva'); t.git(d, 'switch', '-q', 'main')
  const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  // Teclado: menú de la rama, con la activa como sugerencia.
  await branch('feature/nueva').focus(); await page.keyboard.press('Shift+F10'); await page.getByRole('menuitem', { name: 'Fusionar en main…' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Fusionar en main' })
  await expect(dialog.getByText('Avance rápido')).toBeVisible(); await expect(dialog.getByLabel('Mensaje de la fusión')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Fusionar en main' }).press('Enter')
  await expect(page.getByText('main ha avanzado 1 commit hasta feature/nueva')).toBeVisible()
  expect(t.git(d, 'rev-parse', 'main')).toBe(t.git(d, 'rev-parse', 'feature/nueva'))
  // Paleta, con el destino elegido. Ya integrada: se dice y no deja confirmar.
  await page.keyboard.press('Control+k'); await page.keyboard.type('fusionar ramas'); await page.keyboard.press('Enter')
  // Se escribe cuando se ve la pregunta, como haría una persona: sin esperar, en un equipo lento las primeras letras caen entre las dos ventanas.
  await expect(page.getByRole('dialog', { name: '¿Qué rama aporta los cambios?' }).getByRole('combobox')).toBeFocused(); await page.keyboard.type('feature/nueva'); await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: '¿En qué rama fusionas feature/nueva?' }).getByRole('combobox')).toBeFocused(); await page.keyboard.type('main'); await page.keyboard.press('Enter')
  await expect(dialog.getByText('Sin cambios que integrar')).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Fusionar en main' })).toBeDisabled(); await page.keyboard.press('Escape')
  // Mismo commit y otro nombre.
  await branch('feature/nueva').dragTo(branch('main')); await expect(page.getByRole('menu').getByText(/Sin cambios que integrar/)).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Fusionar en main…' })).toHaveAttribute('data-disabled', ''); await page.keyboard.press('Escape')
  // Sobre la remota: nunca se escribe en ella.
  const remotes = t.git(d, 'for-each-ref', 'refs/remotes')
  await nav().getByRole('button', { name: /^Remotas/ }).click(); await branch('fix/iva').first().dragTo(nav().getByTitle('origin/main')); await page.getByRole('menuitem', { name: 'Fusionar en main local…' }).click()
  await expect(dialog.getByText(/origin\/main no se toca/)).toBeVisible(); await dialog.getByRole('button', { name: 'Fusionar en main' }).click()
  await expect(page.getByText('fix/iva fusionada en main')).toBeVisible(); expect(t.git(d, 'for-each-ref', 'refs/remotes')).toBe(remotes)
  await branch('fix/iva').first().dragTo(nav().getByTitle('origin/develop')); await expect(page.getByRole('menuitem', { name: /Fusionar en develop local/ })).toBeVisible(); await page.keyboard.press('Escape')
  t.git(d, 'branch', '--unset-upstream', 'develop'); await page.keyboard.press('Control+r')
  await expect(async () => { await branch('fix/iva').first().dragTo(nav().getByTitle('origin/develop')); await expect(page.getByText('Ninguna rama local sigue a origin/develop.')).toBeVisible({ timeout: 1000 }) }).toPass(); await page.keyboard.press('Escape')
  expect(t.console).toEqual([])
})

test('conflicto: abre el primero, se puede abortar sin perder lo editado, y recuperarlo', async () => {
  shop(); t.git(d, 'switch', '-q', 'feature/carrito'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const main = t.git(d, 'rev-parse', 'main').trim()
  await branch('feature/carrito').dragTo(branch('main')); await page.getByRole('menuitem', { name: 'Fusionar en main…' }).click()
  await expect(page.getByText('1 conflicto previsto')).toBeVisible(); await page.getByRole('button', { name: 'Cambiar a main y fusionar' }).click()
  await expect(page.getByRole('region', { name: 'Conflicto en src/catalogo/precio.ts' })).toBeVisible()
  await expect(page.getByRole('form', { name: 'Terminar la fusión' }).getByText('Fusión en curso · 1 conflicto')).toBeVisible()
  expect(at()).toBe('main'); expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true)
  put('src/catalogo/precio.ts', PRICE('12.9')); await page.keyboard.press('Control+r')
  await page.getByRole('button', { name: 'Abortar fusión…' }).click()
  const dialog = page.getByRole('dialog', { name: '¿Abortar la fusión de feature/carrito?' })
  await expect(dialog.getByText('Se pierde del disco lo que has decidido en 1 archivo')).toBeVisible(); await expect(dialog.getByText(/Antes se guarda una copia en un stash/)).toBeVisible()
  await t.axe('abortar'); await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '35-abortar.png') })
  await dialog.getByRole('button', { name: 'Seguir con la fusión' }).click(); expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true)
  await page.getByRole('button', { name: 'Abortar fusión…' }).click(); await dialog.getByRole('button', { name: 'Abortar fusión' }).click()
  await expect(page.getByText('Fusión abortada. main está como antes de empezarla.')).toBeVisible()
  expect(t.git(d, 'rev-parse', 'HEAD').trim()).toBe(main); expect(t.git(d, 'status', '--porcelain')).toBe(''); expect(readFileSync(join(d, 'src/catalogo/precio.ts'), 'utf8')).toBe(PRICE('13.2'))
  await page.getByRole('button', { name: 'Aplicarlo…' }).click(); await page.getByRole('button', { name: 'Aplicar', exact: true }).click()
  await expect(page.getByText(/Stash aplicado/)).toBeVisible(); expect(readFileSync(join(d, 'src/catalogo/precio.ts'), 'utf8')).toBe(PRICE('12.9'))
  expect(t.console).toEqual([])
})

test('con cambios sin confirmar no fusiona: ofrece Cambios o el stash, y vuelve a la revisión', async () => {
  shop(); put('README.md', '# Tienda\n'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await branch('feature/busqueda').dragTo(branch('main')); await page.getByRole('menuitem', { name: 'Fusionar en main…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Fusionar en main' })
  await expect(dialog.getByText(/Hay cambios sin confirmar/)).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Cambiar a main y fusionar' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Guardar en un stash…' }).click(); await page.getByRole('button', { name: 'Guardar stash' }).click()
  await expect(dialog.getByRole('button', { name: 'Cambiar a main y fusionar' })).toBeEnabled(); expect(at()).toBe('feature/busqueda')
  await dialog.getByRole('button', { name: 'Cancelar' }).click(); expect(t.git(d, 'stash', 'list')).not.toBe('')
})

test('PR en GitHub: publicar solo esa rama, volver con el texto, crearla una vez y encontrarla después', async () => {
  shop(); t.git(d, 'switch', '-q', 'develop'); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d); const bare = join(t.base, 'tienda-telas.git')
  await branch('feature/busqueda').dragTo(branch('main')); await page.getByRole('menuitem', { name: 'Crear PR en GitHub…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Crear PR en GitHub' })
  await expect(dialog.getByText('acme/tienda-telas', { exact: false }).first()).toBeVisible(); await expect(dialog.getByText('ada-dev')).toBeVisible()
  await expect(dialog.getByText('feature/busqueda no está publicada en acme/tienda-telas.')).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Crear PR', exact: true })).toBeDisabled()
  await dialog.getByLabel('Título').fill('Búsqueda de telas')
  await dialog.getByRole('button', { name: 'Publicar feature/busqueda…' }).click()
  const push = page.getByRole('dialog', { name: 'Publicar feature/busqueda' }); await expect(push.getByRole('button', { name: 'Enviar a origin/feature/busqueda' })).toBeEnabled()
  const main = t.git(bare, 'rev-parse', 'main'); await push.getByRole('button', { name: 'Enviar a origin/feature/busqueda' }).click()
  await expect(dialog.getByLabel('Título')).toHaveValue('Búsqueda de telas'); await expect(dialog.getByRole('button', { name: 'Crear PR', exact: true })).toBeEnabled()
  expect(at()).toBe('develop'); expect(t.git(bare, 'rev-parse', 'main')).toBe(main); expect(t.git(bare, 'rev-parse', 'feature/busqueda')).toBe(t.git(d, 'rev-parse', 'feature/busqueda'))
  await expect(dialog.getByText('Llevará 2 commits')).toBeVisible(); await expect(dialog.getByRole('checkbox', { name: 'Crear como borrador' })).not.toBeChecked()
  await expect(page.getByText('feature/busqueda publicada en origin')).toHaveCount(0, { timeout: 8000 })
  await t.axe('PR'); await page.screenshot({ path: join(shots, '31-pr-github.png') })
  await dialog.getByRole('button', { name: 'Crear PR', exact: true }).dblclick()
  const made = page.getByRole('dialog', { name: 'PR #42 creada' }); await expect(made.getByText('https://github.com/acme/tienda-telas/pull/42')).toBeVisible(); await expect(made.getByText('Está abierta y lista para revisar.')).toBeVisible()
  await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '38-pr-creada.png') })
  const posts = requests().filter((r) => r.args.includes('POST')); expect(posts).toHaveLength(1)
  expect(posts[0]!.args).toEqual(['api', '--hostname', 'github.com', '--method', 'POST', 'repos/acme/tienda-telas/pulls', '--input', '-'])
  expect(posts[0]!.input).toMatchObject({ head: 'feature/busqueda', base: 'main', title: 'Búsqueda de telas', draft: false })
  await made.getByRole('button', { name: 'Abrir PR #42' }).click(); await expect.poll(opened).toBe('abrir https://github.com/acme/tienda-telas/pull/42\n'); await page.keyboard.press('Escape')
  // Otra vez la misma: se encuentra, no se crea otra.
  await branch('feature/busqueda').first().dragTo(branch('main').first()); await page.getByRole('menuitem', { name: 'Crear PR en GitHub…' }).click()
  await expect(dialog.getByText('#42 Búsqueda de telas')).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Abrir PR #42' })).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Crear PR', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape'); await t.log(); await expect(page.getByText('gh api --hostname github.com --method POST repos/acme/tienda-telas/pulls --input -')).toBeVisible()
  expect(t.console).toEqual([])
})

test('sin GitHub CLI quedan el texto y la página de GitHub, sin contenido en la dirección', async () => {
  shop({ gh: false }); const page = await t.launch({ width: 1366, height: 768 }); await t.open(d)
  await branch('fix/iva').first().dragTo(branch('main').first()); await page.getByRole('menuitem', { name: 'Crear PR en GitHub…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Crear PR en GitHub' })
  await expect(dialog.getByText('No se encuentra GitHub CLI')).toBeVisible(); await dialog.getByLabel('Título').fill('Secreto de la casa')
  await t.axe('PR sin sesión'); await page.waitForTimeout(200); await page.screenshot({ path: join(shots, '39-pr-sin-sesion.png') })
  await dialog.getByRole('button', { name: 'Copiar texto' }).click(); expect(await t.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('Secreto de la casa')
  await dialog.getByRole('button', { name: 'Continuar en GitHub' }).click()
  await expect.poll(opened).toBe('abrir https://github.com/acme/tienda-telas/compare/main...fix/iva?quick_pull=1\n')
  await expect(dialog).toBeVisible(); expect(readdirSync(t.base)).not.toContain('github.json.log')
})
