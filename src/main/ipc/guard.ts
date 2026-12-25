import { MAX_REQUEST_BYTES, requestSchemas, type MethodName } from '../../shared/api'
import type { Result } from '../../shared/errors'
import { AppError } from '../git/app-error'
import type { Handlers } from './handlers'

/** Datos del emisor que se comprueban antes de mirar siquiera los argumentos. */
export interface Sender {
  isMainFrame: boolean
  isMainWindow: boolean
  url: string
}

export interface TrustedOrigin { origin: string; path: string | null }

export function isTrusted(sender: Sender, trusted: TrustedOrigin): boolean {
  if (!sender.isMainFrame || !sender.isMainWindow) return false
  let url: URL
  try {
    url = new URL(sender.url)
  } catch {
    return false
  }
  const origin = `${url.protocol}//${url.host}`
  return origin === trusted.origin && (trusted.path === null || url.pathname === trusted.path)
}

/** Tamaño aproximado de los argumentos, cortando en cuanto supera el máximo. */
export function approximateSize(value: unknown, limit = MAX_REQUEST_BYTES): number {
  let total = 0
  const stack: unknown[] = [value]
  let nodes = 0
  while (stack.length > 0 && total <= limit) {
    if (++nodes > 2_000_000) return limit + 1
    const item = stack.pop()
    if (typeof item === 'string') total += item.length * 2
    else if (typeof item === 'object' && item !== null) {
      total += 16
      for (const [k, v] of Object.entries(item)) {
        total += k.length
        stack.push(v)
      }
    } else total += 8
  }
  return total
}

/** Una llamada IPC completa: emisor, tamaño, esquema, ejecución y resultado serializable. */
export async function dispatch(handlers: Handlers, method: MethodName, trusted: boolean, args: unknown[]): Promise<Result<unknown>> {
  const fail = (error: AppError): Result<unknown> => ({ ok: false, ...error.toInfo() })
  if (!trusted) return fail(new AppError('BAD_REQUEST', 'Origen no autorizado.', { recoverable: false }))
  if (approximateSize(args) > MAX_REQUEST_BYTES) return fail(new AppError('BAD_REQUEST', 'La petición es demasiado grande.'))
  const parsed = requestSchemas[method].safeParse(args)
  if (!parsed.success) return fail(new AppError('BAD_REQUEST', 'La petición no es válida.'))
  try {
    const handler = handlers[method] as (...a: unknown[]) => unknown
    return { ok: true, data: await handler(...(parsed.data as unknown[])) }
  } catch (error) {
    if (error instanceof AppError) return fail(error)
    // Un fallo inesperado no debe filtrar datos crudos de Git ni rutas internas.
    console.error('Error interno en', method, error instanceof Error ? error.name : typeof error)
    if (error instanceof Error && error.name === 'ParseError')
      return fail(new AppError('GIT_FAILED', 'Git ha devuelto datos que Trama no sabe interpretar. No se ha escrito nada.'))
    return fail(new AppError('INTERNAL', 'Algo ha fallado dentro de Trama. Actualiza el estado antes de repetir.'))
  }
}
