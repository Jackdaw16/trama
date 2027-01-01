import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CleanBranch, CleanOutcome, CleanPlan } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { mergeTrees, resolveEnd, withScratch } from './compare'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { dropUnused, savePoints, type RecoveryJournal } from './recovery'
import type { Repo } from './repo'
import { guardsOf } from './guards'
import { blockedReason, type RepoState } from './state'

/**
 * Borrar ramas locales que ya están enteras en otra. Decide la ascendencia y nada más: si algún commit no está en la
 * referencia, la rama se queda. Que sea vieja o que su remota ya no exista son pistas, no razones. Nunca toca un remoto.
 */
export interface CleanRecord { plan: CleanPlan; createdAt: number }

/** Contra qué se mira si no se dice nada: la predeterminada del remoto, que es donde acaban las PR, o la principal de aquí. */
function suggested(state: RepoState): string | null {
  const known = new Set(state.refs.map((r) => r.ref))
  for (const { name } of [...state.remotes].sort((a, b) => Number(b.name === 'origin') - Number(a.name === 'origin'))) {
    const target = state.refs.find((r) => r.ref === `refs/remotes/${name}/HEAD`)?.symref
    if (target && known.has(target)) return target
  }
  return ['main', 'master', 'trunk'].map((n) => `refs/heads/${n}`).find((r) => known.has(r)) ?? (state.head.kind === 'branch' ? state.head.ref : null)
}

