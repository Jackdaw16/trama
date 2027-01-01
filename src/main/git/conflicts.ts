import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConflictDoc, ConflictSegment, PendingInfo } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { identifyBases, originsOf } from './conflict-base'
import { readRegularFile } from './diff'
import type { GitRunner } from './exec'
import type { IndexDraft } from './index-file'
import { splitNul } from './nul-split'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { isPending, isSequence, type RepoState } from './state'

/**
 * Conflictos de texto de una fusión normal o de una reversión. Guardar en el disco, marcar como resuelto y terminar son tres
 * pasos distintos, y ninguno arrastra al siguiente. Lo que no se puede resolver aquí se enseña y se explica.
 */
const MAX = 1024 * 1024
const REGULAR = new Set(['100644', '100755'])
interface Stages { base?: { mode: string; oid: string }; ours?: { mode: string; oid: string }; theirs?: { mode: string; oid: string } }

async function readStages(runner: GitRunner, repo: Repo, path: Buffer): Promise<Stages> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['ls-files', '-u', '-z', '--', path.toString('utf8')] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer el conflicto.')
  const out: Stages = {}
  for (const record of splitNul(r.stdout)) {
    const tab = record.indexOf(9)
    if (!record.subarray(tab + 1).equals(path)) continue
    const [mode, oid, stage] = record.toString('latin1', 0, tab).split(' ')
    out[stage === '1' ? 'base' : stage === '2' ? 'ours' : 'theirs'] = { mode: mode!, oid: oid! }
  }
  return out
}

/** Divide un texto con marcas de Git. Devuelve null si las marcas no están completas: no se adivina. */
export function splitConflicts(text: string): { segments: ConflictSegment[]; labels: { ours: string; theirs: string } | null } | null {
  const lines = text.split('\n')
  const segments: ConflictSegment[] = []
  let same: string[] = []
  let labels: { ours: string; theirs: string } | null = null
  const bare = (l: string): string => (l.endsWith('\r') ? l.slice(0, -1) : l)
  const flush = (): void => { if (same.length > 0) segments.push({ kind: 'same', lines: same }); same = [] }
  for (let i = 0; i < lines.length; i++) {
    const line = bare(lines[i]!)
    if (!/^<{7}( |$)/.test(line)) {
      if (/^(>{7}|\|{7})( |$)/.test(line)) return null
      same.push(lines[i]!)
      continue
    }
    const part = { ours: [] as string[], base: null as string[] | null, theirs: [] as string[] }
    let side: 'ours' | 'base' | 'theirs' = 'ours'
    let end = ''
    for (i++; i < lines.length; i++) {
      const l = bare(lines[i]!)
      if (/^<{7}( |$)/.test(l)) return null
      if (side === 'ours' && /^\|{7}( |$)/.test(l)) { side = 'base'; part.base = [] } else if (side !== 'theirs' && /^={7}$/.test(l)) side = 'theirs'
      else if (side === 'theirs' && /^>{7}( |$)/.test(l)) { end = l; break } else (side === 'base' ? part.base! : part[side]).push(bare(lines[i]!))
    }
    if (end === '') return null
    labels ??= { ours: line.slice(8), theirs: end.slice(8) }
    flush()
    segments.push({ kind: 'conflict', ...part })
  }
  flush()
  return { segments, labels }
}

const digest = (stages: Stages, data: Buffer): string =>
  createHash('sha256').update(JSON.stringify([stages.base, stages.ours, stages.theirs])).update('\0').update(data).digest('base64url')

async function load(runner: GitRunner, repo: Repo, state: RepoState, entry: StatusEntry): Promise<{ stages: Stages; data: Buffer; text: string } | { reason: string }> {
  if (state.operation !== null && !isPending(state.operation) && !isSequence(state.operation))
    return { reason: 'El conflicto viene de otra operación, no de una fusión, y «actual» y «entrante» no significan lo mismo. Resuélvelo en tu editor, márcalo con git add y continúa con Git.' }
  const reverting = undoes(state)
  if (!entry.exact) return { reason: 'El nombre no es UTF-8 válido. Resuélvelo con Git.' }
  const stages = await readStages(runner, repo, entry.pathBytes)
  if (reverting && (!stages.ours || !stages.theirs))
    return { reason: `${stages.ours ? 'Revertir quita este archivo, que el commit había creado o renombrado, y la rama lo ha cambiado después' : 'La rama ya no tiene este archivo y revertir lo cambiaría'}. No es un choque de líneas: decide con git add o git rm qué se queda.` }
  if (!stages.ours || !stages.theirs)
    return { reason: `${stages.ours ? 'La rama entrante elimina o renombra' : 'Tu rama elimina o renombra'} este archivo y la otra lo modifica. No es un choque de líneas: decide con git add o git rm qué versión se queda.` }
  if ([stages.base, stages.ours, stages.theirs].some((s) => s && !REGULAR.has(s.mode)))
    return { reason: 'Es un enlace simbólico o un submódulo. Resuélvelo con Git.' }
  const attribute = await runner.run({ cwd: repo.root, quiet: true, args: ['check-attr', '-z', 'conflict-marker-size', '--', entry.path] })
  const size = attribute.stdout.toString('utf8').split('\0')[2]
  if (attribute.code !== 0 || (size !== 'unspecified' && size !== '7')) return { reason: 'Este archivo usa marcas de conflicto con otro tamaño (atributo conflict-marker-size). Resuélvelo en tu editor.' }
  const file = await readRegularFile(repo, entry.path, MAX)
  if ('reason' in file) return { reason: file.reason }
  if ('tooLarge' in file) return { reason: 'El archivo es demasiado grande para resolverlo aquí. Usa tu editor.' }
  if (file.data.includes(0)) return { reason: 'Es un archivo binario. Elige una versión con git checkout --ours o --theirs y márcalo con git add.' }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.data)
  } catch {
    return { reason: 'El archivo no está en UTF-8. Resuélvelo en tu editor para no alterar su codificación.' }
  }
  return { stages, data: file.data, text }
}

