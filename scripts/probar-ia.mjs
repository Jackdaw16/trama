// El modelo de verdad dentro de la aplicación instalada: node scripts/probar-ia.mjs <ejecutable> [--sin-red] [captura.png]
// Perfil limpio, sin cuenta ni clave ni ajustes. Prepara parte de un archivo, pulsa las estrellas y exige una propuesta útil y
// fiel; después, el texto de una pull request sin GitHub. Con --sin-red comprueba antes que de verdad no hay conexión.
import { chromium, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism, cpus, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'

const executable = process.argv[2]
if (!executable) { console.error('Falta la ruta del ejecutable'); process.exit(2) }
const picture = process.argv.slice(3).find((a) => a.endsWith('.png'))
const root = resolve(import.meta.dirname, '..')
if (process.argv.includes('--sin-red')) {
  const reached = await Promise.any(['https://github.com', 'https://huggingface.co', 'https://api.anthropic.com'].map((u) => fetch(u, { signal: AbortSignal.timeout(6000) }).then(() => u))).catch(() => null)
  if (reached) throw new Error(`Se pidió probar sin red, pero ${reached} contesta`)
  console.log('✓ no hay conexión: ni GitHub, ni Hugging Face, ni Anthropic contestan')
}
const base = realpathSync.native(mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'trama-ia-ñ ')))
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_|^ELECTRON_|^TRAMA_|_API_KEY$/i.test(k)))
Object.assign(env, { HOME: base, USERPROFILE: base, TMPDIR: base, TEMP: base, TMP: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base, 'gitconfig') })
writeFileSync(join(base, 'gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[init]\n\tdefaultBranch = main\n')
const dir = join(base, 'tienda de telas'); mkdirSync(join(dir, 'src'), { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' })
const put = (file, text) => writeFileSync(join(dir, file), text)
// HEAD dice 1, el índice 2 y el disco 3, y hay un archivo nuevo sin preparar.
git('init', '-q'); put('src/precio.ts', 'export const precio = 1\n'); git('add', '-A'); git('commit', '-qm', 'base')
git('switch', '-qc', 'feature/busqueda'); put('src/buscar.ts', 'export function buscarPorColor(telas: string[], color: string): string[] {\n  return telas.filter((t) => t.includes(color))\n}\n'); git('add', '-A'); git('commit', '-qm', 'feat: busca telas por color')
git('switch', '-q', 'main'); put('src/precio.ts', 'export const precio = 2\n'); git('add', '-A'); put('src/precio.ts', 'export const precio = 3\n'); put('src/borrador.ts', 'export const borrador = 99\n')
git('remote', 'add', 'origin', 'https://github.com/acme/telas.git')
const data = join(base, 'datos'); mkdirSync(data)
writeFileSync(join(data, 'preferences.json'), JSON.stringify({ version: 1, recents: [{ id: 'ia', name: 'tienda de telas', path: realpathSync.native(dir), lastOpened: 1, trust: null }] }))

/** Procesos del auxiliar vivos en este equipo. */
const helpers = () => {
  try {
    if (process.platform === 'win32') return execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' }).split('\n').filter((l) => /^"trama-ia/i.test(l)).map((l) => Number(l.split('","')[1]))
    return execFileSync('pgrep', ['-f', '/ia/trama-ia'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number)
  } catch { return [] }
}
const resources = process.platform === 'darwin' ? join(executable, '..', '..', 'Resources') : join(executable, '..', 'resources')
const level = execFileSync(join(resources, 'ia', process.platform === 'win32' ? 'trama-ia.exe' : 'trama-ia'), ['--nivel'], { encoding: 'utf8' }).trim()
const before = helpers()
const own = () => helpers().filter((p) => !before.includes(p))
const port = await new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
const child = spawn(executable, [`--user-data-dir=${data}`, `--remote-debugging-port=${port}`], { env, stdio: 'ignore' })
const exited = new Promise((done) => child.on('exit', done))
const step = (text) => console.log(`✓ ${text}`)
let browser, page
try {
  for (let i = 0; !browser; i++) {
    if (i > 120) throw new Error('La aplicación no ha arrancado')
    await new Promise((r) => setTimeout(r, 250)); browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null)
  }
  const context = browser.contexts()[0]; page = context.pages()[0] ?? (await context.waitForEvent('page'))
  await page.getByRole('button', { name: /^tienda de telas/ }).click(); await page.getByRole('button', { name: 'Confiar y abrir' }).click(); await page.getByRole('listbox', { name: 'Preparados' }).getByRole('option').first().waitFor()
  expect(own()).toEqual([]); step('nada cargado hasta que se pide')
  const start = performance.now(); await page.getByRole('button', { name: 'Sugerir mensaje con IA' }).click()
  const dialog = page.getByRole('dialog', { name: 'Propuesta de mensaje' }); await expect(dialog.getByText('Local · sin conexión')).toBeVisible(); await expect(dialog.getByRole('status')).toBeVisible()
  const loaded = dialog.getByText('Generando…').waitFor({ timeout: 90_000 }).then(() => performance.now() - start, () => null)
  const proposal = dialog.getByRole('group', { name: 'Propuesta' }); await proposal.waitFor({ timeout: 120_000 }); const cold = performance.now() - start
  const text = await proposal.innerText(); const [subject] = text.split('\n')
  if (picture) await page.screenshot({ path: picture })
  if (await dialog.getByText('Resumen automático, sin modelo').isVisible()) throw new Error(`El modelo no ha dado una propuesta válida; Trama ha ofrecido «${subject}»`)
  expect(subject).toMatch(/^(feat|fix|refactor|perf|docs|test|build|ci|style|chore): \S.{5,}/); expect(subject.length).toBeLessThanOrEqual(72)
  expect(text).toMatch(/precio/i); expect(text).toMatch(/2/); expect(text).not.toMatch(/\b3\b|99|borrador/i)
  step(`propone «${subject}» en ${(cold / 1000).toFixed(1)} s en frío, ${((await loaded) / 1000).toFixed(1)} de ellos cargando (${cpus()[0]?.model.trim() ?? '?'}, variante ${level}, ${availableParallelism()} hilos, ${(totalmem() / 2 ** 30).toFixed(0)} GiB)`)
  const [pid] = own(); expect(pid).toBeGreaterThan(0)
  await dialog.getByRole('button', { name: 'Usar mensaje' }).click(); await expect(page.getByLabel('Asunto del commit')).toHaveValue(subject); expect(git('log', '--oneline', 'main').trim().split('\n')).toHaveLength(1); expect(git('show', ':src/precio.ts')).toBe('export const precio = 2\n'); step('queda en el mensaje, editable, y no confirma nada')
  await page.getByRole('button', { name: 'Sugerir mensaje con IA' }).click(); const warm = performance.now(); await proposal.waitFor({ timeout: 120_000 }); step(`otra vez, en caliente, en ${((performance.now() - warm) / 1000).toFixed(1)} s`); expect(own()).toEqual([pid]); expect((await proposal.innerText()).split('\n')[0]).toBe(subject); await dialog.getByRole('button', { name: 'Descartar' }).click()
  // La PR: GitHub no contesta o no hay sesión, y el texto se propone igual.
  const side = page.getByRole('button', { name: 'Ramas y stashes' }); if (await side.isVisible()) await side.click()
  const nav = page.getByRole('navigation', { name: 'Referencias' }); await nav.getByTitle('feature/busqueda', { exact: true }).click({ button: 'right' }); await page.getByRole('menuitem', { name: /^Crear PR en GitHub/ }).click()
  const pr = page.getByRole('dialog', { name: 'Crear PR en GitHub' }); const section = pr.getByRole('region', { name: 'Propuesta del modelo local' }); await section.getByRole('button', { name: 'Proponer texto' }).click(); const made = section.getByRole('group', { name: 'Propuesta' }); await made.waitFor({ timeout: 120_000 })
  const written = await made.innerText(); if (picture) { await section.scrollIntoViewIfNeeded(); await page.screenshot({ path: picture.replace(/\.png$/, '-pr.png') }) }
  expect(written).toMatch(/## Qué cambia/); expect(written).toMatch(/busca|color|telas/i); expect(written).not.toMatch(/precio|borrador|99/i); step(`propone el texto de una PR sin GitHub: «${written.split('\n')[0]}»`)
  await page.evaluate(() => window.trama.allowClose()).catch(() => undefined); await browser.close().catch(() => undefined); await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))])
  await expect.poll(own, { timeout: 10_000 }).toEqual([]); step('al cerrar Trama no queda ningún proceso')
  console.log('Prueba del modelo superada')
} catch (error) {
  mkdirSync(join(root, 'test-results'), { recursive: true }); await page?.screenshot({ path: join(root, 'test-results', 'ia-fallo.png') }).catch(() => undefined)
  throw error
} finally {
  child.kill(); for (const pid of own()) try { process.kill(pid, 'SIGKILL') } catch { /* ya no está */ }
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
