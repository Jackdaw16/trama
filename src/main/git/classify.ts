import { AppError } from './app-error'
import { causeOf, type Cause } from './connection'
import type { GitResult } from './exec'
import { safeDetail } from './redact'

type Code = ConstructorParameters<typeof AppError>[0]
const shortRef = (ref: string): string => ref.replace(/^refs\/(heads|remotes|tags)\//, '')
const REMOTE: Record<Cause, [Code, string]> = {
  protocol: ['REMOTE_UNSUPPORTED', 'Trama solo usa remotos HTTPS y SSH.'],
  'no-tool': ['REMOTE_UNSUPPORTED', 'A este Git le falta el programa que habla con ese tipo de servidor. Reinstala Git con soporte para HTTPS y SSH.'],
  protected: ['BRANCH_PROTECTED', 'El servidor protege esa rama y no admite envíos directos. Publica tu trabajo en otra rama y abre una PR.'],
  'host-key': ['HOST_KEY', 'SSH no reconoce la clave del servidor. Verifícala desde una terminal; Trama no relaja esa comprobación.'],
  proxy: ['NETWORK', 'El proxy de tu red no ha dejado pasar la conexión. Revisa http.proxy en Git o pregunta a quien lleva la red.'],
  dns: ['NETWORK', 'No se encuentra el servidor: el nombre no existe o no hay conexión. Comprueba la red, la VPN y la dirección del remoto.'],
  tls: ['NETWORK', 'No se ha podido verificar el certificado del servidor. Trama no desactiva esa comprobación.'],
  'auth-ssh': ['AUTH_FAILED', 'El servidor no ha aceptado ninguna de tus claves SSH. Revisa que tu clave esté en el agente y dada de alta en tu cuenta.'],
  forbidden: ['FORBIDDEN', 'El servidor sabe quién eres, pero tu cuenta no tiene permiso para esto en ese repositorio.'],
  'auth-https': ['AUTH_FAILED', 'El servidor ha rechazado las credenciales o no hay ninguna guardada. Revisa el gestor de credenciales de Git.'],
  'not-found': ['REPO_NOT_FOUND', 'El remoto no existe o tu cuenta no puede verlo: los servidores contestan lo mismo en los dos casos.'],
  timeout: ['NETWORK', 'El servidor no ha contestado a tiempo. Puede ser la red, la VPN o un cortafuegos.'],
  refused: ['NETWORK', 'No se ha podido conectar con el servidor: nadie contesta en esa dirección y ese puerto.'],
  hook: ['PUSH_REJECTED', 'Una regla del servidor ha rechazado el envío.'],
  cut: ['NETWORK', 'Se ha cortado la comunicación con el remoto.']
}

/** Convierte un fallo de Git en un código estable. El texto original se conserva como detalle. `offline`: no habla con ningún remoto, así que lo que parezca serlo lo dice un hook. */
export function classifyFailure(result: Pick<GitResult, 'code' | 'stderr'> & { stdout?: Buffer }, fallback: string, offline = false): AppError {
  const err = result.stderr
  const detail = safeDetail(err || result.stdout?.toString('utf8') || '')
  const make = (code: ConstructorParameters<typeof AppError>[0], message: string, recoverable = true): AppError =>
    new AppError(code, message, { recoverable, ...(detail ? { detail } : {}) })

  if (/detected dubious ownership/i.test(err))
    return make('UNSAFE_OWNER', 'Git considera que esta carpeta pertenece a otro usuario y no la abre. Trama no añade excepciones a safe.directory; revísalo con Git.', false)
  if (/not a git repository/i.test(err)) return make('NOT_A_REPO', 'Esta carpeta no es un repositorio Git.')
  // «Unable to create …lock» lo dice tanto un bloqueo como una carpeta sin permiso. Solo lo primero es un bloqueo.
  if (/\.lock'?:? File exists|Another git process seems to be running/i.test(err))
    return make('INDEX_LOCKED', 'Otro proceso de Git tiene bloqueado el repositorio. Espera a que termine y actualiza; Trama no borra bloqueos ajenos.')
  const clash = /cannot lock ref '(refs\/[^']+)': '(refs\/[^']+)' exists; cannot create/.exec(err)
  if (clash) return make('REF_CONFLICT', `${shortRef(clash[1]!)} choca con ${shortRef(clash[2]!)}: Git no permite que una sea carpeta de la otra. Seguramente la segunda ya no existe en el servidor.`)
  const broken = /bad object (refs\/\S+)|(refs\/\S+) does not point to a valid object|cannot lock ref '(refs\/[^']+)': (?:unable to resolve reference|reference broken)|cannot lock ref '(refs\/remotes\/[^/']+\/HEAD)'(?!.*(?:\.lock|but expected))/.exec(err)
  if (broken) return make('BROKEN_REF', `La referencia ${(broken[1] ?? broken[2] ?? broken[3] ?? broken[4])!.replace(/[!:']+$/, '')} está rota y Git no puede seguir por ella. En el diagnóstico está qué le pasa y cómo arreglarla.`)
  if (/Please tell me who you are|empty ident name|unable to auto-detect email|no email was given|no name was given|user\.useConfigOnly/i.test(err))
    return make('IDENTITY_MISSING', 'Git no conoce tu nombre o tu correo. Configúralos con git config user.name y user.email y vuelve a intentarlo.')
  if (/gpg failed to sign|failed to write commit object|error: gpg|ssh-keygen.*sign|Couldn't load public key|No private key found|cannot run .*gpg|user\.signingkey/i.test(err))
    return make('SIGNING_FAILED', 'Tu configuración exige firmar el commit y la firma ha fallado. No se ha creado ningún commit.')
  if (/untracked working tree files would be overwritten|ignored files? would be|would be overwritten by checkout|would be overwritten by merge/i.test(err))
    return make('IGNORED_COLLISION', 'Hay archivos en disco que esta operación sobrescribiría, quizá ignorados. No se ha tocado nada.')
  if (/already used by worktree|already checked out at/i.test(err))
    return make('BRANCH_IN_USE', 'La rama está abierta en otro worktree.')
  const cause = offline ? null : causeOf(err)
  if (cause) return make(...REMOTE[cause])
  if (/Permission denied|Access is denied|Operation not permitted|Read-only file system/i.test(err))
    return make('PERMISSION_DENIED', 'El sistema ha denegado el acceso a un archivo del repositorio.')
  return make('GIT_FAILED', fallback)
}
