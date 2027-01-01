import { lstat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { StashFile, StashScope, StashUse, StashView } from '../../shared/types'
import { AppError } from './app-error'
import { assertClean } from './branches'
import { validateBranchName } from './branches'
import { classifyFailure } from './classify'
import { compareFiles, mergeTrees, withScratch } from './compare'
import { emptyTree } from './diff'
import { newFileReason } from './discard'
import type { GitRunner } from './exec'
import { IndexDraft, readBase, writeIndexEntries } from './index-file'
import { applySelectedHunks, blobOid, touchedPaths } from './index-ops'
import { collisions, ignoredStop, treeChanges } from './merge'
import { applyHunks, buildPartialPatch, type PatchFile } from './parse-patch'
import type { StatusEntry } from './parse-status'
import { savePoint, type RecoveryEntry, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { entryKey, fingerprint, lockReason, readState, type RepoState } from './state'

/**
 * Stash por partes. `git stash push -- archivo` guarda también lo preparado de los demás, así que al recuperarlo lo
 * mezclaría: aquí la entrada se construye con lo elegido y nada más, con la misma forma que las de Git, y cualquier otro
 * programa la puede usar. Primero se guarda y se comprueba; después, y no antes, se retira del disco.
 */
const NUL = Buffer.from([0])
const joined = (paths: Buffer[]): Buffer => Buffer.concat(paths.flatMap((p) => [p, NUL]))
const line = (b: Buffer): string => b.toString('utf8').trim()
const where = (state: RepoState): string => state.status.branch ?? '(sin rama)'

interface Fill { index: (d: IndexDraft) => Promise<void>; disk: (d: IndexDraft) => Promise<void>; fresh: StatusEntry[] }

async function identity(runner: GitRunner, repo: Repo): Promise<Record<string, string>> {
  const known = await runner.run({ cwd: repo.root, quiet: true, args: ['var', 'GIT_COMMITTER_IDENT'] })
  return known.code === 0 ? {} : { GIT_AUTHOR_NAME: 'git', GIT_AUTHOR_EMAIL: 'git@stash', GIT_COMMITTER_NAME: 'git', GIT_COMMITTER_EMAIL: 'git@stash' }
}

/** Arma los commits de la entrada sobre un índice privado, sin guardarla en ningún sitio. `fill` pone en él cada versión. */
async function build(runner: GitRunner, repo: Repo, state: RepoState, title: string, fill: Fill): Promise<string> {
  const head = state.status.oid!
  const draft = await IndexDraft.ofCommit(runner, repo, await readBase(repo), head)
  const who = await identity(runner, repo)
  const run = async (args: string[], stdin?: Buffer, env: Record<string, string> = draft.env): Promise<string> => {
    const r = await runner.run({ cwd: repo.root, kind: 'write', args, env: { ...env, ...who }, ...(stdin ? { stdin } : {}) })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido guardar el stash. No se ha tocado ningún archivo.')
    return line(r.stdout)
  }
  try {
    await fill.index(draft)
    const index = await run(['commit-tree', '-p', head, '-m', `index on ${where(state)}: ${title}`, await run(['write-tree'])])
    await fill.disk(draft)
    const tree = await run(['write-tree'])
    let extra: string | null = null
    if (fill.fresh.length > 0) {
      await run(['read-tree', '--empty'])
      await run(['update-index', '-z', '--add', '--stdin'], joined(fill.fresh.map((e) => e.pathBytes)))
      extra = await run(['commit-tree', '-m', `untracked files on ${where(state)}: ${title}`, await run(['write-tree'])])
    }
    const message = `On ${where(state)}: ${title}`
    const oid = await run(['commit-tree', '-p', head, '-p', index, ...(extra ? ['-p', extra] : []), '-m', message, tree])
    // Un editor puede haber guardado mientras tanto: entonces lo del disco no es lo que se ha metido.
    await unmoved(repo, state, fill.fresh)
    return oid
  } finally {
    await draft.dispose()
  }
}
async function store(runner: GitRunner, repo: Repo, state: RepoState, title: string, fill: Fill): Promise<string> {
  const oid = await build(runner, repo, state, title, fill)
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['stash', 'store', '--quiet', '-m', `On ${where(state)}: ${title}`, oid] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido guardar el stash. No se ha tocado ningún archivo.')
  if (!(await readState(runner, repo)).stashes.some((s) => s.oid === oid)) throw new AppError('RESULT_UNKNOWN', 'Git no ha guardado la entrada de stash. No se ha tocado ningún archivo.')
  return oid
}
async function unmoved(repo: Repo, state: RepoState, entries: StatusEntry[]): Promise<void> {
  for (const e of entries) if (e.y !== '.' && (await fingerprint(repo.root, e.pathBytes)) !== state.fingerprints.get(entryKey(e))) throw new AppError('STALE_STATE', `${e.path} ha cambiado en el disco justo ahora. No se ha guardado ni retirado nada: revísalo y repite.`)
}

const named = (title: string): string => {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(title)) throw new AppError('BAD_REQUEST', 'El título tiene que caber en una línea.')
  return title.trim() || 'cambios apartados'
}

/** Más que esto no se copia sin preguntar: la base de objetos del repositorio crecería de golpe. */
const MAX_COPY = 200 * 1024 * 1024
/**
 * Copia de lo que se va a descartar, con la forma de un stash para que se recupere igual, pero guardada solo en un punto de
 * recuperación: no ensucia la lista. null si no hay nada que copiar, porque lo que falta del disco ya está en el índice.
 */
export async function saveDiscarded(runner: GitRunner, repo: Repo, journal: RecoveryJournal, state: RepoState, entries: StatusEntry[]): Promise<RecoveryEntry | null> {
  const loose = entries.filter((e) => e.type !== 'untracked' && e.type !== 'ignored' && e.y !== '.' && e.y !== 'D' && !(e.x === '.' && e.y === 'A') && !lockReason(e))
  if (loose.length === 0) return null
  const fail = (why: string, cause?: unknown): AppError => new AppError('NO_BACKUP', `No se ha podido guardar una copia, así que no se ha descartado nada. ${why}`, cause === undefined ? {} : { cause, ...(cause instanceof AppError && cause.detail ? { detail: cause.detail } : {}) })
  if (state.status.oid === null) throw fail('El repositorio todavía no tiene ningún commit del que colgarla.')
  const sizes = await Promise.all(loose.map((e) => lstat(join(repo.root, e.path)).then((s) => s.size, () => 0)))
  const total = sizes.reduce((a, b) => a + b, 0)
  if (total > MAX_COPY) throw fail(`Ocupan ${Math.round(total / 1048576)} MiB.`)
  const title = `Descartado: ${loose[0]!.path.split('/').at(-1)!.replace(/\p{Cc}/gu, '?')}${loose.length > 1 ? ` y ${loose.length - 1} más` : ''}`
  try {
    const real = await IndexDraft.open(runner, repo, await readBase(repo))
    const staged = await real.entries(touchedPaths(loose)).finally(() => real.dispose())
    const oid = await build(runner, repo, state, title, {
      index: (d) => (staged.length > 0 ? writeIndexEntries(runner, repo, d, staged) : Promise.resolve()),
      disk: async (d) => {
        const r = await runner.run({ cwd: repo.root, kind: 'write', env: d.env, args: ['update-index', '-z', '--add', '--remove', '--stdin'], stdin: joined(loose.map((e) => e.pathBytes)) })
        if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer los archivos.')
      },
      fresh: []
    })
    await unmoved(repo, state, loose)
    return await savePoint(runner, repo, journal, { operation: 'discard', branch: title, before: oid })
  } catch (error) {
    if (error instanceof AppError && error.code === 'STALE_STATE') throw error
    throw fail(error instanceof Error ? error.message : '', error)
  }
}

/** `all`: lo preparado y lo que no. `disk`: solo lo que falta por preparar, y el índice se queda como está. */
export async function saveStashFiles(runner: GitRunner, repo: Repo, state: RepoState, entries: StatusEntry[], scope: StashScope, title: string): Promise<string> {
  if (state.status.oid === null) throw new AppError('NO_COMMITS', 'Hace falta al menos un commit para guardar un stash.')
  if (entries.length === 0) throw new AppError('NOTHING_SELECTED', 'Elige al menos un archivo.')
  const fresh = entries.filter((e) => e.type === 'untracked')
  const tracked = entries.filter((e) => e.type !== 'untracked' && (scope === 'all' || e.y !== '.'))
  for (const e of entries) {
    const reason = e.type === 'untracked' ? newFileReason(state, e) : lockReason(e) ?? (e.x === '.' && e.y === 'A' ? 'Es un alta pendiente: prepárala o quítala antes.' : null)
    if (reason) throw new AppError('UNSUPPORTED_FILE', `${e.path}: ${reason}`)
  }
  for (const e of fresh) if ((await lstat(join(repo.root, e.path)).catch(() => null))?.isDirectory()) throw new AppError('UNSUPPORTED_FILE', `${e.path} es una carpeta con su propio repositorio.`)
  if (fresh.length + tracked.length === 0) throw new AppError('NOTHING_TO_STASH', 'Esos archivos no tienen nada sin preparar.')
  const paths = touchedPaths(tracked)
  const real = await IndexDraft.open(runner, repo, await readBase(repo))
  const staged = await real.entries(paths).finally(() => real.dispose())
  const oid = await store(runner, repo, state, named(title), {
    index: (d) => (staged.length > 0 ? writeIndexEntries(runner, repo, d, staged) : Promise.resolve()),
    disk: async (d) => {
      const loose = tracked.filter((e) => e.y !== '.')
      if (loose.length === 0) return
      const r = await runner.run({ cwd: repo.root, kind: 'write', env: d.env, args: ['update-index', '-z', '--add', '--remove', '--stdin'], stdin: joined(loose.map((e) => e.pathBytes)) })
      if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer los archivos. No se ha tocado ninguno.')
    },
    fresh
  })
  await unmoved(repo, state, [...tracked, ...fresh])
  const kept = ` Está guardado en el stash, así que no se ha perdido nada.`
  if (paths.length > 0) {
    const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['restore', ...(scope === 'all' ? [`--source=${state.status.oid}`, '--staged'] : []), '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], stdin: joined(scope === 'all' ? paths : tracked.map((e) => e.pathBytes)) })
    if (r.code !== 0) { const e = classifyFailure(r, 'Git no ha podido retirar los cambios del disco.'); throw new AppError(e.code, e.message + kept, { cause: e, ...(e.detail ? { detail: e.detail } : {}) }) }
  }
  for (const e of fresh) await unlink(join(repo.root, e.path)).catch((cause: unknown) => { throw new AppError('PERMISSION_DENIED', `No se ha podido retirar ${e.path} del disco.${kept}`, { cause }) })
  return oid
}

/** Aparta unos bloques o unas líneas sin preparar de un archivo. Lo demás, y lo preparado, sigue en su sitio. */
export async function saveStashHunks(runner: GitRunner, repo: Repo, state: RepoState, entry: StatusEntry, whole: PatchFile, narrowed: PatchFile, selected: number[], undo: PatchFile, title: string): Promise<string> {
  if (state.status.oid === null) throw new AppError('NO_COMMITS', 'Hace falta al menos un commit para guardar un stash.')
  const real = await IndexDraft.open(runner, repo, await readBase(repo))
  const [staged] = await real.entries([entry.pathBytes]).finally(() => real.dispose())
  const blob = await runner.run({ cwd: repo.root, quiet: true, args: ['cat-file', 'blob', staged!.oid], limits: { maxBytes: 64 * 1024 * 1024 } })
  if (blob.code !== 0 || blob.limit) throw classifyFailure(blob, 'Git no ha podido leer la versión preparada.')
  const disk = applyHunks(blob.stdout, whole, whole.hunks.map((h) => h.index), 'forward')
  const expected = blobOid(repo, applyHunks(disk, undo, selected, 'reverse'))
  const oid = await store(runner, repo, state, named(title), {
    index: (d) => writeIndexEntries(runner, repo, d, [staged!]),
    disk: (d) => applySelectedHunks(runner, repo, d, entry, narrowed, selected, 'forward'), fresh: []
  })
  await unmoved(repo, state, [entry])
  const r = await runner.run({ cwd: repo.root, kind: 'write', stdin: buildPartialPatch(undo, selected, 'reverse'), args: ['apply', '--reverse', '--whitespace=nowarn', '-'] })
  const now = r.code === 0 ? await runner.run({ cwd: repo.root, quiet: true, args: ['hash-object', '--', entry.path] }) : null
  if (!now || line(now.stdout) !== expected) throw new AppError('RESULT_UNKNOWN', 'Las líneas están guardadas en el stash, pero el archivo del disco no ha quedado como se esperaba. Revísalo.', { ...(r.stderr.trim() ? { detail: r.stderr.trim().slice(0, 2000) } : {}) })
  return oid
}

// ── Mirar y recuperar ──────────────────────────────────────────────────────

interface Parts { base: string; index: string; fresh: string | null }
async function partsOf(runner: GitRunner, repo: Repo, state: RepoState, oid: string): Promise<Parts> {
  if (!state.stashes.some((s) => s.oid === oid)) throw new AppError('NOT_FOUND', 'Ese stash ya no está en la lista.')
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--no-walk', '--parents', oid, '--'] })
  const [, base, index, fresh] = line(r.stdout).split(' ')
  if (!base || !index) throw new AppError('STASH_UNSUPPORTED', 'Esa entrada no tiene la forma de un stash de Git.')
  return { base, index, fresh: fresh ?? null }
}
const same = async (runner: GitRunner, repo: Repo, a: string, b: string): Promise<boolean> => (await runner.run({ cwd: repo.root, quiet: true, args: ['diff-tree', '--quiet', a, b, '--'] })).code === 0

export interface StashRecord { plan: StashView; createdAt: number; headKey: string; statusKey: string; parts: Parts; from: string }

/**
 * Qué lleva una entrada y qué se puede traer al árbol de ahora, archivo a archivo. Se calcula una fusión de tres versiones
 * con lo que hay hoy en el disco, incluidos los cambios sin confirmar. El índice no interviene.
 */
export async function viewStash(runner: GitRunner, repo: Repo, state: RepoState, oid: string, use: StashUse | null, planId: string, signal: AbortSignal): Promise<StashRecord> {
  const entry = state.stashes.find((s) => s.oid === oid)
  const parts = await partsOf(runner, repo, state, oid)
  const split = !(await same(runner, repo, parts.base, parts.index))
  return current(runner, repo, state, async (tree, env) => {
    // Si lo que estaba preparado ya está aquí, lo que falta por traer es el resto.
    const there = split && (await mergeTrees(runner, repo, env, tree, parts.index, signal, parts.base)).tree === tree
    const mode: StashUse = use ?? (there ? 'disk' : 'all')
    const from = mode === 'disk' ? parts.index : parts.base
    const [listed, fresh, merged] = await Promise.all([
      compareFiles(runner, repo, from, oid, signal), parts.fresh ? compareFiles(runner, repo, emptyTree(repo), parts.fresh, signal) : null, mergeTrees(runner, repo, env, tree, oid, signal, from)
    ])
    const clash = new Set(merged.paths)
    const files: StashFile[] = []
    const busy = new Set(state.status.entries.filter((e) => e.type === 'untracked').map((e) => e.path))
    for (const f of listed.files) {
      const problem = clash.has(f.path) || (f.origPath !== undefined && clash.has(f.origPath)) ? 'Choca con lo que hay ahora en ese archivo.' : f.status === 'A' && busy.has(f.path) ? 'Ya hay un archivo nuevo con ese nombre.' : null
      files.push({ ...f, fresh: false, problem })
    }
    for (const f of fresh?.files ?? []) files.push({ ...f, fresh: true, problem: (await lstat(join(repo.root, f.path)).catch(() => null)) ? 'Ya hay un archivo con ese nombre.' : null })
    const blocked = state.operation ? 'Hay una operación a medias. Termínala antes de traer nada.' : state.status.entries.some((e) => e.type === 'unmerged') ? 'Hay archivos en conflicto.' : null
    const plan: StashView = { planId: blocked ? null : planId, oid, title: entry!.title, time: entry!.time, base: parts.base, from, fresh: parts.fresh, use: mode, split, files, stop: blocked, here: await at(runner, repo, state, parts.base) }
    return { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, parts, from }
  })
}
const at = async (runner: GitRunner, repo: Repo, state: RepoState, base: string): Promise<StashView['here']> => {
  if (state.status.oid === base) return 'same'
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['merge-base', '--is-ancestor', base, 'HEAD'] })
  return r.code === 0 ? 'later' : 'elsewhere'
}

