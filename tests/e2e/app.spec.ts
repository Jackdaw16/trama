import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, root, shots } from './app'

let t: TramaApp
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })
const taller = (): string => execFileSync(process.execPath, [join(root, 'scripts/demo-taller.mjs')], { env: t.env, encoding: 'utf8' }).trim()

test('T13 · la interfaz no tiene Node, ni red, ni navegación, y el contenido es inerte', async () => {
  const log = join(t.base, 'red.json')
  const page = await t.launch(undefined, [`--log-net-log=${log}`])
  const dir = t.demo()
  // Windows no admite < ni > en un nombre. Allí el HTML va en el contenido y en el mensaje del commit.
  const name = process.platform === 'win32' ? '&lt;img src=x onerror=window.hacked=1&gt;.txt' : '<img src=x onerror=window.hacked=1>.txt'
  writeFileSync(join(dir, name), '<script>window.hacked=1</script>\n')
  t.git(dir, 'commit', '-q', '--allow-empty', '-m', '<img src=x onerror=window.hacked=1>', '--only')
  await t.open(dir)
  await page.getByRole('option', { name: /onerror/ }).click()
  await page.locator('diffs-container [data-line]').first().waitFor()
  await page.keyboard.press('Control+1')
  await expect(page.getByRole('option', { name: /onerror/ })).toBeVisible()
  const probe = await page.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>
    const attempt = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return 'permitido' } catch { return 'bloqueado' } }
    return {
      node: [typeof w['require'], typeof w['process'], typeof w['module'], typeof w['electron']], hacked: w['hacked'],
      bridge: Object.values(w['trama'] as object).every((v) => typeof v === 'function'),
      fetch: await attempt(() => fetch('https://example.com')), self: await attempt(() => fetch('app://ui/index.html')),
      // Desde un temporizador: la evaluación del propio depurador está exenta de la CSP.
      eval: await new Promise<string>((done) => setTimeout(() => { try { (0, eval)('1'); done('permitido') } catch { done('bloqueado') } }, 0)), open: window.open('https://example.com') === null, frames: window.frames.length,
      unknown: await attempt(() => (w['trama'] as { exec?: () => Promise<unknown> }).exec!()),
      bad: await (window.trama.stage as unknown as (...a: unknown[]) => Promise<{ ok: boolean }>)({ repoId: 'x', generation: 0, cwd: '/' }, ['../../etc'], false)
    }
  })
  expect(probe).toMatchObject({ node: ['undefined', 'undefined', 'undefined', 'undefined'], hacked: undefined, bridge: true, fetch: 'bloqueado', self: 'bloqueado', eval: 'bloqueado', open: true, frames: 0, unknown: 'bloqueado', bad: { ok: false, code: 'BAD_REQUEST' } })
  const outside = await t.app.evaluate(async ({ session }) => {
    const go = async (url: string): Promise<string> => { try { await session.fromPartition('trama-ai').fetch(url); return 'permitido' } catch { return 'bloqueado' } }
    return [await go('https://example.com/'), await go('https://redirector.gvt1.com/')]
  })
  expect(outside).toEqual(['bloqueado', 'bloqueado'])
  await page.evaluate(() => { location.href = 'https://example.com/' })
  await page.waitForTimeout(300)
  expect(page.url()).toBe('app://ui/index.html')
  const prefs = await t.app.evaluate(({ BrowserWindow }) => {
    const p = (BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences()
    return { nodeIntegration: p['nodeIntegration'], contextIsolation: p['contextIsolation'], sandbox: p['sandbox'], webSecurity: p['webSecurity'], webviewTag: p['webviewTag'] }
  })
  expect(prefs).toEqual({ nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false })
  await page.waitForTimeout(1500)
  await t.close()
  // Registro de red de Chromium: aunque un servicio interno lo intente, ninguna conexión se establece.
  const net = readFileSync(log, 'utf8')
  expect(net.length).toBeGreaterThan(1000)
  expect([...net.matchAll(/"remote_address":"([^"]+)"/g)].map((m) => m[1])).toEqual([])
})

