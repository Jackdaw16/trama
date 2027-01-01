import { existsSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { CommitOutcome, PendingKind } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitResult, GitRunner } from './exec'
import { holdHead } from './head-hold'
import { stagedDeletions, type IndexDraft } from './index-file'
import { amendedInto, astray, contains } from './landing'
import { splitNul } from './nul-split'
import { safeDetail } from './redact'
import type { StatusEntry } from './parse-status'
import type { Repo } from './repo'
import { isGitlinkStaged, type RepoState } from './state'

export function hasHook(repo: Repo, names: string[]): boolean {
  if (!existsSync(repo.hooksDir)) return false
  try {
    const present = new Set(readdirSync(repo.hooksDir))
    return names.some((n) => present.has(n))
  } catch {
    return false
  }
}

const RAW = ['--raw', '-r', '-z', '--no-renames', '--no-abbrev', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative']

/** Lo que entrará en el commit, comparable con lo que haya en el commit ya creado. */
async function stagedRaw(runner: GitRunner, repo: Repo, draft: IndexDraft): Promise<Buffer> {
  const r = await runner.run({ cwd: repo.root, args: ['diff', '--cached', ...RAW.filter((a) => a !== '-r'), '--'], quiet: true, env: draft.env })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer el índice.')
  return r.stdout
}

const stale = (): AppError => new AppError('STALE_STATE', 'Otro programa ha cambiado lo preparado mientras confirmabas. No se ha creado ningún commit y su cambio sigue en el índice; revísalo y repite.')

/** Compara ruta a ruta lo que hay en el borrador con lo que se le enseñó al usuario: modo y blob, o ausencia. */
function assertReviewed(raw: Buffer, staged: StatusEntry[]): void {
  const seen = new Map<string, string>()
  for (const e of staged) {
    seen.set(e.pathBytes.toString('latin1'), e.x === 'D' ? 'D' : `${e.modeIndex} ${e.oidIndex}`)
    if (e.x === 'R' && e.origBytes) seen.set(e.origBytes.toString('latin1'), 'D')
  }
  const records = splitNul(raw)
  for (let i = 0; i + 1 < records.length; i += 2) {
    const [, mode, , oid, status] = records[i]!.toString('latin1').split(' ')
    const path = records[i + 1]!.toString('latin1')
    if (seen.get(path) !== (status === 'D' ? 'D' : `${mode} ${oid}`)) throw stale()
    seen.delete(path)
  }
  if (seen.size > 0) throw stale()
}

/** Bastan milisegundos para que Git lea HEAD. El tope solo cuenta si algo va muy mal, y queda por debajo de lo que Git espera. */
const HOLD_MAX = 5_000
const REF_WAIT = '15000'

/**
 * Ejecuta `git commit` con HEAD retenida hasta que Git la ha leído. Desde ahí es el propio Git quien exige que la rama
 * siga donde estaba, por mucho que tarden los hooks. La señal es su traza: Git lee HEAD antes que el índice.
 */
async function launch(runner: GitRunner, repo: Repo, draft: IndexDraft, options: string[], message: string, moves: string, release: () => Promise<void>): Promise<GitResult> {
  const trace = draft.scratch('traza')
  const config = [['core.filesRefLockTimeout', REF_WAIT], ['reftable.lockTimeout', REF_WAIT], ['maintenance.auto', 'false']] as const
  let over = false
  const running = runner.run({
    cwd: repo.root, kind: 'write', args: ['commit', ...options, '-F', '-'], stdin: Buffer.from(message, 'utf8'),
    env: {
      ...draft.env, GIT_TRACE2_PERF: trace, GIT_TRACE2_PERF_BRIEF: '1', GIT_TRACE_REFS: moves, GIT_CONFIG_COUNT: String(config.length),
      ...Object.fromEntries(config.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]]))
    }
  }).finally(() => { over = true })
  // El fallo, si lo hay, se recoge abajo: aquí solo se evita que quede sin atender mientras se vigila la traza.
  running.catch(() => undefined)
  try {
    for (const limit = Date.now() + HOLD_MAX; !over && Date.now() < limit; await new Promise((resolve) => setTimeout(resolve, 2)))
      if ((await readFile(trace, 'latin1').catch(() => '')).includes('do_read_index')) break
  } finally {
    await release()
  }
  return running
}

