import type { AiLanguage } from '../../../shared/types'
import type { Fact } from './context'

export type DraftKind = 'commit' | 'pr'

/** Trozo de texto para el modelo. Solo las marcas de la plantilla son especiales: las que traiga un diff se leen como letras. */
export interface Segment { text: string; special?: boolean }
export type Role = 'system' | 'user' | 'assistant'
export type Template = 'chatml' | 'chatml-no-think' | 'granite'

/** Las marcas de cada familia, tal como las define la plantilla que trae su GGUF. */
const TEMPLATES: Record<Template, { open: (role: Role) => string; close: string; answer: string }> = {
  chatml: { open: (role) => `<|im_start|>${role}\n`, close: '<|im_end|>\n', answer: '<|im_start|>assistant\n' },
  // Qwen3.5 razona salvo que se le dé el razonamiento ya cerrado.
  'chatml-no-think': { open: (role) => `<|im_start|>${role}\n`, close: '<|im_end|>\n', answer: '<|im_start|>assistant\n<think>\n\n</think>\n\n' },
  granite: { open: (role) => `<|start_of_role|>${role}<|end_of_role|>`, close: '<|end_of_text|>\n', answer: '<|start_of_role|>assistant<|end_of_role|>' }
}

const COMMIT = {
  es: `Escribes el mensaje de un commit a partir de sus cambios.
Las líneas con - son lo que había y las líneas con + lo que hay ahora.
Primera línea: tipo, dos puntos y qué cambia, en español, empezando por un verbo en presente. Máximo 65 caracteres.
Tipos: feat añade algo nuevo, fix corrige un error, refactor reorganiza sin cambiar el resultado, perf acelera, docs documentación, test pruebas, build dependencias, ci automatización, chore lo demás.
Nombra lo que cambia. Si es un valor, di el de antes y el de ahora.
Si hay varios cambios distintos, añade una lista corta con guiones, uno por línea.
Cuenta solo lo que se ve. No opines, no expliques motivos y no digas que algo mejora o que se ha probado.`,
  en: `You write the message of a commit from its changes.
Lines with - are what was there and lines with + are what is there now.
First line: type, colon and what changes, in English, starting with an imperative verb. At most 65 characters.
Types: feat adds something new, fix corrects a bug, refactor reorganises without changing the result, perf speeds up, docs documentation, test tests, build dependencies, ci automation, chore anything else.
Name what changes. If it is a value, give the old one and the new one.
If there are several different changes, add a short dash list, one per line.
Say only what can be seen. Give no opinions or reasons, and do not say that something improves or was tested.`
}
const PR = {
  es: `Escribes el título y el resumen de una pull request a partir de sus commits y sus cambios.
Las líneas con - son lo que había y las líneas con + lo que hay ahora.
Primera línea: una frase en español que diga qué hace el cambio, sin tipo ni punto final. Máximo 70 caracteres.
Después, una lista con guiones: un cambio por línea, frases cortas en español.
Cuenta solo lo que se ve. No opines, no expliques motivos y no digas que algo mejora, se ha probado o está aprobado.`,
  en: `You write the title and summary of a pull request from its commits and changes.
Lines with - are what was there and lines with + are what is there now.
First line: a sentence in English saying what the change does, without type or full stop. At most 70 characters.
Then a dash list: one change per line, short sentences in English. Translate the commits if they are in another language.
Say only what can be seen. Give no opinions or reasons, and do not say that something improves, was tested or is approved.`
}

