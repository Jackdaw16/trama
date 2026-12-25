import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { METHOD_NAMES, requestSchemas } from '../../src/shared/api'
import { dispatch, isTrusted } from '../../src/main/ipc/guard'
import type { Handlers } from '../../src/main/ipc/handlers'
import { AppError } from '../../src/main/git/app-error'
import { buildGitEnv } from '../../src/main/git/env'
import { redactArgs, redactSecrets, safeDetail } from '../../src/main/git/redact'
import { APP_ORIGIN, CONTENT_SECURITY_POLICY, resolveAsset } from '../../src/main/protocol'
import { readFileSync } from 'node:fs'

const origin = { origin: APP_ORIGIN, path: '/index.html' }
const handlers = (over: Partial<Handlers>): Handlers => over as Handlers
const good = { repoId: 'r', generation: 1 }

describe('T13 · frontera IPC', () => {
  it('solo acepta el frame principal de la ventana y la URL exacta', () => {
    const sender = { isMainFrame: true, isMainWindow: true, url: 'app://ui/index.html' }
    expect(isTrusted(sender, origin)).toBe(true)
    expect(isTrusted({ ...sender, isMainFrame: false }, origin)).toBe(false)
    expect(isTrusted({ ...sender, isMainWindow: false }, origin)).toBe(false)
    for (const url of ['app://otro/index.html', 'app://ui/otra.html', 'https://ui/index.html', 'file:///index.html', 'about:blank', '', 'http://127.0.0.1:5193/'])
      expect(isTrusted({ ...sender, url }, origin), url).toBe(false)
  })
  it('rechaza sin ejecutar: origen, esquema, propiedades de más y tamaño', async () => {
    const stage = vi.fn()
    const h = handlers({ stage })
    for (const [ok, args] of [
      [false, [good, ['f1'], false]], [true, []], [true, [good, [], false]], [true, [{ ...good, cwd: '/etc' }, ['f1'], false]], [true, [good, ['f1'], false, 'extra']],
      [true, [good, [{ $: 1 }], false]], [true, [good, Array.from({ length: 70 }, () => 'x'.repeat(100_000)), false]]
    ] as [boolean, unknown[]][]) expect(await dispatch(h, 'stage', ok, args)).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    expect(stage).not.toHaveBeenCalled()
    await dispatch(h, 'stage', true, [good, ['f1'], false])
    expect(stage).toHaveBeenCalledOnce()
  })
  it('las rutas y los OID manipulados no llegan a Git', async () => {
    const inspect = vi.fn(); const swap = vi.fn()
    for (const oid of ['HEAD', '--output=x', 'abc', 'z'.repeat(40), '../x']) expect(await dispatch(handlers({ inspectCommit: inspect }), 'inspectCommit', true, [good, oid, 0])).toMatchObject({ ok: false })
    for (const ref of ['main', '--orphan', 'HEAD']) expect(await dispatch(handlers({ switchBranch: swap }), 'switchBranch', true, [good, ref])).toMatchObject({ ok: false })
    expect(inspect).not.toHaveBeenCalled(); expect(swap).not.toHaveBeenCalled()
  })
  it('un fallo inesperado no filtra su contenido', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = await dispatch(handlers({ aiState: () => { throw new Error('ruta interna /secreta') } }), 'aiState', true, [null])
    expect(result).toMatchObject({ ok: false, code: 'INTERNAL' })
    expect(JSON.stringify([result, quiet.mock.calls])).not.toContain('secreta')
    quiet.mockRestore()
    expect(await dispatch(handlers({ aiState: () => { throw new AppError('BUSY', 'x') } }), 'aiState', true, [null])).toMatchObject({ code: 'BUSY' })
  })
  it('ningún método acepta ejecutable, cwd, argv ni URL de proveedor; el preload ofrece exactamente el contrato', () => {
    const preload = readFileSync(join(import.meta.dirname, '../../src/preload/index.ts'), 'utf8')
    const exposed = [...preload.matchAll(/(\w+): call\('(\w+)'\)/g)].map((m) => { expect(m[1]).toBe(m[2]); return m[1]! })
    expect(exposed.sort()).toEqual([...METHOD_NAMES].sort())
    expect(preload).not.toMatch(/exposeInMainWorld\([^)]*ipcRenderer/)
    expect(Object.keys(requestSchemas).join(' ')).not.toMatch(/exec|spawn|run|shell|readFile|writeFile/i)
  })
})

