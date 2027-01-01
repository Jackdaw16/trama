import AxeBuilder from '@axe-core/playwright'
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
/** Las capturas acompañan a los resultados, fuera del repositorio. */
export const shots = join(root, 'test-results/capturas')

/** Aplicación real con HOME, configuración de Git y datos de usuario aislados. */
export class TramaApp {
  readonly base = realpathSync.native(mkdtempSync(join(tmpdir(), 'trama-e2e-')))
  readonly env: Record<string, string>
  app!: ElectronApplication
  page!: Page
  readonly console: string[] = []

  constructor() {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^GIT_|^ELECTRON_RUN/i.test(k)) env[k] = v
    mkdirSync(join(this.base, 'home'))
    this.env = { ...env, HOME: join(this.base, 'home'), USERPROFILE: join(this.base, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(this.base, 'home/gitconfig'), TMPDIR: this.base, TEMP: this.base, TMP: this.base }
    writeFileSync(this.env['GIT_CONFIG_GLOBAL']!, '[user]\n\tname = Ana Prueba\n\temail = ana@example.invalid\n[init]\n\tdefaultBranch = main\n')
  }

  git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, env: this.env, encoding: 'utf8' })
  }
  demo(): string {
    const out = execFileSync(process.execPath, [join(root, 'scripts/demo.mjs')], { env: this.env, encoding: 'utf8' })
    return out.slice(0, out.indexOf(' ##'))
  }

  async launch(size = { width: 1440, height: 900 }, extra: string[] = [], scale = 1): Promise<Page> {
    const packaged = process.env['TRAMA_APP']
    this.app = await _electron.launch({
      ...(packaged ? { executablePath: packaged } : {}),
      args: [...(packaged ? [] : [join(root, 'out-e2e/main/index.cjs')]), `--user-data-dir=${join(this.base, 'datos')}`, `--force-device-scale-factor=${scale}`, ...extra],
      env: this.env, timeout: 60_000
    })
    this.page = await this.app.firstWindow()
    this.page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') this.console.push(`${m.type()}: ${m.text()}`) })
    this.page.on('pageerror', (e) => this.console.push(`pageerror: ${e.message}`))
    // Quién ha tenido el foco: si una prueba falla por eso, el registro lo cuenta sin tener que repetirla.
    await this.page.evaluate(() => {
      const seen: string[] = []; (window as unknown as { __foco: string[] }).__foco = seen
      const name = (t: EventTarget | null): string => (t instanceof Element ? `${t.tagName.toLowerCase()}[${t.getAttribute('role') ?? ''}] ${(t.getAttribute('aria-label') ?? t.textContent ?? '').slice(0, 50)}` : 'ventana')
      for (const type of ['focusin', 'focusout', 'blur', 'focus'] as const) window.addEventListener(type, (e) => { if (type.startsWith('focus') && type.length > 5 ? true : e.target === window) { seen.push(`${Math.round(performance.now())} ${type} ${name(e.target)}`); if (seen.length > 40) seen.shift() } }, true)
    })
    await this.resize(size)
    await this.page.waitForSelector('main')
    return this.page
  }
  /** Tamaño del área útil, no de la ventana con sus bordes. */
  async resize({ width, height }: { width: number; height: number }): Promise<void> {
    await this.app.evaluate(({ BrowserWindow }, s) => { BrowserWindow.getAllWindows()[0]!.setContentSize(s.width, s.height) }, { width, height })
    await this.page.waitForFunction((w) => Math.abs(window.innerWidth - w) <= 2, width)
  }
  /** El diálogo nativo no se puede automatizar: se sustituye solo su respuesta. */
  async answerFolder(path: string): Promise<void> {
    await this.app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [p] }) }, path)
  }
  async open(path: string): Promise<void> {
    await this.answerFolder(path)
    const start = this.page.getByRole('button', { name: 'Abrir repositorio' })
    if (await start.isVisible()) await start.click()
    else await this.page.keyboard.press('Control+o')
    await this.page.getByRole('button', { name: 'Confiar y abrir' }).click()
    await this.page.getByRole('dialog').waitFor({ state: 'detached' })
    await this.page.getByRole('tablist', { name: 'Vista' }).waitFor()
  }
  /** Pestaña de un proyecto por su nombre. Un diálogo modal la oculta a la accesibilidad, no al ratón: por eso no se busca por rol. */
  tab(name: string) { return this.page.locator(`[data-tabstrip] [role=tab][data-name="${name}"]`) }
  /**
   * Trama ha terminado lo que estaba haciendo. La lista cambia un instante antes de que llegue la respuesta, y lo que se pide
   * en ese hueco no se hace: se avisa. Quien encadena órdenes sin mirar tiene que esperar.
   */
  async idle(): Promise<void> { await expect(this.page.locator('[data-busy]')).toHaveCount(0) }
  /** El registro no ocupa sitio en la ventana: se llega con Ctrl+K o desde Ajustes. */
  async log(): Promise<void> { await this.page.keyboard.press('Control+k'); await this.page.keyboard.type('registro de git'); await this.page.keyboard.press('Enter'); await this.page.getByRole('dialog', { name: 'Registro de Git' }).waitFor() }
  /** Accesibilidad WCAG 2.1 AA de lo que se ve ahora mismo. */
  async axe(where: string, { menu = false } = {}): Promise<void> {
    // Lo que está apareciendo es medio transparente: se mediría un contraste que nadie llega a ver. Se espera a que acabe, tarde lo que tarde.
    await this.page.evaluate(() => Promise.all(document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished.catch(() => undefined))).then(() => undefined))
    // Con un menú abierto lo demás está oculto y no recibe el foco: Tab no sale del menú. La regla no puede saberlo.
    const { violations } = await new AxeBuilder({ page: this.page }).setLegacyMode(true).disableRules(menu ? ['aria-hidden-focus'] : []).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect.soft(violations.map((v) => `${where}: ${v.id} → ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([])
  }
  /**
   * Retiene las respuestas a una petición hasta que se llama a lo que devuelve. Con un Git lento, o en un equipo ocupado, hay un
   * rato entre elegir algo y saber qué haría: así se ve qué deja hacer la interfaz en ese rato, sin depender de la suerte.
   */
  async hold(method: string): Promise<() => Promise<void>> {
    await this.app.evaluate(({ ipcMain }, name) => {
      type Handler = (...args: unknown[]) => unknown
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
      const key = [...handlers.keys()].find((k) => k.endsWith(name))!
      const own = handlers.get(key)!
      const gate = new Promise<void>((open) => { (globalThis as unknown as { __soltar: () => void }).__soltar = () => { handlers.set(key, own); open() } })
      handlers.set(key, async (...args) => { await gate; return own(...args) })
    }, method)
    return () => this.app.evaluate(() => { (globalThis as unknown as { __soltar: () => void }).__soltar() })
  }
  async close(): Promise<void> {
    // Una prueba que se salta antes de abrir la aplicación no tiene nada que cerrar.
    if (!this.app) return
    if (test.info().errors.length > 0) await this.page?.evaluate(() => [`ahora: ${document.activeElement?.outerHTML.slice(0, 160) ?? 'nada'}`, ...(window as unknown as { __foco: string[] }).__foco]).then((lines) => { process.stdout.write(`Foco al fallar «${test.info().title}»:\n  ${lines.join('\n  ')}\n`) }, () => undefined)
    await this.app.evaluate(({ app }) => { app.exit(0) }).catch(() => undefined)
    await this.app.close().catch(() => undefined)
  }
  dispose(): void {
    if (existsSync(this.base)) rmSync(this.base, { recursive: true, force: true, maxRetries: 5 })
  }
}
export { root }
