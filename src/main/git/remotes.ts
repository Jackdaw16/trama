import type { FetchOutcome, PullOutcome, PushCheck, PushOutcome, PushPlan } from '../../shared/types'
import { AppError } from './app-error'
import { assertClean } from './branches'
import { classifyFailure } from './classify'
import { hasHook } from './commit'
import { causeOf } from './connection'
import { astray, contains } from './landing'
import type { GitResult, GitRunner } from './exec'
import { splitNul } from './nul-split'
import { redactSecrets, safeDetail } from './redact'
import { transportOf } from './remote-url'
import type { Repo } from './repo'
import { readState, upstreamOf, type RepoState } from './state'

export interface TransportPolicy {
  /** El arnés de pruebas permite remotos locales dentro de su carpeta temporal. En producción, false. */
  allowLocal: boolean
}

export interface RemoteConfig {
  name: string
  fetchUrl: string
  pushUrl: string | null
  pushUrlCount: number
  mirror: boolean
}

export interface TransportOptions {
  signal?: AbortSignal
  onProgress?: (phase: string, percent: number | null) => void
}

const out = (r: GitResult): string => r.stdout.toString('utf8')

/** Lee y valida la configuración efectiva de un remoto, incluidas las URLs reescritas por `insteadOf`. */
export async function inspectRemote(runner: GitRunner, repo: Repo, policy: TransportPolicy, name: string): Promise<RemoteConfig> {
  const unsupported = (why: string): AppError => new AppError('REMOTE_UNSUPPORTED', why)
  const opts = { cwd: repo.root, quiet: true }
  const names = out(await runner.run({ ...opts, args: ['remote'] })).split('\n').filter(Boolean)
  if (!names.includes(name)) throw new AppError('NOT_FOUND', 'Ese remoto ya no está configurado.')
  // eslint-disable-next-line no-control-regex
  if (name.startsWith('-') || /[\u0000-\u0020\u007f]/.test(name)) throw unsupported('El nombre de ese remoto no es seguro para operar con él.')

  const config = await runner.run({ ...opts, args: ['config', '-z', '--get-regexp', '^remote\\.'] })
  const values = new Map<string, string[]>()
  if (config.code === 0)
    for (const record of splitNul(config.stdout)) {
      const text = record.toString('utf8')
      const nl = text.indexOf('\n')
      const key = nl < 0 ? text : text.slice(0, nl)
      if (!key.startsWith(`remote.${name}.`)) continue
      const variable = key.slice(`remote.${name}.`.length)
      if (!variable.includes('.')) values.set(variable, [...(values.get(variable) ?? []), nl < 0 ? 'true' : text.slice(nl + 1)])
    }
  const mirror = values.get('mirror')?.some((v) => !/^(false|no|off|0|)$/i.test(v)) ?? false
  if (mirror) throw unsupported(`«${name}» está configurado como mirror y un envío podría borrar ramas. Trama no opera con él.`)
  if (values.has('vcs')) throw unsupported(`«${name}» usa un ayudante externo de transporte.`)
  const refspecs = values.get('fetch') ?? []
  if (refspecs.length === 0) throw unsupported(`«${name}» no tiene configurado qué ramas descargar.`)
  for (const spec of refspecs) {
    if (spec.startsWith('^refs/heads/')) continue
    const match = /^\+?(refs\/heads\/[^:]+):(refs\/remotes\/.+)$/.exec(spec)
    if (!match || !match[2]!.startsWith(`refs/remotes/${name}/`))
      throw unsupported(`«${name}» descarga fuera de refs/remotes/${name}/. Trama no opera con esa configuración.`)
  }
  const fetchUrls = out(await runner.run({ ...opts, args: ['remote', 'get-url', '--all', name] })).split('\n').filter(Boolean)
  const pushUrls = out(await runner.run({ ...opts, args: ['remote', 'get-url', '--push', '--all', name] })).split('\n').filter(Boolean)
  const fetchUrl = fetchUrls[0]
  if (!fetchUrl) throw unsupported(`«${name}» no tiene dirección.`)
  for (const url of [fetchUrl, ...pushUrls]) {
    const transport = transportOf(url)
    if (transport === 'https' || transport === 'ssh' || (transport === 'local' && policy.allowLocal)) continue
    throw unsupported(`«${name}» usa un transporte que Trama no admite. Solo HTTPS y SSH.`)
  }
  return { name, fetchUrl, pushUrl: pushUrls.length === 1 ? pushUrls[0]! : null, pushUrlCount: pushUrls.length, mirror }
}