describe('recursos y entorno', () => {
  it('app:// no sale de su carpeta', () => {
    const root = join('/', 'app', 'renderer')
    expect(resolveAsset(root, 'app://ui/assets/a.js')).toBe(join(root, 'assets', 'a.js'))
    expect(resolveAsset(root, 'app://ui/')).toBe(join(root, 'index.html'))
    for (const url of ['app://ui/..%2f..%2fetc%2fpasswd.js', 'app://ui/a%5c..%5cx.js', 'app://otro/index.html', 'app://ui/x.json', 'app://ui/a%00.js', 'https://ui/index.html', 'app://u:p@ui/index.html', 'nada'])
      expect(resolveAsset(root, url), url).toBeNull()
    // El propio analizador de URL colapsa estos puntos: el resultado sigue dentro de la raíz.
    expect(resolveAsset(root, 'app://ui/%2e%2e/%2e%2e/x.js')).toBe(join(root, 'x.js'))
  })
  it('la CSP no permite red, eval ni scripts en línea', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("connect-src 'none'")
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self';")
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval')
  })
  it('el entorno de Git pierde redirecciones, inyecciones y claves de IA', () => {
    const env = buildGitEnv({
      PATH: '/bin', HOME: '/h', SSH_AUTH_SOCK: '/s', GIT_DIR: 'x', GIT_WORK_TREE: 'x', GIT_INDEX_FILE: 'x', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.sshCommand', GIT_CONFIG_VALUE_0: 'x',
      GIT_CONFIG_PARAMETERS: 'x', GIT_EXEC_PATH: 'x', GIT_SSH_COMMAND: 'ssh -v', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', GIT_ALLOW_PROTOCOL: 'ext', GIT_EXTERNAL_DIFF: 'x'
    }, { platform: 'linux' })
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', SSH_AUTH_SOCK: '/s', GIT_SSH_COMMAND: 'ssh -v', LC_ALL: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', GIT_ALLOW_PROTOCOL: 'https:ssh' })
  })
  it('en un Mac, Git y los hooks encuentran lo instalado con Homebrew aunque Finder no lo diga', () => {
    const from = (PATH: string): NodeJS.ProcessEnv => buildGitEnv({ PATH }, { platform: 'darwin' })
    expect(from('/usr/bin:/bin')['PATH']).toBe('/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'); expect(from('/usr/bin')['LC_ALL']).toBe('en_US.UTF-8')
    // Lanzado desde un terminal, el orden del usuario manda.
    expect(from('/mias:/usr/local/bin:/opt/homebrew/bin:/usr/bin')['PATH']).toBe('/mias:/usr/local/bin:/opt/homebrew/bin:/usr/bin')
    expect(buildGitEnv({ PATH: '/usr/bin' }, { platform: 'linux' })['PATH']).toBe('/usr/bin')
  })
  it('el registro no contiene mensajes, títulos ni credenciales', () => {
    expect(redactArgs(['stash', 'push', '-m', 'algo privado'])).toBe('git stash push -m «texto»')
    expect(redactArgs(['clone', '--', 'https://u:clave@h/x', '/d'])).not.toContain('clave')
    expect(redactSecrets('fatal: https://tok@host/x')).toBe('fatal: https://•••@host/x')
    expect(safeDetail('\u001b[31mrojo\u001b[0m\u0007 <b>texto</b>')).toBe('rojo <b>texto</b>')
  })
})
