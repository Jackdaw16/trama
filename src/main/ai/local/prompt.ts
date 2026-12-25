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
Las líneas con - son lo que había, las líneas con + lo que hay ahora y = dice qué valor pasa a cuál.
Primera línea: tipo, dos puntos y qué cambia, en español. Máximo 65 caracteres.
Tipos: feat añade algo nuevo, fix corrige un error, refactor reorganiza el código, perf acelera, docs documentación, test pruebas, build dependencias, ci automatización, chore lo demás.
Nombra lo que cambia con las palabras de los cambios. Si es un valor, di el de antes y el de ahora.
Si hay varios cambios distintos, añade una lista corta con guiones.`,
  en: `You write the message of a commit from its changes.
Lines with - are what was there, lines with + are what is there now and = says which value becomes which.
First line: type, colon and what changes, in English. At most 65 characters.
Types: feat adds something new, fix corrects a bug, refactor reorganises code, perf speeds up, docs documentation, test tests, build dependencies, ci automation, chore anything else.
Name what changes with the words of the changes. If it is a value, give the old one and the new one.
If there are several different changes, add a short dash list.`
}
const PR = {
  es: `Escribes el título y el resumen de una pull request a partir de sus commits y sus cambios.
Las líneas con - son lo que había, las líneas con + lo que hay ahora y = dice qué valor pasa a cuál.
Primera línea: una frase corta en español que diga qué hace el cambio.
Después, una lista con guiones: un cambio por línea, frases cortas en español con las palabras de los cambios.`,
  en: `You write the title and summary of a pull request from its commits and changes.
Lines with - are what was there, lines with + are what is there now and = says which value becomes which.
First line: a short sentence in English saying what the change does. Translate the commits if they are in another language.
Then a dash list: one change per line, short sentences in English with the words of the changes.`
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
- lib/deposito.py (modificado, +1 -1)

Cambios:
lib/deposito.py:
-LITROS_MAXIMOS = 40
+LITROS_MAXIMOS = 55
= 40 -> 55`, 'chore: cambia los litros máximos de 40 a 55'],
    [`Archivos:
- web/menu.html (modificado, +1 -0)
- web/menu.css (modificado, +1 -1)

Cambios:
web/menu.html:
+<a href="/ayuda">Ayuda</a>
web/menu.css:
@ .menu {
-color: gray;
+color: black;
= gray -> black`, `feat: añade la ayuda al menú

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
- lib/tank.py (modified, +1 -1)

Changes:
lib/tank.py:
-MAX_LITRES = 40
+MAX_LITRES = 55
= 40 -> 55`, 'chore: change the maximum litres from 40 to 55'],
    [`Files:
- web/menu.html (modified, +1 -0)
- web/menu.css (modified, +1 -1)

Changes:
web/menu.html:
+<a href="/help">Help</a>
web/menu.css:
@ .menu {
-color: gray;
+color: black;
= gray -> black`, `feat: add help to the menu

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
+color: black;
= gray -> black`, `Añade la ayuda al menú y cambia su color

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
+color: black;
= gray -> black`, `Add help to the menu and change its color

- Link \`/help\` from \`web/menu.html\`.
- Change the menu color from gray to black.`]]
}
/** Palabras de los ejemplos que se le pueden pegar a una propuesta. Solo valen si están también en los cambios. */
export const FROM_EXAMPLES = ['reloj', 'minutos', 'horas', 'menu', 'ayuda', 'gray', 'black', 'litros', 'deposito', 'clock', 'minutes', 'hours', 'help', 'litres', 'tank']

/** Lo que no cambia de una petición a otra. El auxiliar lo calcula una vez y lo reutiliza. */
export function prefixFor(kind: DraftKind, language: AiLanguage, template: Template): Segment[] {
  const t = TEMPLATES[template]
  const say = (role: Role, text: string): Segment[] => [{ text: t.open(role), special: true }, { text }, { text: t.close, special: true }]
  const [system, examples] = kind === 'commit' ? [COMMIT[language], COMMIT_EXAMPLES[language]] : [PR[language], PR_EXAMPLES[language]]
  return [...say('system', system), ...examples.flatMap(([input, output]) => [...say('user', input), ...say('assistant', output)])]
}
/** Palabras para una rama. Del título de una tarea solo se eligen palabras: no describe lo que se ha hecho. */
const NAME: { system: string; examples: Example[] } = {
  system: 'Eliges las palabras clave del título de una tarea para el nombre de una rama. De dos a cinco palabras del propio título, en minúsculas, sin acentos y separadas por guiones.',
  examples: [['El reloj de la cocina se atrasa cinco minutos cada noche', 'reloj-cocina-atrasa'], ['As a visitor I want to see the opening hours in the help page', 'opening-hours-help-page']]
}
export const nameGrammar = 'root ::= word ("-" word){1,4}\nword ::= [a-z0-9]{2,20}'
export function namePrefix(template: Template): Segment[] {
  const t = TEMPLATES[template]
  const say = (role: Role, text: string): Segment[] => [{ text: t.open(role), special: true }, { text }, { text: t.close, special: true }]
  return [...say('system', NAME.system), ...NAME.examples.flatMap(([input, output]) => [...say('user', input), ...say('assistant', output)])]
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
  if (onlySwaps(all)) return ['fix', 'chore']
  return ['feat', 'fix', 'refactor', 'chore', ...(all.some((f) => f.hunks.some((h) => FASTER.test(h))) ? ['perf'] : [])]
}
/** Todo el cambio son valores que pasan a ser otros. */
export const onlySwaps = (all: Fact[]): boolean => all.length > 0 && all.every((f) => f.swaps.length > 0 && f.hunks.join('\n').split('\n').filter((l) => l.startsWith('+')).length === f.swaps.length)

