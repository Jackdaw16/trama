import { AppError } from './app-error'
import type { GitResult } from './exec'
import { safeDetail } from './redact'

/** Convierte un fallo de Git en un código estable. El texto original se conserva como detalle. */
export function classifyFailure(result: Pick<GitResult, 'code' | 'stderr'> & { stdout?: Buffer }, fallback: string): AppError {
  const err = result.stderr
  const detail = safeDetail(err || result.stdout?.toString('utf8') || '')
  const make = (code: ConstructorParameters<typeof AppError>[0], message: string, recoverable = true): AppError =>
    new AppError(code, message, { recoverable, ...(detail ? { detail } : {}) })

  if (/detected dubious ownership/i.test(err))
    return make('UNSAFE_OWNER', 'Git considera que esta carpeta pertenece a otro usuario y no la abre. Trama no añade excepciones a safe.directory; revísalo con Git.', false)
  if (/not a git repository/i.test(err)) return make('NOT_A_REPO', 'Esta carpeta no es un repositorio Git.')
  if (/index\.lock|Unable to create '.*\.lock'/i.test(err))
    return make('INDEX_LOCKED', 'Otro proceso de Git tiene bloqueado el repositorio. Espera a que termine y actualiza; Trama no borra bloqueos ajenos.')
  if (/Please tell me who you are|empty ident name|unable to auto-detect email|no email was given|no name was given|user\.useConfigOnly/i.test(err))
    return make('IDENTITY_MISSING', 'Git no conoce tu nombre o tu correo. Configúralos con git config user.name y user.email y vuelve a intentarlo.')
  if (/gpg failed to sign|failed to write commit object|error: gpg|ssh-keygen.*sign|Couldn't load public key|No private key found|cannot run .*gpg|user\.signingkey/i.test(err))
    return make('SIGNING_FAILED', 'Tu configuración exige firmar el commit y la firma ha fallado. No se ha creado ningún commit.')
  if (/untracked working tree files would be overwritten|ignored files? would be|would be overwritten by checkout|would be overwritten by merge/i.test(err))
    return make('IGNORED_COLLISION', 'Hay archivos en disco que esta operación sobrescribiría, quizá ignorados. No se ha tocado nada.')
  if (/already used by worktree|already checked out at/i.test(err))
    return make('BRANCH_IN_USE', 'La rama está abierta en otro worktree.')
  if (/transport '.*' not allowed/i.test(err)) return make('REMOTE_UNSUPPORTED', 'Trama solo usa remotos HTTPS y SSH.')
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(err))
    return make('HOST_KEY', 'SSH no reconoce la clave del servidor. Verifícala desde una terminal; Trama no relaja esa comprobación.')
  if (/Authentication failed|could not read (Username|Password)|Permission denied \(|terminal prompts disabled|HTTP 40[13]|requested URL returned error: 40[13]|Invalid username or/i.test(err))
    return make('AUTH_FAILED', 'El remoto ha rechazado las credenciales. Revisa el gestor de credenciales o el agente SSH.')
  if (/repository '.*' (not found|does not exist)|Repository not found|does not appear to be a git repository|requested URL returned error: 404/i.test(err))
    return make('REPO_NOT_FOUND', 'El remoto no existe o tu cuenta no tiene acceso.')
  if (/Could not resolve host|Connection (timed out|refused|reset)|Failed to connect|Network is unreachable|early EOF|RPC failed|unexpected disconnect|SSL|TLS|Could not read from remote repository|the remote end hung up/i.test(err))
    return make('NETWORK', 'No se ha podido comunicar con el remoto.')
  if (/Permission denied|Access is denied|Operation not permitted|Read-only file system/i.test(err))
    return make('PERMISSION_DENIED', 'El sistema ha denegado el acceso a un archivo del repositorio.')
  return make('GIT_FAILED', fallback)
}