/**
 * Fija la dirección de un remoto para una sola invocación. Va por el entorno, no por argv: una dirección con
 * credenciales no aparece en la lista de procesos ni en el registro. El valor vacío anula los configurados.
 */
export function pinnedUrl(name: string, url: string, use: 'push' | 'read'): Record<string, string> {
  const key = `remote.${name}.${use === 'push' ? 'pushurl' : 'url'}`
  return { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: '', GIT_CONFIG_KEY_1: key, GIT_CONFIG_VALUE_1: url }
}
/** Un `insteadOf` podría reescribir otra vez la dirección fijada: se pregunta a Git cuál usaría de verdad. */
export async function resolvesTo(runner: GitRunner, repo: Repo, name: string, url: string, use: 'push' | 'read'): Promise<boolean> {
  const r = await runner.run({ cwd: repo.root, quiet: true, env: pinnedUrl(name, url, use), args: ['remote', 'get-url', ...(use === 'push' ? ['--push'] : []), '--all', name] })
  return r.code === 0 && out(r) === `${url}\n`
}

/** Traduce el progreso de Git (`Receiving objects:  42% (…)`). */
export function progressParser(report: NonNullable<TransportOptions['onProgress']>): (chunk: string) => void {
  const labels: [RegExp, string][] = [
    [/Enumerating objects/, 'Enumerando objetos'], [/Counting objects/, 'Contando objetos'], [/Compressing objects/, 'Comprimiendo'],
    [/Receiving objects/, 'Recibiendo objetos'], [/Resolving deltas/, 'Resolviendo diferencias'], [/Writing objects/, 'Enviando objetos'],
    [/Updating files/, 'Escribiendo archivos']
  ]
  return (chunk) => {
    for (const piece of chunk.split(/[\r\n]+/)) {
      const label = labels.find(([re]) => re.test(piece))
      if (!label) continue
      const percent = /(\d{1,3})%/.exec(piece)
      report(label[1], percent ? Math.min(100, Number(percent[1])) : null)
    }
  }
}

export function transportRequest(options: TransportOptions): Partial<Parameters<GitRunner['run']>[0]> {
  return {
    kind: 'transport' as const,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onStderr: progressParser(options.onProgress) } : {})
  }
}

export async function fetchRemote(runner: GitRunner, repo: Repo, policy: TransportPolicy, name: string, options: TransportOptions): Promise<void> {
  await inspectRemote(runner, repo, policy, name)
  const result = await runner.run({
    cwd: repo.root, ...transportRequest(options),
    args: ['fetch', '--progress', '--atomic', '--no-tags', '--no-prune', '--no-recurse-submodules', '--', name]
  })
  if (result.code !== 0) throw classifyFailure(result, 'El fetch no se ha completado.')
}

export function countUpdated(before: RepoState, after: RepoState, remote: string): FetchOutcome {
  const old = new Map(before.refs.map((r) => [r.ref, r.oid]))
  const updated = after.refs.filter((r) => r.ref.startsWith(`refs/remotes/${remote}/`) && !r.symref && old.get(r.ref) !== r.oid).length
  return { remote, updated }
}

/** Punta real de una rama en el remoto, o null si no existe. */
export async function remoteTip(runner: GitRunner, repo: Repo, remote: string, ref: string, options: TransportOptions, env?: Record<string, string>): Promise<string | null> {
  const result = await runner.run({
    cwd: repo.root, ...transportRequest(options), ...(env ? { env } : {}), args: ['ls-remote', '--exit-code', '--branches', '--', remote, ref]
  })
  if (result.code === 2) return null
  if (result.code !== 0) throw classifyFailure(result, 'No se ha podido consultar el remoto.')
  const line = out(result).split('\n').find((l) => l.split('\t')[1] === ref)
  return line ? line.split('\t')[0]! : null
}

