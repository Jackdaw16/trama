import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TramaApp, root, shots } from './app'

mkdirSync(shots, { recursive: true })
let t: TramaApp
test.beforeEach(() => { t = new TramaApp() })
test.afterEach(async () => { await t.close(); t.dispose() })
const taller = (): string => execFileSync(process.execPath, [join(root, 'scripts/demo-taller.mjs')], { env: t.env, encoding: 'utf8' }).trim()
const ROLLOS = 'feat/rollos-y-retales-con-descuento-por-volumen'
const view = (source: string, target: string) => t.page.getByRole('region', { name: `Qué aporta ${source} a ${target}`, exact: true })
const files = () => t.page.getByRole('listbox', { name: 'Archivos de la comparación' })

/** Todo lo que comparar no puede tocar, leído con Git y sin que Git refresque nada. */
function everything(d: string): string {
  const objects = readdirSync(join(d, '.git/objects')).flatMap((dir) => readdirSync(join(d, '.git/objects', dir)).map((f) => `${dir}/${f}`)).sort().join('\n')
  return [t.git(d, 'for-each-ref'), readFileSync(join(d, '.git/HEAD'), 'utf8'), readFileSync(join(d, '.git/index')).toString('base64'), t.git(d, '--no-optional-locks', 'status', '--porcelain=v2', '-uall'), t.git(d, 'stash', 'list'), objects].join('\n==\n')
}

