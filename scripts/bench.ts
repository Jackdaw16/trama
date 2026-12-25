/**
 * Mediciones sobre la compilación de producción. Uso: node scripts/bench.ts [pasadas]
 * Crea repositorios temporales nuevos con `git fast-import`; no toca nada del usuario.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, platform, release, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from '@playwright/test'

const root = resolve(import.meta.dirname, '..')
const passes = Number(process.argv[2] ?? 5)
const base = realpathSync(mkdtempSync(join(tmpdir(), 'trama-bench-')))
const env: Record<string, string> = {}
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^GIT_/i.test(k)) env[k] = v
Object.assign(env, { HOME: base, USERPROFILE: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base, 'gitconfig') })
writeFileSync(join(base, 'gitconfig'), '[user]\n\tname = B\n\temail = b@example.invalid\n[init]\n\tdefaultBranch = main\n')
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 1 << 30 })
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const round = (n: number): number => Math.round(n)

function importRepo(name: string, write: (emit: (from: number[], ref: string) => number) => void): string {
  const dir = join(base, name); mkdirSync(dir); git(dir, 'init', '-q')
  const out: string[] = []; let mark = 0
  write((parents, ref) => {
    mark++
    const text = `commit número ${mark} con un asunto de longitud corriente`
    out.push(`commit refs/heads/${ref}\nmark :${mark}\ncommitter Persona ${mark % 9} <p${mark % 9}@example.invalid> ${1_500_000_000 + mark * 600} +0000\ndata ${Buffer.byteLength(text)}\n${text}\n${parents[0] ? `from :${parents[0]}\n` : ''}${parents.slice(1).map((p) => `merge :${p}\n`).join('')}`)
    return mark
  })
  const r = spawnSync('git', ['fast-import', '--quiet'], { cwd: dir, env, input: out.join('\n'), maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error(r.stderr.toString())
  git(dir, 'reset', '-q', '--hard')
  return dir
}
const linear = importRepo('lineal', (emit) => { let last = 0; for (let i = 0; i < 100_000; i++) last = emit(last ? [last] : [], 'main') })
const branchy = importRepo('ramas', (emit) => {
  let main = emit([], 'main'); const tips = Array.from({ length: 30 }, () => main)
  for (let i = 0; i < 100_000 - 1; i++) {
    const b = i % 31
    if (b === 30) main = emit([main, tips[(i * 7) % 30]!], 'main')
    else tips[b] = i % 211 === 0 ? emit([main], `rama-${b}`) : emit([tips[b]!, ...(i % 97 === 0 ? [main] : [])], `rama-${b}`)
  }
})
const many = join(base, 'muchos'); mkdirSync(many); git(many, 'init', '-q')
for (let i = 0; i < 5000; i++) { const d = join(many, `carpeta-${i % 50}`); mkdirSync(d, { recursive: true }); writeFileSync(join(d, `archivo-${i}.ts`), `export const valor${i} = ${i}\n`) }
writeFileSync(join(many, 'enorme.txt'), 'x\n'); writeFileSync(join(many, 'grande.ts'), Array.from({ length: 9000 }, (_, i) => `const linea${i} = ${i}`).join('\n'))
git(many, 'add', '-A'); git(many, 'commit', '-qm', 'base')
for (let i = 0; i < 5000; i++) writeFileSync(join(many, `carpeta-${i % 50}`, `archivo-${i}.ts`), `export const valor${i} = ${i + 1}\nexport const otro = true\n`)
writeFileSync(join(many, 'enorme.txt'), `${'línea larga '.repeat(20)}\n`.repeat(20_000)); writeFileSync(join(many, 'grande.ts'), Array.from({ length: 9000 }, (_, i) => `const linea${i} = ${i * 2}`).join('\n'))

const time = (f: () => void): number => { const t = performance.now(); f(); return performance.now() - t }
const gitOnly = (dir: string): number => median(Array.from({ length: passes }, () => time(() => { git(dir, 'log', '--topo-order', '--branches', 'HEAD', '-z', '--max-count=400', '--format=%H%x00%P%x00%an%x00%at%x00%s', '--') })))

let app: ElectronApplication, page: Page
const data = join(base, 'datos')
async function launch(): Promise<number> {
  const t = performance.now()
  app = await _electron.launch({ args: [join(root, 'out/main/index.cjs'), `--user-data-dir=${data}`, '--force-device-scale-factor=1'], env })
  page = await app.firstWindow(); await page.waitForSelector('main')
  const ms = performance.now() - t
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080))
  return ms
}
const quit = async (): Promise<void> => { await app.evaluate(({ app: a }) => a.exit(0)).catch(() => undefined); await app.close().catch(() => undefined) }
async function trust(dir: string): Promise<void> {
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [p] }) }, dir)
  await page.keyboard.press('Control+o'); await page.getByRole('button', { name: 'Confiar y abrir' }).click(); await page.getByRole('dialog').waitFor({ state: 'detached' }); await page.getByRole('tablist', { name: 'Vista' }).waitFor(); await page.getByRole('option').first().waitFor()
}
const closeProject = async (): Promise<void> => { await page.keyboard.press('Control+w') }
/** Desde pedir el repositorio hasta que la primera fila está pintada. */
const openTimed = (name: string): Promise<{ usable: number; painted: number }> => page.evaluate(async (label) => {
  const paint = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
  const boot = await window.trama.bootstrap(); if (!boot.ok) throw new Error()
  const button = [...document.querySelectorAll('button')].find((b) => b.closest('main') && b.innerText.split('\n').includes(label))!
  const t = performance.now(); let usable = 0
  button.click()
  for (;;) { await paint(); if (!usable && document.querySelector('[role=tablist][aria-label=Vista]')) usable = performance.now() - t; if (document.querySelector('[role=option][id^="c-"]')) return { usable, painted: performance.now() - t } }
}, name)
/** Con recolección forzada: distingue memoria retenida de basura pendiente de recoger. */
const memory = async (): Promise<{ main: number; renderer: number; heap: number }> => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('HeapProfiler.enable'); await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage')
  const { usedSize } = await cdp.send('Runtime.getHeapUsage'); await cdp.detach()
  const m = await app.evaluate(({ app: a }) => a.getAppMetrics().map((p) => ({ type: p.type, mb: p.memory.workingSetSize / 1024 })))
  return { main: round(m.find((p) => p.type === 'Browser')!.mb), renderer: round(Math.max(...m.filter((p) => p.type === 'Tab').map((p) => p.mb))), heap: round((usedSize / 2 ** 20) * 10) / 10 }
}