/**
 * Con qué puede empezar cada frase. Es lo que más ayuda a un modelo pequeño: obliga a contar una acción, en el idioma
 * pedido, y deja fuera «mejora», «se ha probado» y «esta versión». Quitar y cambiar solo se ofrecen si algo se ha quitado.
 */
const VERBS: Record<AiLanguage, { swap: string[]; come: string[]; gone: string[] }> = {
  es: {
    swap: ['cambia'],
    come: ['activa', 'actualiza', 'admite', 'añade', 'calcula', 'carga', 'comprueba', 'configura', 'convierte', 'copia', 'corrige', 'crea', 'define', 'devuelve', 'documenta', 'envía', 'evita', 'explica', 'exporta', 'filtra', 'guarda', 'importa', 'lee', 'limita', 'marca', 'muestra', 'ordena', 'permite', 'prueba', 'rechaza', 'registra', 'suma', 'traduce', 'usa', 'valida'],
    gone: ['cambia', 'desactiva', 'elimina', 'extrae', 'mueve', 'quita', 'renombra', 'reorganiza', 'separa', 'simplifica', 'sustituye', 'une']
  },
  en: {
    swap: ['change'],
    come: ['accept', 'add', 'allow', 'avoid', 'calculate', 'check', 'configure', 'convert', 'copy', 'create', 'define', 'document', 'enable', 'explain', 'export', 'filter', 'fix', 'handle', 'import', 'limit', 'load', 'log', 'mark', 'read', 'reject', 'return', 'save', 'send', 'show', 'sort', 'support', 'test', 'translate', 'update', 'use', 'validate'],
    gone: ['change', 'disable', 'extract', 'merge', 'move', 'remove', 'rename', 'reorganize', 'replace', 'simplify', 'split']
  }
}
export function verbsFor(all: Fact[], language: AiLanguage): string[] {
  const { swap, come, gone } = VERBS[language]
  if (onlySwaps(all)) return swap
  const lost = all.some((f) => /^[DR]/.test(f.file.status) || f.hunks.some((h) => /^-/m.test(h)))
  return lost ? [...new Set([...come, ...gone])] : come
}
/** Cuántos puntos caben sin inventar: los que hay que contar. Con uno solo, un commit no lleva lista. */
export function itemsFor(kind: DraftKind, all: Fact[], commits: number): number {
  const blocks = all.reduce((n, f) => n + f.hunks.length, 0)
  return kind === 'commit' ? (blocks < 2 ? 0 : Math.min(4, blocks)) : Math.min(6, Math.max(2, all.length, commits, Math.min(blocks, 4)))
}

/** Gramática GBNF: el modelo no puede escribir nada con otra forma. La longitud y la fidelidad se miran después. */
export function grammarFor(kind: DraftKind, types: string[], verbs: string[], items: number): string {
  const any = (list: string[]): string => list.map((t) => `"${t}"`).join(' | ')
  const capital = (v: string): string => v[0]!.toUpperCase() + v.slice(1)
  const said = kind === 'commit' ? verbs : verbs.map(capital)
  const list = `verb ::= ${any(said)}\nitem ::= "- " verb " " [^\\n]{4,140} "\\n"\nlist ::= item{${kind === 'commit' ? 2 : 1},${items}}`
  return kind === 'commit'
    ? `root ::= type ": " verb " " rest${items >= 2 ? ' ("\\n\\n" list)?' : ''}\ntype ::= ${any(types)}\nrest ::= [^\\n ] [^\\n]{3,100}\n${items >= 2 ? list : `verb ::= ${any(said)}`}`
    : `root ::= verb " " rest "\\n\\n" list\nrest ::= [^\\n ] [^\\n]{3,100}\n${list}`
}

export const MAX_OUTPUT: Record<DraftKind, number> = { commit: 140, pr: 220 }