export async function pullFF(runner: GitRunner, repo: Repo, policy: TransportPolicy, state: RepoState, options: TransportOptions): Promise<PullOutcome> {
  if (state.head.kind !== 'branch') throw new AppError('NO_UPSTREAM', 'Necesitas estar en una rama con commits.')
  const upstream = state.upstream
  if (!upstream) throw new AppError('NO_UPSTREAM', 'La rama no sigue a ninguna rama remota.')
  if (upstream.remote === '.' || !upstream.ref.startsWith('refs/remotes/')) throw new AppError('NO_UPSTREAM', 'La rama sigue a otra rama local, no a un remoto.')
  assertClean(state, 'avanzar la rama')

  await fetchRemote(runner, repo, policy, upstream.remote, options)
  const tip = await remoteTip(runner, repo, upstream.remote, upstream.remoteRef, options)
  if (tip === null) throw new AppError('UPSTREAM_GONE', `${upstream.name} ya no existe en el remoto. No se ha avanzado a una copia antigua.`)

  const now = await readState(runner, repo)
  if (now.headKey !== state.headKey) throw new AppError('STALE_STATE', 'La rama ha cambiado durante el fetch. Revisa el estado y repite.')
  assertClean(now, 'avanzar la rama')
  const verified = await runner.run({ cwd: repo.root, args: ['rev-parse', '--verify', '--end-of-options', `${upstream.ref}^{commit}`], quiet: true })
  const target = out(verified).trim()
  if (verified.code !== 0) throw new AppError('UPSTREAM_GONE', `No se encuentra ${upstream.name} tras el fetch.`)
  if (target !== tip) throw new AppError('STALE_STATE', 'El remoto ha vuelto a cambiar mientras se comprobaba. Repite el Pull.')
  const counts = await runner.run({ cwd: repo.root, args: ['rev-list', '--left-right', '--count', `HEAD...${target}`], quiet: true })
  if (counts.code !== 0) throw classifyFailure(counts, 'Git no ha podido comparar las ramas.')
  const [ahead, behind] = out(counts).trim().split('\t').map(Number) as [number, number]
  if (ahead > 0 && behind > 0)
    throw new AppError('DIVERGED', `La rama y ${upstream.name} han divergido: ${ahead} propios y ${behind} remotos. No se ha escrito nada; decide con Git si fusionar o rebasar.`)
  if (behind === 0) throw new AppError('UP_TO_DATE', ahead > 0 ? `No hay nada que traer. Tienes ${ahead} sin publicar.` : 'La rama ya está al día.')

  const from = state.head.oid
  const result = await runner.run({ cwd: repo.root, kind: 'write', args: ['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', target] })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido avanzar la rama.')
  // A la rama, no a HEAD: si otro programa cambió de rama justo antes, la que ha avanzado es la otra.
  const found = await contains(runner, repo, target, state.head.ref)
  if (!found) throw await astray(runner, repo, target, state.head.branch, found)
  return { from, to: target, commits: behind }
}

export interface PushPlanRecord {
  plan: PushPlan
  /** null cuando se publica una rama elegida por su nombre: da igual cuál esté activa. */
  headKey: string | null
  localRef: string
  pushUrl: string
  createdAt: number
}

/** Publicar una rama concreta en un sitio concreto, por ejemplo para abrir su PR. Lo que siga la rama no lo desvía. */
export interface PushTarget { ref: string; destinationRef: string }

export async function planPush(
  runner: GitRunner, repo: Repo, policy: TransportPolicy, state: RepoState, remoteName: string | null, planId: string, target: PushTarget | null = null
): Promise<PushPlanRecord> {
  if (target) return planBranchPush(runner, repo, policy, state, remoteName!, planId, target)
  if (state.head.kind !== 'branch') throw new AppError('NO_UPSTREAM', 'Necesitas estar en una rama con commits para publicarla.')
  const { branch, ref, oid } = state.head
  const upstream = state.upstream && state.upstream.remote !== '.' && state.upstream.remote !== '' ? state.upstream : null
  if (state.upstream?.remote === '.') throw new AppError('REMOTE_UNSUPPORTED', 'La rama sigue a otra rama local. Trama no publica con esa configuración.')

  const pushTo = await runner.run({ cwd: repo.root, args: ['config', '--get', `branch.${branch}.pushRemote`], quiet: true })
  const pushDefault = await runner.run({ cwd: repo.root, args: ['config', '--get', 'remote.pushDefault'], quiet: true })
  const configured = out(pushTo).trim() || out(pushDefault).trim()
  if (upstream && configured && configured !== upstream.remote)
    throw new AppError('REMOTE_UNSUPPORTED', `Git está configurado para publicar en «${configured}» y seguir a «${upstream.remote}». Trama no opera con flujos triangulares.`)

  let remote: string
  if (upstream) remote = upstream.remote
  else if (remoteName !== null) remote = remoteName
  else if (state.remotes.length === 1) remote = state.remotes[0]!.name
  else if (state.remotes.length === 0) throw new AppError('NO_UPSTREAM', 'El repositorio no tiene remotos configurados.')
  else throw new AppError('NO_UPSTREAM', 'Hay varios remotos. Elige en cuál publicar la rama.')

  const config = await inspectRemote(runner, repo, policy, remote)
  if (config.pushUrl === null)
    throw new AppError('REMOTE_UNSUPPORTED', `«${remote}» publica en ${config.pushUrlCount} direcciones a la vez. Trama exige un único destino.`)
  const destinationRef = upstream ? upstream.remoteRef : ref
  if (!destinationRef.startsWith('refs/heads/')) throw new AppError('REMOTE_UNSUPPORTED', 'La rama sigue a una referencia que no es una rama remota.')
  const tracking = `refs/remotes/${remote}/${destinationRef.slice(11)}`
  const known = state.refs.find((r) => r.ref === (upstream?.ref ?? tracking))?.oid ?? null
  return describePush(runner, repo, { planId, branch, oid, remote, destinationRef, setUpstream: !upstream, known, headKey: state.headKey, localRef: ref }, config, config.pushUrl)
}