/**
 * Confirma exactamente lo que se revisó. Git trabaja sobre un borrador privado del índice, así que nada que otro
 * programa prepare entretanto puede entrar. Los hooks se ejecutan como siempre, sobre ese borrador: lo que añadan entra
 * en el commit, se avisa y después se lleva al índice real.
 * `pending`: la fusión o la reversión que este commit termina. `heads` son los otros padres, y al fusionar puede no haber
 * nada distinto de HEAD. `expected`: el árbol que se revisó, si calcularlo y confirmarlo son un solo paso; con otro, no se confirma.
 * `amend`: el commit nuevo ocupa el sitio del último, con sus mismos padres. Con `onlyMessage`, el borrador es `ofCommit`.
 */
export interface PendingCommit { kind: PendingKind; heads: string[]; unchanged: () => Promise<boolean>; expected?: string }
export interface AmendCommit { parents: string[]; onlyMessage: boolean }
export async function commit(
  runner: GitRunner, repo: Repo, state: RepoState, draft: IndexDraft, message: string, { pending, amend }: { pending?: PendingCommit; amend?: AmendCommit } = {}
): Promise<CommitOutcome> {
  if (message.trim() === '') throw new AppError('EMPTY_MESSAGE', 'Escribe un asunto antes de confirmar.')
  if (message.includes('\0')) throw new AppError('BAD_REQUEST', 'El mensaje contiene caracteres no permitidos.')
  if (state.head.kind === 'detached')
    throw new AppError('OPERATION_IN_PROGRESS', 'HEAD está separado de cualquier rama. Crea una rama antes de confirmar.')
  const staged = amend?.onlyMessage ? [] : state.status.entries.filter((e) => e.x !== '.' && e.type !== 'untracked')
  if (staged.length === 0 && pending?.kind === 'revert') throw new AppError('NOTHING_STAGED', 'Tal como está resuelto, la rama no cambia: no queda nada que revertir. Aborta la reversión.')
  if (staged.length === 0 && !pending && !amend) throw new AppError('NOTHING_STAGED', 'No hay cambios preparados.')
  const gitlink = staged.find(isGitlinkStaged)
  if (gitlink) throw new AppError('UNSUPPORTED_FILE', `${gitlink.path} es un submódulo preparado. Trama v1 no confirma submódulos; hazlo con Git.`)

  await draft.entries([])
  const expected = await stagedRaw(runner, repo, draft)
  assertReviewed(expected, staged)
  if (pending?.expected !== undefined) await beforePendingCommit(runner, repo, draft, pending.kind, pending.expected)
  const parent = state.status.oid
  // El reflog pertenece a toda la rama. Para reconocer un amend de nuestros hooks
  // necesitamos la traza privada de este commit, también cuando existe el reflog.
  const moves = draft.scratch('ramas')
  const release = await holdHead(runner, repo, state, draft.scratch('sin-hooks'))
  let result: GitResult
  try {
    // Última mirada, con la rama ya quieta. Lo que llegue después no se confirma: Git no lo ve.
    if (!(await draft.untouched())) throw stale()
    if (pending && !(await pending.unchanged())) throw new AppError('STALE_STATE', `${pending.kind === 'merge' ? 'La fusión' : 'La reversión'} ha cambiado o se ha cancelado desde otro programa. No se ha creado ningún commit.`)
    // Un commit vacío también puede tener una errata. Sin tocar el contenido, no lo vacía nadie.
    result = await launch(runner, repo, draft, amend ? ['--amend', ...(amend.onlyMessage ? ['--allow-empty'] : [])] : [], message, moves, release)
  } finally {
    await release()
  }
  if (result.code !== 0) {
    // Git conserva en el índice lo que un hook prepara antes de negarse. Aparte de lo preparado, no: ahí no se toca nada.
    if (!draft.apart) await draft.settle().catch(() => null)
    // Git ha exigido que la rama siguiera donde la leyó, y ya no estaba. Es la garantía funcionando, no un fallo del commit.
    if (/cannot lock ref .*(is at \S+ but expected|reference already exists|unable to resolve)/i.test(result.stderr) && (await readHead(runner, repo))?.oid !== parent)
      throw new AppError('STALE_STATE', 'Otro programa ha confirmado en esta rama mientras se creaba tu commit. El tuyo no se ha creado; revisa el estado y repite.', { detail: result.stderr.trim().slice(0, 2000) })
    const error = classifyFailure(result, 'Git no ha creado el commit.', true)
    if (error.code === 'GIT_FAILED' && hasHook(repo, ['pre-commit', 'prepare-commit-msg', 'commit-msg']))
      throw new AppError('HOOK_REJECTED', 'Un hook del repositorio ha rechazado el commit. El mensaje se conserva.', { ...(error.detail ? { detail: error.detail } : {}) })
    throw error
  }
  try {
    return await confirmLanding(runner, repo, draft, { branch: state.head.branch, before: parent, parents: amend?.parents ?? null, expected, heads: pending?.heads ?? [], message, moves, output: result.stdout.toString('utf8') })
  } catch (error) {
    // El commit ya existe. Que falle una lectura posterior no puede sonar a que no se ha creado.
    if (error instanceof AppError && error.code === 'RESULT_UNKNOWN') throw await withPending(runner, repo, error)
    throw new AppError('RESULT_UNKNOWN', `Git ha creado el commit, pero Trama no ha podido comprobar cómo ha quedado ${state.head.branch}. Mira el historial antes de repetir.`, { cause: error })
  } finally {
    void maintain(runner, repo)
  }
}

