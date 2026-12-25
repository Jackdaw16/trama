import type { MethodArgs, MethodName, MethodResults } from '../../../shared/api'
import type { ErrorInfo } from '../../../shared/errors'

export class ApiError extends Error {
  readonly info: ErrorInfo
  constructor(info: ErrorInfo) {
    super(info.message)
    this.name = 'ApiError'
    this.info = info
  }
  get code(): ErrorInfo['code'] { return this.info.code }
}

/** Llama al puente y convierte el sobre `Result` en valor o excepción tipada. */
export async function call<M extends MethodName>(method: M, ...args: MethodArgs<M>): Promise<MethodResults[M]> {
  const invoke = window.trama[method] as unknown as (...a: MethodArgs<M>) => Promise<{ ok: true; data: MethodResults[M] } | ({ ok: false } & ErrorInfo)>
  const result = await invoke(...args)
  if (result.ok) return result.data
  const { ok: _ok, ...info } = result
  throw new ApiError(info)
}

export const toInfo = (error: unknown): ErrorInfo =>
  error instanceof ApiError ? error.info : { code: 'INTERNAL', message: 'Algo ha fallado dentro de Trama. Actualiza el estado antes de repetir.', recoverable: true }

let counter = 0
export const operationId = (kind: string): string => `${kind}-${Date.now().toString(36)}-${++counter}`