async function planBranchPush(runner: GitRunner, repo: Repo, policy: TransportPolicy, state: RepoState, remote: string, planId: string, { ref, destinationRef }: PushTarget): Promise<PushPlanRecord> {
  const own = state.refs.find((r) => r.ref === ref && ref.startsWith('refs/heads/'))
  if (!own) throw new AppError('NOT_FOUND', 'Esa rama local ya no existe.')
  const config = await inspectRemote(runner, repo, policy, remote)
  if (config.pushUrl === null) throw new AppError('REMOTE_UNSUPPORTED', `«${remote}» publica en ${config.pushUrlCount} direcciones a la vez. Trama exige un único destino.`)
  const known = state.refs.find((r) => r.ref === `refs/remotes/${remote}/${destinationRef.slice(11)}`)?.oid ?? null
  const upstream = upstreamOf(own, (r) => state.refs.some((x) => x.ref === r))
  return describePush(runner, repo, { planId, branch: ref.slice(11), oid: own.oid, remote, destinationRef, setUpstream: upstream === null, known, headKey: null, localRef: ref }, config, config.pushUrl)
}

interface PushFacts { planId: string; branch: string; oid: string; remote: string; destinationRef: string; setUpstream: boolean; known: string | null; headKey: string | null; localRef: string }
async function describePush(runner: GitRunner, repo: Repo, facts: PushFacts, config: RemoteConfig, pushUrl: string): Promise<PushPlanRecord> {
  const { oid, known, remote } = facts
  const exclude = known ? [`^${known}`] : [`--remotes=${remote}`]
  const range = known ? [oid, ...exclude] : [oid, '--not', ...exclude]
  const total = await runner.run({ cwd: repo.root, args: ['rev-list', '--count', ...range, '--'], quiet: true })
  const list = await runner.run({ cwd: repo.root, args: ['log', '-z', '--no-show-signature', '--no-color', '--max-count=100', '--format=%H%x00%s', ...range, '--'], quiet: true })
  const fields = list.code === 0 ? out(list).split('\0') : []
  const outgoing: { oid: string; subject: string }[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) outgoing.push({ oid: fields[i]!, subject: fields[i + 1]! })
  let behind: number | null = null
  if (known) {
    const b = await runner.run({ cwd: repo.root, args: ['rev-list', '--count', known, `^${oid}`, '--'], quiet: true })
    if (b.code === 0) behind = Number(out(b).trim())
  }
  return {
    plan: {
      planId: facts.planId, branch: facts.branch, oid, remote, destination: redactSecrets(pushUrl),
      readsFrom: config.fetchUrl === pushUrl ? null : redactSecrets(config.fetchUrl), destinationRef: facts.destinationRef, setUpstream: facts.setUpstream,
      outgoing: list.code === 0 ? outgoing : null, outgoingTotal: total.code === 0 ? Number(out(total).trim()) : null, behind
    },
    headKey: facts.headKey, localRef: facts.localRef, pushUrl, createdAt: Date.now()
  }
}

