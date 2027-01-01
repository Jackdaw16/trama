import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeTheme, protocol, session, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { availableParallelism, freemem } from 'node:os'
import { basename, join } from 'node:path'
import { CHANNEL_PREFIX, EVENT_CHANNEL, METHOD_NAMES } from '../shared/api'
import type { AppEvent } from '../shared/types'
import { ENDPOINT, type AiTransport } from './ai/request'
import type { LocalModel } from './ai/local/draft'
import { LocalEngine, threadsFor } from './ai/local/engine'
import { findResources } from './ai/local/resources'
import { AppError } from './git/app-error'
import { PATCH_MAX } from './git/patches'
import { createHandlers } from './ipc/handlers'
import { dispatch, isTrusted, type TrustedOrigin } from './ipc/guard'
import { RecoveryLog } from './preferences/recovery-log'
import { PreferenceStore } from './preferences/store'
import { APP_ORIGIN, APP_SCHEME, APP_URL, createAssetHandler } from './protocol'
import { Workspace } from './workspace'


protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const devUrl = !app.isPackaged && process.env['ELECTRON_RENDERER_URL'] ? new URL(process.env['ELECTRON_RENDERER_URL']) : null
const trusted: TrustedOrigin = devUrl ? { origin: devUrl.origin, path: null } : { origin: APP_ORIGIN, path: '/index.html' }

const PATCHES = [{ name: 'Parches', extensions: ['patch', 'diff'] }]
let window: BrowserWindow | null = null
let closing = false

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.enableSandbox()
  // Chromium trae servicios que abren conexiones por su cuenta: componentes, diccionarios, telemetría de dominios.
  for (const flag of ['disable-component-update', 'disable-background-networking', 'disable-domain-reliability', 'disable-sync', 'no-pings']) app.commandLine.appendSwitch(flag)
  app.commandLine.appendSwitch('disable-features', 'SpellcheckServiceMultilingual,OptimizationHints,MediaRouter,DialMediaRouteProvider')
  // Lista blanca en la pila de red de Chromium: lo único que esta aplicación puede alcanzar es la API del
  // asistente. Aunque algún servicio interno quiera conectarse (el corrector lo intenta), no resuelve.
  app.commandLine.appendSwitch('host-rules', `MAP * ~NOTFOUND, EXCLUDE ${new URL(ENDPOINT).hostname}${devUrl ? `, EXCLUDE ${devUrl.hostname}` : ''}`)
  app.on('session-created', (created) => created.setSpellCheckerEnabled(false))
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('will-redirect', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })
  void app.whenReady().then(start)
}