/** El resultado es el que se revisó. Y lo que hace `git merge` antes de confirmar: con `--no-commit` no lo hace nadie más. */
async function beforePendingCommit(runner: GitRunner, repo: Repo, draft: IndexDraft, kind: PendingKind, expected: string): Promise<void> {
  const what = kind === 'merge' ? 'la fusión' : 'la reversión'
  const tree = await runner.run({ cwd: repo.root, args: ['write-tree'], quiet: true, env: draft.env })
  if (tree.code !== 0) throw classifyFailure(tree, `Git no ha podido leer el resultado de ${what}.`)
  if (tree.stdout.toString('latin1').trim() !== expected)
    throw new AppError('STALE_STATE', `El resultado de ${what} no es el que se simuló: puede ser tu configuración de merge u otro programa. No se ha confirmado.`)
  if (kind !== 'merge') return
  const hook = await runner.run({ cwd: repo.root, kind: 'write', args: ['hook', 'run', '--ignore-missing', 'pre-merge-commit'], env: draft.env })
  if (hook.code === 0) return
  await draft.settle().catch(() => null)
  const detail = safeDetail(hook.stderr || hook.stdout.toString('utf8'))
  throw new AppError('HOOK_REJECTED', 'El hook pre-merge-commit ha rechazado la fusión.', { ...(detail ? { detail } : {}) })
}

/**
 * Lo que un hook preparó en el borrador, cuando no consta que HEAD lleve el commit. Solo se llevan al índice las rutas en
 * las que HEAD ya dice lo mismo que el borrador y nadie ha tocado: dejarlas atrás las convertiría en cambios preparados
 * que nadie ha pedido, como la baja de un archivo recién confirmado. No afirma de quién es el commit ni puede preparar nada.
 */
async function reconcile(runner: GitRunner, repo: Repo, draft: IndexDraft): Promise<void> {
  const r = await runner.run({ cwd: repo.root, quiet: true, env: draft.env, args: ['diff-index', '--cached', '--name-only', '--no-renames', '--no-relative', '-z', 'HEAD', '--'] })
  if (r.code === 0) await draft.settle(new Set(splitNul(r.stdout).map((p) => p.toString('latin1'))))
}

/** Ante un resultado incierto, lo que llevaría el commit si se repite sin mirar. */
async function withPending(runner: GitRunner, repo: Repo, error: AppError): Promise<AppError> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['diff', '--cached', '--name-status', '--no-renames', '--no-relative', '-z', '--'] }).catch(() => null)
  const parts = r?.code === 0 ? splitNul(r.stdout).map((p) => p.toString('utf8')) : []
  const pending = parts.filter((_, i) => i % 2 === 1).map((path, i) => `${{ A: 'añadiría', D: 'eliminaría' }[parts[i * 2]!] ?? 'cambiaría'} ${path}`)
  if (pending.length === 0) return error
  const some = pending.slice(0, 3).join(', ')
  return new AppError(error.code, `${error.message} Un commit nuevo ${some}${pending.length > 3 ? ` y ${pending.length - 3} más` : ''}.`, {
    detail: [error.detail, `Preparado ahora, y lo que haría un commit nuevo:\n${pending.map((p) => `  ${p}`).join('\n')}`].filter(Boolean).join('\n\n'), ...(error.commit ? { commit: error.commit } : {}), cause: error
  })
}

/** `before`: dónde estaba la rama. `parents`: los que tiene que conservar un commit que sustituye a otro; null si va encima. */
interface Launched { branch: string; before: string | null; parents: string[] | null; expected: Buffer; heads: string[]; message: string; moves: string; output: string }

