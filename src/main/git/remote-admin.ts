import type { RemoteAction, RemoteDetails, RemoteOutcome, RemotePlan } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { dropUnused, savePoints, unreachable, type RecoveryJournal } from './recovery'
import { carriesSecret, redactSecrets } from './redact'
import { inspectRemote, transportRequest, type TransportOptions, type TransportPolicy } from './remotes'
import { transportOf } from './remote-url'
import type { Repo } from './repo'
import { blockedReason, readState, type RepoState } from './state'

/**
 * Los remotos de este clon: direcciones, nombres y las copias locales de sus ramas. Nada de esto cambia nada en el servidor. Las
 * copias (`refs/remotes/`) solo las escribe Git; si una guarda el único rastro de unos commits, antes se apunta dónde estaba.
 */
export interface RemoteRecord { plan: RemotePlan; action: RemoteAction; createdAt: number; key: string; refs: { ref: string; oid: string }[] }
const text = (b: Buffer): string => b.toString('utf8')
const lines = (b: Buffer): string[] => text(b).split('\n').filter(Boolean)
const own = (state: RepoState, name: string): { ref: string; oid: string; symref: string }[] => state.refs.filter((r) => r.ref.startsWith(`refs/remotes/${name}/`))
const keyOf = async (runner: GitRunner, repo: Repo, state: RepoState): Promise<string> => `${text((await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--local', '--get-regexp', '^(remote|branch)\\.'] })).stdout)}\n${state.refsKey}`