async function start(): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId('es.trama.escritorio')
  // El menú de edición nativo conserva Cmd+C/V en macOS. El renderer sigue
  // controlando Cmd+W, Cmd+R y la confirmación de cierre con trabajo pendiente.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { label: 'Trama', submenu: [
      { role: 'about', label: 'Acerca de Trama' }, { type: 'separator' },
      { role: 'hide', label: 'Ocultar Trama' }, { role: 'hideOthers', label: 'Ocultar las demás' },
      { role: 'unhide', label: 'Mostrar todo' }, { type: 'separator' },
      { label: 'Salir de Trama', accelerator: 'Command+Q', click: () => { window?.close() } }
    ] },
    { label: 'Edición', submenu: [
      { role: 'undo', label: 'Deshacer' }, { role: 'redo', label: 'Rehacer' },
      { type: 'separator' }, { role: 'cut', label: 'Cortar' },
      { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Pegar' },
      { role: 'selectAll', label: 'Seleccionar todo' }
    ] },
    { label: 'Ventana', submenu: [{ role: 'minimize', label: 'Minimizar' }, { role: 'zoom', label: 'Zoom' }] }
  ]) : null)
  const userData = app.getPath('userData')
  const neutralDir = join(userData, 'neutral')
  mkdirSync(neutralDir, { recursive: true })
  const store = new PreferenceStore(userData)
  nativeTheme.themeSource = store.get().theme

  // Ningún permiso web: ni cámara, ni notificaciones, ni portapapeles directo.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  protocol.handle(APP_SCHEME, createAssetHandler(join(__dirname, '../renderer')))
  if (!devUrl)
    // Nada que nazca en la interfaz puede salir a la red. El asistente usa `net` desde este proceso.
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(app|data|devtools|blob):/.test(details.url) }))

  const emit = (event: AppEvent): void => {
    if (window && !window.isDestroyed()) window.webContents.send(EVENT_CHANNEL, event)
  }
  const aiSession = session.fromPartition('trama-ai', { cache: false })
  // El modelo y su auxiliar viajan junto a la aplicación. Su ruta sale de aquí, nunca de la interfaz ni de las preferencias.
  let localModel = prepareLocalModel(app.isPackaged ? join(process.resourcesPath, 'ia') : join(app.getAppPath(), 'recursos-ia', `${process.platform}-${process.arch}`))
  let aiTransport: AiTransport = (url, init) => aiSession.fetch(url, { ...init, credentials: 'omit' })
  let policy = { allowLocal: false }
  let trash = (path: string): Promise<void> => shell.trashItem(path)
  let openExternal = (url: string): void => void shell.openExternal(url)
  let github: ConstructorParameters<typeof Workspace>[0]['github']
  let azure: ConstructorParameters<typeof Workspace>[0]['azure']
  let reveal = (path: string): void => shell.showItemInFolder(path)
  let allowProtocol: string | undefined
  if (__TRAMA_E2E__) {
    const testing = await import('./testing')
    aiTransport = testing.fakeAiTransport
    localModel = testing.fakeLocalModel()
    trash = testing.fakeTrash
    reveal = testing.fakeReveal
    openExternal = testing.fakeOpen
    github = testing.fakeGithub
    azure = testing.fakeAzure
    policy = { allowLocal: true }
    allowProtocol = 'file'
  }
  const workspace = new Workspace({ store, env: process.env, neutralDir, policy, ...(allowProtocol ? { allowProtocol } : {}), aiTransport, localModel, openExternal, ...(github ? { github } : {}), ...(azure ? { azure } : {}), workDir: join(userData, 'busquedas'), taskCacheDir: join(userData, 'tareas'), recovery: new RecoveryLog(userData), emit })
  const located = workspace.locate()

  const handlers = createHandlers(workspace, store, {
    version: __TRAMA_VERSION__, platform: process.platform,
    chooseFolder: async (title, buttonLabel) => {
      const result = await dialog.showOpenDialog(window!, { title, buttonLabel, properties: ['openDirectory', 'dontAddToRecent'] })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    savePatch: async (data, name) => {
      const result = await dialog.showSaveDialog(window!, { title: 'Guardar parche', buttonLabel: 'Guardar', defaultPath: name, filters: PATCHES, properties: ['createDirectory', 'dontAddToRecent', 'showOverwriteConfirmation'] })
      if (result.canceled || !result.filePath) return null
      await writeFile(result.filePath, data).catch((cause: unknown) => { throw new AppError('PERMISSION_DENIED', 'No se ha podido escribir el parche en esa carpeta.', { cause }) })
      return basename(result.filePath)
    },
    openPatch: async () => {
      const result = await dialog.showOpenDialog(window!, { title: 'Abrir parche', buttonLabel: 'Revisar', properties: ['openFile', 'dontAddToRecent'], filters: PATCHES })
      const path = result.canceled ? undefined : result.filePaths[0]
      if (!path) return null
      const unreadable = (cause?: unknown): AppError => new AppError('PERMISSION_DENIED', 'No se puede leer ese archivo.', { cause })
      if ((await stat(path).catch((e: unknown) => { throw unreadable(e) })).size > PATCH_MAX) throw new AppError('BAD_REQUEST', 'El parche pasa de 20 MB.')
      return { name: basename(path), data: await readFile(path).catch((e: unknown) => { throw unreadable(e) }) }
    },
    chooseExecutable: async () => {
      const result = await dialog.showOpenDialog(window!, {
        title: 'Localizar Git', buttonLabel: 'Usar este Git', properties: ['openFile', 'dontAddToRecent'],
        filters: process.platform === 'win32' ? [{ name: 'Git', extensions: ['exe'] }] : []
      })
      const path = result.canceled ? undefined : result.filePaths[0]
      if (!path) return null
      return /(^|[\\/])git(\.exe)?$/i.test(path) ? path : null
    },
    copy: (text) => clipboard.writeText(text),
    trash, reveal,
    applyTheme: (theme) => {
      nativeTheme.themeSource = theme
      window?.setBackgroundColor(background(theme))
    },
    allowClose: () => {
      closing = true
      window?.close()
    }
  })
  for (const method of METHOD_NAMES)
    ipcMain.handle(CHANNEL_PREFIX + method, async (event, ...args: unknown[]) => {
      const frame = event.senderFrame
      const ok = frame !== null && window !== null && isTrusted(
        { isMainFrame: frame === event.sender.mainFrame, isMainWindow: event.sender === window.webContents, url: frame.url }, trusted)
      if (method === 'bootstrap') await located
      return dispatch(handlers, method, ok, args)
    })

  createWindow(store, workspace)
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => workspace.dispose())
}

