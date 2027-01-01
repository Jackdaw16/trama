import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DiffBase, DiffDoc, FileRow, ImageVersion } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitResult, GitRunner, OutputLimits } from './exec'
import { ParseError } from './nul-split'
import { parseNameStatus } from './parse-names'
import { parsePatch, type PatchFile } from './parse-patch'
import { isInside, type Repo } from './repo'

export const PATCH_OPTIONS = [
  '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', '-M'
]
export const PATCH_LIMITS: OutputLimits = { maxBytes: 2 * 1024 * 1024, maxLines: 20_000, maxLineBytes: 32 * 1024 }

export interface LoadedPatch {
  doc: DiffDoc
  /** Parche original, disponible solo si se puede preparar por bloques. */
  file: PatchFile | null
}

const SPLITTABLE_MODES = new Set(['100644', '100755'])

/** Un archivo admite preparar por bloques si su diferencia es solo contenido de un archivo ordinario. */
export function canSplit(file: PatchFile, row: Pick<FileRow, 'kind' | 'index' | 'worktree' | 'locked' | 'intentToAdd'>, side: 'index' | 'worktree'): boolean {
  if (row.locked || row.intentToAdd || row.kind === 'untracked' || row.kind === 'unmerged') return false
  if (file.binary || file.isNew || file.isDeleted || file.renamed || file.hunks.length === 0) return false
  if (file.oldMode !== null && file.newMode !== null && file.oldMode !== file.newMode) return false
  const index = /^index \S+ (\d+)$/m.exec(file.header.toString('latin1'))
  if (index && !SPLITTABLE_MODES.has(index[1]!)) return false
  return (side === 'index' ? row.index : row.worktree) === 'M'
}

export function decodeText(bytes: Buffer): { text: string; encoding: 'utf-8' | 'windows-1252' } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), encoding: 'utf-8' }
  } catch {
    // Código antiguo de Windows. Solo afecta a cómo se ve: Git sigue trabajando con los bytes originales.
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' }
  }
}

/** Interpreta la salida de `git diff` para un archivo y elige la representación adecuada. */
export function describePatch(result: GitResult, base: DiffBase): LoadedPatch {
  if (result.limit) return { doc: { ...base, kind: 'too-large', limit: result.limit, size: null }, file: null }
  let file: PatchFile | null
  try {
    file = parsePatch(result.stdout)
  } catch (error) {
    if (!(error instanceof ParseError)) throw error
    // Un cambio de tipo (archivo ↔ enlace) son dos parches: se enseña literal, sin operar sobre él.
    const { text, encoding } = decodeText(result.stdout)
    return { doc: { ...base, kind: 'patch', patch: text, hunks: [], additions: 0, deletions: 0, patchId: null, encoding }, file: null }
  }
  if (!file) return { doc: { ...base, kind: 'unchanged' }, file: null }
  const modes = {
    ...(file.oldMode ? { oldMode: file.oldMode } : {}),
    ...(file.newMode ? { newMode: file.newMode } : {})
  }
  if (file.binary) return { doc: { ...base, ...modes, kind: 'binary', oldSize: null, newSize: null }, file }
  if (file.hunks.length === 0) {
    const kind = file.renamed ? 'rename-only' : file.isNew || file.isDeleted ? 'empty' : file.oldMode !== file.newMode ? 'mode-only' : 'unchanged'
    return { doc: { ...base, ...modes, kind }, file }
  }
  const { text, encoding } = decodeText(result.stdout)
  return {
    doc: {
      ...base, ...modes, kind: 'patch', patch: text, encoding, patchId: null,
      additions: file.additions, deletions: file.deletions,
      hunks: file.hunks.map(({ index, header, oldStart, oldLines, newStart, newLines }) => ({ index, header, oldStart, oldLines, newStart, newLines }))
    },
    file
  }
}

export function pathsFor(row: Pick<FileRow, 'path' | 'origPath' | 'kind'>, side: 'index' | 'worktree'): string[] {
  // En un renombre preparado se envían ambas rutas para que Git conserve la relación.
  return side === 'index' && row.origPath ? [row.origPath, row.path] : [row.path]
}

