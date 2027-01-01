// Prueba de humo sobre la aplicación empaquetada o instalada: node scripts/smoke-packaged.mjs <ejecutable>
// Con --compilada en lugar del ejecutable, sobre `out/` y el Electron del proyecto: es lo mismo sin empaquetar (npm run test:humo).
// No usa el depurador de Node (está cerrado en el binario). Maneja la interfaz por el puerto de Chromium y
// comprueba cada resultado con Git. Solo toca carpetas temporales nuevas. Con --papelera manda además dos archivos de prueba a
// la papelera de verdad: en Windows quedan en la Papelera de reciclaje, y por eso hay que pedirlo.
import { chromium, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const compiled = process.argv[2] === '--compilada'
const executable = compiled ? createRequire(import.meta.url)('electron') : process.argv[2]
if (!executable) { console.error('Falta la ruta del ejecutable'); process.exit(2) }
// En macOS la carpeta temporal ya es larga, y un socket de Chromium dentro de otra más pasaría del límite del sistema.
const base = realpathSync.native(mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'trama-humo-')))
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_|^ELECTRON_/i.test(k)))
Object.assign(env, { HOME: base, USERPROFILE: base, TMPDIR: base, TEMP: base, TMP: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base, 'gitconfig') })
writeFileSync(join(base, 'gitconfig'), '[user]\n\tname = Humo\n\temail = humo@example.invalid\n')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' })
const output = execFileSync(process.execPath, [join(root, 'scripts/demo.mjs')], { env, encoding: 'utf8' })
const dir = realpathSync.native(output.slice(0, output.indexOf(' ##')))
// El diálogo nativo no se puede automatizar: se siembra un reciente sin confianza, que obliga a pasar por el mismo aviso.
const data = join(base, 'datos'); mkdirSync(data)
// Un segundo proyecto con una fusión a medias: sirve para las pestañas, para comparar y para resolver.
const other = join(base, 'otro'); mkdirSync(other); git(other, 'init', '-q', '-b', 'main')
const save = (text, message) => { writeFileSync(join(other, 'tela.txt'), text); git(other, 'add', '-A'); git(other, 'commit', '-qm', message) }
save('uno\nbase\ntres\n', 'base'); git(other, 'switch', '-q', '-c', 'suya'); save('uno\nsuyo\ntres\n', 'suyo'); git(other, 'switch', '-q', 'main'); save('uno\nmío\ntres\n', 'mío')
// Y un worktree enlazado de ese mismo proyecto, en una ruta con espacios y tildes.
const tree = join(base, 'árbol ñandú'); git(other, 'worktree', 'add', '-q', '-b', 'taller', tree)
writeFileSync(join(data, 'preferences.json'), JSON.stringify({ version: 1, recents: [{ id: 'humo', name: basename(dir), path: dir, lastOpened: 2, trust: null }, { id: 'otro', name: 'otro', path: other, lastOpened: 1, trust: null }, { id: 'arbol', name: basename(tree), path: tree, lastOpened: 0, trust: null }] }))