/** Errores anteriores a cualquier envío: el remoto no puede haber recibido nada. */
const NEVER_CONNECTED = /Could not resolve host|Connection refused|Failed to connect|No route to host|Network is unreachable|Connection timed out/i

/**
 * Envía exactamente el commit revisado. El origen del refspec es su OID, no la rama: si otro programa la
 * hace avanzar después de la última comprobación, lo nuevo no sale. La dirección también va fijada.
 */
export async function push(
  runner: GitRunner, repo: Repo, policy: TransportPolicy, state: RepoState, record: PushPlanRecord, options: TransportOptions, onLaunch: () => void = () => undefined
): Promise<PushOutcome> {
  const { plan } = record
  const local = state.refs.find((r) => r.ref === record.localRef)
  if ((record.headKey !== null && (state.headKey !== record.headKey || state.head.kind !== 'branch')) || local?.oid !== plan.oid)
    throw new AppError('STALE_STATE', 'La rama ha cambiado desde que se preparó el envío. Revísalo de nuevo.')
  const own = upstreamOf(local, () => true)
  const upstream = own && own.remote !== '.' ? own : null
  if (plan.setUpstream ? upstream !== null : record.headKey !== null && (upstream?.remote !== plan.remote || upstream.remoteRef !== plan.destinationRef))
    throw new AppError('STALE_STATE', 'La rama remota asociada ha cambiado. Revisa el envío de nuevo.')
  const config = await inspectRemote(runner, repo, policy, plan.remote)
  if (config.pushUrl !== record.pushUrl) throw new AppError('STALE_STATE', 'La dirección del remoto ha cambiado. Revisa el envío de nuevo.')
  if (!(await resolvesTo(runner, repo, plan.remote, record.pushUrl, 'push')))
    throw new AppError('REMOTE_UNSUPPORTED', 'Tu configuración reescribe dos veces la dirección de este remoto y Trama no puede fijar el destino que has revisado.')

  let result: GitResult
  onLaunch()
  try {
    result = await runner.run({
      cwd: repo.root, ...transportRequest(options), env: pinnedUrl(plan.remote, record.pushUrl, 'push'),
      args: ['push', '--porcelain', '--progress', '--no-follow-tags', '--no-recurse-submodules', '--', plan.remote, `${plan.oid}:${plan.destinationRef}`]
    })
  } catch (error) {
    if (error instanceof AppError && (error.code === 'CANCELLED' || error.code === 'TIMEOUT'))
      throw new AppError('RESULT_UNKNOWN', 'El envío se ha interrumpido. El remoto puede haberlo recibido: compruébalo antes de repetir.')
    throw error
  }
  const status = out(result).split('\n').map((l) => /^([ +*=!-])\t([^\t]*):([^\t]*)\t(.*)$/.exec(l)).find((m) => m?.[3] === plan.destinationRef)
  if (result.code === 0 && status && ' *='.includes(status[1]!)) {
    const tracking = plan.setUpstream ? await followRemote(runner, repo, policy, record) : null
    return {
      branch: plan.branch, destination: plan.destination, oid: plan.oid, created: status[1] === '*', upToDate: status[1] === '=',
      tracking: tracking === null ? 'unchanged' : tracking === '' ? 'configured' : 'pending', ...(tracking ? { trackingReason: tracking } : {})
    }
  }
  const detail = safeDetail(result.stderr)
  if (status?.[1] === '!') {
    const why = status[4]!
    if (causeOf(`${why}\n${result.stderr}`) === 'protected')
      throw new AppError('BRANCH_PROTECTED', `El servidor protege ${plan.destinationRef.slice(11)} y no admite envíos directos. No se ha publicado nada: publica tu trabajo en otra rama y abre una PR.`, { ...(detail ? { detail } : {}) })
    throw new AppError('PUSH_REJECTED',
      /non-fast-forward|fetch first|stale info/i.test(why)
        ? 'El remoto tiene commits que tú no tienes. Haz Fetch y revisa la divergencia; Trama nunca fuerza un envío.'
        : 'El remoto ha rechazado el envío: una regla o un hook del servidor no lo admite. Debajo está lo que ha contestado.',
      // El motivo viaja por la salida, no por los errores: se pone delante para que conste.
      { detail: safeDetail(`! [rejected] ${plan.destinationRef.replace('refs/heads/', '')} (${why.replace(/^\[[^\]]*\]\s*\(?|\)$/g, '')})\n${detail ?? ''}`) })
  }
  const failure = classifyFailure(result, 'El envío no se ha completado.')
  if (failure.code === 'NETWORK' && !NEVER_CONNECTED.test(result.stderr))
    throw new AppError('RESULT_UNKNOWN', 'Se ha perdido la conexión durante el envío. El remoto puede haberlo recibido: compruébalo antes de repetir.', { ...(detail ? { detail } : {}) })
  if (failure.code === 'GIT_FAILED' && hasHook(repo, ['pre-push']))
    throw new AppError('HOOK_REJECTED', 'El hook pre-push ha detenido el envío.', { ...(detail ? { detail } : {}) })
  throw failure
}