/** Comprueba en las referencias que el commit recién creado está en la rama revisada, y qué lleva de verdad. */
async function confirmLanding(runner: GitRunner, repo: Repo, draft: IndexDraft, { branch, before, parents, expected, heads, message, moves, output }: Launched): Promise<CommitOutcome> {
  const ref = `refs/heads/${branch}`
  // De esta línea solo vale el OID. El nombre de rama que la acompaña es el de HEAD al imprimirla, no el de donde se escribió.
  const printed = /^\[.+? ([0-9a-f]{4,64})\] /.exec(output)?.[1]
  const own = await readCommit(runner, repo, printed ?? 'HEAD')
  const fits = (c: Commit | null): c is Commit => c !== null && c.oid !== before && (parents ? c.parents.join() === parents.join() : (c.parents[0] ?? null) === before && heads.every((h) => c.parents.includes(h)))
  if (!fits(own) || (printed && !own.oid.startsWith(printed))) {
    await reconcile(runner, repo, draft).catch(() => undefined)
    throw new AppError('RESULT_UNKNOWN', 'Git ha terminado sin error, pero no se encuentra el commit esperado: otro programa ha movido la rama a la vez. Mira el historial antes de repetir.', { ...(own && printed ? { commit: own.oid } : {}) })
  }

  let made = own
  let found = await contains(runner, repo, own.oid, ref)
  if (found === false) {
    const next = await amendedInto(own.oid, ref, moves)
    const amended = next ? await readCommit(runner, repo, next) : null
    if (fits(amended) && (await contains(runner, repo, amended.oid, ref))) { made = amended; found = true }
  }
  // El índice real es el de la rama que está puesta. Si no lleva este commit, lo que un hook preparó para él no pinta nada ahí.
  const here = await contains(runner, repo, made.oid, 'HEAD')
  let left: string[] | null = here === null ? null : []
  if (here) left = await draft.settle().catch(() => null)
  else await reconcile(runner, repo, draft).catch(() => undefined)
  if (!found) throw await astray(runner, repo, made.oid, branch, found)

  const actual = await runner.run({
    cwd: repo.root, quiet: true,
    args: ['diff-tree', ...(before === null ? ['--root', '--no-commit-id', ...RAW, made.oid] : ['--no-commit-id', ...RAW, before, made.oid]), '--']
  })
  const carried = new Set(splitNul(actual.stdout).filter((_, i) => i % 2 === 1).map((p) => p.toString('utf8')))
  const gone = await stagedDeletions(runner, repo, left ?? []).catch(() => new Set<string>())
  return {
    oid: made.oid, subject: made.subject, branch, contentChanged: actual.code !== 0 || !actual.stdout.equals(expected),
    aside: left && left.map((path) => ({ path, committed: carried.has(path), ...(gone.has(path) ? { deleted: true as const } : {}) })),
    ...(carries(made.body, message) ? {} : { messageChanged: true as const })
  }
}

/**
 * Lo que `git commit` hace al acabar, pero con el índice de verdad. Desde el borrador, la limpieza podría dar por
 * sobrante un contenido que solo está en el índice real.
 */
async function maintain(runner: GitRunner, repo: Repo): Promise<void> {
  try {
    const auto = await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--type=bool', '--default', 'true', '--get', 'maintenance.auto'] })
    if (auto.stdout.toString('latin1').trim() === 'true') await runner.run({ cwd: repo.root, quiet: true, kind: 'write', args: ['maintenance', 'run', '--auto', '--quiet', '--detach'] })
  } catch { /* El mantenimiento es una cortesía: no cambia el resultado del commit. */ }
}

/** Un hook puede añadir líneas o un prefijo. Lo que no puede faltar es lo que se escribió. */
function carries(body: string, message: string): boolean {
  let rest = body
  return message.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#')).every((l) => {
    const at = rest.indexOf(l)
    if (at >= 0) rest = rest.slice(at + l.length)
    return at >= 0
  })
}

interface Commit { oid: string; parents: string[]; subject: string; body: string }
async function readCommit(runner: GitRunner, repo: Repo, rev: string): Promise<Commit | null> {
  const r = await runner.run({ cwd: repo.root, args: ['log', '-1', '--no-show-signature', '--no-color', '--format=%H%x00%P%x00%s%x00%B', rev, '--'], quiet: true })
  if (r.code !== 0) return null
  const [oid, parents, subject, body] = r.stdout.toString('utf8').replace(/\n$/, '').split('\0')
  return { oid: oid!, parents: parents ? parents.split(' ') : [], subject: subject ?? '', body: body ?? '' }
}

export const readHead = (runner: GitRunner, repo: Repo): ReturnType<typeof readCommit> => readCommit(runner, repo, 'HEAD')