export async function diffRow(
  runner: GitRunner, repo: Repo, row: FileRow, side: 'index' | 'worktree', unborn: boolean, signal?: AbortSignal
): Promise<LoadedPatch> {
  const base: DiffBase = {
    path: row.path,
    ...(side === 'index' && row.origPath ? { origPath: row.origPath } : {}),
    from: side === 'index' ? (unborn ? 'vacío' : 'HEAD') : 'índice',
    to: side === 'index' ? 'índice' : 'disco',
    key: side === 'index' ? row.indexKey : row.worktreeKey
  }
  if (row.kind === 'untracked') return { doc: await readUntracked(repo, row, { ...base, from: 'nada' }), file: null }
  if (row.kind === 'unmerged' && side === 'index')
    return { doc: { ...base, kind: 'metadata', reason: 'El índice guarda varias versiones de este archivo por el conflicto.' }, file: null }
  const args = ['diff', ...(side === 'index' ? ['--cached'] : []), ...PATCH_OPTIONS, '--', ...pathsFor(row, side)]
  const result = await runner.run({ cwd: repo.root, args, limits: PATCH_LIMITS, ...(signal ? { signal } : {}) })
  if (!result.limit && result.code !== 0) throw classifyFailure(result, 'Git no ha podido calcular la diferencia.')
  if (row.kind === 'unmerged') {
    // Formato combinado (`diff --cc`): se muestra literal.
    const { text, encoding } = decodeText(result.stdout)
    return { doc: { ...base, kind: 'patch', patch: text, hunks: [], additions: 0, deletions: 0, patchId: null, encoding }, file: null }
  }
  const described = describePatch(result, base)
  if (described.doc.kind !== 'binary' || !IMAGE_NAME.test(row.path)) return described
  const old = side === 'index' ? (unborn ? null : `HEAD:${row.origPath ?? row.path}`) : `:${row.path}`
  const deleted = (side === 'index' ? row.index : row.worktree) === 'D'
  const disk = side === 'worktree' && !deleted ? await readRegularFile(repo, row.path, IMAGE_MAX) : null
  const before = old && row.index !== 'A' || side === 'worktree' ? await blobImage(runner, repo, old!, signal) : null
  const after = deleted ? null : side === 'index' ? await blobImage(runner, repo, `:${row.path}`, signal) : disk && 'data' in disk ? toImage(disk.data) : null
  return before || after ? { ...described, doc: { ...base, kind: 'image', before, after } } : described
}

const quoteName = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f"\\\u007f]/.test(name) ? JSON.stringify(name) : name

type FileRead = { data: Buffer } | { reason: string } | { tooLarge: number }

/** Lee un archivo ordinario del árbol, acotado, sin seguir enlaces y sin salir del repositorio. */
export async function readRegularFile(repo: Repo, path: string, maxBytes: number): Promise<FileRead> {
  const target = join(repo.root, path)
  let before
  try {
    before = await lstat(target, { bigint: true })
  } catch {
    return { reason: 'El archivo ya no está en disco.' }
  }
  if (before.isSymbolicLink()) return { reason: 'Es un enlace simbólico. Trama no abre su destino.' }
  if (before.isDirectory()) return { reason: 'Es una carpeta con su propio repositorio. Trama no entra en ella.' }
  if (!before.isFile()) return { reason: 'No es un archivo ordinario.' }
  // La carpeta que lo contiene tampoco puede salir del repositorio por un enlace o una unión.
  try {
    if (!isInside(repo.root, await realpath(dirname(target)))) return { reason: 'La ruta sale del repositorio a través de un enlace.' }
  } catch {
    return { reason: 'No se puede comprobar la carpeta del archivo.' }
  }
  if (before.size > BigInt(maxBytes)) return { tooLarge: Number(before.size) }
  const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW
  let handle
  try {
    handle = await open(target, constants.O_RDONLY | noFollow)
  } catch {
    return { reason: 'No se puede leer el archivo.' }
  }
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) return { reason: 'El archivo ha cambiado mientras se abría. Actualiza para verlo.' }
    const buffer = Buffer.alloc(Number(opened.size > BigInt(maxBytes) ? BigInt(maxBytes) : opened.size) + 1)
    let read = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read)
      if (bytesRead === 0) break
      read += bytesRead
      if (read === buffer.length) return { reason: 'El archivo está creciendo. Actualiza cuando termine de escribirse.' }
    }
    return { data: buffer.subarray(0, read) }
  } finally {
    await handle.close()
  }
}