test('historial: selección, padre alternativo, diff y vuelta al mismo punto', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const dir = taller()
  await t.open(dir)
  await page.keyboard.press('Control+1')
  await page.getByRole('option', { name: /Integra tres actualizaciones/ }).click()
  await expect(page.getByRole('listbox', { name: 'Archivos del commit' }).getByRole('option')).toHaveCount(2)
  await page.getByRole('radio', { name: 'con el 2.º' }).click()
  await expect(page.getByRole('listbox', { name: 'Archivos del commit' }).getByRole('option', { name: /a\.txt/ })).toBeVisible()
  const history = page.getByRole('listbox', { name: 'Historial de commits' })
  await history.focus(); await page.keyboard.press('End')
  await expect(page.getByRole('heading', { name: 'chore: estructura inicial del proyecto' })).toBeVisible()
  const before = await history.evaluate((e) => e.scrollTop)
  expect(before).toBeGreaterThan(50)
  await page.getByRole('listbox', { name: 'Archivos del commit' }).getByRole('option').first().click()
  await page.locator('diffs-container [data-line]').first().waitFor()
  await page.getByRole('button', { name: 'Volver al historial' }).click()
  await expect.poll(() => history.evaluate((e) => e.scrollTop)).toBe(before)
  await expect(page.getByRole('option', { name: /estructura inicial/ })).toHaveAttribute('aria-selected', 'true')
  // Un commit nuevo hecho fuera se añade arriba sin mover lo que se estaba mirando.
  const firstVisible = (): Promise<string> => history.evaluate((e) => { const top = e.getBoundingClientRect().top; return [...e.querySelectorAll('[role=option]')].find((r) => r.getBoundingClientRect().bottom > top + 1)!.id })
  const anchored = await firstVisible()
  t.git(dir, 'commit', '-q', '--allow-empty', '-m', 'chore: desde otra ventana')
  await page.keyboard.press('Control+r')
  await expect.poll(() => history.evaluate((e) => e.scrollTop)).toBe(before + 30)
  expect(await firstVisible()).toBe(anchored)
  await page.getByRole('button', { name: 'feat/busqueda' }).first().click()
  await expect(page.getByRole('option', { name: /acentos y mayúsculas/ })).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: join(shots, '06-historial-oscuro.png') })
  await page.getByRole('option', { name: /separa el cálculo/ }).click()
  await page.getByRole('button', { name: 'Seguir el hilo' }).click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(shots, '07-seguir-el-hilo.png') })
})

