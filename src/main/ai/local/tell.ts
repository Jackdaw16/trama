import type { AiLanguage, Told } from '../../../shared/types'
import { isOrder } from './context'
import type { Phase } from './engine'
import type { LocalModel } from './draft'
import { supported } from './faithful'
import { contentFor, fixedPrefix, type Example } from './prompt'

/**
 * Lo que el modelo local cuenta además de un mensaje: por qué ha fallado algo, en qué se ha trabajado y cómo podría quedar un
 * conflicto. Lee solo los hechos que se le dan, y cada frase o línea suya se comprueba contra ellos: la que no se sostiene no sale.
 */
type Kind = 'error' | 'activity' | 'conflict'
interface Recipe { system: string; examples: Example[]; grammar: string; maxTokens: number }
const SENTENCES = 'root ::= sentence (" " sentence){0,2}\nsentence ::= [A-ZÁÉÍÓÚÑ] [^\\n.]{15,180} "."'
const LIST = 'root ::= item{1,6}\nitem ::= "- " [A-ZÁÉÍÓÚÑ] [^\\n]{8,130} "\\n"'

const RECIPES: Record<Exclude<Kind, 'conflict'>, Record<AiLanguage, Recipe>> = {
  error: {
    es: {
      system: 'Explicas a un programador por qué Git no ha hecho lo que pedía. Usas solo los datos que te dan. Dos frases cortas en español: qué ha pasado y qué dato lo demuestra. No das órdenes ni inventas causas.',
      examples: [['Operación: Push de reloj a origin\nMensaje: El servidor ha rechazado el Push.\nEstado: reloj sigue a origin/reloj, 1 por delante y 3 por detrás\nSalida de Git:\n! [rejected] reloj -> reloj (non-fast-forward)', 'El servidor tiene 3 commits en reloj que este clon no tiene. Git lo dice con «non-fast-forward»: aceptar el Push los habría quitado.']], grammar: SENTENCES, maxTokens: 130
    },
    en: {
      system: 'You explain to a developer why Git did not do what they asked. Use only the data you are given. Two short sentences in English: what happened and which fact shows it. Do not give orders or make up causes.',
      examples: [['Operation: Push of clock to origin\nMessage: The server rejected the push.\nState: clock tracks origin/clock, 1 ahead and 3 behind\nGit output:\n! [rejected] clock -> clock (non-fast-forward)', 'The server has 3 commits on clock that this clone does not have. Git says so with "non-fast-forward": accepting the push would have dropped them.']], grammar: SENTENCES, maxTokens: 130
    }
  },
  activity: {
    es: {
      system: 'Resumes en qué se ha trabajado a partir de una lista de commits. Una lista con guiones, en español: cada punto junta los commits que hablan de lo mismo, con sus mismas palabras. No añades motivos ni resultados.',
      examples: [['Commits:\n- feat: añade la alarma al reloj\n- fix: corrige el volumen de la alarma\n- docs: explica cómo cambiar la hora', '- Añade la alarma al reloj y corrige su volumen.\n- Explica cómo cambiar la hora.\n']], grammar: LIST, maxTokens: 220
    },
    en: {
      system: 'You summarise what was worked on from a list of commits. A dash list, in English: each item joins the commits about the same thing, with their own words. Translate them if needed. Do not add reasons or results.',
      examples: [['Commits:\n- feat: add the alarm to the clock\n- fix: correct the alarm volume\n- docs: explain how to change the time', '- Add the alarm to the clock and correct its volume.\n- Explain how to change the time.\n']], grammar: LIST, maxTokens: 220
    }
  }
}
const MERGE: { system: string; examples: Example[] } = {
  system: 'Unes dos versiones de las mismas líneas de código en una sola que conserve lo que cada una cambió respecto a la base. Escribes solo las líneas finales, copiadas de las versiones. Sin explicaciones.',
  examples: [['Base:\ndef hora(h):\n    return h\n\nVersión A:\ndef hora(h, m):\n    return h\n\nVersión B:\ndef hora(h):\n    return h % 24', 'def hora(h, m):\n    return h % 24']]
}
/** Órdenes y consejos que nadie ha pedido, y menos de un modelo: las salidas las ofrece Trama con sus propias comprobaciones. */
const COMMAND = /\bgit [a-z]|(?:^|\s)--[a-z]/
const ADVICE = /\b(?:debes|deber[ií]as|tienes que|hay que|prueba a|ejecuta|usa|haz|you should|you must|try to|run|use)\b/i

