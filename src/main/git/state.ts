import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { BranchRef, BrokenRef, FileRow, Head, OperationKind, PendingKind, RemoteBranchRef, RemoteInfo, RepoSnapshot, SequenceKind, StashEntry, TagRef, Upstream } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { guardsOf, readProtect } from './guards'
import { STASH_FORMAT, parseStashes, parseWorktrees, type RawRef } from './parse-refs'
import { parseStatus, type StatusEntry, type StatusResult } from './parse-status'
import { redactSecrets } from './redact'
import { readRefs } from './refs'
import type { Repo } from './repo'

/** Lectura completa del estado con huellas separadas, para que cada escritura compare solo lo que le afecta. */
export interface RepoState {
  status: StatusResult
  head: Head
  upstream: Upstream | null
  operation: OperationKind | null
  /** Registros de estado por identidad (`entryKey`), nunca por ruta: Git puede dar dos con la misma. */
  entries: Map<string, StatusEntry>
  fingerprints: Map<string, string>
  refs: RawRef[]
  /** Referencias que Git no puede seguir. No están en `refs`. */
  broken: BrokenRef[]
  branches: BranchRef[]
  remoteBranches: RemoteBranchRef[]
  tags: TagRef[]
  stashes: StashEntry[]
  remotes: RemoteInfo[]
  /** Patrones de ramas protegidas elegidos en este clon. */
  protect: string[]
  shallow: string[]
  /** Rama + OID + operación en curso. */
  headKey: string
  /** Índice completo: HEAD más todas las diferencias preparadas con su blob y modo. */
  indexKey: string
  /** Todas las filas, preparadas o no. */
  statusKey: string
  refsKey: string
  digest: string
}

/**
 * Identidad de un registro de estado: el tipo de registro y los bytes de su ruta. Git emite dos registros
 * para una misma ruta cuando se prepara una baja y el archivo se vuelve a crear (`D  f` y `?? f`); en
 * cambio, un `MM` es un único registro con dos comparaciones.
 */
export const entryKey = (e: Pick<StatusEntry, 'type' | 'pathBytes'>): string =>
  `${e.type === 'untracked' ? '?' : e.type === 'ignored' ? '!' : '='}${e.pathBytes.toString('latin1')}`
/** El otro registro de la misma ruta, si lo hay. */
export const twinKey = (key: string): string => `${key.startsWith('?') ? '=' : '?'}${key.slice(1)}`

const hash = (...parts: (string | Buffer)[]): string => {
  const h = createHash('sha256')
  for (const part of parts) {
    h.update(part)
    h.update('\0')
  }
  return h.digest('base64url')
}

export async function fingerprint(root: string, pathBytes: Buffer): Promise<string> {
  try {
    const target = process.platform === 'win32' ? join(root, pathBytes.toString('utf8')) : Buffer.concat([Buffer.from(root + '/'), pathBytes])
    const s = await lstat(target, { bigint: true })
    const kind = s.isFile() ? 'f' : s.isSymbolicLink() ? 'l' : s.isDirectory() ? 'd' : 'o'
    // En Windows ctime cambia con atributos ajenos al contenido (antivirus, indexador).
    const ctime = process.platform === 'win32' ? 0n : s.ctimeNs
    return `${kind}${s.size}.${s.mtimeNs}.${ctime}.${s.ino}.${s.mode}`
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'
  }
}

export async function fingerprintAll(root: string, entries: StatusEntry[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const pending = entries.filter((e) => e.y !== '.')
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < pending.length) {
      const entry = pending[next++]!
      out.set(entryKey(entry), await fingerprint(root, entry.pathBytes))
    }
  }
  await Promise.all(Array.from({ length: Math.min(32, pending.length) }, worker))
  return out
}

export async function readOperation(runner: GitRunner, repo: Repo): Promise<OperationKind | null> {
  const has = (name: string): boolean => existsSync(join(repo.gitDir, name))
  // `git am` usa la misma carpeta que un rebase antiguo, pero no parte de ninguna rama a la que volver.
  if (has(join('rebase-apply', 'applying'))) return 'am'
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase'
  if (has('MERGE_HEAD')) return 'merge'
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick'
  // Una serie a medias no es una reversión suelta: terminarla o abortarla afecta también a los commits que ya ha hecho.
  const one = has('sequencer') ? 'sequencer' : 'revert'
  if (has('REVERT_HEAD')) return one
  if (repo.refFormat !== 'files') {
    for (const [ref, kind] of [['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', one]] as const) {
      const r = await runner.run({ cwd: repo.root, args: ['rev-parse', '--quiet', '--verify', ref], quiet: true })
      if (r.code === 0) return kind
    }
  }
  if (has('BISECT_LOG')) return 'bisect'
  // Sin ninguno a medias, el archivo de pasos dice de qué es la serie.
  if (has('sequencer')) return readTodo(repo).startsWith('revert') ? 'sequencer' : 'cherry-pick'
  return null
}

