import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RebaseOutcome, RebasePart, RebasePlan, RebaseStep, Series, SeriesCommit } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { compareFiles, replay, resolveEnd, withScratch, type Replayed } from './compare'
import { diffSimulated } from './diff'
import type { GitRunner } from './exec'
import { guardsOf } from './guards'
import { collisions, ignoredStop, treeChanges } from './merge'
import { splitNul } from './nul-split'
import { applyHunks, parsePatch } from './parse-patch'
import { dropUnused, savePoint, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { reviewSeries } from './rewrite'
import { readSequence } from './sequence'
import { blockedReason, readState, type RepoState } from './state'
import type { DiffDoc } from '../../shared/types'

/**
 * Ordenar los commits propios de una rama: cambiar el orden, el mensaje, unirlos, dividirlos o quitarlos, y apoyarlos en otro sitio. Lo
 * hace `git rebase -i` con la lista ya escrita, así que los hooks, la firma y las paradas son las de siempre. Antes se calcula cómo
 * quedaría todo sin tocar nada, y la punta de ahora se guarda.
 */
const MOST = 150
const LIST = 200
const text = (b: Buffer): string => b.toString('utf8')
const OPTIONS = ['-c', 'rebase.missingCommitsCheck=ignore']

/** Los commits que se podrían ordenar, del más antiguo al más reciente. `onto`: los que se volverían a apoyar allí. */
export async function readSeries(runner: GitRunner, repo: Repo, state: RepoState, { onto, from }: { onto: string | null; from: string | null }): Promise<Series> {
  const out: Series = { branch: null, head: null, base: null, onto: null, commits: [], stop: blockedReason(state), clipped: false }
  if (out.stop) return out
  if (state.head.kind !== 'branch') return { ...out, stop: 'HEAD no está en una rama con commits.' }
  const { branch, oid, ref } = state.head
  Object.assign(out, { branch, head: oid })
  const guard = guardsOf(state).why(branch)
  if (guard) return { ...out, stop: `${branch} ${guard}: Trama no cambia lo que ya está en ella.` }
  let limit: string[]
  if (onto) {
    const to = await resolveEnd(runner, repo, state, onto)
    out.onto = { oid: to.oid, label: to.label }
    limit = [to.oid]
  } else {
    // Lo que tiene alguien más, o podría tener: remotas, tags y las ramas protegidas.
    const guards = guardsOf(state)
    limit = [...state.refs.filter((r) => !r.symref && (/^refs\/(?:remotes|tags)\//.test(r.ref) || (r.ref.startsWith('refs/heads/') && r.ref !== ref && guards.has(r.ref.slice(11))))).map((r) => r.peeled || r.oid)]
  }
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '--first-parent', '-z', '--stdin', '--no-show-signature', '--no-notes', '--no-color', '--no-decorate', `--max-count=${MOST + 1}`, '--format=%H%x00%P%x00%an%x00%at%x00%B'], stdin: `${oid}\n${[...new Set(limit)].map((o) => `^${o}\n`).join('')}` })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer los commits de la rama.')
  const f = splitNul(r.stdout).map(text)
  const rows: (SeriesCommit & { parents: string[] })[] = []
  for (let i = 0; i + 4 < f.length; i += 5) rows.push({ oid: f[i]!, parents: f[i + 1]!.split(' ').filter(Boolean), author: f[i + 2]!, time: Number(f[i + 3]) || 0, message: f[i + 4]!.replace(/\n+$/, ''), fixes: null })
  const merge = rows.findIndex((c) => c.parents.length !== 1)
  if (merge === 0) return { ...out, stop: rows[0]!.parents.length === 0 ? 'Solo hay un commit, el primero de todos. Para cambiar su mensaje, corrígelo.' : 'El último commit es una fusión, y Trama no reescribe historias con fusiones.' }
  if (merge > 0 && onto) return { ...out, stop: rows[merge]!.parents.length === 0 ? 'No tienen ningún commit en común.' : 'Entre tus commits hay una fusión, y Trama no reescribe historias con fusiones. Fusiona en lugar de rehacer.' }
  const mine = rows.slice(0, merge < 0 ? MOST : merge)
  out.clipped = merge > 0 || rows.length > MOST
  if (mine.length === 0) return { ...out, stop: out.onto ? `${branch} no tiene ningún commit propio que apoyar en ${out.onto.label}.` : `Todos los commits de ${branch} están ya publicados o en una rama protegida. Para cambiarlos, añade otros encima.` }
  mine.reverse()
  out.base = mine[0]!.parents[0]!
  // `fixup! Asunto`: a cuál corrige, entre los anteriores de la lista.
  mine.forEach((c, i) => {
    const m = /^(?:fixup|squash|amend)! ((?:(?:fixup|squash|amend)! )*)(.+)/.exec(c.message)
    if (m) c.fixes = mine.slice(0, i).findLast((t) => !/^(?:fixup|squash|amend)! /.test(t.message) && (t.message.split('\n')[0] === m[2] || (/^[0-9a-f]{7,64}$/.test(m[2]!) && t.oid.startsWith(m[2]!))))?.oid ?? null
  })
  out.commits = mine.map(({ oid: id, author, time, message, fixes }) => ({ oid: id, author, time, message, fixes }))
  if (from && !mine.some((c) => c.oid === from)) out.stop = `Ese commit no se puede cambiar: ya está publicado, está en otra rama protegida o queda detrás de una fusión. Solo se ordenan los que van después.`
  return out
}

export interface RebaseRecord {
  plan: RebasePlan
  createdAt: number
  headKey: string
  statusKey: string
  steps: RebaseStep[]
  base: string
  onto: string
  /** Los pasos de la simulación, para poder enseñar después cómo queda un archivo. */
  trail: (env: Record<string, string>) => Promise<{ final: string }>
  tree: string | null
  added: Buffer[]
}
interface Made { oid: string; parent: string | null; of: number }

/** Árbol con parte de lo que hace un commit: archivos enteros o solo algunos de sus bloques. */
async function partTree(runner: GitRunner, repo: Repo, env: Record<string, string>, from: string, commit: string, files: RebasePart['files']): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'trama-parte-'))
  const own = { ...env, GIT_INDEX_FILE: join(dir, 'indice') }
  const run = async (args: string[], stdin?: Buffer | string): Promise<Buffer> => {
    const r = await runner.run({ cwd: repo.root, quiet: true, kind: 'write', env: own, args, ...(stdin === undefined ? {} : { stdin }) })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido separar esa parte del commit.')
    return r.stdout
  }
  try {
    await run(['read-tree', from])
    const raw = splitNul(await run(['diff-tree', '-r', '-z', '--no-renames', '--raw', from, commit]))
    const changes = new Map<string, { mode: string; oid: string; old: string; path: Buffer }>()
    for (let i = 0; i + 1 < raw.length; i += 2) { const [oldMode, mode, , oid] = text(raw[i]!).slice(1).split(' '); changes.set(text(raw[i + 1]!), { mode: mode!, oid: oid!, old: oldMode!, path: raw[i + 1]! }) }
    const info: Buffer[] = []
    for (const { path, hunks } of files) {
      const c = changes.get(path)
      if (!c) throw new AppError('BAD_REQUEST', `${path} no cambia en ese commit.`)
      if (hunks === null) { info.push(Buffer.from(`${c.mode} ${c.oid}\t`), c.path, Buffer.from([0])); continue }
      const diff = await run(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', '--no-renames', from, commit, '--', path])
      const file = parsePatch(diff)
      if (!file || file.binary || file.isNew || file.isDeleted || c.old !== c.mode || hunks.some((h) => !file.hunks[h])) throw new AppError('BAD_REQUEST', `${path} no se puede repartir por bloques: ponlo entero en una parte.`)
      const source = await run(['cat-file', 'blob', `${from}:${path}`])
      const oid = text(await run(['hash-object', '-w', '--stdin', '--no-filters'], applyHunks(source, file, hunks, 'forward'))).trim()
      info.push(Buffer.from(`${c.mode} ${oid}\t`), c.path, Buffer.from([0]))
    }
    // Un archivo que se elimina lleva modo 0: `--index-info` lo quita.
    await run(['update-index', '-z', '--index-info'], Buffer.concat(info))
    return text(await run(['write-tree'])).trim()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const together = (parts: RebasePart[]): RebasePart['files'] => {
  const out = new Map<string, number[] | null>()
  for (const { path, hunks } of parts.flatMap((p) => p.files)) out.set(path, hunks === null || out.get(path) === null ? null : [...(out.get(path) ?? []), ...hunks].sort((a, b) => a - b))
  return [...out].map(([path, hunks]) => ({ path, hunks }))
}
/** Crea los commits sueltos que la lista necesita: las partes de uno dividido y los que solo llevan un mensaje. */
async function materialize(runner: GitRunner, repo: Repo, env: Record<string, string>, step: RebaseStep, sign: boolean): Promise<{ picks: { oid: string; parent: string }[]; message: string | null }> {
  const meta = await runner.run({ cwd: repo.root, quiet: true, env, args: ['log', '-1', '-z', '--no-show-signature', '--no-notes', '--format=%P%x00%an%x00%ae%x00%ad%x00%B', '--date=raw', step.oid] })
  const [parent = '', name = '', email = '', date = '', message = ''] = text(meta.stdout).split('\0')
  const commit = async (tree: string, on: string, body: string, who: Record<string, string>): Promise<string> => {
    const r = await runner.run({ cwd: repo.root, quiet: true, kind: 'write', env: { ...env, ...who }, args: ['commit-tree', ...(sign ? ['-S'] : []), '-p', on, tree], stdin: body.endsWith('\n') ? body : `${body}\n` })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido preparar los commits.')
    return text(r.stdout).trim()
  }
  const mine = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: `@${date}` }
  if (step.parts.length > 0) {
    const picks: { oid: string; parent: string }[] = []
    let on = parent
    for (const [i, part] of step.parts.entries()) {
      // Cada árbol parte del padre y lleva lo de esta parte y lo de las anteriores: así los bloques conservan su número.
      const oid = await commit(await partTree(runner, repo, env, parent, step.oid, together(step.parts.slice(0, i + 1))), on, part.message, mine)
      picks.push({ oid, parent: on }); on = oid
    }
    picks.push({ oid: await commit(`${step.oid}^{tree}`, on, step.message ?? message, mine), parent: on })
    return { picks, message: null }
  }
  // Git toma el mensaje de un `amend!` y deja fuera su primer párrafo. No necesita editor y respeta las líneas que empiezan por #.
  return { picks: [{ oid: step.oid, parent }], message: step.message === null ? null : await commit(`${step.oid}^{tree}`, step.oid, `amend! mensaje\n\n${step.message}`, {}) }
}

export async function planRebase(runner: GitRunner, repo: Repo, state: RepoState, request: { onto: string | null; steps: RebaseStep[] }, doubtful: string[], planId: string, signal: AbortSignal): Promise<RebaseRecord> {
  const series = await readSeries(runner, repo, state, { onto: request.onto, from: null })
  const plan: RebasePlan = { planId: null, branch: series.branch ?? '', head: series.head ?? '', onto: series.onto, rows: [], rewritten: 0, unchanged: true, same: false, files: null, stops: [], notes: [] }
  const record: RebaseRecord = { plan, createdAt: Date.now(), headKey: state.headKey, statusKey: state.statusKey, steps: request.steps, base: series.base ?? '', onto: series.onto?.oid ?? series.base ?? '', trail: () => Promise.reject(new AppError('NOT_FOUND', 'Todavía no se sabe cómo quedaría ese archivo.')), tree: null, added: [] }
  const stop = (code: RebasePlan['stops'][number]['code'], why: string, files?: string[]): void => { plan.stops.push({ code, text: why, ...(files ? { files } : {}) }) }
  if (series.stop || !series.base) { stop('operation', series.stop ?? 'No hay nada que ordenar.'); return record }
  const known = new Map(series.commits.map((c, i) => [c.oid, { ...c, at: i }] as const))
  const named = request.steps.flatMap((s) => [s.oid, ...s.absorb])
  if (new Set(named).size !== named.length || named.some((o) => !known.has(o))) { stop('operation', 'La rama ha cambiado desde que abriste la lista. Ábrela otra vez.'); return record }
  const dropped = series.commits.filter((c) => !named.includes(c.oid))
  const unsaid = request.steps.find((s) => (s.message !== null && s.message.trim() === '') || s.parts.some((p) => p.message.trim() === ''))
  if (unsaid) stop('message', 'Falta escribir un mensaje.')
  if (request.steps.some((s) => s.parts.length > 0 && s.absorb.length > 0)) stop('message', 'Un commit no se puede dividir y unir con otro a la vez. Hazlo en dos pasos.')
  if (request.steps.some((s) => s.parts.some((p) => p.files.length === 0))) stop('message', 'Una de las partes está vacía: elige qué lleva.')
  if (request.steps.length === 0) stop('message', 'Así la rama se quedaría sin ninguno de tus commits. Para eso, deshazlos o cambia de rama.')
  if (plan.stops.length > 0) return record

  // Desde el primero que cambia hasta el final, todos pasan a ser otros commits.
  const first = request.steps.findIndex((s, i) => s.oid !== series.commits[i]?.oid || s.message !== null && s.message !== known.get(s.oid)!.message || s.absorb.length > 0 || s.parts.length > 0)
  const moved = series.onto !== null && series.onto.oid !== series.base
  const start = moved ? 0 : first >= 0 ? first : request.steps.length < series.commits.length ? request.steps.length : -1
  plan.unchanged = start < 0
  const touched = start < 0 ? [] : series.commits.slice(start).map((c) => c.oid)
  plan.rewritten = touched.length
  if (touched.length > 0) {
    const review = await reviewSeries(runner, repo, state, `refs/heads/${plan.branch}`, touched, doubtful)
    for (const s of review.stops) stop('private', s.text)
    plan.notes.push(...review.notes)
  }

  /** Los pasos uno a uno, como los haría Git. Los mensajes no cambian ningún archivo: aquí no cuentan. */
  const build = async (env: Record<string, string>): Promise<Made[]> => {
    const made: Made[] = []
    for (const [of, step] of request.steps.entries()) {
      made.push(...(await materialize(runner, repo, env, { ...step, message: null }, false)).picks.map((p) => ({ ...p, of })))
      for (const o of step.absorb) { const c = known.get(o)!; made.push({ oid: o, parent: c.at === 0 ? series.base : series.commits[c.at - 1]!.oid, of }) }
    }
    return made
  }
  record.trail = async (env) => ({ final: (await replay(runner, repo, env, record.onto, await build(env))).tree })
  const result = await withScratch(repo, async (env) => {
    const made = await build(env)
    const sim = await replay(runner, repo, env, record.onto, made, signal)
    const final = sim.steps.every((s) => s.status === 'clean' || s.status === 'empty') ? sim.tree : null
    const changes = await treeChanges(runner, repo, plan.head, sim.tree, env)
    return { steps: sim.steps.map((s, i) => ({ ...s, of: made[i]!.of })), final, changes, before: text((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', `${plan.head}^{tree}`] })).stdout).trim(), files: final && !moved ? await compareFiles(runner, repo, plan.head, final, signal, env) : null }
  })
  const worst = (list: Replayed[]): Replayed['status'] => (list.some((s) => s.status === 'conflict') ? 'conflict' : list.some((s) => s.status === 'unknown') ? 'unknown' : list.every((s) => s.status === 'empty') ? 'empty' : 'clean')
  plan.rows = request.steps.flatMap((step, of) => {
    const own = result.steps.filter((s) => s.of === of)
    const kept = !moved && of < (start < 0 ? Infinity : start)
    const subject = (message: string): string => message.split('\n')[0] ?? ''
    if (step.parts.length > 0) return own.map((s, i) => ({ oid: step.oid, subject: subject(step.parts[i]?.message ?? step.message ?? known.get(step.oid)!.message), status: s.status, paths: s.paths, kept: false }))
    return [{ oid: step.oid, subject: subject(step.message ?? known.get(step.oid)!.message), status: worst(own), paths: [...new Set(own.flatMap((s) => s.paths))], kept }]
  })
  if (request.steps.some((s, of) => s.parts.length > 0 && result.steps.some((r) => r.of === of && r.status === 'empty'))) stop('message', 'Una de las partes se queda sin nada. Deja algo para cada una, también para la última.')
  record.tree = result.final
  plan.same = result.final !== null && result.final === result.before
  plan.files = plan.same ? null : result.files
  if (result.changes.submodules) stop('submodule', 'Por el camino cambia un submódulo, y Trama no los mueve. Hazlo con Git.')
  if (dropped.length > 0) plan.notes.unshift(`${dropped.length === 1 ? 'Uno se queda' : `${dropped.length} se quedan`} fuera de ${plan.branch}: ${dropped.slice(0, 3).map((c) => `«${c.message.split('\n')[0]}»`).join(', ')}${dropped.length > 3 ? '…' : ''}.`)
  if (state.status.entries.length > 0) stop('dirty', 'Hay cambios sin confirmar. Para ordenar commits, el árbol tiene que estar limpio, también sin archivos nuevos.', state.status.entries.slice(0, LIST).map((e) => e.path))
  record.added = result.changes.added
  const lost = (await collisions(runner, repo, record.added)).filter((p) => !state.status.entries.some((e) => e.path === p))
  if (lost.length > 0) plan.stops.push(ignoredStop(lost, 'este cambio'))
  if (plan.stops.length === 0 && !plan.unchanged) plan.planId = planId
  return record
}
export const rebaseDiff = (runner: GitRunner, repo: Repo, record: RebaseRecord, path: string, signal: AbortSignal): Promise<DiffDoc> =>
  withScratch(repo, async (env) => diffSimulated(runner, repo, record.plan.head, (await record.trail(env)).final, env, 'ordenado', path, signal))

const changed = (what: string): AppError => new AppError('STALE_STATE', `${what} No se ha reescrito nada: revísalo otra vez.`)
/** Entre comillas simples de sh, que es quien lanza el editor de la lista, también en Windows. */
const quoted = (path: string): string => `'${path.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`

export async function runRebase(runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: RebaseRecord): Promise<RebaseOutcome> {
  const { plan, steps } = record
  let state = await readState(runner, repo)
  const blocked = blockedReason(state)
  if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
  if (state.headKey !== record.headKey || state.head.kind !== 'branch') throw changed(`${plan.branch} se ha movido, o ya no es la rama en la que estás.`)
  if (state.statusKey !== record.statusKey || state.status.entries.length > 0) throw changed('Los archivos han cambiado.')
  const lost = await collisions(runner, repo, record.added)
  if (lost.length > 0) throw new AppError('IGNORED_COLLISION', ignoredStop(lost, 'este cambio').text, { detail: lost.slice(0, LIST).join('\n') })
  const signing = text((await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--type=bool', '--get', 'commit.gpgsign'] })).stdout).trim() === 'true'
  const todo: string[] = []
  let expected = 0
  for (const step of steps) {
    const { picks, message } = await materialize(runner, repo, {}, step, signing)
    todo.push(...picks.map((p) => `pick ${p.oid}`), ...step.absorb.map((o) => `fixup ${o}`), ...(message ? [`fixup -C ${message}`] : []))
    expected += picks.length
  }
  const point = await savePoint(runner, repo, journal, { operation: 'rebase', branch: plan.branch, before: plan.head })
  const dir = await mkdtemp(join(tmpdir(), 'trama-rebase-'))
  let r
  try {
    const list = join(dir, 'lista')
    await writeFile(list, `${todo.join('\n')}\n`)
    // La última comprobación, lo más cerca posible de empezar.
    const tip = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--verify', `refs/heads/${plan.branch}`] })
    if (text(tip.stdout).trim() !== plan.head) throw changed(`${plan.branch} se ha movido.`)
    r = await runner.run({ cwd: repo.root, kind: 'write', env: { GIT_SEQUENCE_EDITOR: `cat ${quoted(list)} >` }, args: [...OPTIONS, 'rebase', '--interactive', '--no-autosquash', '--no-autostash', '--no-update-refs', '--empty=drop', '--onto', record.onto, record.base] })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  state = await readState(runner, repo)
  if (state.operation === 'rebase') {
    const info = await readSequence(runner, repo, state)
    return { status: 'stopped', branch: plan.branch, previous: plan.head, pointId: point.id, info, reason: info.conflicts > 0 ? null : r.stderr.trim().slice(0, 2000) || null }
  }
  const now = state.head.kind === 'branch' && state.head.branch === plan.branch ? state.head.oid : null
  if (r.code !== 0) {
    if (now === plan.head) { await dropUnused(runner, repo, journal, point).catch(() => undefined); throw classifyFailure(r, 'Git no ha empezado: la rama sigue como estaba.', true) }
    throw new AppError('RESULT_UNKNOWN', `Git ha fallado a mitad y ${plan.branch} no está donde se esperaba. Su punta anterior está en Puntos de recuperación.`, { detail: r.stderr.trim().slice(0, 2000) })
  }
  const count = Number(text((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--count', `${record.onto}..${now}`, '--'] })).stdout).trim())
  const tree = text((await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', `${now}^{tree}`] })).stdout).trim()
  if (!now || (record.tree !== null && tree !== record.tree) || count > expected)
    throw new AppError('RESULT_UNKNOWN', `Git ha terminado, pero ${plan.branch} no ha quedado como se había calculado. Su punta anterior está en Puntos de recuperación.`)
  await journal.put({ ...point, after: now }).catch(() => undefined)
  return { status: 'done', branch: plan.branch, previous: plan.head, now, pointId: point.id, count }
}
