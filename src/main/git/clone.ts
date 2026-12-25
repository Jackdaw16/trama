import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { parseCloneUrl, transportOf, validateFolderName } from './remote-url'
import { progressParser, type TransportOptions, type TransportPolicy } from './remotes'
import { realPath } from './repo'

export async function cloneRepository(
  runner: GitRunner, policy: TransportPolicy, request: { url: string; parent: string; folder: string }, options: TransportOptions
): Promise<string> {
  const url = request.url.trim()
  if (!(policy.allowLocal && transportOf(url) === 'local')) parseCloneUrl(url)
  validateFolderName(request.folder)
  const parent = realPath(request.parent)
  const target = join(parent, request.folder)
  if (await lstat(target).catch(() => null)) throw new AppError('INVALID_FOLDER', 'Ya existe algo con ese nombre en la carpeta elegida. Trama no escribe encima.')

  let error: AppError
  try {
    const result = await runner.run({
      cwd: parent, kind: 'transport', args: ['clone', '--progress', '--no-recurse-submodules', '--', url, target],
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onStderr: progressParser(options.onProgress) } : {})
    })
    if (result.code === 0) return realPath(target)
    error = classifyFailure(result, 'La clonación no se ha completado.')
  } catch (e) {
    if (!(e instanceof AppError)) throw e
    error = e
  }
  // Git suele limpiar lo que creó. Si queda algo, se informa: Trama no borra carpetas.
  const rest = await readdir(target).catch(() => null)
  if (rest === null) throw error
  throw new AppError(error.code, `${error.message} Ha quedado una carpeta a medias que puedes borrar tú: ${target}`, {
    ...(error.detail ? { detail: error.detail } : {})
  })
}
