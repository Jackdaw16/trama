import { copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checksum, exportDir, macOptions, required, requireHost, run, unique, unpack, version } from './packaging.mjs'

requireHost('darwin')
const mode = process.argv[2]
if (!['--local', '--signed'].includes(mode)) throw new Error('Elige --local o --signed')
const local = mode === '--local'
// En una pull request electron-builder se niega a firmar, para no exponer un certificado. La firma ad hoc no usa ninguno.
if (local) process.env.CSC_FOR_PULL_REQUEST = 'true'
const identity = local ? '' : required('TRAMA_MAC_IDENTITY')
const profile = local ? '' : required('TRAMA_NOTARY_PROFILE')
const options = macOptions(local, identity)
const work = mkdtempSync(join(tmpdir(), 'trama-mac-'))

function notarize(payload, target) {
  const response = run('xcrun', ['notarytool', 'submit', payload, '--keychain-profile', profile, '--wait', '--output-format', 'json'], true)
  const result = JSON.parse(response)
  console.log('Notarización', result.id, result.status)
  if (result.status !== 'Accepted') throw new Error('Apple no ha aceptado el envío. Revisa el registro de notarytool.')
  run('xcrun', ['stapler', 'staple', target])
  run('xcrun', ['stapler', 'validate', target])
}

try {
  const out = unpack('mac', 'universal', work, options)
  const built = unique(out, name => /^mac(?:-universal)?$/.test(name))
  const stage = join(work, 'imagen')
  mkdirSync(stage)
  const app = join(stage, 'Trama.app')
  run('ditto', [join(built, 'Trama.app'), app])
  run('lipo', [join(app, 'Contents', 'MacOS', 'Trama'), '-verify_arch', 'arm64', 'x86_64'])
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
  if (!local) {
    // Comprobar la identidad real antes de enviar nada a Apple.
    const { spawnSync } = await import('node:child_process')
    const result = spawnSync('codesign', ['-dv', '--verbose=4', app], { encoding: 'utf8' })
    if (result.status !== 0 || !result.stderr.split('\n').includes('Authority=' + identity) || !result.stderr.includes('runtime')) {
      throw new Error('La firma o el hardened runtime de la aplicación no coinciden con lo solicitado.')
    }
    const archive = join(work, 'Trama.zip')
    run('ditto', ['-c', '-k', '--keepParent', app, archive])
    notarize(archive, app)
    run('spctl', ['--assess', '--type', 'execute', '--verbose=4', app])
  }
  symlinkSync('/Applications', join(stage, 'Applications'))
  const name = 'Trama-' + version + '-mac-universal-' + (local ? 'local' : 'notarizado') + '.dmg'
  const image = join(work, name)
  run('hdiutil', ['create', '-volname', 'Trama', '-srcfolder', stage, '-format', 'UDZO', image])
  if (!local) {
    run('codesign', ['--timestamp', '--sign', identity, image])
    notarize(image, image)
    run('codesign', ['--verify', '--strict', image])
    run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', image])
  }
  run('hdiutil', ['verify', image])
  const file = join(exportDir(), name)
  copyFileSync(image, file)
  await checksum(file)
  if (local) console.log('DMG local de desarrollo con firma ad hoc. Sin Developer ID ni notarización. No distribuir.')
} finally {
  rmSync(work, { recursive: true, force: true })
}
