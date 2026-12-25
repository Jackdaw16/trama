import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, release, totalmem, type as osType } from 'node:os'
import { join, resolve } from 'node:path'
import { it } from 'vitest'
import { collect, type Collected } from '../../src/main/ai/collect'
import { draftLocally } from '../../src/main/ai/local/draft'
import { LocalEngine, threadsFor, type Generated, type Loaded } from '../../src/main/ai/local/engine'
import { findResources } from '../../src/main/ai/local/resources'
import { createSandbox, type Sandbox } from '../fixtures/harness'
import { COMMITS, type CommitCase } from './casos'

/** Carga, generación, memoria y liberación, con la mediana de cinco. `npm run ia:medir`. */
const RUNS = Number(process.env['TRAMA_IA_VECES'] ?? 5)
const root = resolve(import.meta.dirname, '../..')
const found = findResources(process.env['TRAMA_IA_DIR'] ?? join(root, 'recursos-ia', `${process.platform}-${process.arch}`))
if (!found) throw new Error('No hay modelo. Ejecuta npm run ia:preparar.')
const median = (list: number[]): number => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

let turns = 0
interface Take { cold: { total: number; load: number; answer: Generated }; warm: { total: number; answer: Generated }; released: number; info: Loaded }
async function take(box: Sandbox, c: CommitCase, threads: number, repack: boolean): Promise<Take> {
  // El mismo motor que usa Trama. La memoria libre fingida elige entre pesos reordenados o mapeados del disco.
  const engine = new LocalEngine(found!.plan, { threads, freeMemory: () => (repack ? 64e9 : 400 * 1024 * 1024), answerMs: 300_000 })
  const prepare = async (it: CommitCase): Promise<Collected> => {
    const d = box.init(`toma-${++turns}`); for (const [f, x] of Object.entries(it.before ?? {})) box.put(d, f, x!); box.put(d, 'LEEME', 'x\n'); box.commitAll(d, 'base'); for (const [f, x] of Object.entries(it.staged)) box.put(d, f, x!); box.git(d, 'add', '-A')
    const s = await box.open(d); return collect(s.runner, s.repo, { kind: 'index' }, { maxBytes: 4 * 1024 * 1024, whole: false, nothing: '' })
  }
  const wanted = await prepare(c); const other = await prepare(COMMITS.find((x) => x.name === 'documentación')!)
  let info: Loaded | null = null; let answer: Generated | null = null
  const model = { template: found!.template, name: found!.name, engine: Object.assign(Object.create(engine) as LocalEngine, { use: ((signal, phase, task) => engine.use(signal, phase, (turn) => { info = turn.info; return task({ ...turn, generate: async (r) => (answer = await turn.generate(r)) }) })) as LocalEngine['use'] }) }
  const go = async (collected: Collected): Promise<{ total: number; answer: Generated }> => { const start = performance.now(); await draftLocally(model, { kind: 'commit', language: 'es', collected }, new AbortController().signal, () => undefined); return { total: performance.now() - start, answer: answer! } }
  const cold = await go(wanted); await go(other); const warm = await go(wanted); // Con otro cambio por medio: repetir el mismo saldría gratis.
   const pid = engine.pid!; const start = performance.now(); await engine.release(); while (alive(pid)) await new Promise((r) => setTimeout(r, 5))
  return { cold: { ...cold, load: info!.loadMs }, warm, released: performance.now() - start, info: info! }
}

it('mide', async () => {
  const box = await createSandbox(); const git = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(); const cpu = cpus()[0]?.model ?? 'desconocido'
  const card = JSON.parse(readFileSync(join(root, 'native/ia.json'), 'utf8')) as { llama: { version: string } }
  const lines = [`## Mediciones: ${found.name}`, '', `${osType()} ${release()} ${process.arch}, ${cpu}, ${availableParallelism()} hilos lógicos, ${(totalmem() / 2 ** 30).toFixed(1)} GiB. llama.cpp ${card.llama.version}, Node ${process.versions.node}, ${git}. Mediana de ${RUNS}.`, '',
    '| Cambio | Pesos | Hilos | Carga | En frío | En caliente | Leer | Escribir | Tokens | Memoria pico | No liberable | Soltar |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |']
  const data: unknown[] = []
  try {
    const threads = threadsFor(availableParallelism()); const small = COMMITS[0]!; const medium = COMMITS.find((c) => c.name.startsWith('varios'))!; const large = COMMITS.find((c) => c.name.startsWith('cambio enorme'))!
    for (const [c, repack] of [[small, true], [medium, true], [large, true], [small, false]] as const) {
      const takes: Take[] = []; for (let i = 0; i < RUNS; i++) takes.push(await take(box, c, threads, repack))
      const m = (f: (t: Take) => number): number => median(takes.map(f)); const s = (ms: number): string => `${(ms / 1000).toFixed(2)} s`; const mb = (b: number): string => `${Math.round(b / 2 ** 20)} MiB`; const [one] = takes
      lines.push(`| ${c.name} | ${repack ? 'reordenados' : 'mapeados'} | ${threads} | ${s(m((t) => t.cold.load))} | ${s(m((t) => t.cold.total))} | ${s(m((t) => t.warm.total))} | ${s(m((t) => t.warm.answer.promptMs))} | ${s(m((t) => t.warm.answer.outputMs))} | ${one!.cold.answer.promptTokens} + ${one!.cold.answer.outputTokens} | ${mb(m((t) => t.warm.answer.memory.peak))} | ${mb(m((t) => t.warm.answer.memory.anon))} | ${Math.round(m((t) => t.released))} ms |`)
      data.push({ case: c.name, repack, threads, takes })
    }
    lines.push('', `Variante del procesador: ${(data[0] as { takes: Take[] }).takes[0]!.info.level}.`, '')
  } finally { box.dispose() }
  const out = join(root, 'test-results/ia'); mkdirSync(out, { recursive: true }); const slug = found.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-')
  writeFileSync(join(out, `medidas-${slug}-${process.platform}-${process.arch}.json`), `${JSON.stringify(data, null, 2)}\n`); writeFileSync(join(out, `medidas-${slug}-${process.platform}-${process.arch}.md`), lines.join('\n')); console.log(lines.join('\n'))
}, 3_600_000)
