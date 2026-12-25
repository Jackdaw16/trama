import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'

/** Rutas y rasgos fijos de un repositorio abierto. Las lee Git, no se deducen de `.git`. */
export interface Repo {
  root: string
  /** Identidad física en el momento de abrir. Si deja de coincidir, la carpeta es otra. */
  identity: string
  name: string
  gitDir: string
  commonDir: string
  objectsDir: string
  shallowFile: string
  /** Índice de este worktree. */
  indexFile: string
  linkedWorktree: boolean
  partialClone: boolean
  /** Con reftable las pseudo-refs no son archivos. */
  refFormat: string
  hooksDir: string
  objectFormat: 'sha1' | 'sha256'
}

export function realPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    throw new AppError('ACCESS_LOST', 'La carpeta ya no existe o no se puede leer.', { cause: error })
  }
}

/**
 * Identidad física de la carpeta y de su `.git`: detecta que una ruta reciente apunta ahora a otro sitio o que
 * el repositorio se ha creado de nuevo. La fecha de creación distingue un número de inodo reutilizado.
 */
export function pathIdentity(path: string): string {
  const of = (target: string): string => {
    const s = statSync(target, { bigint: true })
    return `${s.dev}:${s.ino}:${s.birthtimeNs}`
  }
  try {
    const git = join(path, '.git')
    return `${of(path)}|${existsSync(git) ? of(git) : ''}`
  } catch (error) {
    throw new AppError('ACCESS_LOST', 'La carpeta ya no existe o no se puede leer.', { cause: error })
  }
}

/** RC1 guardaba solo `dispositivo:inodo`. Vale una última vez, hasta que se vuelve a abrir. */
export const sameIdentity = (stored: string | null | undefined, current: string): boolean =>
  stored !== null && stored !== undefined && (stored === current || (!stored.includes('|') && current.startsWith(`${stored}:`)))

/** Busca hacia arriba la raíz probable sin ejecutar Git, para poder pedir confianza antes. */
export function probableRoot(start: string): string | null {
  let dir = start
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function line(runner: GitRunner, cwd: string, args: string[]): Promise<string> {
  const result = await runner.run({ cwd, args: ['rev-parse', ...args] })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido leer este repositorio.')
  // Git termina cada ruta con un único salto; los espacios forman parte de la ruta.
  return result.stdout.toString('utf8').replace(/\r?\n$/, '')
}

export async function openRepo(runner: GitRunner, folder: string): Promise<Repo> {
  const inside = await runner.run({ cwd: folder, args: ['rev-parse', '--is-inside-work-tree'] })
  if (inside.code !== 0) throw classifyFailure(inside, 'Git no ha podido leer este repositorio.')
  if (inside.stdout.toString('utf8').trim() !== 'true') {
    const bare = await runner.run({ cwd: folder, args: ['rev-parse', '--is-bare-repository'] })
    if (bare.stdout.toString('utf8').trim() === 'true')
      throw new AppError('BARE_REPO', 'Es un repositorio bare, sin archivos de trabajo. Abre un clon o un worktree.')
    throw new AppError('NOT_A_REPO', 'Esta carpeta pertenece a los datos internos de Git. Abre la carpeta del proyecto.')
  }
  const root = realPath(await line(runner, folder, ['--show-toplevel']))
  const gitDir = resolve(root, await line(runner, root, ['--path-format=absolute', '--git-dir']))
  const commonDir = resolve(root, await line(runner, root, ['--path-format=absolute', '--git-common-dir']))
  const objectsDir = resolve(root, await line(runner, root, ['--path-format=absolute', '--git-path', 'objects']))
  const shallowFile = resolve(root, await line(runner, root, ['--path-format=absolute', '--git-path', 'shallow']))
  const indexFile = resolve(root, await line(runner, root, ['--path-format=absolute', '--git-path', 'index']))
  const hooksDir = resolve(root, await line(runner, root, ['--path-format=absolute', '--git-path', 'hooks']))
  const objectFormat = (await line(runner, root, ['--show-object-format'])) === 'sha256' ? 'sha256' : 'sha1'
  const refFormat = await line(runner, root, ['--show-ref-format'])
  const partial = await runner.run({ cwd: root, args: ['config', '--get-regexp', '^remote\\..*\\.(promisor|partialclonefilter)$'] })
  return {
    root, identity: pathIdentity(root), name: basename(root) || root, gitDir, commonDir: realPath(commonDir), objectsDir, shallowFile, indexFile, hooksDir,
    linkedWorktree: gitDir !== commonDir, partialClone: partial.code === 0 && partial.stdout.length > 0,
    refFormat, objectFormat
  }
}