export async function planClean(runner: GitRunner, repo: Repo, state: RepoState, against: string | null, planId: string): Promise<CleanRecord> {
  const plan: CleanPlan = { planId: null, reference: null, stop: blockedReason(state), branches: [] }
  const record = { plan, createdAt: Date.now() }
  const ref = against ?? suggested(state)
  if (ref === null) { plan.stop ??= 'Todavía no hay ninguna rama con commits.'; return record }
  if (!/^refs\/(heads|remotes)\//.test(ref)) throw new AppError('BAD_REQUEST', 'La referencia tiene que ser una rama.')
  const { oid, label } = await resolveEnd(runner, repo, state, ref)
  plan.reference = { ref, label, oid, remote: ref.startsWith('refs/remotes/') }

  const [listing, elsewhere] = await Promise.all([
    runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', `--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(ahead-behind:${oid})%00%(subject)`, 'refs/heads'] }),
    unfinished(repo)
  ])
  if (listing.code !== 0) throw classifyFailure(listing, 'Git no ha podido comparar las ramas.')
  const guarded = guardsOf(state)
  const current = state.head.kind === 'detached' ? null : state.head.ref
  plan.branches = listing.stdout.toString('utf8').split('\n').filter(Boolean).flatMap((line): CleanBranch[] => {
    const [at, tip, time, counts, subject] = line.split('\0')
    const branch = state.branches.find((b) => b.ref === at)
    const own = Number(/^\d+/.exec(counts ?? '')?.[0] ?? NaN)
    // Una rama que ha aparecido o se ha movido entre las dos lecturas, o que no se ha podido medir, no se ofrece.
    if (!branch || branch.oid !== tip || Number.isNaN(own)) return []
    const keep = ((): CleanBranch['keep'] => {
      if (at === ref) return { code: 'reference', text: 'Es la referencia' }
      if (at === current) return { code: 'active', text: 'Es la rama activa' }
      if (guarded.has(branch.name)) return { code: 'protected', text: 'Protegida' }
      if (branch.busyWorktree) return { code: 'worktree', text: 'Abierta en otro worktree' }
      if (elsewhere.has(at!)) return { code: 'worktree', text: 'Tiene un rebase o un bisect a medias' }
      return own > 0 ? { code: 'own', text: `Tiene ${own === 1 ? 'un commit que no está' : `${own} commits que no están`} en ${label}` } : null
    })()
    return [{ ref: at!, name: branch.name, oid: tip, subject: subject ?? '', time: Number(time) || 0, own, same: tip === oid, gone: branch.upstreamGone === true, equal: null, keep }]
  })
  await sameWork(runner, repo, plan.branches.filter((b) => b.keep?.code === 'own' && b.own <= MAX_OWN).sort((a, b) => Number(b.gone) - Number(a.gone) || b.time - a.time).slice(0, MAX_LOOKED), oid)
  if (plan.stop === null && plan.branches.some((b) => b.keep === null)) plan.planId = planId
  return record
}

const MAX_OWN = 200
const MAX_LOOKED = 40
/**
 * Ramas cuyo trabajo ya está en la referencia, pero en otros commits: las que una PR integró con squash o con rebase. Se pueden
 * borrar sin perder el cambio, aunque sí se pierde la historia con la que se hizo: por eso se dicen aparte y nunca van elegidas.
 */
async function sameWork(runner: GitRunner, repo: Repo, list: CleanBranch[], oid: string): Promise<void> {
  if (list.length === 0) return
  const quiet = { cwd: repo.root, quiet: true }
  const wanted = (await runner.run({ ...quiet, args: ['rev-parse', `${oid}^{tree}`] })).stdout.toString('latin1').trim()
  await withScratch(repo, async (env) => {
    for (const b of list) {
      const picks = await runner.run({ ...quiet, args: ['cherry', oid, b.oid] })
      const rows = picks.stdout.toString('latin1').split('\n').filter(Boolean)
      if (picks.code === 0 && rows.length > 0 && rows.every((l) => l.startsWith('- '))) b.equal = 'rebase'
      // Si fusionarla ahora no cambiara ni un archivo, todo lo que hace ya está. Salvo que no haga nada: un commit vacío también dice algo.
      else if ((await mergeTrees(runner, repo, env, oid, b.oid).catch(() => null))?.tree === wanted && (await runner.run({ ...quiet, args: ['diff', '--quiet', '--no-ext-diff', `${oid}...${b.oid}`, '--'] })).code === 1) b.equal = 'squash'
      if (b.equal) b.keep = null
    }
  })
}

/**
 * Ramas que un worktree está rebasando o buscando con bisect. Ahí HEAD está separado y la lista de worktrees no las
 * nombra, pero al terminar vuelven a ella. `git branch -d` también las respeta.
 */
async function unfinished(repo: Repo): Promise<Set<string>> {
  const trees = await readdir(join(repo.commonDir, 'worktrees')).catch(() => [])
  const out = new Set<string>()
  for (const dir of [repo.commonDir, ...trees.map((name) => join(repo.commonDir, 'worktrees', name))]) {
    const read = (name: string): Promise<string[]> => readFile(join(dir, name), 'utf8').then((s) => s.split('\n').map((l) => l.trim()), () => [])
    for (const line of (await Promise.all(['rebase-merge/head-name', 'rebase-apply/head-name', 'rebase-merge/update-refs'].map(read))).flat()) if (line.startsWith('refs/heads/')) out.add(line)
    const [start] = await read('BISECT_START')
    if (start) out.add(start.startsWith('refs/heads/') ? start : `refs/heads/${start}`)
  }
  return out
}

const changed = (what: string): AppError => new AppError('STALE_STATE', `${what} No se ha borrado ninguna: revisa la lista otra vez.`)

export async function runClean(runner: GitRunner, repo: Repo, journal: RecoveryJournal, { plan }: CleanRecord, refs: string[], read: () => Promise<RepoState>): Promise<CleanOutcome> {
  const reference = plan.reference!
  const chosen = [...new Set(refs)].map((ref) => plan.branches.find((b) => b.ref === ref && b.keep === null))
  if (chosen.length === 0 || chosen.some((b) => b === undefined)) throw new AppError('BAD_REQUEST', 'Alguna de esas ramas no se podía borrar.')
  const list = chosen as CleanBranch[]
  // Se vuelve a mirar todo, no solo si las ramas siguen en su sitio: pueden haberse abierto en otro worktree.
  const { plan: now } = await planClean(runner, repo, await read(), reference.ref, 'otra vez')
  if (now.stop) throw new AppError('OPERATION_IN_PROGRESS', now.stop)
  if (now.reference?.oid !== reference.oid) throw changed(`${reference.label} se ha movido.`)
  for (const b of list) {
    const same = now.branches.find((n) => n.ref === b.ref)
    if (!same) throw changed(`${b.name} ya no existe.`)
    if (same.oid !== b.oid) throw changed(`${b.name} se ha movido.`)
    if (same.keep) throw changed(`${b.name}: ${same.keep.text.toLowerCase()}.`)
    if (same.equal !== b.equal) throw changed(`${b.name} ya no está igual respecto a ${reference.label}.`)
  }

  const points = await savePoints(runner, repo, journal, list.map((b) => ({ operation: 'clean', branch: b.name, before: b.oid })))
  // Todas o ninguna, cada una en el commit que se enseñó y con la referencia quieta, que es lo que hace que no se pierda nada.
  const stdin = `start\nverify ${reference.ref} ${reference.oid}\n${list.map((b) => `delete ${b.ref} ${b.oid}\n`).join('')}prepare\ncommit\n`
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', '--stdin'], stdin })
  if (r.code !== 0) {
    const left = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--format=%(refname) %(objectname)', ...list.map((b) => b.ref)] })
    const still = new Set(left.stdout.toString('utf8').split('\n'))
    if (left.code !== 0 || !list.every((b) => still.has(`${b.ref} ${b.oid}`))) {
      if (/but expected|unable to resolve/i.test(r.stderr)) { await dropUnused(runner, repo, journal, ...points).catch(() => undefined); throw changed('Otro programa ha movido alguna de las ramas.') }
      throw new AppError('RESULT_UNKNOWN', 'Git ha fallado al borrar las ramas y no consta cuáles siguen. Todas están en Puntos de recuperación.', { detail: r.stderr.trim().slice(0, 2000) })
    }
    await dropUnused(runner, repo, journal, ...points).catch(() => undefined)
    if (/but expected|unable to resolve/i.test(r.stderr)) throw changed('Otro programa ha movido alguna de las ramas.')
    throw classifyFailure(r, 'Git no ha dejado borrar las ramas. Siguen todas.')
  }
  await journal.put(...points.map((p) => ({ ...p, after: reference.oid }))).catch(() => undefined)
  return { deleted: list.map((b, i) => ({ name: b.name, oid: b.oid, pointId: points[i]!.id })), untidy: await forgetConfig(runner, repo, list.map((b) => b.name)) }
}

/** Lo que `git branch -d` hace después: olvidar a quién seguía. Si no, una rama nueva con ese nombre lo heredaría. */
async function forgetConfig(runner: GitRunner, repo: Repo, names: string[]): Promise<string[]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--local', '--name-only', '-z', '--get-regexp', '^branch\\.'] })
  const sections = new Set(r.code === 0 ? splitNul(r.stdout).map((k) => k.toString('utf8')).map((k) => k.slice(0, k.lastIndexOf('.'))) : [])
  const untidy: string[] = []
  for (const name of names) {
    if (!sections.has(`branch.${name}`)) continue
    const gone = await runner.run({ cwd: repo.root, kind: 'write', args: ['config', '--local', '--remove-section', `branch.${name}`] })
    if (gone.code !== 0) untidy.push(name)
  }
  return untidy
}