test('remotos: clonar, publicar, traer y simular una fusión desde la interfaz', async () => {
  const page = await t.launch()
  const dir = t.demo()
  const bare = join(dir, '../origin.git')
  await t.open(dir)
  await page.keyboard.press('Control+k'); await page.keyboard.type('clonar'); await page.keyboard.press('Enter')
  await page.getByLabel('Dirección').fill(bare)
  await t.answerFolder(t.base)
  await page.getByRole('button', { name: 'Elegir…' }).click()
  await page.getByLabel('Nombre de la carpeta').fill('copia')
  await page.getByRole('button', { name: /^Clonar/ }).last().click()
  await expect(page.getByText('copia clonado')).toBeVisible()
  const copy = join(t.base, 'copia')
  expect(existsSync(join(copy, 'price.ts'))).toBe(true)

  writeFileSync(join(copy, 'nuevo.ts'), 'export {}\n')
  await page.keyboard.press('Control+2'); await page.keyboard.press('Control+r')
  await page.getByRole('option', { name: /^nuevo\.ts/ }).waitFor(); await t.idle(); await page.getByRole('option', { name: /^nuevo\.ts/ }).dblclick()
  await expect(page.getByRole('listbox', { name: 'Preparados' }).getByRole('option')).toHaveCount(1); await t.idle()
  await page.getByLabel('Asunto del commit').fill('feat: nuevo')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByText(/creado en main/)).toBeVisible()
  await page.getByRole('button', { name: 'Push' }).click()
  await expect(page.getByText('Se enviará 1 commit')).toBeVisible()
  await page.getByRole('button', { name: 'Enviar a origin/main' }).click()
  await expect(page.getByText('main publicada en origin')).toBeVisible()
  expect(t.git(bare, 'rev-parse', 'main')).toBe(t.git(copy, 'rev-parse', 'HEAD'))

  t.git(dir, 'stash', '-u')
  await page.getByRole('tab', { name: /^demo con espacios/ }).click()
  await expect(page.getByRole('tab', { name: /^demo con espacios/ })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Fetch' }).click()
  await expect(page.getByText('1 rama actualizada desde origin')).toBeVisible()
  await page.getByRole('button', { name: 'Pull FF' }).click()
  await expect(page.getByText('Rama avanzada 1 commit')).toBeVisible()
  expect(t.git(dir, 'rev-parse', 'HEAD')).toBe(t.git(copy, 'rev-parse', 'HEAD'))

  await page.getByRole('button', { name: 'feat/tax' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Ver qué aporta a main' }).click()
  await expect(page.getByText(/ya contiene todo lo de feat\/tax/)).toBeVisible()
  await page.getByRole('button', { name: 'Registro de Git' }).click()
  await expect(page.getByRole('dialog').getByText(/git merge --ff-only/)).toBeVisible()
})

test('ramas y stash desde la interfaz', async () => {
  const page = await t.launch()
  const dir = t.demo()
  await t.open(dir)
  await page.keyboard.press('Control+k'); await page.keyboard.type('stash'); await page.keyboard.press('Enter')
  await expect(page.getByText(/2 archivos nuevos quedan fuera/)).toBeVisible()
  await page.getByLabel('Título').fill('precio a medias')
  await page.getByRole('button', { name: 'Guardar stash' }).click()
  await expect(page.getByText(/Stash guardado/)).toBeVisible()
  expect(readFileSync(join(dir, 'price.ts'), 'utf8')).toBe('export const price = 1\n')
  t.git(dir, 'clean', '-fdq')
  await page.keyboard.press('Control+r')
  // «Cambiar a ella» sale marcado solo si el árbol ya se ve limpio al abrir el diálogo.
  await expect(page.getByRole('status').getByText(/limpio/)).toBeVisible(); await t.idle()
  await page.getByRole('button', { name: 'Crear rama' }).click()
  await page.getByLabel('Nombre').fill('feat')
  await page.getByRole('dialog').getByRole('button', { name: 'Crear rama' }).click()
  await expect(page.getByRole('alert')).toContainText('Choca con la rama feat/tax')
  await page.getByLabel('Nombre').fill('precio nuevo')
  await page.getByRole('dialog').getByRole('button', { name: 'Crear rama' }).click()
  await expect(page.getByText(/Rama precio-nuevo creada/)).toBeVisible()
  expect(t.git(dir, 'branch', '--show-current').trim()).toBe('precio-nuevo')
  await page.getByRole('button', { name: /precio a medias/ }).click()
  await page.getByRole('button', { name: 'Aplicar', exact: true }).click()
  await expect(page.getByText(/Stash aplicado/)).toBeVisible()
  expect(t.git(dir, 'show', ':price.ts')).toBe('export const price = 2\n')
  expect(t.git(dir, 'stash', 'list')).toContain('precio a medias')
})

for (const theme of ['oscuro', 'claro'] as const) {
  test(`accesibilidad y ajuste en tema ${theme}`, async () => {
    const page = await t.launch({ width: 1366, height: 768 })
    await t.open(taller())
    if (theme === 'claro') { await page.keyboard.press('Control+k'); await page.keyboard.type('tema claro'); await page.keyboard.press('Enter'); await expect(page.locator('html')).toHaveAttribute('data-theme', 'light') }
    const audit = async (where: string): Promise<void> => { await page.waitForTimeout(400); await t.axe(where) }
    const fits = async (): Promise<void> => {
      const box = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight }))
      expect(box.w).toBeLessThanOrEqual(box.iw); expect(box.h).toBeLessThanOrEqual(box.ih)
    }
    await page.getByRole('option', { name: /^ofertas\.ts .*modificado/ }).first().click()
    await page.locator('diffs-container [data-line]').first().waitFor()
    await audit('cambios')
    if (theme === 'claro') await page.screenshot({ path: join(shots, '08-cambios-claro.png') })
    await page.keyboard.press('Control+1'); await audit('historial')
    if (theme === 'claro') await page.screenshot({ path: join(shots, '09-historial-claro.png') })
    await page.getByRole('button', { name: 'Ajustes' }).click(); await audit('ajustes'); await page.keyboard.press('Escape')
    await page.keyboard.press('Control+k'); await audit('paleta'); await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Push' }).click(); await page.getByRole('button', { name: /Enviar a origin/ }).waitFor(); await audit('push'); await page.keyboard.press('Escape')
    await page.keyboard.press('Control+3'); await audit('comparar, inicio')
    await page.getByRole('button', { name: /^feat\/temporada/ }).dragTo(page.getByRole('button', { name: /^feat\/rollos/ }))
    await page.getByRole('menuitem', { name: 'Comparar' }).waitFor(); await page.waitForTimeout(300); await t.axe('menú al soltar', { menu: true }); await page.getByRole('menuitem', { name: 'Comparar' }).click()
    await expect(page.getByRole('region', { name: 'Dónde chocaría' })).toBeVisible(); await audit('comparar')
    if (theme === 'claro') await page.screenshot({ path: join(shots, '21-comparar-claro.png') })
    for (const size of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 1024, height: 640 }, { width: 900, height: 600 }]) {
      await t.resize(size); await fits()
      await page.keyboard.press('Control+2')
      const commit = page.getByRole('button', { name: /^Confirmar/ })
      await expect(commit).toBeInViewport({ ratio: 1 })
      if (size.width === 1024) await page.screenshot({ path: join(shots, `10-1024x640-${theme}.png`) })
      if (size.width === 1440) await page.screenshot({ path: join(shots, `22-1440x900-cambios-${theme}.png`) })
      await page.keyboard.press('Control+3'); await fits()
      await expect(page.getByRole('region', { name: 'Dónde chocaría' })).toBeVisible()
      if (size.width === 1024) await page.screenshot({ path: join(shots, `23-1024x640-comparar-${theme}.png`) })
      await page.keyboard.press('Control+1'); await fits()
      if (size.width === 1440) { await page.waitForTimeout(200); await page.screenshot({ path: join(shots, `22-1440x900-historial-${theme}.png`) }) }
    }
    expect(t.console).toEqual([])
  })
}

