import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileFailure, FileOutcome } from '../../shared/types'
import { AppError } from './app-error'
import type { GitRunner } from './exec'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { entryKey, fingerprint, lockReason, readState, twinKey, type RepoState } from './state'

/**
 * Lo que se hace con archivos sueltos del disco. Cada uno se comprueba por separado y se nombra por su ruta exacta:
 * ninguna orden recibe un patrón, una carpeta ni «todo». Lo que no se pueda hacer con seguridad se deja y se cuenta.
 */
const NUL = Buffer.from([0])
type Kind = 'file' | 'link' | 'folder' | 'other' | 'missing'

async function kindOf(path: string): Promise<Kind> {
  try {
    const s = await lstat(path)
    return s.isFile() ? 'file' : s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : 'other'
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return 'missing'
    throw error
  }
}

/** Por qué no se puede llegar a `path` sin salirse de las carpetas de verdad del repositorio, o null. */
async function outside(repo: Repo, path: string): Promise<string | null> {
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join('/')
    const kind = await kindOf(join(repo.root, folder))
    if (kind === 'missing') return null
    if (kind === 'link') return `${folder} es ahora un enlace a otro sitio.`
    if (kind !== 'folder') return `${folder} ya no es una carpeta.`
  }
  return null
}

async function split(entries: StatusEntry[], why: (e: StatusEntry) => Promise<string | null>): Promise<{ ready: StatusEntry[]; failed: FileFailure[] }> {
  const ready: StatusEntry[] = []
  const failed: FileFailure[] = []
  for (const e of entries) {
    const reason = await why(e).catch(() => 'No se puede leer.')
    if (reason === null) ready.push(e); else failed.push({ path: e.path, reason })
  }
  return { ready, failed }
}
/** Si no se ha podido con ninguno es un fallo; si ha sido con parte, un resultado que hay que contar entero. */
function settle(done: number, failed: FileFailure[], verb: string): FileOutcome {
  if (done === 0 && failed.length > 0)
    throw new AppError('UNSUPPORTED_FILE', `${failed.length === 1 ? `No se ha ${verb} ${failed[0]!.path}. ${failed[0]!.reason}` : `No se ha ${verb} ninguno de los ${failed.length} archivos.`}`, failed.length === 1 ? {} : { detail: failed.map((f) => `${f.path}: ${f.reason}`).join('\n') })
  return { done, failed }
}

const PENDING_ADD = 'Es un alta pendiente: en el índice todavía no hay contenido que recuperar.'

/** Devuelve al disco la versión del índice. Lo preparado no cambia: HEAD 1, índice 2 y disco 3 pasan a ser 1, 2 y 2. `copy` guarda antes lo que se va. */
export async function discardChanges(runner: GitRunner, repo: Repo, state: RepoState, entries: StatusEntry[], copy?: (ready: StatusEntry[]) => Promise<void>): Promise<FileOutcome> {
  if (entries.length === 0) throw new AppError('NOTHING_SELECTED', 'No hay archivos seleccionados.')
  const { ready, failed } = await split(entries, async (e) => {
    if (e.type === 'untracked' || e.type === 'ignored') return 'Es nuevo: no hay otra versión que recuperar.'
    const locked = lockReason(e)
    if (locked) return locked
    if (e.y === '.') return 'No tiene cambios sin preparar.'
    if (e.x === '.' && e.y === 'A') return PENDING_ADD
    const away = await outside(repo, e.path)
    if (away) return away
    const kind = await kindOf(join(repo.root, e.path))
    // Con `--force`, Git borraría la carpeta entera con lo que tenga dentro, siga o no esos archivos.
    if (kind === 'folder') return 'Ahora es una carpeta. Muévela antes para no perder lo que contiene.'
    if (kind === 'other') return 'No es un archivo ordinario.'
    if (e.y === 'D' ? kind !== 'missing' : kind === 'missing') return 'Ha cambiado en el disco mientras tanto.'
    return null
  })
  // Con lo que de verdad se va a tocar, y antes de tocarlo. Si falla, no se descarta nada.
  await copy?.(ready)
  let written = true
  for (const restoring of [true, false]) {
    const group = ready.filter((e) => (e.y === 'D') === restoring)
    if (group.length === 0) continue
    // Última mirada: si un editor acaba de guardar, eso no es lo que se ha aceptado perder.
    const same = await Promise.all(group.map(async (e) => (await fingerprint(repo.root, e.pathBytes)) === state.fingerprints.get(entryKey(e))))
    if (same.includes(false)) throw new AppError('STALE_STATE', 'Un archivo ha cambiado en el disco justo ahora. Revísalo y repite.')
    // `checkout-index` recibe rutas exactas, no patrones. Sin `--force` solo crea lo que falta: nunca pisa nada.
    const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['checkout-index', '--quiet', ...(restoring ? [] : ['--force']), '-z', '--stdin'], stdin: Buffer.concat(group.flatMap((e) => [e.pathBytes, NUL])) })
    if (r.code !== 0) written = false
  }
  if (ready.length > 0) {
    const now = await readState(runner, repo)
    for (const e of ready) {
      const left = now.entries.get(entryKey(e))
      if (left && left.y !== '.') failed.push({ path: e.path, reason: written ? 'Otro programa lo ha vuelto a cambiar al momento.' : 'Git no ha podido escribirlo. Puede estar abierto en otro programa.' })
    }
  }
  const done = entries.length - failed.length
  return settle(done, failed, entries.every((e) => e.y === 'D') ? 'restaurado' : 'descartado')
}

