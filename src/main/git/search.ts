import type { SearchQuery } from '../../shared/types'
import { AppError } from './app-error'
import { unsafePath } from './patches'
import { LOG_FORMAT } from './parse-log'

/** Buscar en todo el historial, no solo en lo que enseña el grafo. Lo que se escribe es texto; solo `pattern` es una expresión. */
export const SEARCH_PAGE = 100
/** Mirar el contenido obliga a comparar cada commit: se entrega lo encontrado hasta aquí y se sigue en la página siguiente. */
export const SEARCH_BUDGET = 2_500

export function searchArgs(q: SearchQuery, points: string[]): string[] {
  const has = (s: string): boolean => s.trim() !== ''
  if (!has(q.message) && !has(q.author) && !q.since && !q.until && !has(q.path) && q.content === '') throw new AppError('BAD_REQUEST', 'Rellena al menos un campo.')
  if (q.since && q.until && q.since > q.until) throw new AppError('BAD_REQUEST', 'La primera fecha es posterior a la segunda.')
  const path = q.path.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (has(q.path) && unsafePath(path)) throw new AppError('BAD_REQUEST', 'La ruta es relativa a la raíz del repositorio, como src/precio.ts.')
  return [
    'log', '--no-color', '--no-decorate', '--no-show-signature', '--no-notes', '--no-ext-diff', '--no-textconv', '-z', LOG_FORMAT,
    '--fixed-strings', ...(q.exact ? [] : ['--regexp-ignore-case']),
    ...(has(q.message) ? [`--grep=${q.message.trim()}`] : []), ...(has(q.author) ? [`--author=${q.author.trim()}`] : []),
    // Sin `-as-filter`, Git deja de buscar en cuanto ve un commit más antiguo, aunque detrás haya otros con fecha posterior.
    ...(q.since ? [`--since-as-filter=${q.since} 00:00:00`] : []), ...(q.until ? [`--until=${q.until} 23:59:59`] : []),
    ...(q.content === '' ? [] : [q.by === 'text' ? `-S${q.content}` : `-G${q.content}`]),
    ...points, '--', ...(path ? [path] : [])
  ]
}