async function ask(model: LocalModel, recipe: Omit<Recipe, 'grammar'>, grammar: string, source: string, signal: AbortSignal, onPhase: (phase: Phase) => void): Promise<{ raw: string; whole: boolean; seen: string }> {
  return model.engine.use(signal, onPhase, async ({ info, count, generate }) => {
    const prefix = fixedPrefix(recipe.system, recipe.examples, model.template)
    const lines = source.split('\n').filter((l) => !isOrder(l))
    // Se quita por el final hasta que cabe. Va por mitades para no contar cientos de veces.
    let seen = lines.join('\n')
    const room = info.context - recipe.maxTokens - 32
    for (;;) {
      const [used = 0] = await count([[...prefix, ...contentFor(seen, model.template)].map((s) => s.text).join('')])
      if (used <= room || lines.length <= 1) break
      lines.length = Math.max(1, Math.floor(lines.length * Math.min(0.9, room / used)))
      seen = lines.join('\n')
    }
    const answer = await generate({ prefix, content: contentFor(seen, model.template), grammar, maxTokens: recipe.maxTokens })
    return { raw: answer.text.replace(/\r/g, ''), whole: answer.stop === 'end', seen }
  })
}

const CUT: Record<AiLanguage, string> = { es: 'No cabía todo: se basa en una parte.', en: 'Not everything fitted: it is based on a part.' }
export async function tellLocally(model: LocalModel, kind: 'error' | 'activity', source: string, language: AiLanguage, signal: AbortSignal, onPhase: (phase: Phase) => void): Promise<Told> {
  const recipe = RECIPES[kind][language]
  const { raw, whole, seen } = await ask(model, recipe, recipe.grammar, source, signal, onPhase)
  const notes = seen.length < source.length ? [CUT[language]] : []
  const good = (t: string): boolean => t.length >= 12 && supported(t, seen) && !(kind === 'error' && (COMMAND.test(t) || ADVICE.test(t)))
  if (kind === 'activity') {
    const items = raw.split('\n').filter((l) => l.startsWith('- ')).slice(0, whole ? undefined : -1).filter((l, i, all) => all.indexOf(l) === i && good(l.slice(2)))
    return { text: items.length > 0 ? `${items.join('\n')}\n` : null, seen, notes }
  }
  const said = raw.trim().split(/(?<=\.)\s+(?=\p{Lu})/u).filter((s) => s.endsWith('.') && good(s))
  return { text: said.length > 0 ? said.join(' ') : null, seen, notes }
}

/** Trozos de una línea: lo que se compara es si cada uno estaba ya en alguna de las versiones. */
const TOKEN = /[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu
/**
 * Una propuesta para un tramo en conflicto. No puede inventar: cada palabra y cada signo de cada línea tiene que estar en alguna de
 * las versiones, y la propuesta tiene que llevar algo de las dos. Si no, no se enseña.
 */
export async function mergeLocally(model: LocalModel, clash: { ours: string[]; base: string[] | null; theirs: string[] }, signal: AbortSignal, onPhase: (phase: Phase) => void): Promise<Told> {
  const source = `${clash.base ? `Base:\n${clash.base.join('\n')}\n\n` : ''}Versión A:\n${clash.ours.join('\n')}\n\nVersión B:\n${clash.theirs.join('\n')}`
  const most = Math.min(60, clash.ours.length + clash.theirs.length + 2)
  const { raw, whole, seen } = await ask(model, { ...MERGE, maxTokens: 420 }, `root ::= line ("\\n" line){0,${most}}\nline ::= [^\\n]{0,200}`, source, signal, onPhase)
  const lines = raw.replace(/\s+$/, '').split('\n')
  return { text: seen.length === source.length && whole && grounded(lines, clash) ? lines.join('\n') : null, seen, notes: [] }
}
export function grounded(lines: string[], { ours, base, theirs }: { ours: string[]; base: string[] | null; theirs: string[] }): boolean {
  if (lines.every((l) => l.trim() === '') || lines.some((l) => /^(?:<{7}|={7}|>{7}|\|{7})/.test(l))) return false
  const tokens = (list: string[]): string[] => list.join('\n').match(TOKEN) ?? []
  const [a, b, before] = [new Set(tokens(ours)), new Set(tokens(theirs)), new Set(tokens(base ?? []))]
  const said = tokens(lines)
  if (!said.every((t) => a.has(t) || b.has(t))) return false
  // Algo que solo trae A y algo que solo trae B: si falta uno, es la versión del otro con otro nombre.
  const own = (mine: Set<string>, other: Set<string>): string[] => [...mine].filter((t) => !other.has(t) && !before.has(t))
  const both = [own(a, b), own(b, a)]
  const has = new Set(said)
  return both.every((list) => list.length === 0 || list.some((t) => has.has(t))) && said.length <= tokens(ours).length + tokens(theirs).length
}