/**
 * Primera publicación: con un OID como origen, `-u` no asocia ninguna rama. El seguimiento se configura
 * después, solo si todo sigue siendo lo que se aprobó. Devuelve '' si queda hecho o el motivo si no.
 */
async function followRemote(runner: GitRunner, repo: Repo, policy: TransportPolicy, record: PushPlanRecord): Promise<string> {
  const { plan } = record
  const tracking = `refs/remotes/${plan.remote}/${plan.destinationRef.slice(11)}`
  try {
    const now = await readState(runner, repo)
    const local = now.refs.find((r) => r.ref === record.localRef)
    if (!local) return `La rama ${plan.branch} ya no existe en este repositorio.`
    if (local.oid !== plan.oid) {
      const descends = await runner.run({ cwd: repo.root, quiet: true, args: ['merge-base', '--is-ancestor', plan.oid, local.oid] })
      if (descends.code !== 0) return `La rama ${plan.branch} se ha reescrito mientras se enviaba.`
    }
    if (local.upstream) return `Otro programa ha configurado el seguimiento de ${plan.branch}.`
    if (now.refs.find((r) => r.ref === tracking)?.oid !== plan.oid) return `Este clon no tiene una copia de ${plan.remote}/${plan.destinationRef.slice(11)}.`
    if ((await inspectRemote(runner, repo, policy, plan.remote)).pushUrl !== record.pushUrl) return 'La dirección del remoto ha cambiado mientras se enviaba.'
    const set = await runner.run({ cwd: repo.root, kind: 'write', args: ['branch', `--set-upstream-to=${tracking}`, '--', plan.branch] })
    const check = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--format=%(upstream)', record.localRef] })
    return set.code === 0 && out(check).trim() === tracking ? '' : 'Git no ha podido guardar el seguimiento en la configuración.'
  } catch {
    return 'No se ha podido comprobar la configuración local.'
  }
}

/** Pregunta por la rama exacta en el destino de escritura aprobado, que puede no ser el de lectura. */
export async function checkPush(runner: GitRunner, repo: Repo, policy: TransportPolicy, record: PushPlanRecord, options: TransportOptions): Promise<PushCheck> {
  const { plan } = record
  const base = { destination: plan.destination }
  const unknown = (reason: string): PushCheck => ({ ...base, status: 'unknown', published: null, remoteOid: null, reason })
  const transport = transportOf(record.pushUrl)
  if (transport !== 'https' && transport !== 'ssh' && !(transport === 'local' && policy.allowLocal)) return unknown('El destino usa un transporte que Trama no admite.')
  if (!(await resolvesTo(runner, repo, plan.remote, record.pushUrl, 'read').catch(() => false)))
    return unknown('Tu configuración ha cambiado y Trama no puede consultar con seguridad el destino que aprobaste.')
  let tip: string | null
  try {
    tip = await remoteTip(runner, repo, plan.remote, plan.destinationRef, options, pinnedUrl(plan.remote, record.pushUrl, 'read'))
  } catch (error) {
    return unknown(error instanceof AppError ? error.message : 'No se ha podido consultar el destino.')
  }
  if (tip === null) return { ...base, status: 'absent', published: false, remoteOid: null }
  if (tip === plan.oid) return { ...base, status: 'confirmed', published: true, remoteOid: tip }
  // Una punta distinta no demuestra nada por sí sola. Solo si el commit está aquí se puede saber si lo incluye.
  const contains = await runner.run({ cwd: repo.root, quiet: true, args: ['merge-base', '--is-ancestor', plan.oid, tip] }).catch(() => null)
  if (contains?.code === 0) return { ...base, status: 'contained', published: true, remoteOid: tip }
  return { ...base, status: 'different', published: null, remoteOid: tip }
}