/** Archivo nuevo sin seguimiento: se presenta como un parche de altas. */
async function readUntracked(repo: Repo, row: FileRow, base: DiffBase): Promise<DiffDoc> {
  const file = await readRegularFile(repo, row.path, PATCH_LIMITS.maxBytes)
  if ('reason' in file) return { ...base, kind: 'metadata', reason: file.reason }
  if ('tooLarge' in file) {
    const image = IMAGE_NAME.test(row.path) ? await readRegularFile(repo, row.path, IMAGE_MAX) : null
    const after = image && 'data' in image ? toImage(image.data) : null
    return after ? { ...base, kind: 'image', before: null, after } : { ...base, kind: 'too-large', limit: 'bytes', size: file.tooLarge }
  }
  const { data } = file
  const size = data.length
  if (size === 0) return { ...base, kind: 'empty', newMode: '100644' }
  if (data.subarray(0, 8000).includes(0)) {
    const after = toImage(data)
    return after ? { ...base, kind: 'image', before: null, after } : { ...base, kind: 'binary', oldSize: null, newSize: size }
  }

  const { text, encoding } = decodeText(data)
  const rows = text.split('\n')
  const endsWithNewline = rows.at(-1) === ''
  if (endsWithNewline) rows.pop()
  if (rows.length > PATCH_LIMITS.maxLines!) return { ...base, kind: 'too-large', limit: 'lines', size }
  if (rows.some((r) => r.length > PATCH_LIMITS.maxLineBytes!)) return { ...base, kind: 'too-large', limit: 'line-length', size }
  const name = quoteName(`b/${row.path}`)
  const header = `@@ -0,0 +1${rows.length === 1 ? '' : `,${rows.length}`} @@`
  const patch = `diff --git ${quoteName(`a/${row.path}`)} ${name}\nnew file mode 100644\n--- /dev/null\n+++ ${name}\n${header}\n${rows.map((r) => `+${r}`).join('\n')}\n${endsWithNewline ? '' : '\\ No newline at end of file\n'}`
  return {
    ...base, kind: 'patch', patch, encoding, patchId: null, additions: rows.length, deletions: 0, newMode: '100644',
    hunks: [{ index: 0, header, oldStart: 0, oldLines: 0, newStart: 1, newLines: rows.length }]
  }
}

// ── Imágenes ───────────────────────────────────────────────────────────────
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i
const IMAGE_MAX = 6 * 1024 * 1024

/** Reconoce el formato por sus primeros bytes. SVG queda fuera a propósito: es texto y se ve como parche. */
export function toImage(data: Buffer): ImageVersion | null {
  const head = data.toString('latin1', 0, 16)
  const mime = head.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png' : head.startsWith('\xff\xd8\xff') ? 'image/jpeg' : /^GIF8[79]a/.test(head) ? 'image/gif'
    : head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' ? 'image/webp' : head.slice(4, 12) === 'ftypavif' ? 'image/avif'
      : head.startsWith('BM') ? 'image/bmp' : head.startsWith('\0\0\x01\0') ? 'image/x-icon' : null
  return mime && data.length <= IMAGE_MAX ? { mime, size: data.length, base64: data.toString('base64') } : null
}

async function blobImage(runner: GitRunner, repo: Repo, object: string, signal?: AbortSignal, env?: Record<string, string>): Promise<ImageVersion | null> {
  const r = await runner.run({ cwd: repo.root, args: ['cat-file', 'blob', object], limits: { maxBytes: IMAGE_MAX }, quiet: true, ...(signal ? { signal } : {}), ...(env ? { env } : {}) })
  return r.code === 0 && !r.limit ? toImage(r.stdout) : null
}

/** Dos versiones de un árbol: cómo se listan, cómo se comparan y dónde está el contenido de cada una. `env`: almacén aparte. */
interface Pair { list: string[]; patch: (paths: string[]) => string[]; before: string | null; after: string; to: string; key: string; env?: Record<string, string> }

