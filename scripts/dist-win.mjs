// NSIS x64. La firma de distribución requiere un certificado del almacén de Windows.
import { createRequire } from 'node:module'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Arch, Platform, build } from 'electron-builder'
import { verify as verifyAi } from './ia-preparar.mjs'
import { checksum, dist, exportDir, requireHost, required, root, run, version, winOptions } from './packaging.mjs'

const signed = process.argv[2] === '--signed'
await verifyAi('x64', 'win32')
if (signed) requireHost('win32')
const thumb = signed ? required('TRAMA_WIN_THUMBPRINT').replaceAll(' ', '').toUpperCase() : ''
if (!signed) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
if (process.platform !== 'win32') {
  // Conserva la extracción del desinstalador usada por RC6 al compilar fuera de Windows.
  const require = createRequire(createRequire(import.meta.url).resolve('electron-builder'))
  require('app-builder-lib/out/util/macosVersion').isMacOsCatalina = () => true
}
const out = signed ? mkdtempSync(join(tmpdir(), 'trama-nsis-')) : dist
try {
  const files = await build({
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never',
    ...(signed ? { config: { ...winOptions(thumb), directories: { output: out } } } : {})
  })
  const name = 'Trama-' + version + '-instalador-x64.exe'
  const file = join(out, name)
  if (!files.some(f => basename(f) === name)) throw new Error('No se generó el instalador previsto')
  if (signed) {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(root, 'scripts', 'verificar-firma.ps1'),
      '-Instalador', file, '-Aplicacion', join(out, 'win-unpacked', 'Trama.exe'), '-Huella', thumb])
    const target = join(exportDir(), 'Trama-' + version + '-win-x64-firmado.exe')
    copyFileSync(file, target)
    await checksum(target)
  } else {
    console.log('Compilación de prueba. No se ha certificado la firma de distribución.')
    await checksum(file)
  }
} finally {
  if (signed) rmSync(out, { recursive: true, force: true })
}
