import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
test('ningún workflow lee secretos, y solo el de las Releases puede escribir', () => {
  // El repositorio es público: una pull request de cualquiera ejecuta parte de estos archivos.
  const files = readdirSync(join(root, '.github/workflows'))
  assert.deepEqual(files.sort(), ['ci.yml', 'modelo.yml', 'paquetes.yml', 'publicar.yml'])
  for (const file of files) {
    const workflow = read('.github/workflows/' + file)
    assert.match(workflow, /^permissions:\n {2}contents: read$/m)
    assert.doesNotMatch(workflow, /secrets\.|write-all|pull_request_target|workflow_run|softprops|--publish|:signed|dist:mac\s*$/m)
    // El título o la rama de una PR los escribe otra persona: nunca dentro de una orden.
    assert.doesNotMatch(workflow, /github\.(?:event\.(?:pull_request(?!\.draft\b)|issue|comment)|head_ref)/)
    assert.doesNotMatch(workflow, /run: .*\$\{\{ ?inputs\./)
    for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) assert.match(action, /^(?:actions\/[a-z-]+@[0-9a-f]{40}|\.\/\.github\/workflows\/paquetes\.yml)$/)
    const checkouts = workflow.match(/actions\/checkout@/g)?.length ?? 0
    assert.equal(workflow.match(/persist-credentials: false/g)?.length ?? 0, checkouts)
    if (file !== 'publicar.yml') assert.doesNotMatch(workflow, /: write|gh release/)
  }
  assert.match(read('.github/workflows/ci.yml'), /conservar: false/)
  // Lo que exige la protección de main tiene que existir, y contestar siempre: una comprobación que falta bloquea la PR.
  const required = JSON.parse(read('.github/reglas/main.json')).rules.find(r => r.type === 'required_status_checks').parameters.required_status_checks
  assert.deepEqual(required.map(c => c.context), ['Lista para fusionar'])
  const gate = read('.github/workflows/ci.yml').split(/^ {2}lista:$/m)[1]
  assert.match(gate, /&& 'Borrador, sin probar' \|\| 'Lista para fusionar'/)
  assert.match(gate, /if: always\(\)/)
  assert.match(gate, /needs: \[alcance, comprobar, paquetes\]/)
  // Publicar: a mano, desde main, en borrador, y sin código del proyecto en el trabajo que puede escribir.
  const release = read('.github/workflows/publicar.yml')
  assert.deepEqual([...release.matchAll(/^ {2}(\w+):$/gm)].map(m => m[1]), ['workflow_dispatch', 'comprobar', 'paquetes', 'borrador'])
  const writer = release.slice(release.indexOf('\n  borrador:'))
  assert.equal(release.match(/: write/g).length, 1)
  assert.match(writer, /contents: write/)
  assert.match(writer, /--draft/)
  assert.doesNotMatch(writer, /checkout@|npm |node /)
})
// Los trozos de shell de la CI deciden qué se prueba: se ejecutan aquí tal como están en el archivo.
const shell = (after) => read('.github/workflows/ci.yml').split(after)[1].split('        run: |\n')[1].split(/\n(?! {10}|\n)/)[0].replace(/^ {10}/gm, '')
test('la CI no se lanza al abrir ni al subir, y elige qué probar según lo que cambia', { skip: process.platform !== 'linux' }, () => {
  const ci = read('.github/workflows/ci.yml')
  assert.match(ci, /^ {2}pull_request:\n {4}types: \[ready_for_review, reopened\]$/m)
  const dir = mkdtempSync(join(tmpdir(), 'trama-alcance-'))
  try {
    const env = { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: dir, GITHUB_OUTPUT: join(dir, 'salida'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'P', GIT_AUTHOR_EMAIL: 'p@example.invalid', GIT_COMMITTER_NAME: 'P', GIT_COMMITTER_EMAIL: 'p@example.invalid' }
    const repo = join(dir, 'r'); mkdirSync(repo)
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
    const put = (file, text) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text) }
    const json = (version, extra = {}) => JSON.stringify({ name: 'x', version, ...extra })
    git('init', '-qb', 'main'); put('package.json', json('1.0.0')); put('package-lock.json', json('1.0.0', { packages: { '': { version: '1.0.0' } } })); put('src/main/git/a.ts', '1\n'); git('add', '-A'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD')
    const script = shell('      - id: mirar\n')
    const ask = (extra) => {
      writeFileSync(env.GITHUB_OUTPUT, ''); execFileSync('bash', ['-c', script], { cwd: repo, env: { ...env, BORRADOR: '', ELEGIDOS: '', EMPAQUETAR: '', ...extra }, stdio: 'pipe' })
      const out = Object.fromEntries(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
      return [JSON.parse(out.sistemas).map(s => s.sistema).join(), out.paquetes === 'true']
    }
    // Como en GitHub: HEAD es la fusión de prueba y su primer padre, el destino.
    const change = (files, extra = {}) => {
      git('switch', '-q', '--detach', base); for (const [file, text] of Object.entries(files)) { if (text === null) rmSync(join(repo, file)); else put(file, text) }
      git('add', '-A'); git('commit', '-qm', 'cambio'); const tip = git('rev-parse', 'HEAD'); git('switch', '-q', '--detach', base); git('merge', '-q', '--no-ff', '-m', 'fusión', tip)
      return ask({ GITHUB_EVENT_NAME: 'pull_request', BORRADOR: 'false', ...extra })
    }
    const all = 'Linux,Windows,Windows E2E,macOS'
    assert.deepEqual(change({ 'docs/a.md': 'x', 'README.md': 'x', 'docs/capturas/a.png': 'x' }), ['', false])
    assert.deepEqual(change({ 'src/renderer/src/App.tsx': 'x', 'src/shared/api.ts': 'x', 'tests/e2e/a.spec.ts': 'x', 'docs/a.md': 'x' }), ['Linux', false])
    assert.deepEqual(change({ 'src/main/git/a.ts': '2\n', 'src/renderer/src/App.tsx': 'x' }), [all, false])
    assert.deepEqual(change({ 'src/main/git/a.ts': null, 'docs/a.ts.md': '1\n' }), [all, false])
    assert.deepEqual(change({ 'package.json': json('1.1.0'), 'package-lock.json': json('1.1.0', { packages: { '': { version: '1.1.0' } } }), 'src/renderer/src/ñandú con espacios.tsx': 'x' }), ['Linux', false])
    assert.deepEqual(change({ 'package.json': json('1.0.0', { dependencies: { a: '1' } }) }), [all, true])
    for (const file of ['src/main/index.ts', 'src/main/ai/local/engine.ts', 'native/a.cpp', 'packaging/trama.spec', '.github/workflows/ci.yml', 'algo-nuevo']) assert.deepEqual(change({ [file]: 'x' }), [all, true], file)
    assert.deepEqual(change({ 'src/main/git/a.ts': '2\n' }, { BORRADOR: 'true' }), ['', false])
    // En main: lo que ya pasó en la PR no se repite, tampoco aplastado en un commit ni si entre medias solo ha entrado documentación.
    const push = () => ask({ GITHUB_EVENT_NAME: 'push' })
    const add = (file, text, subject) => { put(file, text); git('add', '-A'); git('commit', '-qm', subject); return git('rev-parse', 'HEAD') }
    assert.deepEqual(push(), ['', false])
    git('switch', '-q', '--detach', base); const tested = add('src/main/git/a.ts', '2\n', 'probado')
    const merged = (file, text) => { git('switch', '-q', '--detach', base); add(file, text, 'otra'); git('merge', '-q', '--no-ff', '-m', 'fusión', tested); return push() }
    assert.deepEqual(merged('docs/guía.md', 'x'), ['', false]); assert.deepEqual(merged('src/renderer/src/App.tsx', 'x'), ['Linux', false])
    const remote = join(dir, 'remoto'); git('init', '-q', '--bare', remote); git('remote', 'add', 'origin', remote); git('push', '-q', 'origin', `${tested}:refs/pull/7/head`)
    const squashed = (subject, files) => { git('switch', '-q', '--detach', base); for (const [file, text] of Object.entries(files)) put(file, text); git('add', '-A'); git('commit', '-qm', subject); return push() }
    assert.deepEqual(squashed('feat: algo (#7)', { 'src/main/git/a.ts': '2\n' }), ['', false]); assert.deepEqual(squashed('feat: algo (#7)', { 'src/main/git/a.ts': '2\n', 'README.md': 'x' }), ['', false])
    // Si entra algo más, si esa PR no se puede mirar o si el commit no dice cuál era, se prueba.
    for (const [subject, text] of [['feat: algo (#7)', '3\n'], ['feat: algo (#8)', '2\n'], ['feat: algo', '2\n'], ['feat: (#7) algo', '2\n'], ['feat: algo (#7;id)', '2\n']]) assert.deepEqual(squashed(subject, { 'src/main/git/a.ts': text }), ['Linux', false], subject)
    assert.deepEqual(ask({ GITHUB_EVENT_NAME: 'workflow_dispatch', ELEGIDOS: 'todos', EMPAQUETAR: 'true' }), [all, true]); assert.deepEqual(ask({ GITHUB_EVENT_NAME: 'workflow_dispatch', ELEGIDOS: 'windows', EMPAQUETAR: 'false' }), ['Windows,Windows E2E', false])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('«Lista para fusionar» solo da por buena la omisión prevista', { skip: process.platform !== 'linux' }, () => {
  const script = shell('          ALCANCE: ')
  const passes = (ALCANCE, SISTEMAS, SUITE, PAQUETES, BUILD) => spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH, ALCANCE, SISTEMAS, SUITE, PAQUETES, BUILD } }).status === 0
  const some = '[{"sistema":"Linux"}]'
  assert.ok(passes('success', '[]', 'skipped', 'false', 'skipped')); assert.ok(passes('success', some, 'success', 'false', 'skipped')); assert.ok(passes('success', some, 'success', 'true', 'success'))
  for (const bad of [['failure', '', 'skipped', '', 'skipped'], ['success', '', 'skipped', '', 'skipped'], ['success', some, 'skipped', 'false', 'skipped'], ['success', some, 'failure', 'false', 'skipped'], ['success', some, 'cancelled', 'false', 'skipped'], ['success', some, 'success', 'true', 'skipped'], ['success', some, 'success', 'true', 'failure'], ['success', '[]', 'skipped', 'true', 'skipped']]) assert.ok(!passes(...bad), bad.join())
})
test('la IA local sale de orígenes fijados y entra entera en los tres paquetes', () => {
  const pins = JSON.parse(read('native/ia.json'))
  assert.match(pins.llama.commit, /^[0-9a-f]{40}$/)
  assert.ok(pins.models[pins.model])
  for (const model of Object.values(pins.models)) {
    assert.match(model.sha256, /^[0-9a-f]{64}$/)
    assert.match(model.revision, /^[0-9a-f]{40}$/)
    assert.match(model.source, /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+$/)
    assert.equal(model.license, 'Apache-2.0')
  }
  assert.match(read('electron-builder.yml'), /from: 'recursos-ia\/\$\{platform\}-\$\{arch\}', to: ia/)
  const { scripts } = JSON.parse(read('package.json'))
  for (const suffix of ['mac', 'mac:local', 'fedora', 'fedora:signed', 'win', 'win:signed']) assert.match(scripts['dist:' + suffix], /ia:preparar/)
  for (const file of ['dist-win', 'dist-mac', 'dist-fedora']) assert.match(read(`scripts/${file}.mjs`), /await verifyAi\(/)
  // Ni pesos ni binarios en Git.
  assert.match(read('.gitignore'), /^recursos-ia\/$/m)
  const notices = read('AVISOS-DE-TERCEROS.txt')
  for (const text of [pins.llama.commit, pins.models[pins.model].sha256, 'Copyright (c) 2023-2026 The ggml authors', 'Apache License']) assert.ok(notices.includes(text), text)
  // El auxiliar no abre puertos ni ejecuta nada.
  assert.doesNotMatch(read('native/trama-ia.cpp'), /socket|httplib|system\(|popen|exec[lv]/)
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

test('el borrador exige cada paquete seleccionado y su propia suma', { skip: process.platform !== 'linux' }, () => {
  const script = read('.github/workflows/publicar.yml').split('  borrador:\n')[1].split('        run: |\n')[1].replace(/^ {10}/gm, '')
  const win = 'Trama-' + version + '-instalador-x64.exe'
  const rpm = 'Trama-' + version + '-fedora-x86_64-local.rpm'
  const dmg = 'Trama-' + version + '-mac-universal-local.dmg'
  const run = (mac, files, change = () => {}) => {
    const cwd = mkdtempSync(join(tmpdir(), 'trama-release-'))
    try {
      const dir = join(cwd, 'paquetes')
      mkdirSync(dir)
      for (const file of files) {
        writeFileSync(join(dir, file), file)
        writeFileSync(join(dir, file + '.sha256'), createHash('sha256').update(file).digest('hex') + '  ' + file + '\n')
      }
      change(dir)
      const result = spawnSync('bash', ['-c', 'gh() { echo "$@"; }\n' + script], {
        cwd, encoding: 'utf8', env: { PATH: process.env.PATH, VERSION: version, MAC: String(mac),
          GITHUB_REPOSITORY: 'test/trama', GITHUB_SHA: 'abc', GITHUB_STEP_SUMMARY: join(cwd, 'summary') }
      })
      if (result.error) throw result.error
      if (result.status !== 0) assert.doesNotMatch(result.stdout, /release create/)
      return result
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  }
  for (const mac of [false, true]) {
    const result = run(mac, [win, rpm, dmg, 'otro.exe'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.includes(dmg), mac)
    assert.doesNotMatch(result.stdout, /otro.exe/)
    for (const file of [win, rpm, 'SHA256SUMS.txt']) assert.ok(result.stdout.includes(file))
  }
  assert.notEqual(run(false, [win]).status, 0)
  assert.notEqual(run(true, [win, rpm]).status, 0)
  assert.notEqual(run(false, [win, rpm], dir => rmSync(join(dir, win + '.sha256'))).status, 0)
  assert.notEqual(run(false, [win, rpm], dir => writeFileSync(join(dir, win), 'alterado')).status, 0)
  assert.notEqual(run(false, [win, rpm], dir => writeFileSync(join(dir, win + '.sha256'), readFileSync(join(dir, rpm + '.sha256')))).status, 0)
})
