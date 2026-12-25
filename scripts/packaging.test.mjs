import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { checksum, macOptions, requireHost, root, rpmVersion, unique, version, winOptions } from './packaging.mjs'

const read = file => readFileSync(join(root, file), 'utf8')
test('versión, lock y scripts de entrega', () => {
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
  const { scripts } = JSON.parse(read('package.json'))
  for (const suffix of ['mac', 'mac:local', 'fedora', 'fedora:signed', 'win', 'win:signed']) {
    assert.match(scripts['dist:' + suffix], /typecheck && npm run build && npm run licenses/)
    assert.doesNotMatch(scripts['dist:' + suffix], /e2e|publish/)
  }
})
test('un paquete macOS firmado exige Developer ID Application', () => {
  for (const name of ['', '-', 'Apple Development: Xxx', 'Ejemplo']) assert.throws(() => macOptions(false, name))
  const config = macOptions(false, 'Developer ID Application: Ejemplo (AB23456789)')
  assert.equal(config.forceCodeSigning, true)
  assert.equal(config.mac.hardenedRuntime, true)
  assert.equal(config.mac.identity, 'Ejemplo (AB23456789)')
  assert.equal(macOptions(true).mac.identity, '-')
})
test('Authenticode selecciona el certificado por huella y firma con SHA-256', () => {
  assert.throws(() => winOptions(''))
  assert.throws(() => winOptions('z'.repeat(40)))
  const options = winOptions('A'.repeat(40))
  assert.equal(options.forceCodeSigning, true)
  assert.deepEqual(options.win.signtoolOptions.signingHashAlgorithms, ['sha256'])
  // electron-builder ya lee electron-builder.yml: extenderlo otra vez duplicaba el instalador.
  assert.equal('extends' in options, false)
})
test('se rechaza una plataforma incorrecta', () => {
  assert.throws(() => requireHost('darwin', 'linux'))
  assert.throws(() => requireHost('linux', 'win32'))
  assert.doesNotThrow(() => requireHost('linux', 'linux'))
})
test('las candidatas RPM preceden a la estable y nunca incluyen macros', () => {
  assert.equal(rpmVersion('1.0.0-rc.6.pilot.1'), '1.0.0~rc.6.pilot.1')
  assert.equal(rpmVersion('1.0.0'), '1.0.0')
  for (const v of ['1.0.0+build', '1.0.0-%{name}', '1.0.0\nRelease: 2']) assert.throws(() => rpmVersion(v))
  assert.match(read('packaging/trama.spec'), /Requires:\s+git-core >= 2\.50/)
  assert.match(read('packaging/trama.desktop'), /^Exec=\/opt\/trama\/trama$/m)
})
test('solo se admite un artefacto y la suma se calcula sobre los bytes finales', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prueba de Trama ñ '))
  try {
    const file = join(dir, 'resultado.dmg')
    const match = name => name.endsWith('.dmg')
    assert.throws(() => unique(dir, match))
    writeFileSync(file, '')
    await assert.rejects(checksum(file))
    writeFileSync(file, 'abc')
    assert.equal(unique(dir, match), file)
    const line = await checksum(file)
    assert.equal(line, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  resultado.dmg\n')
    assert.equal(readFileSync(file + '.sha256', 'utf8'), line)
    writeFileSync(join(dir, 'otro.dmg'), 'otro')
    assert.throws(() => unique(dir, match))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('ningún workflow puede escribir, publicar ni leer secretos', () => {
  // El repositorio es público: una pull request de cualquiera ejecuta estos archivos.
  const files = readdirSync(join(root, '.github/workflows'))
  assert.deepEqual(files.sort(), ['ci.yml', 'paquetes.yml'])
  for (const file of files) {
    const workflow = read('.github/workflows/' + file)
    assert.match(workflow, /^permissions:\n {2}contents: read$/m)
    assert.doesNotMatch(workflow, /secrets\.|: write|write-all|pull_request_target|workflow_run|gh release|softprops|--publish|:signed|dist:mac\s*$/m)
    // El título o la rama de una PR los escribe otra persona: nunca dentro de una orden.
    assert.doesNotMatch(workflow, /github\.(?:event\.(?:pull_request(?!\.draft\b)|issue|comment)|head_ref)/)
    for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) assert.match(action, /^(?:actions\/[a-z-]+@[0-9a-f]{40}|\.\/\.github\/workflows\/paquetes\.yml)$/)
    const checkouts = workflow.match(/actions\/checkout@/g)?.length ?? 0
    assert.equal(workflow.match(/persist-credentials: false/g)?.length ?? 0, checkouts)
  }
  assert.match(read('.github/workflows/ci.yml'), /conservar: false/)
})
test('el RPM no arrastra permisos, nombre del equipo ni atajos inseguros', () => {
  const spec = read('packaging/trama.spec')
  assert.match(spec, /^%global _buildhost localhost$/m)
  assert.match(spec, /^chmod -R u=rwX,go=rX /m)
  assert.doesNotMatch(read('packaging/trama.desktop'), /--no-sandbox/)
})
test('ningún archivo tiene un nombre que Windows no admite', () => {
  // `nul.ts` impedía incluso descargar el código: Windows reserva esos nombres con cualquier extensión.
  const files = ['.github', 'build', 'docs', 'packaging', 'scripts', 'src', 'tests'].flatMap(dir => readdirSync(join(root, dir), { recursive: true }))
  assert.ok(files.length > 100)
  assert.deepEqual(files.filter(file => file.split(/[\\/]/).some(part => /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|[<>:"|?*]|[ .]$/i.test(part))), [])
})
