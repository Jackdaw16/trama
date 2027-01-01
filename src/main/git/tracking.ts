import type { RenameOutcome, RenamePlan, TrackingOutcome, TrackingPlan } from '../../shared/types'
import { AppError } from './app-error'
import { validateBranchName } from './branches'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import type { Repo } from './repo'
import { protectedNames } from './rewrite'
import { blockedReason, upstreamOf, type RepoState } from './state'

/**
 * A qué rama remota sigue una local, y cómo se llama la local. Las dos cosas son configuración de este clon: no mueven
 * commits, no envían nada y no tocan la rama remota, que conserva su nombre y las PR que tenga abiertas.
 */
export interface TrackingRecord { plan: TrackingPlan; createdAt: number }
export interface RenameRecord { plan: RenamePlan; createdAt: number }

const out = (b: Buffer): string => b.toString('utf8').trim()
const local = (state: RepoState, ref: string): RepoState['refs'][number] => {
  const own = state.refs.find((r) => r.ref === ref && ref.startsWith('refs/heads/'))
  if (!own) throw new AppError('NOT_FOUND', 'Esa rama local ya no existe.')
  return own
}
const followed = (state: RepoState, ref: string): TrackingPlan['now'] => {
  const now = upstreamOf(local(state, ref), (r) => state.refs.some((x) => x.ref === r))
  return now && { ref: now.ref, name: now.name, gone: now.gone }
}

/** `next`: la rama remota elegida, o null para dejar de seguir a ninguna. */
export async function planTracking(runner: GitRunner, repo: Repo, state: RepoState, ref: string, next: string | null, planId: string): Promise<TrackingRecord> {
  const own = local(state, ref)
  const branch = ref.slice(11)
  const now = followed(state, ref)
  const target = next === null ? null : state.remoteBranches.find((b) => b.ref === next)
  if (target === undefined) throw new AppError('NOT_FOUND', 'Esa rama remota ya no está en este clon. Haz Fetch y elige otra vez.')
  const plan: TrackingPlan = { planId: null, ref, branch, now, next: null, notes: [], stop: blockedReason(state) }
  if (target) {
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--left-right', '--count', `${own.oid}...${target.oid}`, '--'] })
    const [ahead, behind] = r.code === 0 ? out(r.stdout).split('\t').map(Number) : []
    const shared = r.code !== 0 ? null : await runner.run({ cwd: repo.root, quiet: true, args: ['merge-base', own.oid, target.oid] })
    plan.next = { ref: target.ref, name: `${target.remote}/${target.name}`, ahead: ahead ?? null, behind: behind ?? null }
    if (shared?.code === 1) plan.notes.push(`No comparten ningún commit: seguramente ${plan.next.name} no es la rama que buscas.`)
    if (target.name !== branch) plan.notes.push(protectedNames(state).has(target.name.toLowerCase())
      ? `Push enviaría tus commits directamente a ${target.name}, la rama principal de ${target.remote}. Si lo que quieres es una PR, publica ${branch} con su nombre.`
      : `Push enviaría a ${target.name}, que no se llama como tu rama.`)
  }
  if (plan.stop === null && (now?.ref ?? null) !== next) plan.planId = planId
  return { plan, createdAt: Date.now() }
}

export async function runTracking(runner: GitRunner, repo: Repo, { plan }: TrackingRecord, read: () => Promise<RepoState>): Promise<TrackingOutcome> {
  const state = await read()
  const blocked = blockedReason(state)
  if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
  if (followed(state, plan.ref)?.ref !== plan.now?.ref) throw new AppError('STALE_STATE', `Otro programa ha cambiado a quién sigue ${plan.branch}. No se ha tocado: míralo otra vez.`)
  if (plan.next && !state.refs.some((r) => r.ref === plan.next!.ref)) throw new AppError('STALE_STATE', `${plan.next.name} ya no está en este clon. No se ha cambiado nada.`)
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['branch', plan.next ? `--set-upstream-to=${plan.next.ref}` : '--unset-upstream', '--', plan.branch] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido guardar a quién sigue la rama.')
  const check = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--format=%(upstream)', plan.ref] })
  if (out(check.stdout) !== (plan.next?.ref ?? '')) throw new AppError('RESULT_UNKNOWN', `Git ha terminado, pero ${plan.branch} no sigue a quien se esperaba. Revísalo.`)
  return { branch: plan.branch, follows: plan.next?.name ?? null }
}

export function planRename(state: RepoState, ref: string, planId: string): RenameRecord {
  const own = local(state, ref)
  const branch = ref.slice(11)
  const now = followed(state, ref)
  const stop = blockedReason(state)
    ?? (protectedNames(state).has(branch.toLowerCase()) ? `${branch} está protegida: otras personas, los remotos y la CI cuentan con ese nombre.` : null)
    ?? (state.branches.find((b) => b.ref === ref)?.busyWorktree ? 'Está abierta en otro worktree. Renómbrala desde allí o ciérralo antes.' : null)
  return {
    plan: { planId: stop ? null : planId, ref, branch, oid: own.oid, active: state.head.kind === 'branch' && state.head.ref === ref, follows: now && now.ref.startsWith('refs/remotes/') ? now : null, stop },
    createdAt: Date.now()
  }
}

/** `detach`: dejar de seguir a la remota con el nombre antiguo, para publicar la rama con el nuevo. */
export async function runRename(runner: GitRunner, repo: Repo, { plan }: RenameRecord, name: string, detach: boolean, read: () => Promise<RepoState>): Promise<RenameOutcome> {
  const state = await read()
  const again = planRename(state, plan.ref, 'otra vez').plan
  if (again.stop) throw new AppError('OPERATION_IN_PROGRESS', again.stop)
  if (again.oid !== plan.oid || again.follows?.ref !== plan.follows?.ref) throw new AppError('STALE_STATE', `${plan.branch} ha cambiado desde que lo revisaste. No se ha renombrado: míralo otra vez.`)
  await validateBranchName(runner, repo, state, name)
  // Sin -M: si el nombre se ocupa justo ahora, Git se niega.
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['branch', '-m', '--', plan.branch, name] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido renombrar la rama. Sigue con su nombre.')
  const check = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--format=%(refname) %(objectname)', plan.ref, `refs/heads/${name}`] })
  if (out(check.stdout) !== `refs/heads/${name} ${plan.oid}`) throw new AppError('RESULT_UNKNOWN', `Git ha terminado, pero no consta que ${plan.branch} se llame ahora ${name}. Revisa las ramas.`)
  let follows = plan.follows?.name ?? null
  if (detach && follows) {
    const loose = await runner.run({ cwd: repo.root, kind: 'write', args: ['branch', '--unset-upstream', '--', name] })
    if (loose.code === 0) follows = null
  }
  return { from: plan.branch, to: name, follows, untidy: detach && follows !== null }
}