export async function readConflict(runner: GitRunner, repo: Repo, state: RepoState, entry: StatusEntry): Promise<ConflictDoc> {
  const loaded = await load(runner, repo, state, entry)
  if ('reason' in loaded) return { kind: 'unsupported', path: entry.path, reason: loaded.reason }
  const { stages, data, text } = loaded
  const split = splitConflicts(text)
  if (!split) return { kind: 'unsupported', path: entry.path, reason: 'Las marcas de conflicto del archivo están incompletas o editadas. Termina de resolverlo en tu editor.' }
  await addBase(runner, repo, stages, split.segments)
  const ours = state.head.kind === 'branch' ? state.head.branch : 'HEAD'
  return {
    kind: 'text', path: entry.path, key: digest(stages, data), segments: split.segments, ancestor: stages.base !== undefined,
    reverting: undoes(state),
    labels: { ours: state.operation === 'rebase' ? 'la base nueva con lo ya recolocado' : ours, theirs: undoes(state) ? beforeOf(split.labels?.theirs) : split.labels?.theirs || 'la rama entrante' }
  }
}

/** Al revertir, el otro lado es el archivo como estaba antes del commit, y no algo que llega. */
const undoes = (state: RepoState): boolean => state.operation === 'revert' || state.operation === 'sequencer'

/** Git llama a ese lado «parent of a1b2c3d (asunto)». */
const beforeOf = (label = ''): string => (label.startsWith('parent of ') ? `como antes de ${label.slice(10)}` : 'como antes del commit')

/**
 * Las marcas normales no traen la base. Git rehace la fusión a partir de los tres objetos, sin escribir nada: una vez
 * con las mismas marcas que el archivo, para saber qué conflicto es cada uno, y otra con la base.
 */
async function addBase(runner: GitRunner, repo: Repo, stages: Stages, segments: ConflictSegment[]): Promise<void> {
  if (!stages.base || segments.every((s) => s.kind === 'same' || s.base !== null)) return
  const { ours, base, theirs } = stages
  const merge = async (style: 'merge' | 'zdiff3'): Promise<ConflictSegment[] | null> => {
    const r = await runner.run({
      cwd: repo.root, quiet: true, limits: { maxBytes: 4 * MAX }, env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'merge.conflictStyle', GIT_CONFIG_VALUE_0: style },
      args: ['merge-file', '--object-id', '-p', ours!.oid, base.oid, theirs!.oid]
    }).catch(() => null)
    return !r || r.limit || r.code < 0 || r.code > 127 ? null : (splitConflicts(r.stdout.toString('utf8'))?.segments ?? null)
  }
  const [plain, rich] = await Promise.all([merge('merge'), merge('zdiff3')])
  if (!plain || !rich) return
  const bases = identifyBases(segments, originsOf(plain, rich))
  segments.filter((s) => s.kind === 'conflict').forEach((s, i) => { s.base ??= bases[i] ?? null })
}

type Writable = Pick<FileHandle, 'write' | 'truncate' | 'sync'>
/**
 * Sustituye el contenido sin pasar por un archivo vacío: primero se escribe encima y al final se recorta. Si algo
 * falla a mitad (disco lleno, unidad desconectada), se devuelve lo que había, que cabe porque ya ocupaba ese sitio.
 */
export async function rewrite(handle: Writable, before: Buffer, next: Buffer): Promise<void> {
  const put = async (data: Buffer): Promise<void> => {
    for (let at = 0; at < data.length;) {
      const { bytesWritten } = await handle.write(data, at, data.length - at, at)
      if (bytesWritten === 0) throw new Error('No se ha podido escribir nada.')
      at += bytesWritten
    }
    await handle.truncate(data.length)
    await handle.sync()
  }
  try {
    await put(next)
  } catch (error) {
    try {
      await put(before)
    } catch {
      throw new AppError('RESULT_UNKNOWN', 'No se ha podido escribir el archivo ni devolverlo a como estaba. Las dos versiones siguen en Git: git checkout --merge -- <archivo> lo reconstruye.', { cause: error })
    }
    throw new AppError('PERMISSION_DENIED', 'No se ha podido escribir el archivo. Se ha dejado como estaba.', { cause: error })
  }
}