/** El disco de ahora como un árbol, en un almacén aparte: lo seguido, con sus cambios sin confirmar. */
async function current<T>(runner: GitRunner, repo: Repo, state: RepoState, task: (tree: string, env: Record<string, string>) => Promise<T>): Promise<T> {
  return withScratch(repo, async (store) => {
    const draft = await IndexDraft.open(runner, repo, await readBase(repo))
    try {
      const env = { ...draft.env, ...store }
      const loose = state.status.entries.filter((e) => e.type !== 'untracked' && e.type !== 'unmerged' && e.y !== '.' && lockReason(e) === undefined)
      if (loose.length > 0) {
        const r = await runner.run({ cwd: repo.root, kind: 'write', env, args: ['update-index', '-z', '--add', '--remove', '--stdin'], stdin: joined(loose.map((e) => e.pathBytes)) })
        if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer los archivos del disco.')
      }
      const tree = await runner.run({ cwd: repo.root, kind: 'write', env, args: ['write-tree'] })
      if (tree.code !== 0) throw classifyFailure(tree, 'Git no ha podido calcular cómo está el disco.')
      return await task(line(tree.stdout), store)
    } finally {
      await draft.dispose()
    }
  })
}

/** Trae al disco los archivos elegidos, todos o ninguno. No prepara nada y la entrada se conserva siempre. */
export async function applyStashFiles(runner: GitRunner, repo: Repo, record: StashRecord, paths: string[]): Promise<{ count: number }> {
  const chosen = [...new Set(paths)].map((p) => record.plan.files.find((f) => f.path === p))
  if (chosen.length === 0 || chosen.some((f) => !f || f.problem !== null)) throw new AppError('BAD_REQUEST', 'Alguno de esos archivos no se puede traer.')
  const files = chosen as StashFile[]
  const state = await readState(runner, repo)
  if (state.headKey !== record.headKey || state.statusKey !== record.statusKey) throw new AppError('STALE_STATE', 'Los archivos han cambiado desde que lo revisaste. No se ha traído nada: míralo otra vez.')
  const lost = await collisions(runner, repo, files.filter((f) => f.status === 'A').map((f) => Buffer.from(f.path, 'utf8')))
  if (lost.length > 0) throw new AppError('IGNORED_COLLISION', ignoredStop(lost, 'el stash').text, { detail: lost.slice(0, 200).join('\n') })
  const patch = await current(runner, repo, state, async (tree, env) => {
    const merged = await mergeTrees(runner, repo, env, tree, record.plan.oid, undefined, record.from)
    const diff = async (from: string, to: string, list: StashFile[]): Promise<Buffer> => {
      if (list.length === 0) return Buffer.alloc(0)
      const r = await runner.run({ cwd: repo.root, env, args: ['diff', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', from, to, '--', ...list.flatMap((f) => [f.path, ...(f.origPath ? [f.origPath] : [])])] })
      if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido calcular lo que hay que traer.')
      return r.stdout
    }
    return Buffer.concat([await diff(tree, merged.tree, files.filter((f) => !f.fresh)), ...(record.parts.fresh ? [await diff(emptyTree(repo), record.parts.fresh, files.filter((f) => f.fresh))] : [])])
  })
  if (patch.length === 0) return { count: 0 }
  const r = await runner.run({ cwd: repo.root, kind: 'write', stdin: patch, args: ['apply', '--whitespace=nowarn', '-'] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido escribir los archivos. No se ha traído ninguno, y el stash sigue en la lista.')
  return { count: files.length }
}

/** Una rama en el commit donde se guardó, con todo como estaba: preparado, sin preparar y archivos nuevos. */
export async function branchStash(runner: GitRunner, repo: Repo, state: RepoState, oid: string, name: string): Promise<void> {
  const parts = await partsOf(runner, repo, state, oid)
  assertClean(state, 'cambiar a la rama del stash')
  await validateBranchName(runner, repo, state, name)
  const arriving = [...(state.status.oid ? (await treeChanges(runner, repo, state.status.oid, parts.base)).added : []), ...(await treeChanges(runner, repo, parts.base, oid)).added, ...(parts.fresh ? (await treeChanges(runner, repo, emptyTree(repo), parts.fresh)).added : [])]
  const lost = await collisions(runner, repo, arriving)
  if (lost.length > 0) throw new AppError('IGNORED_COLLISION', ignoredStop(lost, 'el stash').text, { detail: lost.slice(0, 200).join('\n') })
  const made = await runner.run({ cwd: repo.root, kind: 'write', args: ['switch', '--no-guess', '--no-track', '--no-overwrite-ignore', '--no-recurse-submodules', '-c', name, parts.base] })
  if (made.code !== 0) throw classifyFailure(made, 'Git no ha podido crear la rama.')
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['stash', 'apply', '--index', oid] })
  if (r.code !== 0) { const e = classifyFailure(r, 'Git no ha podido aplicar el stash.'); throw new AppError('RESULT_UNKNOWN', `La rama ${name} está creada y ya estás en ella, pero el stash no se ha podido aplicar entero. Sigue en la lista.`, { cause: e, ...(e.detail ? { detail: e.detail } : {}) }) }
}

/** Quita una entrada de la lista. Se queda en Puntos de recuperación, y de ahí puede volver. */
export async function dropStash(runner: GitRunner, repo: Repo, journal: RecoveryJournal, state: RepoState, oid: string): Promise<{ pointId: string }> {
  const entry = state.stashes.find((s) => s.oid === oid)
  if (!entry) throw new AppError('NOT_FOUND', 'Ese stash ya no está en la lista.')
  const point = await savePoint(runner, repo, journal, { operation: 'stash', branch: entry.title, before: oid })
  const before = (await readState(runner, repo)).stashes
  const at = before.findIndex((s) => s.oid === oid)
  if (at < 0) throw new AppError('STALE_STATE', 'Otro programa ha quitado ese stash mientras tanto.')
  // Git las nombra por su posición, no por su identidad. Se comprueba después que la que falta es la que se pidió.
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['stash', 'drop', '--quiet', `stash@{${at}}`] })
  const after = new Set((await readState(runner, repo)).stashes.map((s) => s.oid))
  const wrong = before.filter((s) => s.oid !== oid && !after.has(s.oid))
  for (const s of wrong) await runner.run({ cwd: repo.root, kind: 'write', args: ['stash', 'store', '--quiet', '-m', s.title, s.oid] })
  if (wrong.length > 0) throw new AppError('STALE_STATE', 'Otro programa ha cambiado la lista de stashes a la vez. No se ha quitado ninguno, aunque pueden haber cambiado de orden.')
  if (r.code !== 0 || after.has(oid)) throw classifyFailure(r, 'Git no ha podido quitar el stash. Sigue en la lista.')
  return { pointId: point.id }
}
export async function restoreStash(runner: GitRunner, repo: Repo, state: RepoState, oid: string, title: string): Promise<void> {
  if (state.stashes.some((s) => s.oid === oid)) throw new AppError('REF_EXISTS', 'Ese stash ya está en la lista.')
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['stash', 'store', '--quiet', '-m', title, oid] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido volver a guardar el stash.')
}
