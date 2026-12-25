import type { AiLanguage } from '../../../shared/types'
import type { CollectedFile } from '../collect'
import type { Fact } from './context'

const name = (path: string): string => path.split('/').at(-1)!
const MAX = 72

/** Carpeta que contiene a todos, si la hay. */
function folder(files: CollectedFile[]): string | null {
  const parts = files.map((f) => f.path.split('/').slice(0, -1))
  const shared: string[] = []
  for (let i = 0; parts.every((p) => p[i] !== undefined && p[i] === parts[0]![i]); i++) shared.push(parts[0]![i]!)
  return shared.length > 0 ? shared.join('/') : null
}

/**
 * Resumen sin modelo, solo con hechos comprobables: qué archivos y qué les ha pasado. Se usa cuando no hay nada que leer
 * o cuando lo que ha escrito el modelo no se sostiene.
 */
export function plainSubject(all: Fact[], language: AiLanguage): string {
  const files = all.map((f) => f.file)
  const every = (status: string): boolean => files.every((f) => f.status.startsWith(status))
  const kinds = new Set(all.map((f) => f.kind))
  const only = (...k: Fact['kind'][]): boolean => [...kinds].every((x) => k.includes(x))
  const type = only('docs') ? 'docs' : only('test') ? 'test' : only('ci') ? 'ci' : only('lock', 'build') ? 'build' : every('R') ? 'refactor' : 'chore'
  const es = language === 'es'
  const verb = every('A') ? (es ? 'añade' : 'add') : every('D') ? (es ? 'elimina' : 'remove') : every('R') ? (es ? 'renombra' : 'rename') : es ? 'actualiza' : 'update'
  const [first] = files as [CollectedFile]
  const count = es ? `${files.length} archivos` : `${files.length} files`
  const at = folder(files)
  const options = files.length === 1
    ? [...(first.origPath && every('R') ? [`${name(first.origPath)} ${es ? 'a' : 'to'} ${name(first.path)}`] : []), first.path, name(first.path)]
    : [...(files.length <= 3 ? [files.map((f) => name(f.path)).join(', ').replace(/, ([^,]*)$/, es ? ' y $1' : ' and $1')] : []), ...(at ? [`${count} ${es ? 'en' : 'in'} ${at}`] : []), count]
  const text = options.map((o) => `${type}: ${verb} ${o}`).find((o) => o.length <= MAX)
  return text ?? `${type}: ${verb} ${es ? 'un archivo' : 'one file'}`
}

/** Para una PR: una línea por archivo, sin interpretar nada. */
export function plainBody(all: Fact[], language: AiLanguage): string {
  const es = language === 'es'
  const verbs: Record<string, string> = es ? { A: 'Añade', D: 'Elimina', R: 'Renombra', C: 'Copia' } : { A: 'Add', D: 'Remove', R: 'Rename', C: 'Copy' }
  const lines = all.slice(0, 12).map(({ file }) => `- ${verbs[file.status[0]!] ?? (es ? 'Actualiza' : 'Update')} \`${file.path.replace(/`/g, "'")}\``)
  if (all.length > lines.length) lines.push(es ? `- Y ${all.length - lines.length} archivos más` : `- And ${all.length - lines.length} more files`)
  return lines.join('\n')
}
