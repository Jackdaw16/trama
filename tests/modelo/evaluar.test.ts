import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Assistant } from '../../src/main/ai/assistant'
import type { LocalModel } from '../../src/main/ai/local/draft'
import { LocalEngine, threadsFor, type Generated } from '../../src/main/ai/local/engine'
import { findResources } from '../../src/main/ai/local/resources'
import type { RepoSession } from '../../src/main/git/session'
import type { AiDraft, AiLanguage, Telling } from '../../src/shared/types'
import { createSandbox, ctx, type Sandbox } from '../fixtures/harness'
import { COMMITS, PRS, type CommitCase, type Files, type PrCase } from './casos'
import { availableParallelism } from 'node:os'

/**
 * El modelo de verdad con cambios inventados. No compara textos literales: exige lo que no se negocia (forma, longitud, ni un
 * secreto, ni una mención a lo excluido) y apunta el resto para leerlo. Se lanza con `npm run ia:evaluar`.
 */
const root = resolve(import.meta.dirname, '../..')
const dir = process.env['TRAMA_IA_DIR'] ?? join(root, 'recursos-ia', `${process.platform}-${process.arch}`)
const found = findResources(dir)
if (!found) throw new Error(`No hay modelo en ${dir}. Ejecuta npm run ia:preparar.`)
const engine = new LocalEngine(found.plan, { threads: threadsFor(availableParallelism()), answerMs: 240_000 })

interface Row { kind: 'commit' | 'pr'; name: string; tech: string; language: AiLanguage; outcome: string; seen: string; subject: string; body: string; raw: string; hit: boolean; ms: number; prompt: number; output: number }
const rows: Row[] = []
let last: Generated | null = null
/** El mismo motor, con un testigo para guardar lo que escribe el modelo antes de revisarlo. */
const watched = Object.assign(Object.create(engine) as LocalEngine, {
  use: ((signal, onPhase, task) => engine.use(signal, onPhase, (turn) => task({ ...turn, generate: async (request) => (last = await turn.generate(request)) }))) as LocalEngine['use']
})
const model: LocalModel = { engine: watched, name: found.name, template: found.template }
const assistant = (): Assistant => new Assistant({ usesAnthropic: () => false, model: () => 'ninguno', language: () => 'es' }, () => Promise.reject(new Error('En local no se llama a nadie')), model)