const report: Record<string, unknown> = {
  equipo: { cpu: `${cpus()[0]!.model} × ${cpus().length}`, ram: `${round(totalmem() / 2 ** 30)} GiB`, sistema: `${platform()} ${release()}`, git: git(base, '--version').trim(), node: process.version, pasadas: passes },
  'git log, primeras 400 filas (ms)': { lineal: round(gitOnly(linear)), ramas: round(gitOnly(branchy)) }
}
const starts: number[] = []
for (let i = 0; i < passes; i++) { starts.push(await launch()); if (i < passes - 1) await quit() }
report['arranque hasta interfaz usable (ms)'] = { primero: round(starts[0]!), mediana: round(median(starts)) }
await trust(linear); await page.getByRole('option').first().waitFor(); await trust(branchy); await page.getByRole('option').first().waitFor()
await quit(); await launch()

const opening: Record<string, unknown> = {}
for (const [name] of [['lineal'], ['ramas']] as const) {
  const runs: { usable: number; painted: number }[] = []
  for (let i = 0; i < passes; i++) {
    runs.push(await openTimed(name))
    await closeProject(); await page.waitForSelector('text=Recientes')
  }
  opening[name] = { 'proyecto usable (mediana)': round(median(runs.map((r) => r.usable))), 'primera página pintada (mediana)': round(median(runs.map((r) => r.painted))), 'primera pasada': round(runs[0]!.painted) }
}
report['abrir en caliente (ms)'] = opening
const before = await memory()

