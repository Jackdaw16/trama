// Reúne las licencias de lo que realmente acaba en el paquete: lo que importa el renderer y main, y sus dependencias.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages
const ROOTS = ['react', 'react-dom', 'radix-ui', 'lucide-react', 'zustand', 'zod', 'clsx', 'tailwind-merge', 'class-variance-authority', '@tanstack/react-virtual', 'react-resizable-panels', '@pierre/diffs', 'tailwindcss', '@fontsource-variable/hanken-grotesk', '@fontsource/commit-mono', 'electron']
const seen = new Set()
const find = (name, from) => {
  for (let at = from; ; ) {
    const path = `${at ? `${at}/` : ''}node_modules/${name}`
    if (lock[path]) return path
    if (!at) return null
    const cut = at.lastIndexOf('/node_modules/')
    at = cut < 0 ? '' : at.slice(0, cut)
  }
}
const visit = (name, from = '') => {
  const path = find(name, from)
  if (!path || seen.has(path)) return
  seen.add(path)
  // De Electron solo se distribuye el binario, no las herramientas con las que se descarga.
  if (name === 'electron') return
  for (const dep of Object.keys({ ...lock[path].dependencies, ...lock[path].peerDependencies })) if (!dep.startsWith('@types/')) visit(dep, path)
}
ROOTS.forEach((r) => visit(r))
const blocks = [...seen].sort().map((path) => {
  const dir = join(root, path)
  if (!existsSync(join(dir, 'package.json'))) return null
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f))
  const text = file ? readFileSync(join(dir, file), 'utf8').trim() : 'El paquete no incluye el texto; se distribuye bajo la licencia indicada.'
  return `${'='.repeat(78)}\n${pkg.name} ${pkg.version}\nLicencia: ${typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? 'no declarada')}\n${'-'.repeat(78)}\n${text}\n`
}).filter(Boolean)
// La IA local: el motor, lo que lleva dentro y el modelo, con sus textos completos.
const ia = JSON.parse(readFileSync(join(root, 'native/ia.json'), 'utf8'))
const model = ia.models[ia.model]
const notice = (title, license, file, extra = '') => `${'='.repeat(78)}\n${title}\nLicencia: ${license}\n${'-'.repeat(78)}\n${extra}${readFileSync(join(root, 'native/licencias', file), 'utf8').trim()}\n`
blocks.push(
  notice(`llama.cpp ${ia.llama.version} (${ia.llama.commit})`, ia.llama.license, 'llama.cpp.txt', `Compilado dentro del auxiliar trama-ia. Código: ${ia.llama.repository}\n\n`),
  notice('llamafile sgemm, dentro de llama.cpp', 'MIT', 'llamafile-sgemm.txt'),
  notice('JSON for Modern C++ (nlohmann/json), dentro de llama.cpp', 'MIT', 'nlohmann-json.txt'),
  notice(`${model.name}, modelo de la IA local`, model.license, 'Apache-2.0.txt', `${model.copyright}\nOrigen: ${model.source}/tree/${model.revision}\nArchivo: ${model.file}\nSHA-256: ${model.sha256}\nCuantización: ${model.quantization}. Se distribuye sin modificar.\n\n`)
)
writeFileSync(join(root, 'AVISOS-DE-TERCEROS.txt'), `Trama incluye software de terceros. Los avisos de Chromium están en LICENSES.chromium.html, junto al ejecutable o, en macOS, dentro de la aplicación, en Contents/Resources.\nGit no se distribuye con Trama: se usa el que tenga instalado el equipo.\n\n${blocks.join('\n')}`)
console.log(`${blocks.length} componentes`)