function readTodo(repo: Repo): string {
  try { return readFileSync(join(repo.gitDir, 'sequencer', 'todo'), 'utf8').trimStart() } catch { return 'revert' }
}

function readShallow(repo: Repo): string[] {
  try {
    return readFileSync(repo.shallowFile, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
}

/** Clave del índice de una fila: lo que decide la comparación HEAD ↔ índice. */
const indexPart = (e: StatusEntry): string => `${e.x} ${e.modeHead} ${e.modeIndex} ${e.oidHead} ${e.oidIndex} ${e.score}`

export async function readState(runner: GitRunner, repo: Repo, signal?: AbortSignal): Promise<RepoState> {
  if (!existsSync(repo.root)) throw new AppError('ACCESS_LOST', 'La carpeta del repositorio ya no está disponible.')
  const opts = { cwd: repo.root, quiet: true, ...(signal ? { signal } : {}) }
  const [statusOut, { refs, broken }, stashOut, worktreeOut, remoteOut, operation, protect] = await Promise.all([
    runner.run({ ...opts, args: ['status', '--porcelain=v2', '--branch', '-z', '-uall', '--renames'] }),
    readRefs(runner, opts),
    runner.run({ ...opts, args: ['stash', 'list', '-z', STASH_FORMAT] }),
    runner.run({ ...opts, args: ['worktree', 'list', '--porcelain', '-z'] }),
    runner.run({ ...opts, args: ['remote', '-v'] }),
    readOperation(runner, repo),
    readProtect(runner, repo)
  ])
  if (statusOut.code !== 0) throw classifyFailure(statusOut, 'Git no ha podido leer el estado del repositorio.')

  const status = parseStatus(statusOut.stdout)
  const stashes = stashOut.code === 0 ? parseStashes(stashOut.stdout) : []
  const remotes = remoteOut.code === 0 ? parseRemotes(remoteOut.stdout.toString('utf8')) : []
  const busy = new Set<string>()
  if (worktreeOut.code === 0) {
    const own = status.branch ? `refs/heads/${status.branch}` : null
    for (const w of parseWorktrees(worktreeOut.stdout)) if (w.branch && w.branch !== own) busy.add(w.branch)
  }

  const head: Head =
    status.branch === null
      ? { kind: 'detached', oid: status.oid ?? '' }
      : status.oid === null
        ? { kind: 'unborn', branch: status.branch, ref: `refs/heads/${status.branch}` }
        : { kind: 'branch', branch: status.branch, ref: `refs/heads/${status.branch}`, oid: status.oid }

  const guards = guardsOf({ refs, remotes, protect })
  const byRef = new Map(refs.map((r) => [r.ref, r] as const))
  const entries = new Map(status.entries.map((e) => [entryKey(e), e] as const))
  const fingerprints = await fingerprintAll(repo.root, status.entries)
  const shallow = readShallow(repo)

  const headKey = hash(status.branch ?? '(detached)', status.oid ?? '(initial)', operation ?? '')
  const h = createHash('sha256')
  h.update(status.oid ?? '')
  for (const e of status.entries)
    if (e.x !== '.' && e.type !== 'untracked') h.update(`\0${indexPart(e)}\0`).update(e.pathBytes).update('\0').update(e.origBytes ?? '')
  const indexKey = h.digest('base64url')
  // Orden de las filas, no el de llegada de cada lstat: la clave debe ser determinista.
  const statusKey = hash(statusOut.stdout, status.entries.map((e) => fingerprints.get(entryKey(e)) ?? '').join('|'))
  const refsKey = hash(status.oid ?? '', refs.filter((r) => !r.symref).map((r) => `${r.ref} ${r.oid}`).join('\n'), shallow.join(), broken.map((b) => `${b.ref} ${b.oid}`).join('\n'))
  const digest = hash(headKey, statusKey, refsKey, stashOut.stdout, remoteOut.stdout, [...busy].join('\n'), protect.join('\n'),
    refs.map((r) => `${r.ref} ${r.upstream}`).join('\n'))

  return {
    status, head, upstream: readUpstream(status, head, byRef), operation, entries, fingerprints, refs, broken, stashes, remotes, protect, shallow,
    branches: refs.filter((r) => r.ref.startsWith('refs/heads/')).map((r) => ({
      ref: r.ref, name: r.ref.slice(11), oid: r.oid, time: r.time,
      ...(r.upstream ? { upstream: shortRemote(r.upstream), upstreamGone: !byRef.has(r.upstream) } : {}),
      ...(busy.has(r.ref) ? { busyWorktree: true } : {}),
      ...(guards.has(r.ref.slice(11)) ? { guard: guards.why(r.ref.slice(11))! } : {})
    })),
    remoteBranches: refs.filter((r) => r.ref.startsWith('refs/remotes/') && !r.symref).map((r) => {
      const name = r.ref.slice(13)
      const remote = remotes.map((x) => x.name).filter((n) => name.startsWith(`${n}/`)).sort((a, b) => b.length - a.length)[0]
        ?? name.slice(0, Math.max(0, name.indexOf('/')))
      return { ref: r.ref, name: remote ? name.slice(remote.length + 1) : name, remote, oid: r.oid, time: r.time }
    }),
    // En un tag anotado se usa el objeto pelado; si no llega a un commit, no tiene fila en el grafo.
    tags: refs.filter((r) => r.ref.startsWith('refs/tags/') && (r.peeledType || r.type) === 'commit').map((r) => ({
      ref: r.ref, name: r.ref.slice(10), oid: r.peeled || r.oid, annotated: r.type === 'tag'
    })),
    headKey, indexKey, statusKey, refsKey, digest
  }
}

const shortRemote = (ref: string): string => ref.replace(/^refs\/(remotes|heads)\//, '')

/** Rama remota que sigue una rama local cualquiera, esté activa o no. */
export function upstreamOf(own: RawRef | undefined, known: (ref: string) => boolean): Upstream | null {
  if (!own?.upstream) return null
  return { name: shortRemote(own.upstream), ref: own.upstream, remote: own.upstreamRemote, remoteRef: own.upstreamRemoteRef, gone: !known(own.upstream) }
}
function readUpstream(status: StatusResult, head: Head, refs: Map<string, RawRef>): Upstream | null {
  const upstream = head.kind === 'branch' ? upstreamOf(refs.get(head.ref), (ref) => refs.has(ref)) : null
  return upstream && {
    ...upstream,
    ...(status.ahead === null ? {} : { ahead: status.ahead }),
    ...(status.behind === null ? {} : { behind: status.behind })
  }
}

export function parseRemotes(text: string): RemoteInfo[] {
  const out = new Map<string, string>()
  for (const line of text.split('\n')) {
    const match = /^([^\t]+)\t(.*) \((fetch|push)\)(?: \[.*\])?$/.exec(line)
    if (match && !out.has(match[1]!)) out.set(match[1]!, redactSecrets(match[2]!))
  }
  return [...out].map(([name, url]) => ({ name, url }))
}

const GITLINK = '160000'

/** Motivo por el que una fila solo se puede inspeccionar, o undefined si se puede preparar o retirar. */
export function lockReason(e: StatusEntry): string | undefined {
  if (!e.exact) return 'El nombre no es UTF-8 válido. Trama lo muestra, pero no lo modifica.'
  if (e.type === 'unmerged') return 'Tiene un conflicto pendiente. Ábrelo para resolverlo.'
  if (e.sub.startsWith('S') || [e.modeHead, e.modeIndex, e.modeWorktree].includes(GITLINK))
    return 'Es un submódulo. Trama v1 lo muestra, pero no lo administra.'
  return undefined
}

export function isGitlinkStaged(e: StatusEntry): boolean {
  return e.x !== '.' && e.type !== 'untracked' && (e.modeIndex === GITLINK || e.modeHead === GITLINK)
}

/** Lo que se puede terminar y abortar desde Trama. Lo demás se enseña y se deja a Git. */
export const isPending = (operation: OperationKind | null): operation is PendingKind => operation === 'merge' || operation === 'revert'

/** Van commit a commit. Se continúan, se omite uno o se abortan. */
export const isSequence = (operation: OperationKind | null): operation is SequenceKind => operation === 'rebase' || operation === 'cherry-pick' || operation === 'sequencer'

export const OPERATION_LABEL: Record<OperationKind, string> = {
  merge: 'una fusión', rebase: 'un rebase', 'cherry-pick': 'un cherry-pick', revert: 'un revert',
  bisect: 'un bisect', sequencer: 'una serie de reversiones', am: 'una aplicación de parches (git am)'
}

/** Motivo global por el que no se permiten escrituras, o null. */
export function blockedReason(state: RepoState): string | null {
  const conflicts = state.status.entries.filter((e) => e.type === 'unmerged').length
  if (isPending(state.operation)) {
    const what = state.operation === 'merge' ? 'una fusión' : 'una reversión'
    return conflicts > 0
      ? `Hay ${what} en curso con ${conflicts === 1 ? 'un archivo' : `${conflicts} archivos`} por resolver. Hasta terminarla no se puede hacer nada más en este repositorio.`
      : `Hay ${what} en curso y todo está resuelto. Revisa lo preparado y termínala; hasta entonces no se puede hacer nada más en este repositorio.`
  }
  if (isSequence(state.operation)) {
    const what = `Hay ${OPERATION_LABEL[state.operation]} en curso`
    return conflicts > 0 ? `${what} con ${conflicts === 1 ? 'un archivo' : `${conflicts} archivos`} por resolver. Resuélvelo y continúa, omite el commit o aborta. Hasta entonces no se puede hacer nada más en este repositorio.`
      : `${what}. Continúa o aborta desde Cambios; hasta entonces no se puede hacer nada más en este repositorio.`
  }
  if (conflicts > 0)
    return `Hay ${conflicts === 1 ? 'un archivo' : `${conflicts} archivos`} con conflictos. ${conflicts === 1 ? 'Resuélvelo' : 'Resuélvelos'} en tu editor y ${state.operation ? `termina ${OPERATION_LABEL[state.operation].replace(/^una? /, (m) => (m === 'una ' ? 'la ' : 'el '))} con Git` : 'márcalo con git add'}. Mientras tanto, Trama solo muestra.`
  if (state.operation)
    return `Hay ${OPERATION_LABEL[state.operation]} en curso. Termínala o cancélala con Git para volver a escribir desde Trama.`
  return null
}

export function toSnapshot(
  repo: Repo, repoId: string, generation: number, state: RepoState, idFor: (key: string) => string, lastFetch: number | null
): RepoSnapshot {
  let staged = 0, unstaged = 0, untracked = 0, conflicts = 0
  const paths = new Set(state.status.entries.filter((e) => e.type !== 'ignored').map((e) => entryKey(e).slice(1))).size
  const files: FileRow[] = state.status.entries.filter((e) => e.type !== 'ignored').map((e) => {
    const isUntracked = e.type === 'untracked'
    if (e.type === 'unmerged') conflicts++
    else if (isUntracked) untracked++
    else {
      if (e.x !== '.') staged++
      if (e.y !== '.') unstaged++
    }
    const locked = lockReason(e)
    const key = entryKey(e)
    return {
      id: idFor(key),
      path: e.path,
      ...(e.origPath === null ? {} : { origPath: e.origPath }),
      kind: isUntracked ? 'untracked' : e.type === 'unmerged' ? 'unmerged' : e.type === 'renamed' ? (e.score.startsWith('C') ? 'copied' : 'renamed') : 'tracked',
      index: isUntracked ? '.' : e.x,
      worktree: e.y,
      submodule: e.sub.startsWith('S'),
      intentToAdd: e.x === '.' && e.y === 'A',
      ...(locked ? { locked } : {}),
      ...(state.entries.has(twinKey(key)) ? { twin: true } : {}),
      indexKey: hash(state.status.oid ?? '', indexPart(e), e.origPath ?? '').slice(0, 22),
      worktreeKey: hash(e.oidIndex, e.modeIndex, state.fingerprints.get(key) ?? '').slice(0, 22)
    }
  })
  return {
    repoId, generation, name: repo.name, path: repo.root, head: state.head, upstream: state.upstream, operation: state.operation,
    files, counts: { paths, staged, unstaged, untracked, conflicts },
    branches: state.branches, remoteBranches: state.remoteBranches, tags: state.tags, stashes: state.stashes, remotes: state.remotes,
    protect: state.protect, broken: state.broken, refsKey: state.refsKey, shallow: state.shallow.length > 0, partialClone: repo.partialClone, linkedWorktree: repo.linkedWorktree,
    lastFetch, blocked: blockedReason(state)
  }
}