/**
 * Lleva archivos nuevos a la papelera del sistema. Si el sistema no puede, se quedan donde están: no hay plan B.
 * Cada uno se comprueba justo antes de moverlo, con una pregunta a Git por ruta. En un lote, mover los primeros puede
 * tardar, y mientras tanto otro programa puede guardar, sustituir o preparar los siguientes. Comprobar y mover siguen
 * siendo dos pasos: el margen se reduce a ese instante, no desaparece.
 */
export async function trashFiles(runner: GitRunner, repo: Repo, state: RepoState, entries: StatusEntry[], trash: (path: string) => Promise<void>): Promise<FileOutcome> {
  if (entries.length === 0) throw new AppError('NOTHING_SELECTED', 'No hay archivos seleccionados.')
  const failed: FileFailure[] = []
  async function check(e: StatusEntry, target: string): Promise<string | null> {
    const reason = newFileReason(state, e) ?? await outside(repo, e.path)
    if (reason) return reason
    const now = await runner.run({
      cwd: repo.root, quiet: true,
      args: ['status', '--porcelain=v2', '-z', '-uall', '--no-renames', '--', e.path]
    })
    const expected = Buffer.concat([Buffer.from('? '), e.pathBytes, NUL])
    if (now.code !== 0 || !now.stdout.equals(expected)) return 'Ya no consta como archivo sin seguimiento. Revisa los cambios.'
    const blocked = await outside(repo, e.path)
    if (blocked) return blocked
    if (!['file', 'link'].includes(await kindOf(target))) return 'Ya no es el archivo que has revisado.'
    const current = await fingerprint(repo.root, e.pathBytes)
    if (!/^[fl]/.test(current) || current !== state.fingerprints.get(entryKey(e))) return 'Ha cambiado en el disco mientras tanto.'
    return null
  }
  let done = 0
  const lost: string[] = []
  for (const e of entries) {
    const target = join(repo.root, e.path)
    const reason = await check(e, target).catch(() => 'No se ha podido comprobar el archivo.')
    if (reason) {
      failed.push({ path: e.path, reason })
      continue
    }
    const moved = await trash(target).then(() => true, () => false)
    const now = await fingerprint(repo.root, e.pathBytes)
    // Un registro que otro programa vuelve a crear al momento ya no es el que se ha movido.
    if (moved && now !== state.fingerprints.get(entryKey(e))) done++
    else if (now === 'missing') { lost.push(e.path); failed.push({ path: e.path, reason: 'El sistema ha dado un error y el archivo ya no está en su sitio. Búscalo en la papelera.' }) }
    else failed.push({ path: e.path, reason: 'El sistema no ha podido moverlo a la papelera. Sigue en su sitio.' })
  }
  if (done === 0 && lost.length > 0) {
    const one = lost.length === 1
    throw new AppError('RESULT_UNKNOWN', `El sistema ha dado un error y ya no ${one ? 'está' : 'están'} en su sitio: ${lost.slice(0, 3).join(', ')}${lost.length > 3 ? ` y ${lost.length - 3} más` : ''}. ${one ? 'Búscalo' : 'Búscalos'} en la papelera.`, { detail: failed.map((f) => `${f.path}: ${f.reason}`).join('\n') })
  }
  return settle(done, failed, 'movido')
}

/** Por qué una fila no se puede tratar como un archivo nuevo suelto, o null. */
export function newFileReason(state: RepoState, e: StatusEntry): string | null {
  if (e.type !== 'untracked') return 'Git ya sigue este archivo.'
  if (e.path.endsWith('/')) return 'Es una carpeta con su propio repositorio.'
  if (state.entries.has(twinKey(entryKey(e)))) return 'Ocupa el sitio de un archivo que tienes preparado para eliminar. Decide antes qué hacer con esa eliminación.'
  return lockReason(e) ?? null
}