const background = (theme: 'dark' | 'light'): string => (theme === 'dark' ? '#101318' : '#F6F8FA')

function prepareLocalModel(dir: string): LocalModel | null {
  const found = findResources(dir)
  if (!found) return null
  return { name: found.name, template: found.template, engine: new LocalEngine(found.plan, { threads: threadsFor(availableParallelism()), freeMemory: availableMemory }) }
}
/** macOS cuenta como ocupada la memoria que guarda por si acaso. Esa se puede usar. */
function availableMemory(): number {
  if (process.platform !== 'darwin') return freemem()
  const m = process.getSystemMemoryInfo() as { free: number; fileBacked?: number; purgeable?: number }
  return (m.free + (m.fileBacked ?? 0) + (m.purgeable ?? 0)) * 1024
}

function createWindow(store: PreferenceStore, workspace: Workspace): void {
  const saved = store.get().window
  window = new BrowserWindow({
    width: saved?.width ?? 1366, height: saved?.height ?? 820, minWidth: 900, minHeight: 600, show: false, title: 'Trama',
    backgroundColor: background(store.get().theme), autoHideMenuBar: true,
    // macOS recorta la ventana a la pantalla, y las pruebas comprueban tamaños mayores que la de una máquina de CI.
    ...(__TRAMA_E2E__ ? { enableLargerThanScreen: true } : {}),
    ...(process.platform === 'linux' ? { icon: join(__dirname, '../renderer/icon.png') } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      webviewTag: false, spellcheck: false, devTools: !app.isPackaged, navigateOnDragDrop: false
    }
  })
  let asked = false
  if (saved?.maximized) window.maximize()
  // `ready-to-show` evita enseñar una ventana vacía, pero en Wayland puede no llegar nunca y la aplicación quedaría abierta
  // y sin ventana. Si tarda más que la carga, o la carga falla, se muestra igualmente.
  let shown = false
  const reveal = (): void => { if (!shown) { shown = true; window?.show() } }
  window.once('ready-to-show', reveal)
  window.webContents.once('did-finish-load', () => setTimeout(reveal, 300))
  window.webContents.once('did-fail-load', reveal)
  window.on('focus', () => workspace.setActive(true))
  window.on('blur', () => workspace.setActive(false))
  window.on('close', (event) => {
    if (window) {
      const { width, height } = window.getNormalBounds()
      store.update((d) => ({ ...d, window: { width, height, maximized: window!.isMaximized() } }))
    }
    if (closing) return
    // La interfaz decide si hay un borrador o una operación que confirmar.
    event.preventDefault()
    asked = true
    window?.webContents.send(EVENT_CHANNEL, { type: 'close-requested' } satisfies AppEvent)
  })
  // Una interfaz colgada no puede contestar: si el usuario ya pidió cerrar, se cierra sin ella.
  window.on('unresponsive', () => { if (asked) window?.destroy() })
  window.on('closed', () => { window = null })
  window.webContents.on('render-process-gone', () => { closing = true })
  void window.loadURL(devUrl ? devUrl.href : APP_URL)
}

