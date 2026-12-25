import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { verify as verifyAi } from './ia-preparar.mjs'
import { checksum, exportDir, required, requireHost, root, rpmVersion, run, unique, unpack, version } from './packaging.mjs'

requireHost('linux')
await verifyAi(process.arch)
const signed = process.argv[2] === '--signed'
const key = signed ? required('TRAMA_RPM_KEY').toUpperCase() : ''
if (signed && !/^(?:[0-9A-F]{40}|[0-9A-F]{64})$/.test(key)) throw new Error('Indica la huella OpenPGP completa.')
const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch]
if (!arch || run('rpm', ['--eval', '%{_arch}'], true).trim() !== arch) throw new Error('Se requiere RPM nativo para x86_64 o aarch64.')
const pkgVersion = rpmVersion(version)
const work = mkdtempSync('/tmp/trama-rpm-')
try {
  const sources = join(work, 'SOURCES')
  for (const dir of ['BUILD', 'BUILDROOT', 'SOURCES', 'SPECS', 'RPMS', 'SRPMS']) mkdirSync(join(work, dir))
  const out = unpack('linux', process.arch, work)
  const app = unique(out, name => /^linux(?:-(?:x64|arm64))?-unpacked$/.test(name))
  for (const item of ['trama', 'resources/app.asar', 'resources/AVISOS-DE-TERCEROS.txt', 'resources/ia/trama-ia', 'resources/ia/modelo.gguf']) {
    if (!existsSync(join(app, item))) throw new Error('Falta ' + item)
  }
  cpSync(app, join(sources, 'app'), { recursive: true, verbatimSymlinks: true })
  copyFileSync(join(root, 'build/icon.png'), join(sources, 'icon.png'))
  copyFileSync(join(root, 'packaging/trama.desktop'), join(sources, 'trama.desktop'))
  run('desktop-file-validate', [join(sources, 'trama.desktop')])
  run('rpmbuild', ['-bb', '--define', '_topdir ' + work, '--define', 'trama_version ' + pkgVersion, join(root, 'packaging/trama.spec')])
  const rpm = unique(join(work, 'RPMS', arch), name => name.startsWith('trama-') && name.endsWith('.rpm'))
  const header = run('rpm', ['-qp', '--qf', '%{NAME} %{VERSION} %{ARCH}', rpm], true)
  if (header !== 'trama ' + pkgVersion + ' ' + arch) throw new Error('Metadatos incorrectos en el RPM')
  const files = run('rpm', ['-qpl', rpm], true).split('\n')
  for (const path of ['/opt/trama/trama', '/opt/trama/resources/app.asar', '/usr/bin/trama', '/usr/share/applications/trama.desktop']) {
    if (!files.includes(path)) throw new Error('Paquete incompleto. Falta ' + path)
  }
  const file = join(exportDir(), 'Trama-' + version + '-fedora-' + arch + (signed ? '-firmado' : '-local') + '.rpm')
  if (signed) {
    // Solo se exporta la clave pública. El llavero RPM del equipo queda intacto.
    const pub = join(work, 'public.asc')
    const db = join(work, 'db')
    mkdirSync(db)
    writeFileSync(pub, run('gpg', ['--armor', '--export', key], true), { flag: 'wx' })
    run('rpmsign', ['--addsign', '--key-id', key, rpm])
    run('rpmkeys', ['--dbpath', db, '--import', pub])
    run('rpmkeys', ['--dbpath', db, '--define', '_pkgverify_level signature', '--checksig', '--verbose', rpm])
    copyFileSync(pub, file + '.asc')
  } else {
    run('rpm', ['-qp', '--requires', rpm])
    console.log('RPM local de prueba sin firma de editor.')
  }
  copyFileSync(rpm, file)
  await checksum(file)
} finally {
  rmSync(work, { recursive: true, force: true })
}