async function diffPair(runner: GitRunner, repo: Repo, pair: Pair, path: string, signal?: AbortSignal): Promise<DiffDoc> {
  const opts = { cwd: repo.root, ...(signal ? { signal } : {}), ...(pair.env ? { env: pair.env } : {}) }
  // La ruta se contrasta con la lista real antes de usarla.
  const listing = await runner.run({ ...opts, args: pair.list, limits: { maxBytes: 64 * 1024 * 1024 } })
  if (listing.code !== 0) throw classifyFailure(listing, 'Git no ha podido leer los archivos del commit.')
  const file = parseNameStatus(listing.stdout).find((f) => f.path === path)
  if (!file) throw new AppError('NOT_FOUND', 'Ese archivo no forma parte de la comparación.')
  const result = await runner.run({ ...opts, args: pair.patch(file.origPath ? [file.origPath, file.path] : [file.path]), limits: PATCH_LIMITS })
  if (!result.limit && result.code !== 0) throw classifyFailure(result, 'Git no ha podido calcular la diferencia.')
  const base: DiffBase = {
    path: file.path, ...(file.origPath ? { origPath: file.origPath } : {}),
    from: pair.before === null ? 'nada' : pair.before.slice(0, 8), to: pair.to, key: `${pair.before ?? 'root'}:${pair.key}:${file.path}`
  }
  const { doc } = describePatch(result, base)
  if (doc.kind !== 'binary' || !IMAGE_NAME.test(file.path)) return doc
  const before = pair.before === null || file.status === 'A' ? null : await blobImage(runner, repo, `${pair.before}:${file.origPath ?? file.path}`, signal, pair.env)
  const after = file.status === 'D' ? null : await blobImage(runner, repo, `${pair.after}:${file.path}`, signal, pair.env)
  return before || after ? { ...base, kind: 'image', before, after } : doc
}

/** Diferencia histórica de un archivo entre un commit y uno de sus padres, o frente a nada si es raíz. */
export const diffCommitFile = (runner: GitRunner, repo: Repo, oid: string, parent: string | null, path: string, signal?: AbortSignal): Promise<DiffDoc> => diffPair(runner, repo, {
  list: listArgs(oid, parent, '--name-status'), before: parent, after: oid, to: oid.slice(0, 8), key: oid,
  patch: (paths) => parent === null ? ['diff-tree', '--root', '--no-commit-id', '-r', '-p', ...PATCH_OPTIONS, oid, '--', ...paths] : ['diff', ...PATCH_OPTIONS, parent, oid, '--', ...paths]
}, path, signal)

/** Lo mismo hacia un árbol que solo existe en el almacén de una simulación. */
export const diffSimulated = (runner: GitRunner, repo: Repo, head: string, tree: string, env: Record<string, string>, to: string, path: string, signal?: AbortSignal): Promise<DiffDoc> => diffPair(runner, repo, {
  list: listArgs(tree, head, '--name-status'), before: head, after: tree, to, key: tree, env, patch: (paths) => ['diff', ...PATCH_OPTIONS, head, tree, '--', ...paths]
}, path, signal)

/** Lo mismo con el índice en el lado nuevo: lo que llevaría un commit con todo lo preparado, visto desde `parent`. */
export const diffIndexFile = (runner: GitRunner, repo: Repo, parent: string | null, path: string, key: string, signal?: AbortSignal): Promise<DiffDoc> => diffPair(runner, repo, {
  list: cachedArgs(repo, parent, '--name-status'), before: parent, after: '', to: 'corregido', key,
  patch: (paths) => ['diff', '--cached', ...PATCH_OPTIONS, parent ?? emptyTree(repo), '--', ...paths]
}, path, signal)

const LIST_OPTIONS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative']
/** El árbol vacío: Git lo conoce aunque no esté en el almacén. */
export const emptyTree = (repo: Repo): string => repo.objectFormat === 'sha256' ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export function listArgs(oid: string, parent: string | null, format: '--name-status' | '--numstat'): string[] {
  const common = [...LIST_OPTIONS, format, '-z', '-M']
  return parent === null
    ? ['diff-tree', '--root', '--no-commit-id', '-r', ...common, oid, '--']
    : ['diff', ...common, parent, oid, '--']
}
export const cachedArgs = (repo: Repo, parent: string | null, format: '--name-status' | '--numstat'): string[] =>
  ['diff', '--cached', ...LIST_OPTIONS, format, '-z', '-M', parent ?? emptyTree(repo), '--']