test('arrastrar una rama sobre otra pregunta qué hacer; compararlas no toca nada', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = taller(); await t.open(d)
  await page.keyboard.press('Control+1')
  const history = page.getByRole('listbox', { name: 'Historial de commits' })
  await page.getByRole('option', { name: /Integra tres actualizaciones/ }).click()
  await history.evaluate((e) => { e.scrollTop = 210 })
  const before = everything(d)

  // Esc a mitad del arrastre: no pasa nada.
  const from = (await page.getByRole('button', { name: /^feat\/temporada/ }).boundingBox())!; const to = (await page.getByRole('button', { name: /^feat\/rollos/ }).boundingBox())!
  await page.mouse.move(from.x + 60, from.y + 12); await page.mouse.down(); await page.mouse.move(to.x + 60, to.y + 18, { steps: 5 }); await page.mouse.move(to.x + 62, to.y + 12, { steps: 3 })
  await expect(page.getByRole('status').filter({ hasText: 'Suelta para elegir qué hacer' })).toContainText(`feat/temporada`)
  await expect(page.getByRole('status').filter({ hasText: 'Suelta para elegir qué hacer' })).toContainText(ROLLOS)
  await page.screenshot({ path: join(shots, '15-arrastrar.png') })
  await page.keyboard.press('Escape'); await page.mouse.up()
  await expect(history).toBeVisible(); await expect(page.getByRole('menu')).toHaveCount(0)

  // Soltar abre el menú; Esc lo cierra y tampoco pasa nada.
  const drop = () => page.getByRole('button', { name: /^feat\/temporada/ }).dragTo(page.getByRole('button', { name: /^feat\/rollos/ }))
  await drop(); await expect(page.getByRole('menu', { name: `De feat/temporada a ${ROLLOS}` })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Invertir dirección' }).click(); await expect(page.getByRole('menu', { name: `De ${ROLLOS} a feat/temporada` })).toBeVisible()
  await page.keyboard.press('Escape'); await expect(page.getByRole('menu')).toHaveCount(0); expect(everything(d)).toBe(before)
  await drop(); await page.getByRole('menuitem', { name: 'Comparar' }).click()
  await expect(view('feat/temporada', ROLLOS)).toBeVisible()
  await expect(page.getByText('Chocaría en 1 archivo')).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'aporta 2 commits y cambios en 2 archivos' })).toBeVisible()
  const clash = page.getByRole('region', { name: 'Dónde chocaría' })
  await expect(clash).toContainText('src/catalogo/ofertas.ts'); await expect(clash).toContainText('Math.max(1, metros)'); await expect(clash).toContainText('metros >= 50')
  await expect(page.getByRole('button', { name: 'Rama activa: main', exact: false })).toBeVisible()
  await page.waitForTimeout(300); await page.screenshot({ path: join(shots, '16-comparar-oscuro.png') })
  await files().getByRole('option', { name: /^ofertas\.ts.*chocaría/ }).click()
  await expect(page.getByRole('button', { name: 'Volver al resumen' })).toBeVisible()
  await page.locator('diffs-container [data-line]').first().waitFor()
  await expect(page.getByRole('button', { name: /Preparar/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('radio', { name: 'Comparar estados' }).click()
  await expect(files().getByRole('option', { name: /^carrito\.ts/ })).toBeVisible()
  await page.getByRole('button', { name: 'Invertir los extremos' }).click()
  await expect(view(ROLLOS, 'feat/temporada')).toBeVisible()
  await expect(page.getByText('Chocaría en 1 archivo')).toBeVisible()

  // Sin un remoto de GitHub no se inventa el destino: queda el texto, editable y copiable.
  await page.getByRole('button', { name: 'Crear PR…' }).click()
  await expect(page.getByText(/Ningún remoto apunta a GitHub\.com/)).toBeVisible()
  await expect(page.getByLabel('Descripción', { exact: true })).toHaveValue(/- \[ \] Pruebas ejecutadas/)
  await expect(page.getByRole('button', { name: 'Crear PR', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Copiar texto' }).click()
  await expect(page.getByText('Texto copiado')).toBeVisible()
  expect(await t.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('- feat(ofertas): precio de rollo a partir de 50 metros')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Cerrar la comparación' }).click()
  await expect(page.getByRole('option', { name: /Integra tres actualizaciones/ })).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => history.evaluate((e) => e.scrollTop)).toBe(210)
  expect(everything(d)).toBe(before)
  expect(t.console).toEqual([])
})

test('la misma comparación con teclado, menú y paleta; si una rama se mueve se avisa y no cambia sola', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = taller(); await t.open(d)
  await page.keyboard.press('Control+3')
  await expect(page.getByRole('heading', { name: /Qué aporta una rama a otra/ })).toBeVisible()
  await page.getByRole('button', { name: 'Elegir otros extremos…' }).press('Enter')
  await page.keyboard.type('recomen'); await page.keyboard.press('Enter')
  await expect(view('exp/recomendador', 'main')).toBeVisible()
  await expect(page.getByText('Encajaría sin conflictos')).toBeVisible()
  // Paleta.
  await page.keyboard.press('Control+k'); await page.keyboard.type('comparar feat/muestras'); await page.keyboard.press('Enter')
  await expect(view('feat/muestras', 'main')).toBeVisible()
  // «Seleccionar para comparar» y «Comparar con…», también con commits.
  await page.getByRole('button', { name: /^fix\/iva/ }).focus(); await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Seleccionar para comparar' }).press('Enter')
  await expect(page.getByText(/fix\/iva espera otro extremo/)).toBeVisible()
  await page.keyboard.press('Control+1'); await page.getByRole('listbox', { name: 'Historial de commits' }).focus(); await page.keyboard.press('End')
  await expect(page.getByRole('option', { name: /estructura inicial/ })).toBeInViewport(); await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Comparar con fix/iva' }).press('Enter')
  await expect(page.getByText('Bastaría con avanzar', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Recibe.*chore: estructura inicial/ })).toBeVisible()

  await page.keyboard.press('Control+k'); await page.keyboard.type('comparar feat/temporada'); await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: /Aporta feat\/temporada\s*2/ })).toBeVisible()
  t.git(d, 'branch', '-f', 'feat/temporada', 'feat/temporada~1'); await page.keyboard.press('Control+r')
  await expect(page.getByText('feat/temporada se ha movido desde que comparaste. Lo que ves sigue siendo lo de entonces.')).toBeVisible()
  await expect(page.getByRole('heading', { name: /Aporta feat\/temporada\s*2/ })).toBeVisible()
  await page.getByRole('button', { name: 'Actualizar' }).last().click()
  await expect(page.getByRole('heading', { name: /Aporta feat\/temporada\s*1/ })).toBeVisible()
})

test('la paleta actúa sobre lo escrito aunque se teclee y se confirme sin pausa', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = taller(); await t.open(d)
  for (const [text, from] of [['comparar feat/muestras', 'feat/muestras'], ['comparar exp/', 'exp/recomendador'], ['comparar fix/iva', 'fix/iva']] as const) {
    await page.keyboard.press('Control+k')
    // Todo en la misma tarea: la lista no llega a repintarse entre la última letra e Intro.
    await page.getByRole('combobox', { name: 'Buscar o hacer' }).evaluate((e: HTMLInputElement, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, value)
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    }, text)
    await expect(view(from, 'main')).toBeVisible()
  }
  expect(t.console).toEqual([])
})