test('escala del 125 %, proporciones guardadas y restauradas', async () => {
  // 1366×768 físicos al 125 % dejan 1093×614 puntos de interfaz.
  let page = await t.launch({ width: 1093, height: 614 }, [], 1.25)
  const dir = taller()
  await t.open(dir)
  await page.getByRole('option', { name: /^ofertas\.ts .*modificado/ }).first().click()
  await page.locator('diffs-container [data-line]').first().waitFor()
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(shots, '11-escala-125.png'), scale: 'device' })
  const clipped = await page.evaluate(() => [...document.querySelectorAll('button, h2, [role=tab]')].filter((e) => { const s = getComputedStyle(e); return e.scrollHeight > e.clientHeight + 2 && s.overflowY !== 'auto' && (e as HTMLElement).innerText !== '' }).map((e) => (e as HTMLElement).innerText))
  expect(clipped).toEqual([])
  await expect(page.getByRole('button', { name: /^Confirmar/ })).toBeInViewport({ ratio: 1 })
  await t.close(); page = await t.launch({ width: 1366, height: 768 })
  await page.getByRole('button', { name: /^tienda-telas/ }).click()
  const details = page.locator('#details')
  const width = async (): Promise<number> => Math.round((await details.boundingBox())?.width ?? 0)
  await expect.poll(width).toBeGreaterThan(330)
  const handle = (await page.getByRole('separator').last().boundingBox())!
  await page.mouse.move(handle.x, handle.y + 300); await page.mouse.down(); await page.mouse.move(handle.x - 90, handle.y + 300, { steps: 6 }); await page.mouse.up()
  const wide = await width()
  expect(wide).toBeGreaterThan(410)
  await page.waitForTimeout(400)
  await t.close(); await t.launch({ width: 1366, height: 768 })
  await t.page.getByRole('button', { name: /^tienda-telas/ }).click()
  await expect.poll(async () => Math.abs((await t.page.locator('#details').boundingBox())!.width - wide)).toBeLessThan(4)
  await t.page.getByRole('button', { name: 'Ajustes' }).click()
  await t.page.getByRole('button', { name: 'Restaurar proporciones' }).click()
  await expect.poll(async () => Math.abs((await t.page.locator('#details').boundingBox())!.width - 340)).toBeLessThan(4)
  mkdirSync(shots, { recursive: true })
})

test('menús contextuales con teclado, y Escape vuelve del diff histórico', async () => {
  const page = await t.launch()
  await t.open(t.demo())
  await page.getByRole('listbox', { name: 'Sin preparar' }).focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: 'Copiar ruta relativa' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+1')
  await page.getByRole('listbox', { name: 'Historial de commits' }).getByRole('option').first().waitFor(); await page.getByRole('listbox', { name: 'Historial de commits' }).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Crear rama desde aquí…' }).press('Enter')
  await expect(page.getByRole('dialog', { name: 'Crear rama' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('listbox', { name: 'Archivos del commit' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Volver al historial' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox', { name: 'Historial de commits' })).toBeVisible()
})