const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
// Por el puerto de Chromium todo parece visible aunque la ventana no se haya llegado a crear. En Wayland se le pregunta al protocolo.
const wayland = process.platform === 'linux' && Boolean(process.env.WAYLAND_DISPLAY)
let windowed = false
async function start() {
  const port = await freePort()
  const child = spawn(executable, [...(compiled ? [join(root, 'out/main/index.cjs')] : []), `--user-data-dir=${data}`, `--remote-debugging-port=${port}`], { env: wayland ? { ...env, WAYLAND_DEBUG: 'client' } : env, stdio: ['ignore', 'ignore', wayland ? 'pipe' : 'ignore'] })
  child.stderr?.on('data', (text) => { windowed ||= text.includes('get_toplevel') })
  const exited = new Promise((done) => child.on('exit', done))
  let browser
  for (let i = 0; !browser; i++) {
    if (i > 80) throw new Error('La aplicación no ha arrancado')
    await new Promise((r) => setTimeout(r, 250))
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null)
  }
  const context = browser.contexts()[0]
  const page = context.pages()[0] ?? (await context.waitForEvent('page'))
  return { page, stop: async () => { await page.evaluate(() => window.trama.allowClose()).catch(() => undefined); await browser.close().catch(() => undefined); await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]); child.kill() } }
}
const step = (text) => console.log(`✓ ${text}`)
let page, stop
try {
  ({ page, stop } = await start())
  await page.getByRole('button', { name: /^demo con espacios/ }).click()
  expect(page.url()).toBe('app://ui/index.html')
  // Como haría una persona: no se pide nada mientras hay algo en marcha.
  const settled = async () => { await page.waitForTimeout(350); await expect(page.locator('[data-busy]')).toHaveCount(0, { timeout: 20_000 }) }
  const refresh = async () => { await settled(); await page.keyboard.press('Control+r'); await settled() }
  step('arranca sin servidor de desarrollo, desde app://ui')
  if (wayland) { await expect.poll(() => windowed, { timeout: 10_000 }).toBe(true); step('la ventana aparece en Wayland') }
  await page.getByRole('button', { name: 'Confiar y abrir' }).click()
  const lines = async () => (await page.locator('diffs-container [data-line]').allInnerTexts()).map((l) => l.trimEnd()).join('|')
  await page.getByRole('listbox', { name: 'Preparados' }).getByRole('option', { name: /^price\.ts/ }).click()
  await expect.poll(lines).toBe('export const price = 1|export const price = 2')
  await page.getByRole('listbox', { name: 'Sin preparar' }).getByRole('option', { name: /^price\.ts/ }).click()
  await expect.poll(lines).toBe('export const price = 2|export const price = 3')
  step('distingue 1 → 2 de 2 → 3')
  await expect.poll(() => page.locator('diffs-container [data-line] span[style*="color"], diffs-container [data-line] span[style*="--diffs"]').count()).toBeGreaterThan(2)
  step('el resaltado de sintaxis funciona empaquetado, con CSP y worker')
  await page.getByLabel('Asunto del commit').fill('chore: prueba del paquete instalado')
  await page.keyboard.press('Control+Enter')
  await page.getByText(/creado en main/).waitFor()
  expect(git(dir, 'show', 'HEAD:price.ts')).toBe('export const price = 2\n')
  expect(readFileSync(join(dir, 'price.ts'), 'utf8')).toBe('export const price = 3\n')
  step('el commit contiene el 2 y el disco conserva el 3')
  if (process.argv[3] && !process.argv[3].startsWith('--')) await page.screenshot({ path: process.argv[3] })
  // Un borrador en la primera, otra pestaña, y volver.
  await page.getByLabel('Asunto del commit').fill('borrador de la primera')
  await page.keyboard.press('Control+k'); await page.getByRole('combobox', { name: 'Buscar o hacer' }).fill('otro'); await page.getByRole('option', { name: /^otro/ }).click()
  await page.getByRole('button', { name: 'Confiar y abrir' }).click()
  const tab = (name) => page.locator(`[data-tabstrip] [role=tab][data-name="${name}"]`)
  await expect(tab('otro')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Control+k'); await page.getByRole('combobox', { name: 'Buscar o hacer' }).fill('comparar suya'); await page.keyboard.press('Enter')
  await expect(page.getByText('Chocaría en 1 archivo')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Dónde chocaría' })).toContainText('suyo')
  expect(git(other, 'status', '--porcelain')).toBe('')
  step('compara dos ramas y enseña dónde chocarían, sin tocar nada')
  // Git borra el archivo y lo crea de nuevo al restaurarlo: leerlo justo en medio no es un fallo.
  const tela = () => { try { return readFileSync(join(other, 'tela.txt'), 'utf8') } catch { return '' } }
  try { git(other, 'merge', '-q', 'suya') } catch { /* conflicto esperado */ }
  await refresh(); await page.keyboard.press('Control+2')
  await page.getByRole('radio', { name: 'Los dos', exact: true }).click()
  await page.getByRole('button', { name: 'Guardar en el disco' }).click()
  await expect.poll(() => tela()).toBe('uno\nmío\nsuyo\ntres\n')
  await page.getByRole('button', { name: 'Marcar como resuelto' }).click()
  await page.getByRole('button', { name: 'Terminar la fusión en main' }).click()
  await page.getByText(/Fusión terminada en main/).waitFor()
  expect(git(other, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
  step('resuelve un conflicto y termina la fusión en tres pasos separados')
  // Arrastrar una rama sobre otra: menú, revisión y fusión. La rama se crea sin tocar el árbol de trabajo.
  const rama = 'feature/telas/retales'; const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: other, env, input: 'retales\n', encoding: 'utf8' }).trim()
  const arbol = execFileSync('git', ['mktree'], { cwd: other, env, input: `${git(other, 'ls-tree', 'suya')}100644 blob ${blob}\tretales.txt\n`, encoding: 'utf8' }).trim()
  const aporta = git(other, 'commit-tree', arbol, '-p', 'suya', '-m', 'retales').trim(); git(other, 'update-ref', `refs/heads/${rama}`, aporta); const antes = git(other, 'rev-parse', 'main').trim()
  // Con una sola rama dentro no habría carpeta.
  git(other, 'update-ref', 'refs/heads/feature/telas/rollos', 'suya')
  await refresh()
  // En una ventana estrecha el panel de ramas está recogido: se abre con su botón y se cierra con Esc.
  const side = page.getByRole('button', { name: 'Ramas y stashes' }); const narrow = await side.isVisible(); if (narrow) await side.click()
  const nav = page.getByRole('navigation', { name: 'Referencias' }); await expect(nav.locator('button[title="feature/telas"]')).toHaveAttribute('aria-expanded', 'true')
  const from = await nav.getByTitle(rama, { exact: true }).boundingBox(); const to = await nav.getByTitle(/^main(?:\n|$)/).boundingBox()
  await page.mouse.move(from.x + 60, from.y + 10); await page.mouse.down(); await page.mouse.move(from.x + 70, from.y + 16, { steps: 4 }); await page.mouse.move(to.x + 80, to.y + 12, { steps: 8 }); await page.mouse.up()
  await page.getByRole('menuitem', { name: 'Fusionar en main…' }).waitFor(); expect(git(other, 'rev-parse', 'main').trim()).toBe(antes)
  await page.getByRole('menuitem', { name: 'Fusionar en main…' }).click(); await page.getByText('Sin conflictos', { exact: true }).waitFor(); await page.getByRole('button', { name: 'Fusionar en main', exact: true }).click()
  await expect.poll(() => git(other, 'log', '-1', '--format=%P', 'main').trim(), { timeout: 20_000 }).toBe(`${antes} ${aporta}`)
  // El commit existe antes de que Trama acabe: hasta que se cierra el diálogo, el índice sigue siendo suyo.
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  expect(readFileSync(join(other, 'retales.txt'), 'utf8').trim()).toBe('retales'); expect(git(other, 'status', '--porcelain')).toBe('')
  if (narrow) { await nav.getByLabel('Filtrar referencias').press('Escape'); await expect(side).toHaveAttribute('aria-expanded', 'false') }
  step('ramas en carpetas; arrastrar una sobre otra pregunta, revisa y fusiona con sus dos padres')
  // El menú de un archivo: descartar vuelve al índice y conserva lo preparado.
  writeFileSync(join(other, 'tela.txt'), 'preparado\n'); git(other, 'add', 'tela.txt'); writeFileSync(join(other, 'tela.txt'), 'en disco\n'); writeFileSync(join(other, 'sobra ñ.txt'), 'sobra\n')
  await refresh(); await page.keyboard.press('Control+2')
  const disk = page.getByRole('listbox', { name: 'Sin preparar' })
  await disk.getByRole('option', { name: /^tela/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Descartar cambios sin preparar…' }).click(); await page.getByRole('dialog').getByRole('button', { name: /^Descartar/ }).click()
  await expect.poll(() => tela().trim()).toBe('preparado'); expect(git(other, 'show', ':tela.txt')).toBe('preparado\n')
  step('descartar deja en el disco lo preparado y no toca el índice')
  if (process.argv.includes('--papelera')) {
    writeFileSync(join(other, 'sobra [2].txt'), 'sobra\n'); await refresh()
    await disk.getByRole('option', { name: /^sobra ñ/ }).click(); await disk.getByRole('option', { name: /^sobra \[2\]/ }).click({ modifiers: ['ControlOrMeta'] })
    await disk.getByRole('option', { name: /^sobra ñ/ }).click({ button: 'right' }); await page.getByRole('menuitem', { name: /papelera/i }).click(); await page.getByRole('dialog').getByRole('button', { name: /papelera/i }).click()
    const gone = () => !existsSync(join(other, 'sobra ñ.txt')) && !existsSync(join(other, 'sobra [2].txt')); const refused = page.getByText(/no se ha podido|sigue en el disco/i).first()
    await expect.poll(async () => gone() || (await refused.isVisible()), { timeout: 20_000 }).toBe(true)
    step(gone() ? 'dos archivos nuevos han ido a la papelera del sistema' : `este sistema no tiene papelera: «${(await refused.innerText()).replace(/\s+/g, ' ')}», y el archivo sigue`)
  }
  for (const f of ['sobra ñ.txt', 'sobra [2].txt']) rmSync(join(other, f), { force: true })
  git(other, 'reset', '-q', '--hard')
  // Una rama sin registro y un hook que rehace el commit para añadirle un archivo.
  git(other, 'config', 'core.logAllRefUpdates', 'false'); rmSync(join(other, '.git/logs'), { recursive: true, force: true }); mkdirSync(join(other, '.git/hooks'), { recursive: true })
  writeFileSync(join(other, '.git/hooks/post-commit'), '#!/bin/sh\n[ -f .git/una ] && exit 0\ntouch .git/una\necho v > version\ngit add version\ngit commit -q --amend --no-edit\n', { mode: 0o755 })
  writeFileSync(join(other, 'tela.txt'), 'con hook\n'); git(other, 'add', 'tela.txt'); await refresh(); await page.keyboard.press('Control+2')
  await page.getByRole('listbox', { name: 'Preparados' }).getByRole('option', { name: /^tela/ }).waitFor()
  await page.getByLabel('Asunto del commit').fill('lo rehace un hook'); await page.keyboard.press('Control+Enter')
  await page.getByText(new RegExp('^Commit [0-9a-f]{8} creado en main')).last().waitFor()
  await expect(page.getByText(`Commit ${git(other, 'rev-parse', 'main').slice(0, 8)} creado en main`)).toBeVisible()
  expect(git(other, 'show', 'main:version').trim()).toBe('v'); expect(git(other, 'status', '--porcelain')).toBe('')
  rmSync(join(other, '.git/hooks/post-commit')); git(other, 'config', '--unset', 'core.logAllRefUpdates')
  step('un hook rehace el commit en una rama sin registro: se identifica el definitivo y no queda ninguna baja preparada')
  // Un hook lento en el worktree. Mientras corre se cambia de pestaña y otro Git prepara un archivo que nadie ha revisado.
  mkdirSync(join(other, '.git/hooks'), { recursive: true })
  writeFileSync(join(other, '.git/hooks/pre-commit'), '#!/bin/sh\nd=$(git rev-parse --git-dir)\ntouch "$d/en-marcha"\nwhile [ ! -f "$d/sigue" ]; do sleep 0.1; done\n', { mode: 0o755 })
  writeFileSync(join(tree, 'tela.txt'), 'revisado\n'); git(tree, 'add', 'tela.txt')
  const head = git(other, 'rev-parse', 'main'); const own = git(tree, 'rev-parse', '--absolute-git-dir').trim()
  await page.keyboard.press('Control+k'); await page.getByRole('combobox', { name: 'Buscar o hacer' }).fill('ñandú'); await page.getByRole('option', { name: /^árbol/ }).click()
  await page.getByRole('button', { name: 'Confiar y abrir' }).click()
  await page.getByRole('listbox', { name: 'Preparados' }).getByRole('option', { name: /^tela/ }).waitFor()
  await page.getByLabel('Asunto del commit').fill('solo tela'); await page.keyboard.press('Control+Enter')
  await expect.poll(() => existsSync(join(own, 'en-marcha')), { timeout: 20_000 }).toBe(true)
  await tab('otro').click(); await expect(tab('otro')).toHaveAttribute('aria-selected', 'true')
  writeFileSync(join(tree, 'ajeno.txt'), 'ajeno\n'); git(tree, 'add', 'ajeno.txt'); writeFileSync(join(own, 'sigue'), '')
  await expect.poll(() => git(tree, 'log', '-1', '--format=%s').trim(), { timeout: 20_000 }).toBe('solo tela')
  await tab(basename(tree)).click(); await page.getByText(/mientras confirmabas: ajeno\.txt/).waitFor()
  expect(git(tree, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('tela.txt')
  expect(git(tree, 'diff', '--cached', '--name-only').trim()).toBe('ajeno.txt')
  expect(git(other, 'rev-parse', 'main')).toBe(head); expect(git(other, 'status', '--porcelain')).toBe('')
  step('dos worktrees, un hook lento y otro Git escribiendo: el commit lleva solo lo revisado y nada se mezcla')
  await tab(basename(dir)).click()
  await expect(page.getByLabel('Asunto del commit')).toHaveValue('borrador de la primera')
  await page.getByLabel('Asunto del commit').fill('')
  step('al volver a la primera pestaña, su borrador sigue ahí')
  // Un remoto local tiene que estar cerrado en producción.
  // Hay un commit por publicar: a la vista está Push, y Fetch, en el menú.
  await expect(page.getByRole('button', { name: /^Push/ })).toBeVisible(); await page.getByRole('button', { name: 'Más acciones con el remoto' }).click(); await page.getByRole('menuitem', { name: /^Fetch/ }).click()
  await page.getByText(/usa un transporte que Trama no admite/).waitFor()
  step('el transporte local de las pruebas no existe en producción')
  await stop()
  ;({ page, stop } = await start())
  await page.getByRole('button', { name: /^demo con espacios/ }).click()
  await expect(page.getByRole('listbox', { name: 'Sin preparar' }).getByRole('option')).toHaveCount(3)
  await expect(page.getByRole('listbox', { name: 'Preparados' }).getByRole('option')).toHaveCount(0)
  step('tras reiniciar, abre sin volver a pedir confianza y coincide con Git')
  await stop()
  console.log('Prueba de humo superada')
} catch (error) {
  // Lo que se veía al fallar vale más que la traza: sin esto, un fallo en otro equipo no se puede entender.
  mkdirSync(join(root, 'test-results'), { recursive: true })
  const picture = join(root, 'test-results', 'humo-fallo.png')
  const notices = await page?.locator('[role=status], [aria-live], [role=dialog]').allInnerTexts().catch(() => [])
  await page?.screenshot({ path: picture }).then(() => console.error(`Pantalla al fallar: ${picture}`), () => undefined)
  console.error(`Avisos en pantalla: ${notices?.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ') || 'ninguno'}`)
  await stop?.()
  throw error
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