/**
 * Escribe en el disco la decisión de cada tramo; los que siguen en `null` conservan sus marcas. Se recompone sobre
 * lo que hay ahora en el archivo, y solo si es byte a byte lo que se enseñó: una edición de otro programa se respeta.
 */
export async function saveConflict(runner: GitRunner, repo: Repo, state: RepoState, entry: StatusEntry, key: string, decisions: (string[] | null)[]): Promise<void> {
  if (decisions.some((d) => d?.some((l) => /[\r\n]/.test(l)))) throw new AppError('BAD_REQUEST', 'Las líneas no pueden contener saltos.')
  const loaded = await load(runner, repo, state, entry)
  if ('reason' in loaded) throw new AppError('UNSUPPORTED_FILE', `${entry.path}: ${loaded.reason}`)
  const changed = (): AppError => new AppError('STALE_STATE', 'El archivo ha cambiado en el disco desde que lo abriste aquí. No se ha guardado nada: revisa la versión nueva.')
  if (digest(loaded.stages, loaded.data) !== key) throw changed()
  const eol = /\r\n/.test(loaded.text) && !/[^\r]\n/.test(loaded.text) ? '\r\n' : '\n'
  const lines = loaded.text.split('\n')
  const out: string[] = []
  let block = -1
  for (let i = 0; i < lines.length; i++) {
    if (!/^<{7}( |\r?$)/.test(lines[i]!)) { out.push(lines[i]!); continue }
    const start = i
    while (!/^>{7}( |\r?$)/.test(lines[i]!)) i++
    const decision = decisions[++block]
    if (decision === null || decision === undefined) out.push(...lines.slice(start, i + 1))
    else out.push(...decision.map((l) => (eol === '\r\n' ? `${l}\r` : l)))
  }
  if (block + 1 !== decisions.length) throw changed()
  const next = Buffer.from(out.join('\n'), 'utf8')
  // En el mismo archivo y por el mismo descriptor: se conservan permisos y propietario, y se relee antes de tocarlo.
  const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW
  const handle = await open(join(repo.root, entry.path), constants.O_RDWR | noFollow).catch((error: unknown) => {
    throw new AppError('PERMISSION_DENIED', 'No se puede escribir en el archivo. No se ha guardado nada.', { cause: error })
  })
  try {
    if (!(await handle.readFile()).equals(loaded.data)) throw changed()
    await rewrite(handle, loaded.data, next)
  } finally {
    await handle.close()
  }
}

/** Pone en el índice lo que hay en el disco. No confirma nada ni termina la fusión. */
export async function resolveConflict(runner: GitRunner, repo: Repo, state: RepoState, draft: IndexDraft, entry: StatusEntry, key: string): Promise<void> {
  const loaded = await load(runner, repo, state, entry)
  if ('reason' in loaded) throw new AppError('UNSUPPORTED_FILE', `${entry.path}: ${loaded.reason}`)
  if (digest(loaded.stages, loaded.data) !== key) throw new AppError('STALE_STATE', 'El archivo ha cambiado en el disco desde que lo revisaste. No se ha marcado: míralo otra vez.')
  if (/^(<{7}|>{7}|\|{7})( |\r?$)/m.test(loaded.text)) throw new AppError('CONFLICTS', 'El archivo conserva marcas de conflicto. Decide todos los tramos y guárdalo antes de marcarlo.')
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], stdin: Buffer.concat([entry.pathBytes, Buffer.from([0])]), env: draft.env })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido marcar el archivo.')
  const [after] = await draft.entries([entry.pathBytes])
  if (!after || !REGULAR.has(after.mode)) throw new AppError('RESULT_UNKNOWN', 'Git no ha dejado el archivo como resuelto. No se ha cambiado el índice.')
}

export async function readPending(runner: GitRunner, repo: Repo, state: RepoState): Promise<PendingInfo> {
  const kind = state.operation
  if (!isPending(kind)) throw new AppError('NOT_FOUND', 'No hay ninguna fusión ni reversión en curso.')
  const read = async (name: string): Promise<string> => {
    const handle = await open(join(repo.gitDir, name), 'r').catch(() => null)
    if (!handle) return ''
    try { return (await handle.readFile('utf8')).slice(0, 100_000) } finally { await handle.close() }
  }
  const oids = (text: string): string[] => text.split('\n').filter((l) => /^[0-9a-f]{40,64}$/.test(l))
  // MERGE_HEAD es siempre un archivo. REVERT_HEAD es una referencia, y con reftable no está en ninguno.
  const heads = kind === 'merge' ? oids(await read('MERGE_HEAD')) : oids((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--quiet', '--verify', 'REVERT_HEAD'] })).stdout.toString('latin1'))
  // Git deja como comentarios la lista de conflictos. No forman parte del mensaje.
  const message = (await read('MERGE_MSG')).split('\n').filter((l) => !l.startsWith('#')).join('\n').trim()
  return { kind, heads, message, remaining: state.status.entries.filter((e) => e.type === 'unmerged').length }
}
