import type { AiLanguage } from '../../../shared/types'
import type { Collected } from '../collect'
import { checkSuggestion } from '../suggestion'
import { brief, facts, type Fact } from './context'
import type { LocalEngine, Phase } from './engine'
import { readDraft, withValues } from './faithful'
import { MAX_OUTPUT, contentFor, grammarFor, itemsFor, onlySwaps, prefixFor, typesFor, verbsFor, type DraftKind, type Template } from './prompt'
import { plainBody, plainSubject } from './summary'

export interface LocalModel { engine: LocalEngine; template: Template; name: string }
export interface LocalDraft {
  subject: string
  body: string
  /** `summary`: hecho solo con la lista de archivos, sin modelo. */
  source: 'model' | 'summary'
  /** Texto exacto que ha leído el modelo. */
  seen: string | null
  notes: string[]
}
export interface DraftRequest { kind: DraftKind; language: AiLanguage; collected: Collected; commits?: string[] }

const withTitle = (list: string, language: AiLanguage): string => `## ${language === 'es' ? 'Qué cambia' : 'What changes'}\n\n${list}`
const summary = (kind: DraftKind, all: Fact[], language: AiLanguage, note: string, seen: string | null): LocalDraft => ({
  ...checkSuggestion({ subject: kind === 'commit' ? plainSubject(all, language) : plainSubject(all, language).replace(/^\w+: (.)/, (_, c: string) => c.toLocaleUpperCase('es')), body: kind === 'pr' ? withTitle(plainBody(all, language), language) : '' }),
  source: 'summary', seen, notes: [note]
})

/** Una propuesta con el modelo local: elegir qué lee, generar una vez y comprobar lo que ha escrito. Sin reintentos. */
export async function draftLocally(model: LocalModel, { kind, language, collected, commits = [] }: DraftRequest, signal: AbortSignal, onPhase: (phase: Phase) => void): Promise<LocalDraft> {
  const all = facts(collected)
  if (collected.patch === null) return summary(kind, all, language, 'Son demasiados cambios para el modelo local. Es un resumen de los archivos, sin leer su contenido.', null)
  if (all.every((f) => f.hunks.length === 0)) return summary(kind, all, language, 'No hay texto que leer en estos cambios. Es un resumen de los archivos, hecho sin modelo.', null)
  // Un archivo que desaparece se cuenta mejor por su nombre que por lo que llevaba dentro.
  if (kind === 'commit' && all.every((f) => f.file.status === 'D')) return summary(kind, all, language, 'Solo hay archivos eliminados. Es un resumen con sus nombres, hecho sin modelo.', null)
  const { template } = model
  return model.engine.use(signal, onPhase, async ({ info, count, generate }) => {
    const prefix = prefixFor(kind, language, template)
    // Las marcas de la plantilla cuentan como texto corriente, algo más de lo que ocupan: sobra sitio, nunca falta.
    const [fixed = 0] = (await count([[...prefix, ...contentFor('', template)].map((s) => s.text).join('')]))
    const { text, partial } = await brief(all, language, info.context - fixed - MAX_OUTPUT[kind] - 16, count, commits)
    const answer = await generate({ prefix, content: contentFor(text, template), grammar: grammarFor(kind, typesFor(all), verbsFor(all, language), itemsFor(kind, all, commits.length)), maxTokens: MAX_OUTPUT[kind] })
    // Si se ha quedado sin sitio, la última línea está a medias.
    const raw = answer.stop === 'end' ? answer.text : answer.text.slice(0, Math.max(0, answer.text.lastIndexOf('\n')))
    const draft = readDraft(raw, kind, language, text)
    if (!draft) return summary(kind, all, language, 'Lo que ha escrito el modelo no se correspondía con los cambios. Es un resumen de los archivos, hecho sin modelo.', text)
    const [swap] = all[0]!.swaps
    if (all.length === 1 && all[0]!.swaps.length === 1 && onlySwaps(all)) draft.subject = withValues(draft.subject, swap!, language)
    if (kind === 'pr') draft.body = withTitle(draft.body || plainBody(all, language), language)
    return { ...checkSuggestion(draft), source: 'model', seen: text, notes: partial ? ['No cabían todos los cambios: la propuesta se basa en una parte. Repásala con cuidado.'] : [] }
  })
}