await page.getByRole('button', { name: /^ramas/ }).click(); await page.getByRole('option').first().waitFor()
const scroll = await page.evaluate(async () => {
  const list = document.querySelector<HTMLElement>('[aria-label="Historial de commits"]')!
  const long: number[] = []; const observer = new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push(e.duration))); observer.observe({ entryTypes: ['longtask'] })
  const frames: number[] = []; let mounted = 0; let last = performance.now()
  for (let i = 0; i < 600; i++) { list.scrollTop += 420; await new Promise(requestAnimationFrame); const now = performance.now(); frames.push(now - last); last = now; mounted = Math.max(mounted, list.querySelectorAll('[role=option]').length) }
  await new Promise((r) => setTimeout(r, 300)); observer.disconnect()
  frames.sort((a, b) => a - b)
  return { 'filas montadas (máx.)': mounted, 'fotograma mediano (ms)': Math.round(frames[300]! * 10) / 10, 'fotograma p95 (ms)': Math.round(frames[570]! * 10) / 10, 'tareas > 100 ms': long.filter((d) => d > 100).length, 'tarea más larga (ms)': Math.round(Math.max(0, ...long)), 'commits recorridos': Math.round(list.scrollTop / 30) }
})
report['desplazamiento por 30 ramas a 1080p'] = scroll

const cycles: { main: number; renderer: number; heap: number }[] = []
await closeProject(); await page.waitForSelector('text=Recientes')
cycles.push(await memory())
for (let i = 0; i < 15; i++) {
  await page.getByRole('button', { name: /^ramas/ }).click(); await page.getByRole('option').first().waitFor()
  await closeProject(); await page.waitForSelector('text=Recientes')
  if (i === 4 || i === 14) cycles.push(await memory())
}
report['memoria con recolección forzada (MB)'] = { inicial: before, 'tras recorrer 8 400 commits y cerrar': cycles[0], 'tras 5 ciclos más': cycles[1], 'tras 15': cycles[2] }

await trust(many); await page.getByRole('option').first().waitFor()
const files = await page.evaluate(async () => {
  const list = document.querySelector<HTMLElement>('[aria-label="Sin preparar"][role=listbox]')!
  const total = list.querySelector('[role=option]')!.getAttribute('aria-setsize')
  const long: number[] = []; const observer = new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push(e.duration))); observer.observe({ entryTypes: ['longtask'] })
  list.focus(); const t = performance.now()
  for (let i = 0; i < 60; i++) { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await new Promise(requestAnimationFrame) }
  const walk = performance.now() - t
  for (;;) { await new Promise(requestAnimationFrame); const name = document.querySelector('[role=option][aria-selected=true]')!.getAttribute('title')!; if (document.querySelector(`section[aria-label="Diferencia de ${name}"] diffs-container`)) break }
  const settled = performance.now() - t; observer.disconnect()
  return { archivos: total, 'recorrer 60 archivos (ms)': Math.round(walk), 'hasta el último diff (ms)': Math.round(settled), 'tareas > 100 ms': long.filter((d) => d > 100).length, 'filas montadas': list.querySelectorAll('[role=option]').length }
})
report['5 000 archivos modificados'] = files
const showFile = async (name: string, ready: string): Promise<number> => {
  await page.getByRole('button', { name: 'Filtrar archivos' }).click().catch(() => undefined); await page.getByRole('textbox', { name: 'Filtrar archivos' }).fill(name)
  const t = performance.now(); await page.getByRole('option', { name: new RegExp(`^${name}`) }).first().click(); await page.locator(ready).first().waitFor(); const ms = performance.now() - t
  await page.getByRole('button', { name: 'Quitar filtro' }).click(); return round(ms)
}
report['parche de 18 000 líneas, hasta verlo (ms)'] = await showFile('grande.ts', 'section[aria-label="Diferencia de grande.ts"] diffs-container [data-line]')
report['archivo por encima del límite, hasta el aviso (ms)'] = await showFile('enorme.txt', 'text=Diferencia demasiado grande')
const staged = performance.now(); await page.getByRole('button', { name: 'Preparar todo' }).click(); await page.getByRole('button', { name: 'Preparar', exact: true }).click(); await page.getByText(/archivos preparados/).first().waitFor({ timeout: 60_000 })
report['preparar 5 002 archivos con comprobación (ms)'] = round(performance.now() - staged)
await page.waitForTimeout(500)
/** Procesos Git que cuelgan de Trama ahora mismo. */
const pid = await app.evaluate(() => process.pid)
const windows = platform() === 'win32'
const gits = (): number | string => windows ? 'sin comprobar' : Number(execFileSync('sh', ['-c', `ps -o pid= --ppid ${pid} -o comm= | grep -c "git$" || true`], { encoding: 'utf8' }).trim())
report['procesos Git vivos al terminar'] = gits()
await closeProject()

