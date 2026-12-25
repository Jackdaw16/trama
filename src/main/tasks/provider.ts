import type { TaskChange, TaskComment, TaskDetail, TaskDraft, TaskRow, TaskStateFilter, TaskTypes } from '../../shared/types'

/** Fila tal como la da el proveedor, sin lo que solo sabe Trama. */
export type RemoteRow = Omit<TaskRow, 'links' | 'sourceId'>
export type RemoteDetail = Omit<TaskDetail, 'row'> & { row: RemoteRow }
export interface RemoteList { account: string | null; rows: RemoteRow[]; more: boolean; note: string | null; stableId: string | null }
export interface ListQuery { mine: boolean; state: TaskStateFilter; limit: number }
export interface Written { number: number; notes: string[] }

/** Lo que Trama sabe pedirle a un proveedor de tareas. Cada escritura es una operación con nombre y destino explícito. */
export interface TaskProviderApi<S> {
  /** La cuenta según el proveedor, o null si no lo dice. */
  account(source: S, signal: AbortSignal): Promise<string | null>
  /** La cuenta según lo que hay en este equipo, sin conexión. */
  localAccount(signal: AbortSignal): Promise<string | null>
  list(source: S, query: ListQuery, signal: AbortSignal): Promise<RemoteList>
  detail(source: S, number: number, signal: AbortSignal): Promise<RemoteDetail>
  types(source: S, signal: AbortSignal): Promise<TaskTypes>
  /** `sending` avisa justo antes de escribir: hasta ahí, un fallo quiere decir que no ha salido nada. */
  create(source: S, draft: TaskDraft, signal: AbortSignal, sending: () => void): Promise<Written>
  comment(source: S, number: number, text: string, signal: AbortSignal, sending: () => void): Promise<Written>
  change(source: S, number: number, revision: string, change: TaskChange, signal: AbortSignal, sending: () => void): Promise<Written>
  /** Tras una respuesta perdida: ¿consta ya? Null si no aparece. */
  findCreated(source: S, draft: TaskDraft, since: number, signal: AbortSignal): Promise<number | null>
  findComment(source: S, number: number, text: string, since: number, signal: AbortSignal): Promise<boolean>
  url(source: S, number: number): string
}

export const field = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), value)
export const str = (value: unknown, ...path: string[]): string | null => { const v = field(value, ...path); return typeof v === 'string' ? v : null }
export const num = (value: unknown, ...path: string[]): number | null => { const v = field(value, ...path); return typeof v === 'number' && Number.isFinite(v) ? v : null }
export const list = (value: unknown, ...path: string[]): unknown[] => { const v = field(value, ...path); return Array.isArray(v) ? v : [] }
/** Dos textos iguales salvo saltos de línea y espacios al final, que cada proveedor guarda a su manera. */
export const sameText = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()
export const comment = (author: string | null, at: string | null, text: string): TaskComment => ({ author: author ?? 'Alguien', at, text })