test('distinguir rama activa, commit elegido y comparada; volver a HEAD y columnas', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = taller(); await t.open(d)
  await page.keyboard.press('Control+1')
  await expect(page.getByText('Punta de main, tu rama activa')).toBeVisible()
  await page.getByRole('button', { name: /^exp\/recomendador/ }).click()
  await expect(page.getByText('main no lo incluye')).toBeVisible()
  await expect(page.getByRole('button', { name: /^exp\/recomendador\s*, en pantalla/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^main activa/ })).toHaveAttribute('aria-current', 'true')
  await page.screenshot({ path: join(shots, '17-rama-activa-y-seleccion.png') })
  await page.getByRole('button', { name: 'Volver a HEAD' }).click()
  await expect(page.getByText('Punta de main, tu rama activa')).toBeVisible()
  await expect(page.getByRole('option', { name: /guía de tallas/ })).toBeInViewport()
  expect(t.git(d, 'branch', '--show-current').trim()).toBe('main')

  // El asunto conserva su sitio: no se mueve al desplazarse y las etiquetas largas no lo tapan.
  const box = async (name: RegExp): Promise<{ x: number; width: number }> => (await page.getByRole('option', { name }).locator('span[title]').first().boundingBox())!
  const long = await box(/vende retales/); expect(long.width).toBeGreaterThan(230)
  await page.getByRole('listbox', { name: 'Historial de commits' }).evaluate((e) => { e.scrollTop = 500 }); await page.waitForTimeout(150)
  expect((await box(/añade líneas por metros/)).x).toBe(long.x)
  // Columnas: ocultar, ajustar con teclado y conservar tras reiniciar.
  const author = page.getByRole('separator', { name: 'Ancho de autor' })
  await author.focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft')
  await expect(author).toHaveAttribute('aria-valuenow', '140')
  await page.getByRole('button', { name: 'Columnas del historial' }).click(); await page.getByRole('menuitemcheckbox', { name: 'OID' }).click(); await page.keyboard.press('Escape')
  await expect(page.getByRole('separator', { name: 'Ancho de oid' })).toHaveCount(0)
  await page.waitForTimeout(300); await t.close(); await t.launch({ width: 1366, height: 768 })
  await t.page.getByRole('button', { name: /^tienda-telas/ }).click(); await t.page.getByRole('tab', { name: 'Historial' }).click()
  await expect(t.page.getByRole('separator', { name: 'Ancho de autor' })).toHaveAttribute('aria-valuenow', '140')
  await expect(t.page.getByRole('separator', { name: 'Ancho de oid' })).toHaveCount(0)
  await t.page.getByRole('button', { name: 'Columnas del historial' }).click(); await t.page.getByRole('menuitem', { name: 'Restaurar columnas' }).click()
  await expect(t.page.getByRole('separator', { name: 'Ancho de oid' })).toBeVisible()
})

test('un envío sin respuesta se comprueba en el destino de escritura y no se ofrece repetirlo', async () => {
  const page = await t.launch({ width: 1366, height: 768 })
  const d = join(t.base, 'doble'); mkdirSync(d); t.git(d, 'init', '-q'); writeFileSync(join(d, 'f'), '1\n'); t.git(d, 'add', '-A'); t.git(d, 'commit', '-qm', 'uno')
  const [read, write] = ['lectura.git', 'escritura.git'].map((n) => { const p = join(t.base, n); t.git(t.base, 'init', '-q', '--bare', p); return p }) as [string, string]
  t.git(d, 'remote', 'add', 'origin', read); t.git(d, 'push', '-q', '-u', 'origin', 'main'); t.git(d, 'remote', 'set-url', '--push', 'origin', write)
  writeFileSync(join(d, 'f'), '2\n'); t.git(d, 'commit', '-qam', 'dos')
  // El servidor acepta el commit y se queda sin contestar: el usuario interrumpe.
  writeFileSync(join(write, 'hooks/post-receive'), '#!/bin/sh\nsleep 4\n', { mode: 0o755 })
  await t.open(d)
  await page.getByRole('button', { name: /^Push/ }).click()
  await expect(page.getByText(/lee de .*lectura\.git, que es otra dirección/)).toBeVisible()
  await page.getByRole('button', { name: 'Enviar a origin/main' }).click()
  await expect.poll(() => { try { return t.git(write, 'rev-parse', 'refs/heads/main').trim() } catch { return '' } }).toBe(t.git(d, 'rev-parse', 'HEAD').trim())
  await page.getByRole('button', { name: 'Interrumpir' }).click()
  await expect(page.getByText(/compruébalo antes de repetir/)).toBeVisible()
  await expect(page.getByRole('button', { name: /^Enviar/ })).toHaveCount(0)
  // Se puede cerrar el diálogo: lo pendiente queda a la vista.
  await page.getByRole('button', { name: 'Cerrar', exact: true }).last().click()
  await expect(page.getByText(/No se sabe si el envío de main/)).toBeVisible()
  await page.screenshot({ path: join(shots, '18-envio-incierto.png') })
  await page.getByRole('button', { name: 'Comprobar en el destino' }).click()
  await expect(page.getByText('El envío de main llegó')).toBeVisible()
  await expect(page.getByText(/No se sabe si el envío de main/)).toHaveCount(0)
  expect(t.git(read, 'rev-parse', 'refs/heads/main').trim()).not.toBe(t.git(d, 'rev-parse', 'HEAD').trim())
})
