import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import type { IndexDraft } from './index-file'
import { ParseError } from './nul-split'
import { applyHunks, buildPartialPatch, type PatchFile } from './parse-patch'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { lockReason, type RepoState } from './state'

/**
 * Cambios del índice. Ninguna de estas funciones escribe en el repositorio: trabajan sobre un
 * `IndexDraft`, y es la sesión quien instala el borrador si el índice real no se ha movido.
 */
const NUL = Buffer.from([0])
const joinNul = (paths: Buffer[]): Buffer => Buffer.concat(paths.flatMap((p) => [p, NUL]))

/** Rutas del índice que puede tocar una operación sobre estas filas. En un renombre son dos. */
export function touchedPaths(entries: StatusEntry[]): Buffer[] {
  const out = new Map<string, Buffer>()
  for (const e of entries) {
    out.set(e.pathBytes.toString('latin1'), e.pathBytes)
    if (e.origBytes && e.score.startsWith('R')) out.set(e.origBytes.toString('latin1'), e.origBytes)
  }
  return [...out.values()]
}

function assertSelectable(entries: StatusEntry[]): void {
  if (entries.length === 0) throw new AppError('NOTHING_SELECTED', 'No hay archivos seleccionados.')
  for (const e of entries) {
    const reason = lockReason(e)
    if (reason) throw new AppError('UNSUPPORTED_FILE', `${e.path}: ${reason}`)
  }
}

const both = (e: StatusEntry): boolean => e.type !== 'untracked' && e.x !== '.' && e.y !== '.'

function assertConfirmed(entries: StatusEntry[], confirmed: boolean, verb: string): void {
  const risky = entries.filter(both)
  if (risky.length === 0 || confirmed) return
  throw new AppError('OVERWRITES_STAGED', `${risky.length === 1 ? 'Un archivo tiene' : `${risky.length} archivos tienen`} una versión preparada distinta de la del disco. ${verb}`, {
    detail: risky.map((e) => e.path).join('\n')
  })
}

export async function stage(runner: GitRunner, repo: Repo, state: RepoState, draft: IndexDraft, entries: StatusEntry[], confirmed: boolean): Promise<void> {
  assertSelectable(entries)
  const pending = entries.filter((e) => e.y !== '.')
  if (pending.length === 0) throw new AppError('NOTHING_SELECTED', 'Esos archivos ya están preparados.')
  assertConfirmed(pending, confirmed, 'Al preparar se sustituirá por la del disco.')

  // Un pathspec literal también abarca lo que cuelga de él: se rechaza cualquier cruce archivo/carpeta.
  const tracked = state.status.entries.map((e) => e.path)
  const known = new Set(tracked)
  for (const e of pending) {
    const stat = await lstat(join(repo.root, e.path)).catch(() => null)
    if (stat?.isDirectory())
      throw new AppError('UNSUPPORTED_FILE', `${e.path}: ahora es una carpeta. Prepara este cambio con Git para no arrastrar su contenido.`)
    const parts = e.path.split('/')
    for (let i = 1; i < parts.length; i++)
      if (known.has(parts.slice(0, i).join('/')))
        throw new AppError('UNSUPPORTED_FILE', `${e.path}: sustituye a un archivo que tenía el nombre de su carpeta. Prepara este cambio con Git.`)
  }
  if (tracked.length < 20_000 || pending.length < 200) {
    const selected = new Set(pending.map((e) => `${e.path}/`))
    for (const path of tracked) {
      for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1))
        if (selected.has(path.slice(0, at + 1)))
          throw new AppError('UNSUPPORTED_FILE', `${path.slice(0, at)}: sustituye a una carpeta. Prepara este cambio con Git.`)
    }
  }
  const result = await runner.run({
    cwd: repo.root, kind: 'write', args: ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
    stdin: joinNul(pending.map((e) => e.pathBytes)), env: draft.env
  })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido preparar los archivos.')
}