export async function listRemotes(runner: GitRunner, repo: Repo, policy: TransportPolicy, state: RepoState): Promise<RemoteDetails[]> {
  return Promise.all(state.remotes.map(async ({ name }): Promise<RemoteDetails> => {
    const get = async (push: boolean): Promise<string[]> => lines((await runner.run({ cwd: repo.root, quiet: true, args: ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', '--', name] })).stdout)
    const [fetch, push, trouble] = await Promise.all([get(false), get(true), inspectRemote(runner, repo, policy, name).then(() => null, (e: unknown) => (e instanceof AppError ? e.message : 'Git no ha podido leer este remoto.'))])
    const shown = (url: string): string => (carriesSecret(url) ? redactSecrets(url) : url)
    return {
      name, fetchUrl: shown(fetch[0] ?? ''), pushUrls: push.join() === fetch.join() ? [] : push.map(shown), secret: [...fetch, ...push].some(carriesSecret), trouble,
      branches: own(state, name).filter((r) => !r.symref).length, followers: state.branches.filter((b) => b.upstream?.startsWith(`${name}/`)).map((b) => b.name)
    }
  }))
}

function checkUrl(policy: TransportPolicy, url: string): string | null {
  const clean = url.trim()
  const transport = transportOf(clean)
  // eslint-disable-next-line no-control-regex
  if (clean === '' || clean.startsWith('-') || /[\u0000-\u0020\u007f]/.test(clean)) return 'Escribe la dirección, sin espacios.'
  if (carriesSecret(clean)) return 'La dirección lleva una clave dentro. Quítala: Git te la pedirá, o la tiene ya tu gestor de credenciales.'
  if (transport === 'https' || transport === 'ssh' || (transport === 'local' && policy.allowLocal)) return null
  return 'Trama solo admite direcciones HTTPS y SSH.'
}

/** `options`: solo para limpiar, que pregunta al servidor qué ramas siguen allí. */
export async function planRemote(runner: GitRunner, repo: Repo, policy: TransportPolicy, state: RepoState, action: RemoteAction, planId: string, options: TransportOptions = {}): Promise<RemoteRecord> {
  const plan: RemotePlan = { planId: null, action: action.do, name: action.name, stop: blockedReason(state), field: null, notes: [], branches: [], followers: [] }
  const record: RemoteRecord = { plan, action, createdAt: Date.now(), key: await keyOf(runner, repo, state), refs: [] }
  const stop = (why: string, field: RemotePlan['field'] = null): RemoteRecord => { plan.stop = why; plan.field = field; return record }
  if (plan.stop) return record
  const known = state.remotes.some((r) => r.name === action.name)
  if (action.do !== 'add' && !known) throw new AppError('NOT_FOUND', 'Ese remoto ya no está configurado.')
  const checkName = async (name: string): Promise<string | null> => {
    if (state.remotes.some((r) => r.name.toLowerCase() === name.toLowerCase())) return 'Ya hay un remoto con ese nombre.'
    if (!/^[\w][\w.-]*$/.test(name) || (await runner.run({ cwd: repo.root, quiet: true, args: ['check-ref-format', `refs/remotes/${name}/x`] })).code !== 0) return 'Usa letras, números, puntos y guiones.'
    return state.branches.some((b) => b.name.startsWith(`${name}/`)) ? `Ya hay ramas locales que empiezan por ${name}/, y se confundirían.` : null
  }
  if (action.do === 'add') {
    const name = await checkName(action.name)
    if (name) return stop(name, 'name')
    const url = checkUrl(policy, action.url)
    if (url) return stop(url, 'url')
    plan.notes.push('Solo se guarda la dirección. Haz Fetch para traer sus ramas.')
  } else if (action.do === 'edit') {
    const url = checkUrl(policy, action.url)
    if (url) return stop(url, 'url')
    const push = action.pushUrl === null ? null : checkUrl(policy, action.pushUrl)
    if (push) return stop(push, 'push')
    if (action.pushUrl !== null && action.pushUrl.trim() !== action.url.trim()) plan.notes.push('Leerás de una dirección y publicarás en otra. Lo que envíes no aparecerá en el siguiente Fetch hasta que llegue a la primera.')
    if (own(state, action.name).length > 0) plan.notes.push('Las ramas que ya se conocen de este remoto se quedan como están hasta el siguiente Fetch.')
  } else if (action.do === 'rename') {
    const name = await checkName(action.to)
    if (name) return stop(name, 'name')
    plan.branches = own(state, action.name).filter((r) => !r.symref).map((r) => ({ name: r.ref.slice(13), oid: r.oid, only: false }))
    plan.followers = state.branches.filter((b) => b.upstream?.startsWith(`${action.name}/`)).map((b) => b.name)
  } else {
    let gone = own(state, action.name).filter((r) => !r.symref)
    if (action.do === 'prune') {
      await inspectRemote(runner, repo, policy, action.name)
      const r = await runner.run({ cwd: repo.root, ...transportRequest(options), args: ['remote', 'prune', '--dry-run', '--', action.name] })
      if (r.code !== 0) throw classifyFailure(r, 'No se ha podido preguntar al remoto qué ramas siguen allí.')
      const names = new Set([...lines(r.stdout), ...r.stderr.split('\n')].flatMap((l) => { const m = /\[would prune\] (.+)$/.exec(l); return m ? [`refs/remotes/${m[1]!.trim()}`] : [] }))
      gone = gone.filter((g) => names.has(g.ref))
    } else {
      plan.notes.push('En el servidor no cambia nada.')
      const config = await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--get', 'remote.pushDefault'] })
      if (text(config.stdout).trim() === action.name) plan.notes.push('Es donde se publica por defecto. Git olvidará también esa preferencia.')
    }
    record.refs = gone
    // ¿Hay commits que solo se pueden encontrar desde ahí? Se mira como si las copias ya no estuvieran.
    const alone = gone.length > 0 ? await unreachable(runner, repo, gone.map((g) => g.oid), [...state.broken, ...gone.map((g) => ({ ref: g.ref, problem: 'missing' as const, oid: g.oid }))]) : new Set<string>()
    plan.branches = gone.map((g) => ({ name: g.ref.slice(13), oid: g.oid, only: alone === null || alone.has(g.oid) }))
    plan.followers = state.branches.filter((b) => plan.branches.some((g) => g.name === b.upstream)).map((b) => b.name)
  }
  if (action.do !== 'prune' || plan.branches.length > 0) plan.planId = planId
  return record
}

export async function runRemote(runner: GitRunner, repo: Repo, journal: RecoveryJournal, record: RemoteRecord): Promise<RemoteOutcome> {
  const { action, plan } = record
  const state = await readState(runner, repo)
  if ((await keyOf(runner, repo, state)) !== record.key) throw new AppError('STALE_STATE', 'Los remotos o sus ramas han cambiado desde que lo revisaste. No se ha hecho nada: míralo otra vez.')
  const write = async (args: string[], failed: string): Promise<void> => { const r = await runner.run({ cwd: repo.root, kind: 'write', args }); if (r.code !== 0) throw classifyFailure(r, failed) }
  const { name } = action
  if (action.do === 'add') await write(['remote', 'add', '--', name, action.url.trim()], 'Git no ha podido añadir el remoto.')
  else if (action.do === 'rename') await write(['remote', 'rename', '--no-progress', '--', name, action.to], 'Git no ha podido cambiar el nombre del remoto.')
  else if (action.do === 'edit') {
    await write(['remote', 'set-url', '--', name, action.url.trim()], 'Git no ha podido cambiar la dirección.')
    const has = (await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--local', '--get-all', `remote.${name}.pushurl`] })).code === 0
    if (has) await write(['config', '--local', '--unset-all', `remote.${name}.pushurl`], 'Se ha cambiado la dirección de lectura, pero no la de envío.')
    if (action.pushUrl !== null && action.pushUrl.trim() !== action.url.trim()) await write(['remote', 'set-url', '--push', '--', name, action.pushUrl.trim()], 'Se ha cambiado la dirección de lectura, pero no la de envío.')
  } else {
    const only = plan.branches.filter((b) => b.only)
    const points = await savePoints(runner, repo, journal, only.map((b) => ({ operation: 'prune', branch: b.name, before: b.oid })))
    try {
      // Solo las que se enseñaron: `remote prune` volvería a preguntar y podría borrar otras.
      await write(action.do === 'remove' ? ['remote', 'remove', '--', name] : ['branch', '--delete', '--remotes', '--', ...record.refs.map((r) => r.ref.slice(13))], action.do === 'remove' ? 'Git no ha podido quitar el remoto.' : 'Git no ha podido quitar esas copias.')
    } catch (error) {
      const left = new Set((await readState(runner, repo)).refs.map((r) => r.ref))
      if (record.refs.every((r) => left.has(r.ref))) await dropUnused(runner, repo, journal, ...points).catch(() => undefined)
      throw error
    }
    return { name, removed: plan.branches.length, saved: points.length }
  }
  return { name: action.do === 'rename' ? action.to : name, removed: 0, saved: 0 }
}
