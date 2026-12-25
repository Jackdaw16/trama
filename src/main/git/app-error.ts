import type { ErrorCode, ErrorInfo } from '../../shared/errors'

export class AppError extends Error {
  readonly code: ErrorCode
  readonly recoverable: boolean
  readonly detail: string | undefined
  readonly commit: string | undefined

  constructor(code: ErrorCode, message: string, options: { recoverable?: boolean; detail?: string; commit?: string; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'AppError'
    this.code = code
    this.recoverable = options.recoverable ?? true
    this.detail = options.detail
    this.commit = options.commit
  }

  toInfo(): ErrorInfo {
    return {
      code: this.code,
      message: this.message,
      recoverable: this.recoverable,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.commit ? { commit: this.commit } : {})
    }
  }
}