// Varias pestañas: qué cuesta cada una, qué hacen las que no se ven y qué queda al cerrarlas.
const tabs: Record<string, unknown> = {}
const small = Array.from({ length: 5 }, (_, n) => importRepo(`proyecto-${n}`, (emit) => { let last = 0; for (let i = 0; i < 5000; i++) last = emit(last ? [last] : [], 'main') }))
await page.waitForSelector('text=Recientes'); await page.waitForTimeout(500)
const none = await memory(); const steps: Record<string, unknown> = { 'sin pestañas': none }
const all = [linear, branchy, many, ...small]
for (const [i, dir] of all.entries()) {
  // Las tres primeras ya tienen confianza de antes: se abren sin preguntar.
  if (i >= 3) await trust(dir)
  else {
    await app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [d] }) }, dir)
    await page.keyboard.press('Control+o'); await page.locator(`[data-tabstrip] [role=tab][aria-selected=true][data-name="${dir.slice(dir.lastIndexOf('/') + 1)}"]`).waitFor(); await page.getByRole('option').first().waitFor()
  }
  if ([0, 3, 7].includes(i)) { await page.waitForTimeout(400); steps[`${i + 1} abierta${i ? 's' : ''}`] = await memory() }
}
tabs['memoria (MB)'] = steps
const names = all.map((d) => d.slice(d.lastIndexOf('/') + 1))
const hop = async (to: string): Promise<number> => round(await page.evaluate(async (label) => {
  const paint = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
  const tab = document.querySelector<HTMLElement>(`[data-tabstrip] [role=tab][data-name="${label}"]`)!
  const t = performance.now(); tab.click()
  // Hasta que lo que se ve es del proyecto pedido y tiene filas.
  for (;;) { await paint(); if (tab.getAttribute('aria-selected') === 'true' && document.querySelector('[role=tabpanel] [role=option]')) return performance.now() - t }
}, to))
const hops: number[] = []
for (let r = 0; r < passes; r++) for (const n of ['lineal', 'ramas', 'muchos', 'proyecto-4']) hops.push(await hop(n))
tabs['volver a una pestaña, hasta ver sus filas (ms)'] = { mediana: median(hops), 'peor caso': Math.max(...hops), cambios: hops.length }
// Con ocho abiertas y ninguna tocada durante 12 s: qué proyectos consulta Git, vistos desde fuera por la carpeta de cada proceso.
await page.waitForTimeout(3000)
const watch = `end=$((SECONDS + 12)); while (( SECONDS < end )); do for t in /proc/${pid}/task/*/children; do read -r kids < "$t" 2>/dev/null; for p in $kids; do read -r c < "/proc/$p/comm" 2>/dev/null; [[ $c == git ]] && echo "$p $(readlink "/proc/$p/cwd")"; done; done; done | sort -u`
const seen = windows ? [] : execFileSync('bash', ['-c', watch], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').filter(Boolean)
const known = seen.filter((l) => l.includes('/'))
tabs['12 s en reposo con 8 abiertas'] = windows ? 'sin comprobar' : { 'procesos Git vistos': new Set(seen.map((l) => l.split(' ')[0])).size, 'proyectos consultados': [...new Set(known.map((l) => l.slice(l.lastIndexOf('/') + 1)))] }
tabs['proyectos'] = names.length
for (let i = 0; i < all.length; i++) { await closeProject(); await page.waitForTimeout(120) }
await page.waitForSelector('text=Recientes'); await page.waitForTimeout(800)
tabs['tras cerrar las 8'] = { ...(await memory()), 'procesos Git': gits() }
report['varias pestañas'] = tabs
await quit()
console.log(JSON.stringify(report, null, 2))
rmSync(base, { recursive: true, force: true, maxRetries: 5 })
