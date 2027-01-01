/** Códigos estables que cruzan la frontera IPC. La interfaz decide por código, nunca por texto. */
export const ERROR_CODES = [
  'GIT_NOT_FOUND', 'GIT_TOO_OLD', 'NOT_A_REPO', 'BARE_REPO', 'UNSAFE_OWNER', 'ACCESS_LOST', 'REPO_REPLACED', 'NEEDS_TRUST',
  'STALE_STATE', 'OPERATION_IN_PROGRESS', 'CONFLICTS', 'NOTHING_SELECTED', 'UNSUPPORTED_FILE',
  'OVERWRITES_STAGED', 'INDEX_ONLY_CONTENT', 'EMPTY_MESSAGE', 'NOTHING_STAGED', 'IDENTITY_MISSING',
  'HOOK_REJECTED', 'SIGNING_FAILED', 'INDEX_LOCKED', 'BROKEN_REF', 'REF_CONFLICT', 'PERMISSION_DENIED', 'DIRTY_TREE', 'NO_COMMITS',
  'INVALID_REF_NAME', 'REF_EXISTS', 'BRANCH_IN_USE', 'IGNORED_COLLISION', 'NO_UPSTREAM', 'UPSTREAM_GONE',
  'DIVERGED', 'UP_TO_DATE', 'PUSH_REJECTED', 'BRANCH_PROTECTED', 'RESULT_UNKNOWN', 'REMOTE_UNSUPPORTED', 'AUTH_FAILED', 'FORBIDDEN',
  'HOST_KEY', 'NETWORK', 'REPO_NOT_FOUND', 'INVALID_URL', 'INVALID_FOLDER', 'STASH_UNSUPPORTED', 'STASH_CONFLICT',
  'NOTHING_TO_STASH', 'PATCH_REJECTED', 'UNDO_EXPIRED', 'OBJECTS_MISSING', 'HISTORY_CHANGED', 'CURSOR_EXPIRED', 'NOT_FOUND',
  'CANCELLED', 'TIMEOUT', 'BAD_REQUEST', 'BUSY',
  'AI_DISABLED', 'AI_NO_KEY', 'AI_BLOCKED', 'AI_STALE', 'AI_AUTH', 'AI_RATE_LIMIT', 'AI_UNAVAILABLE',
  'AI_BAD_RESPONSE', 'AI_BAD_REQUEST', 'AI_NO_MODEL',
  'TOOL_MISSING', 'NO_BACKUP', 'GH_MISSING', 'GITHUB_AUTH', 'GITHUB_REJECTED', 'AZ_MISSING', 'AZ_EXTENSION', 'AZURE_AUTH', 'AZURE_REJECTED', 'TASK_CHANGED',
  'GIT_FAILED', 'INTERNAL'
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export interface ErrorInfo {
  code: ErrorCode
  message: string
  recoverable: boolean
  /** Salida relevante de Git o de un hook, acotada y sin credenciales. Siempre se muestra como texto. */
  detail?: string
  /** Commit que hay que mirar antes de seguir. La interfaz ofrece abrirlo en el historial. */
  commit?: string
}

export type Result<T> = { ok: true; data: T } | ({ ok: false } & ErrorInfo)