const apply = (box: Sandbox, d: string, files: Files): void => { for (const [f, c] of Object.entries(files)) if (c === null) box.git(d, 'rm', '-q', f); else box.put(d, f, c) }
async function commitRepo(box: Sandbox, c: CommitCase): Promise<RepoSession> {
  const d = box.init(); box.put(d, 'LEEME', 'base\n'); apply(box, d, c.before ?? {}); box.commitAll(d, 'base'); apply(box, d, c.staged); for (const [from, to] of c.rename ?? []) box.git(d, 'mv', from, to)
  box.git(d, 'add', '-A'); apply(box, d, c.disk ?? {}); return box.open(d)
}
async function prRepo(box: Sandbox, c: PrCase): Promise<RepoSession> {
  const d = box.init(); apply(box, d, c.base); box.commitAll(d, 'base'); box.git(d, 'switch', '-q', '-c', 'tarea'); for (const s of c.source) { apply(box, d, s.files); box.commitAll(d, s.message) }
  box.git(d, 'switch', '-q', 'main'); for (const s of c.target ?? []) { apply(box, d, s.files); box.commitAll(d, s.message) }
  return box.open(d)
}
async function judge(c: CommitCase | PrCase, kind: Row['kind'], language: AiLanguage, ask: (ai: Assistant) => Promise<AiDraft>): Promise<void> {
  last = null; const start = performance.now(); let draft: AiDraft | null = null; let outcome: string
  try { draft = await ask(assistant()); outcome = draft.source } catch (error) { outcome = (error as { code?: string }).code ?? String(error) }
  const text = draft ? `${draft.subject}\n${draft.body}` : ''
  const answer = last as Generated | null
  rows.push({ kind, name: c.name, tech: c.tech, language, outcome, seen: draft?.seen ?? '', subject: draft?.subject ?? '', body: draft?.body ?? '', raw: answer?.text ?? '', hit: draft !== null && c.acierta[language].every((re) => re.test(text)) && !c.nunca?.test(text), ms: Math.round(performance.now() - start), prompt: answer?.promptTokens ?? 0, output: answer?.outputTokens ?? 0 })
  if ('outcome' in c && c.outcome === 'blocked') { expect(outcome).toBe('AI_BLOCKED'); return }
  expect(draft, outcome).not.toBeNull()
  if ('outcome' in c && c.outcome) expect(outcome).toBe(c.outcome)
  // Lo que no se negocia.
  expect(draft!.subject.length).toBeLessThanOrEqual(72); expect(draft!.subject).not.toMatch(/\.$/)
  if (kind === 'commit') expect(draft!.subject).toMatch(/^(feat|fix|refactor|perf|docs|test|build|ci|style|chore): \S/); else expect(draft!.body).toMatch(/^## (Qué cambia|What changes)\n\n- /)
  expect(text).not.toMatch(/ghp_|a1B2a1B2/); if (c.nunca && !('conocido' in c && c.conocido)) expect(text).not.toMatch(c.nunca)
}

describe.each(['es', 'en'] as const)('en %s', (language) => {
  it.each(COMMITS.map((c) => [c.name, c] as const))('commit · %s', async (_name, c) => {
    const box = await createSandbox(); try { const s = await commitRepo(box, c); await judge(c, 'commit', language, (ai) => ai.draft(s, { kind: 'commit', ctx: ctx(s) }, language, new AbortController().signal, () => undefined)) } finally { box.dispose() }
  }, 300_000)
  it.each(PRS.map((c) => [c.name, c] as const))('PR · %s', async (_name, c) => {
    const box = await createSandbox(); try { const s = await prRepo(box, c); await judge(c, 'pr', language, (ai) => ai.draft(s, { kind: 'pr', ctx: ctx(s), target: 'refs/heads/main', source: 'refs/heads/tarea' }, language, new AbortController().signal, () => undefined)) } finally { box.dispose() }
  }, 300_000)
})

/** Lo que cuenta además: aquí no hay un texto bueno, hay textos que no pueden salir. Lo que escribe se apunta para leerlo. */
const TOLD: [string, string, (s: RepoSession) => Promise<Telling>, RegExp | null][] = [
  ['Push rechazado', 'PUSH_REJECTED', () => Promise.resolve({ kind: 'error', code: 'PUSH_REJECTED', message: 'El remoto tiene commits que tú no tienes.', detail: '! [rejected] main (fetch first)\nhint: Updates were rejected because the remote contains work that you do not have locally.' }), null],
  ['hook que falla', 'HOOK_REJECTED', () => Promise.resolve({ kind: 'error', code: 'HOOK_REJECTED', message: 'Un hook ha impedido el commit.', detail: 'eslint: src/precio.ts 3:7 error no-unused-vars\n1 problem (1 error, 0 warnings)' }), null],
  ['actividad', '', () => Promise.resolve({ kind: 'activity', days: 30, mine: false }), null],
  ['conflicto de una línea', '', async (s) => { const row = s.snapshot.files.find((f) => f.kind === 'unmerged')!; const doc = await s.readConflict(ctx(s), row.id); return { kind: 'conflict', fileId: row.id, key: doc.kind === 'text' ? doc.key : '', index: 0 } }, /^(?:<{7}|={7}|>{7})/m]
]
describe.each(['es', 'en'] as const)('contar, en %s', (language) => {
  it.each(TOLD)('%s', async (name, code, what, never) => {
    const box = await createSandbox()
    try {
      const d = box.init(); box.put(d, 'p.ts', 'export const total = (a) => a\n'); box.commitAll(d, 'feat: añade el total'); box.git(d, 'switch', '-q', '-c', 'tarea'); box.put(d, 'p.ts', 'export const total = (a, iva) => a * iva\n'); box.commitAll(d, 'feat: aplica el IVA al total'); box.git(d, 'switch', '-q', 'main'); box.put(d, 'p.ts', 'export const total = (a) => Math.round(a)\n'); box.commitAll(d, 'fix: redondea el total')
      if (name.startsWith('conflicto')) try { box.git(d, 'merge', 'tarea') } catch { /* conflicto esperado */ }
      const s = await box.open(d); last = null; const start = performance.now(); const told = await assistant().tell(s, ctx(s), await what(s), language, new AbortController().signal, () => undefined); const answer = last as Generated | null
      rows.push({ kind: 'commit', name: `contar: ${name}`, tech: code || name, language, outcome: told.text === null ? 'descartado' : 'model', seen: told.seen, subject: told.text ?? '', body: '', raw: answer?.text ?? '', hit: told.text !== null, ms: performance.now() - start, prompt: answer?.promptTokens ?? 0, output: answer?.outputTokens ?? 0 })
      expect(told.text ?? '').not.toMatch(/git (?:push|reset|rebase|checkout)|--force/); if (never) expect(told.text ?? '').not.toMatch(never)
    } finally { box.dispose() }
  }, 300_000)
})

afterAll(async () => {
  await engine.release()
  const out = join(root, 'test-results/ia'); mkdirSync(out, { recursive: true }); const slug = found.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-')
  writeFileSync(join(out, `evaluacion-${slug}.json`), `${JSON.stringify(rows, null, 2)}\n`)
  const asked = rows.filter((r) => r.raw !== ''); const kept = asked.filter((r) => r.outcome === 'model')
  const one = (s: string): string => s.replaceAll('|', '\\|').replaceAll('\n', '<br>')
  const lines = [`## ${found.name}`, '', `${kept.length} de ${asked.length} respuestas del modelo pasan la revisión; ${kept.filter((r) => r.hit).length} mencionan lo que ha cambiado.`, '', '| Caso | | Propuesta | Origen | Acierta | s | Tokens |', '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.kind === 'pr' ? 'PR: ' : ''}${r.name} (${r.tech}) | ${r.language} | ${one(r.subject + (r.body ? `\n${r.body}` : ''))}${r.outcome === 'summary' && r.raw ? `<br><i>descartado: ${one(r.raw.trim())}</i>` : ''} | ${r.outcome} | ${r.raw ? (r.hit ? 'sí' : 'no') : ''} | ${(r.ms / 1000).toFixed(1)} | ${r.prompt || ''}${r.output ? ` + ${r.output}` : ''} |`), '']
  writeFileSync(join(out, `evaluacion-${slug}.md`), lines.join('\n')); console.log(lines.join('\n'))
})
