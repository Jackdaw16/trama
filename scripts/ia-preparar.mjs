// Prepara la IA local para este sistema: compila el auxiliar con llama.cpp y trae el modelo. Deja todo en
// recursos-ia/<sistema>-<arquitectura>, que es lo que empaqueta electron-builder.
//
//   npm run ia:preparar                          el modelo elegido en native/ia.json
//   npm run ia:preparar -- --modelo <id>         otro de los candidatos, para compararlo
//   npm run ia:preparar -- --sin-modelo          solo el auxiliar
//
// Todo viene de orígenes fijados: llama.cpp por su commit y el modelo por su SHA-256. Si algo no coincide, se detiene.
// Lo descargado y lo compilado se guarda en .cache/ia, o en TRAMA_IA_CACHE, y no se repite.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const root = resolve(import.meta.dirname, '..')
export const pins = JSON.parse(readFileSync(join(root, 'native/ia.json'), 'utf8'))
const cache = resolve(process.env.TRAMA_IA_CACHE ?? join(root, '.cache/ia'))
const exe = process.platform === 'win32' ? '.exe' : ''
const run = (file, args, options = {}) => execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'inherit', 'inherit'], ...options })
const read = (file, args, options = {}) => run(file, args, { stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim()

export async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** El código de llama.cpp en su commit exacto. Git comprueba el contenido: un commit es el hash de todo lo que lleva. */
function source() {
  const { repository, commit } = pins.llama
  const dir = join(cache, `llama-${commit.slice(0, 12)}`)
  if (!existsSync(join(dir, '.listo'))) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const git = (...args) => run('git', ['-C', dir, '-c', 'core.autocrlf=false', '-c', 'advice.detachedHead=false', '-c', 'core.longpaths=true', ...args])
    git('init', '-q')
    git('fetch', '-q', '--depth', '1', repository, commit)
    git('checkout', '-q', 'FETCH_HEAD')
    writeFileSync(join(dir, '.git', 'info', 'exclude'), '.listo\n')
    writeFileSync(join(dir, '.listo'), commit)
  }
  const head = read('git', ['-C', dir, 'rev-parse', 'HEAD'])
  const changes = read('git', ['-C', dir, 'status', '--porcelain'])
  if (head !== commit || changes !== '') throw new Error(`El código de llama.cpp no es el del commit ${commit}. Borra ${dir} y repite.`)
  return dir
}

/** Compila una variante. La clave incluye el código del auxiliar, las opciones y el commit de llama.cpp. */
function build(llama, arch, avx2) {
  const own = ['trama-ia.cpp', 'CMakeLists.txt'].map((f) => readFileSync(join(root, 'native', f), 'utf8').replaceAll('\r\n', '\n')).join('\0')
  const key = createHash('sha256').update([own, pins.llama.commit, process.platform, arch, String(avx2)].join('\0')).digest('hex').slice(0, 16)
  const made = join(cache, 'bin', `${process.platform}-${arch}${avx2 ? '-avx2' : ''}-${key}`, `trama-ia${exe}`)
  if (existsSync(made)) return made
  const dir = join(cache, 'obra', `${arch}${avx2 ? '-avx2' : ''}`)
  rmSync(dir, { recursive: true, force: true })
  const options = [`-DLLAMA_DIR=${llama}`, `-DTRAMA_AVX2=${avx2 ? 'ON' : 'OFF'}`, '-DCMAKE_BUILD_TYPE=Release']
  if (process.platform === 'darwin') options.push(`-DCMAKE_OSX_ARCHITECTURES=${arch === 'x64' ? 'x86_64' : 'arm64'}`, '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0', `-DCMAKE_SYSTEM_PROCESSOR=${arch === 'x64' ? 'x86_64' : 'arm64'}`, '-DCMAKE_SYSTEM_NAME=Darwin')
  run('cmake', ['-S', join(root, 'native'), '-B', dir, ...options])
  run('cmake', ['--build', dir, '--config', 'Release', '--target', 'trama-ia', '--parallel', String(availableParallelism())])
  const out = [join(dir, `trama-ia${exe}`), join(dir, 'Release', `trama-ia${exe}`)].find(existsSync)
  if (!out) throw new Error('La compilación no ha dejado el auxiliar')
  if (process.platform !== 'win32') run('strip', process.platform === 'darwin' ? ['-x', out] : [out])
  mkdirSync(dirname(made), { recursive: true })
  copyFileSync(out, made)
  rmSync(dir, { recursive: true, force: true })
  return made
}

/** Descarga con el hash a la vista: nada con otro contenido llega a su sitio definitivo. */
async function model(id) {
  const pin = pins.models[id]
  if (!pin) throw new Error(`No existe el modelo ${id}. Los hay: ${Object.keys(pins.models).join(', ')}`)
  const file = join(cache, 'modelos', `${pin.sha256}.gguf`)
  if (existsSync(file)) {
    if (await sha256(file) === pin.sha256) return { ...pin, path: file }
    rmSync(file)
  }
  mkdirSync(dirname(file), { recursive: true })
  const url = `${pin.source}/resolve/${pin.revision}/${pin.file}`
  console.log(`Descargando ${pin.name} de ${url}`)
  const response = await globalThis.fetch(url)
  if (!response.ok || !response.body) throw new Error(`El servidor ha contestado ${response.status}`)
  const hash = createHash('sha256')
  const partial = `${file}.${process.pid}`
  try {
    await pipeline(Readable.fromWeb(response.body), new Transform({ transform(chunk, _encoding, done) { hash.update(chunk); done(null, chunk) } }), createWriteStream(partial))
    const got = hash.digest('hex')
    if (got !== pin.sha256) throw new Error(`El modelo descargado no es el esperado.\n  esperado ${pin.sha256}\n  recibido ${got}`)
    renameSync(partial, file)
  } finally {
    rmSync(partial, { force: true })
  }
  return { ...pin, path: file }
}

const place = (from, to) => { rmSync(to, { force: true }); try { linkSync(from, to) } catch { copyFileSync(from, to) } }
export const folder = (arch, platform = process.platform) => join(root, 'recursos-ia', `${platform}-${arch}`)

/** Comprueba lo que se va a empaquetar. Lo llaman los scripts de cada paquete justo antes. */
export async function verify(arch, platform = process.platform) {
  const dir = folder(arch, platform)
  const pin = pins.models[pins.model]
  const need = ['ia.json', 'modelo.gguf', platform === 'win32' ? 'trama-ia.exe' : 'trama-ia', ...(arch === 'x64' ? [platform === 'win32' ? 'trama-ia-avx2.exe' : 'trama-ia-avx2'] : [])]
  for (const file of need) if (!existsSync(join(dir, file))) throw new Error(`Falta la IA local de ${platform}-${arch}: ${file}. Ejecuta npm run ia:preparar en ese sistema.`)
  const got = await sha256(join(dir, 'modelo.gguf'))
  if (got !== pin.sha256) throw new Error(`El modelo de ${dir} no es ${pin.name}. Ejecuta npm run ia:preparar.`)
  return dir
}

async function main(args) {
  const at = args.indexOf('--modelo')
  const id = at >= 0 ? args[at + 1] : pins.model
  const only = args.includes('--sin-modelo')
  const chosen = only ? null : await model(id)
  const llama = source()
  const { platform, arch } = process
  /** @type {Record<string, Record<string, string>>} */
  const sets = {}
  if (platform === 'darwin') {
    // Las dos arquitecturas en un ejecutable. El paquete universal junta las dos aplicaciones, y así las dos llevan lo mismo.
    const fat = join(cache, 'bin', 'universal', 'trama-ia')
    mkdirSync(dirname(fat), { recursive: true })
    run('lipo', ['-create', build(llama, 'arm64', false), build(llama, 'x64', false), '-output', fat])
    sets['arm64'] = sets['x64'] = { 'trama-ia': fat, 'trama-ia-avx2': build(llama, 'x64', true) }
  } else {
    sets[arch] = { [`trama-ia${exe}`]: build(llama, arch, false), ...(arch === 'x64' ? { [`trama-ia-avx2${exe}`]: build(llama, arch, true) } : {}) }
  }
  for (const [target, files] of Object.entries(sets)) {
    const dir = folder(target)
    mkdirSync(dir, { recursive: true })
    for (const old of readdirSync(dir)) if (!(only && old.endsWith('.gguf')) && !(only && old === 'ia.json')) rmSync(join(dir, old), { force: true })
    for (const [name, from] of Object.entries(files)) copyFileSync(from, join(dir, name))
    if (chosen) {
      place(chosen.path, join(dir, 'modelo.gguf'))
      writeFileSync(join(dir, 'ia.json'), `${JSON.stringify({ name: chosen.name, template: chosen.template, context: pins.context, file: 'modelo.gguf', sha256: chosen.sha256, source: `${chosen.source}/tree/${chosen.revision}`, license: chosen.license, llama: pins.llama.version }, null, 2)}\n`)
    }
  }
  const own = join(folder(arch), `trama-ia${exe}`)
  console.log(`IA local lista en recursos-ia: ${chosen ? chosen.name : 'solo el auxiliar'}. Este procesador usa la variante ${read(own, ['--nivel'])}.`)
}

if (process.argv[1] === import.meta.filename) await main(process.argv.slice(2))
