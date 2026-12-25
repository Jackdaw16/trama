import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..')
export const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
export const dist = join(root, 'dist')

export function requireHost(platform, current = process.platform) {
  if (current !== platform) throw new Error('Este empaquetado requiere ' + platform + '. Equipo actual ' + current)
}

export function required(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error('Falta ' + name + '. Consulta docs/PILOTO.md.')
  return value
}

export function run(command, args, capture = false) {
  return execFileSync(command, args, {
    cwd: root, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 8 * 1024 * 1024
  })
}

// En macOS y Linux la CLI se resuelve en el proyecto, nunca desde un paquete global.
export function unpack(platform, arch, directory, extra = {}) {
  const config = join(directory, 'config.json')
  const output = join(directory, 'out')
  writeFileSync(config, JSON.stringify({
    extends: join(root, 'electron-builder.yml'), directories: { output }, ...extra
  }))
  run(join(root, 'node_modules', '.bin', 'electron-builder'), [
    '--config', config, '--' + platform, '--' + arch, '--dir', '--publish', 'never'
  ])
  return output
}

export function unique(folder, matches) {
  const paths = readdirSync(folder).filter(matches)
  if (paths.length !== 1) throw new Error('Se esperaba una única salida en ' + folder)
  return join(folder, paths[0])
}

export function rpmVersion(value) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(value)) throw new Error('Versión no válida para RPM')
  return value.replace('-', '~').replaceAll('-', '.')
}

export function macOptions(local, identity) {
  // Solo para la compilación ad hoc local. La distribución exige Developer ID y hardened runtime.
  if (local) return { mac: { identity: '-', hardenedRuntime: false, notarize: false } }
  if (!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(identity ?? '')) {
    throw new Error('Especifica la identidad Developer ID Application completa, incluido el Team ID.')
  }
  return {
    forceCodeSigning: true,
    mac: { identity: identity.slice('Developer ID Application: '.length), hardenedRuntime: true, notarize: false }
  }
}

export function winOptions(thumbprint) {
  if (!/^[0-9a-f]{40}$/i.test(thumbprint)) throw new Error('Huella de certificado no válida')
  return {
    // Sin `extends`: al llamarlo desde código, electron-builder ya lee electron-builder.yml, y repetirlo duplicaba el instalador.
    forceCodeSigning: true,
    win: { signtoolOptions: { certificateSha1: thumbprint, signingHashAlgorithms: ['sha256'] } }
  }
}

export function exportDir() {
  mkdirSync(dist, { recursive: true })
  return dist
}

export async function checksum(file) {
  if (!existsSync(file) || !statSync(file).isFile() || !statSync(file).size) throw new Error('Falta el artefacto o está vacío')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const line = hash.digest('hex') + '  ' + basename(file) + '\n'
  writeFileSync(file + '.sha256', line)
  console.log(line.trimEnd())
  console.log(`${basename(file)}: ${(statSync(file).size / 1e6).toFixed(1)} MB`)
  return line
}