export async function unstage(runner: GitRunner, repo: Repo, state: RepoState, draft: IndexDraft, entries: StatusEntry[], confirmed: boolean): Promise<void> {
  assertSelectable(entries)
  const staged = entries.filter((e) => e.type !== 'untracked' && e.x !== '.')
  if (staged.length === 0) throw new AppError('NOTHING_SELECTED', 'Esos archivos no están preparados.')
  const unborn = state.head.kind === 'unborn'
  if (unborn) {
    // Sin HEAD, la versión del índice puede no existir en ningún otro sitio.
    const unique = staged.filter((e) => e.y !== '.')
    if (unique.length > 0)
      throw new AppError('INDEX_ONLY_CONTENT', 'La versión preparada es distinta de la del disco y todavía no hay ningún commit que la guarde. Trama no la retira para no perderla.', {
        detail: unique.map((e) => e.path).join('\n')
      })
  } else assertConfirmed(staged, confirmed, 'Al retirarla se perderá del índice.')
  // En renombres se retiran juntos origen y destino. En copias el origen no se toca.
  // `reset` y no `restore`: si un archivo pasó a ser carpeta, `restore` olvida las rutas de debajo a mitad de la orden y falla.
  const command = unborn ? ['rm', '--cached', '--quiet'] : ['reset', '--quiet', '--no-refresh']
  const result = await runner.run({
    cwd: repo.root, kind: 'write', args: [...command, '--pathspec-from-file=-', '--pathspec-file-nul'], stdin: joinNul(touchedPaths(staged)), env: draft.env
  })
  if (result.code !== 0) {
    if (/staged content different/i.test(result.stderr))
      throw new AppError('INDEX_ONLY_CONTENT', 'La versión preparada no existe en ningún otro sitio. Trama no la retira para no perderla.')
    throw classifyFailure(result, 'Git no ha podido retirar los archivos del índice.')
  }
}

export function blobOid(repo: Repo, content: Buffer): string {
  return createHash(repo.objectFormat).update(`blob ${content.length}\0`).update(content).digest('hex')
}

/**
 * Prepara o retira bloques sueltos. Git aplica el parche en el borrador y Trama calcula por su cuenta
 * el resultado esperado. Si no coinciden, el borrador se tira: el índice real no ha llegado a cambiar.
 */
export async function applySelectedHunks(
  runner: GitRunner, repo: Repo, draft: IndexDraft, entry: StatusEntry, file: PatchFile, selected: number[], direction: 'forward' | 'reverse'
): Promise<void> {
  const [before] = await draft.entries([entry.pathBytes])
  if (!before || !/^\d{6}$/.test(before.mode)) throw new AppError('STALE_STATE', 'El índice ha cambiado. Revisa el archivo y vuelve a intentarlo.')
  const blob = await runner.run({ cwd: repo.root, args: ['cat-file', 'blob', before.oid], quiet: true, limits: { maxBytes: 64 * 1024 * 1024 } })
  if (blob.code !== 0 || blob.limit) throw classifyFailure(blob, 'Git no ha podido leer la versión preparada.')
  let expected: string
  let patch: Buffer
  try {
    expected = blobOid(repo, applyHunks(blob.stdout, file, selected, direction))
    patch = buildPartialPatch(file, selected, direction)
  } catch (error) {
    if (error instanceof ParseError)
      throw new AppError('PATCH_REJECTED', 'El bloque ya no encaja en la versión preparada. Actualiza y revisa la diferencia.', { cause: error })
    throw error
  }
  const applied = await runner.run({
    cwd: repo.root, kind: 'write', stdin: patch, env: draft.env,
    args: ['apply', '--cached', '--whitespace=nowarn', ...(direction === 'reverse' ? ['--reverse'] : []), '-']
  })
  if (applied.code !== 0) {
    const error = classifyFailure(applied, 'Git ha rechazado el bloque. No se ha escrito nada en el índice.')
    throw error.code === 'GIT_FAILED' ? new AppError('PATCH_REJECTED', error.message, { ...(error.detail ? { detail: error.detail } : {}) }) : error
  }
  const [after] = await draft.entries([entry.pathBytes])
  if (after?.oid !== expected || after.mode !== before.mode)
    throw new AppError('PATCH_REJECTED', 'El resultado no coincidía con el bloque elegido, así que no se ha escrito nada en el índice.')
}