type Example = [input: string, output: string]
/** De un mundo que no se parece a casi ningún repositorio: si algo de aquí sale en una propuesta, se nota. */
const COMMIT_EXAMPLES: Record<AiLanguage, Example[]> = {
  es: [
    [`Archivos:
- lib/reloj.py (modificado, +1 -1)

Cambios:
lib/reloj.py:
@ def a_minutos(horas, minutos):
-return horas * 60
+return horas * 60 + minutos`, 'fix: suma los minutos al convertir las horas'],
    [`Archivos:
- web/menu.html (modificado, +1 -0)
- web/menu.css (modificado, +1 -1)

Cambios:
web/menu.html:
+<a href="/ayuda">Ayuda</a>
web/menu.css:
@ .menu {
-color: gray;
+color: black;`, `feat: añade la ayuda al menú

- enlaza \`/ayuda\` desde el menú
- cambia el color del menú de gray a black`]
  ],
  en: [
    [`Files:
- lib/clock.py (modified, +1 -1)

Changes:
lib/clock.py:
@ def to_minutes(hours, minutes):
-return hours * 60
+return hours * 60 + minutes`, 'fix: add the minutes when converting hours'],
    [`Files:
- web/menu.html (modified, +1 -0)
- web/menu.css (modified, +1 -1)

Changes:
web/menu.html:
+<a href="/help">Help</a>
web/menu.css:
@ .menu {
-color: gray;
+color: black;`, `feat: add help to the menu

- link \`/help\` from the menu
- change the menu color from gray to black`]
  ]
}
const PR_EXAMPLES: Record<AiLanguage, Example[]> = {
  es: [[`Commits:
- enlaza la ayuda
- cambia el color del menú

Archivos:
- web/menu.html (modificado, +1 -0)
- web/menu.css (modificado, +1 -1)

Cambios:
web/menu.html:
+<a href="/ayuda">Ayuda</a>
web/menu.css:
@ .menu {
-color: gray;
+color: black;`, `Añade la ayuda al menú y cambia su color

- Enlaza \`/ayuda\` desde \`web/menu.html\`.
- Cambia el color del menú de gray a black.`]],
  en: [[`Commits:
- link the help page
- change the menu color

Files:
- web/menu.html (modified, +1 -0)
- web/menu.css (modified, +1 -1)

Changes:
web/menu.html:
+<a href="/help">Help</a>
web/menu.css:
@ .menu {
-color: gray;
+color: black;`, `Add help to the menu and change its color

- Link \`/help\` from \`web/menu.html\`.
- Change the menu color from gray to black.`]]
}
/** Palabras de los ejemplos que se le pueden pegar a una propuesta. Solo valen si están también en los cambios. */
export const FROM_EXAMPLES = ['reloj', 'minutos', 'horas', 'menu', 'ayuda', 'gray', 'black', 'clock', 'minutes', 'hours']

/** Lo que no cambia de una petición a otra. El auxiliar lo calcula una vez y lo reutiliza. */
export function prefixFor(kind: DraftKind, language: AiLanguage, template: Template): Segment[] {
  const t = TEMPLATES[template]
  const say = (role: Role, text: string): Segment[] => [{ text: t.open(role), special: true }, { text }, { text: t.close, special: true }]
  const [system, examples] = kind === 'commit' ? [COMMIT[language], COMMIT_EXAMPLES[language]] : [PR[language], PR_EXAMPLES[language]]
  return [...say('system', system), ...examples.flatMap(([input, output]) => [...say('user', input), ...say('assistant', output)])]
}
export function contentFor(brief: string, template: Template): Segment[] {
  const t = TEMPLATES[template]
  return [{ text: t.open('user'), special: true }, { text: brief }, { text: t.close + t.answer, special: true }]
}

const FASTER = /cache|cach[eé]|memo|lazy|perez|index|índice|batch|lote|parallel|paralel|async|rendimiento|performance|benchmark|speed|r[aá]pid/i
/** Los archivos ya dicen el tipo en muchos casos. Ahí el modelo no elige. */
export function typesFor(all: Fact[]): string[] {
  const kinds = new Set(all.map((f) => f.kind))
  const only = (...allowed: Fact['kind'][]): boolean => [...kinds].every((k) => allowed.includes(k))
  if (only('docs')) return ['docs']
  if (only('test')) return ['test']
  if (only('ci')) return ['ci']
  if (only('lock', 'build')) return ['build']
  if (all.every((f) => f.file.status.startsWith('R'))) return ['refactor', 'chore']
  if (only('config', 'docs')) return ['chore', 'fix']
  const code = all.filter((f) => f.kind === 'source')
  if (code.length > 0 && code.every((f) => f.file.status === 'A') && !all.some((f) => f.file.status === 'D')) return ['feat']
  return ['feat', 'fix', 'refactor', 'chore', ...(all.some((f) => f.hunks.some((h) => FASTER.test(h))) ? ['perf'] : [])]
}

/** Gramática GBNF: el modelo no puede escribir nada con otra forma. La longitud y la fidelidad se miran después. */
export function grammarFor(kind: DraftKind, types: string[]): string {
  const list = (max: number): string => `item ::= "- " [^\\n]{4,150} "\\n"\nlist ::= item{1,${max}}`
  return kind === 'commit'
    ? `root ::= type ": " subject ("\\n\\n" list)?\ntype ::= ${types.map((t) => `"${t}"`).join(' | ')}\nsubject ::= [^\\n ] [^\\n]{6,110}\n${list(4)}`
    : `root ::= title "\\n\\n" list\ntitle ::= [^\\n #*\`-] [^\\n]{8,110}\n${list(6)}`
}

export const MAX_OUTPUT: Record<DraftKind, number> = { commit: 140, pr: 220 }
