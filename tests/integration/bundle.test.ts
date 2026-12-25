import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../..')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p] })

describe('compilación de producción', () => {
  beforeAll(() => { execFileSync(process.execPath, [join(root, 'node_modules/electron-vite/bin/electron-vite.js'), 'build'], { cwd: root, stdio: 'ignore' }) })
  it('no contiene el transporte local ni el proveedor simulado de las pruebas', () => {
    const main = files(join(root, 'out/main')).map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(main).not.toMatch(/fakeAiTransport|__TRAMA_E2E__|actualiza el precio y renombra/)
    expect(main).toMatch(/allowLocal: false/)
    expect(main).not.toMatch(/allowLocal: true/)
  })
  it('la interfaz no carga nada de fuera y el puente no expone ipcRenderer', () => {
    const html = readFileSync(join(root, 'out/renderer/index.html'), 'utf8')
    expect([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!).every((u) => u.startsWith('./') || u.startsWith('/'))).toBe(true)
    expect(html).not.toMatch(/<script(?![^>]*src=)/)
    const css = files(join(root, 'out/renderer')).filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(css).not.toMatch(/url\(["']?https?:/)
    expect(files(join(root, 'out')).filter((f) => f.endsWith('.map'))).toEqual([])
    const preload = readFileSync(join(root, 'out/preload/index.cjs'), 'utf8')
    expect(preload.match(/require\([^)]*\)/g)).toEqual(['require("electron")'])
    expect(preload.match(/exposeInMainWorld/g)).toHaveLength(1)
  })
})
