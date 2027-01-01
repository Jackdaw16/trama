import type { RemoteTag, TagDetails, TagOutcome, TagPlan, TagAction } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { causeOf } from './connection'
import type { GitRunner } from './exec'
import { dropUnused, savePoint, type RecoveryEntry, type RecoveryJournal } from './recovery'
import { redactSecrets, safeDetail } from './redact'
import { inspectRemote, pinnedUrl, resolvesTo, transportRequest, type TransportOptions, type TransportPolicy } from './remotes'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Tags. Uno de este clon y uno del remoto con el mismo nombre son dos cosas distintas, y se publican, se traen y se
 * eliminan por separado. Nunca se mueve un tag que ya existe: quien lo tenga no se enteraría.
 */
export interface TagRecord { plan: TagPlan; createdAt: number; pushUrl: string | null }

const out = (b: Buffer): string => b.toString('utf8')
const lower = (ref: string): string => ref.toLowerCase()

export async function validateTagName(runner: GitRunner, repo: Repo, state: RepoState, name: string): Promise<void> {
  const invalid = (why: string): AppError => new AppError('INVALID_REF_NAME', why)
  if (name === '') throw invalid('Escribe un nombre para el tag.')
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(name)) throw invalid('El nombre no puede contener espacios ni caracteres de control.')
  if (name.startsWith('-') || name.startsWith('refs/') || /^(HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD)$/i.test(name)) throw invalid('Ese nombre tiene un significado especial para Git.')
  if (/^[0-9a-f]{7,64}$/.test(name)) throw invalid('Ese nombre se confundiría con el identificador de un commit.')
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['check-ref-format', `refs/tags/${name}`] })
  if (r.code !== 0) throw invalid('Git no admite ese nombre de tag.')
  for (const { ref } of state.refs) {
    if (lower(ref) === lower(`refs/tags/${name}`)) throw new AppError('REF_EXISTS', `Ya existe el tag ${ref.slice(10)}. Trama no mueve un tag: quien lo tenga no se enteraría.`)
    if (ref === `refs/heads/${name}` || ref === `refs/remotes/${name}`) throw new AppError('REF_EXISTS', 'Ya existe una rama con ese nombre y la referencia sería ambigua.')
    if (ref.startsWith(`refs/tags/${name}/`) || `refs/tags/${name}`.startsWith(`${ref}/`)) throw new AppError('REF_EXISTS', `Choca con el tag ${ref.slice(10)}: Git no permite que uno sea carpeta del otro.`)
  }
}

/** Con mensaje es un tag anotado, con autor y fecha, y se firma si así está configurado. Sin él, solo un nombre para el commit. */
export async function createTag(runner: GitRunner, repo: Repo, state: RepoState, name: string, oid: string, message: string | null): Promise<TagOutcome> {
  await validateTagName(runner, repo, state, name)
  const type = await runner.run({ cwd: repo.root, quiet: true, args: ['cat-file', '-t', oid] })
  if (out(type.stdout).trim() !== 'commit') throw new AppError('NOT_FOUND', 'Ese commit no existe en este clon.')
  if (message?.includes('\0')) throw new AppError('BAD_REQUEST', 'El mensaje contiene caracteres no permitidos.')
  if (message !== null && message.trim() === '') throw new AppError('EMPTY_MESSAGE', 'Un tag anotado necesita un mensaje.')
  const r = await runner.run({
    cwd: repo.root, kind: 'write', ...(message === null ? {} : { stdin: `${message.trim()}\n` }),
    args: ['tag', ...(message === null ? ['--no-sign'] : ['-a', '--cleanup=whitespace', '-F', '-']), '--', name, oid]
  })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido crear el tag.')
  const now = await readLocal(runner, repo, name)
  if (now?.target !== oid) throw new AppError('RESULT_UNKNOWN', `Git ha terminado, pero ${name} no apunta al commit esperado. Revísalo.`)
  return { name, oid: now.oid }
}

const FORMAT = ['objectname', 'objecttype', '*objectname', '*objecttype', 'taggername', 'taggeremail', 'taggerdate:unix', 'contents:subject', 'contents:body', 'contents:signature'].map((f) => `%(${f})`).join('%00')
async function readLocal(runner: GitRunner, repo: Repo, name: string): Promise<(TagDetails & { target: string }) | null> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', `--format=${FORMAT}`, `refs/tags/${name}`] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer el tag.')
  const f = out(r.stdout).replace(/\n$/, '').split('\0')
  if (f.length < 10) return null
  const annotated = f[1] === 'tag'
  return {
    name, oid: f[0]!, target: annotated ? f[2]! : f[0]!, targetType: annotated ? f[3]! : f[1]!, annotated,
    tagger: annotated ? `${f[4]} ${f[5]}`.trim() : null, time: annotated ? Number(f[6]) || null : null, message: annotated ? [f[7]!, f[8]!.trim()].filter(Boolean).join('\n\n') : null, signed: annotated && f[9]!.trim() !== ''
  }
}
export async function readTag(runner: GitRunner, repo: Repo, name: string): Promise<TagDetails> {
  const tag = await readLocal(runner, repo, name)
  if (!tag) throw new AppError('NOT_FOUND', 'Ese tag ya no está en este clon.')
  return tag
}

/** Los tags que tiene ahora mismo el remoto. Pregunta por la red y no trae nada. */
export async function readRemoteTags(runner: GitRunner, repo: Repo, policy: TransportPolicy, remote: string, options: TransportOptions): Promise<RemoteTag[]> {
  await inspectRemote(runner, repo, policy, remote)
  const r = await runner.run({ cwd: repo.root, ...transportRequest(options), args: ['ls-remote', '--tags', '--', remote] })
  if (r.code !== 0) throw classifyFailure(r, 'No se ha podido consultar el remoto.')
  return parseRemoteTags(out(r.stdout))
}
function parseRemoteTags(text: string): RemoteTag[] {
  const tags = new Map<string, RemoteTag>()
  for (const line of text.split('\n')) {
    const [, oid, name, peeled] = /^([0-9a-f]{40,64})\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line) ?? []
    if (!oid || !name) continue
    if (peeled) tags.set(name, { ...tags.get(name)!, target: oid }); else tags.set(name, { name, oid, target: oid })
  }
  return [...tags.values()]
}
async function remoteTag(runner: GitRunner, repo: Repo, remote: string, name: string, options: TransportOptions, env?: Record<string, string>): Promise<RemoteTag | null> {
  const r = await runner.run({ cwd: repo.root, ...transportRequest(options), ...(env ? { env } : {}), args: ['ls-remote', '--tags', '--', remote, `refs/tags/${name}`, `refs/tags/${name}^{}`] })
  if (r.code !== 0) throw classifyFailure(r, 'No se ha podido consultar el remoto.')
  return parseRemoteTags(out(r.stdout)).find((t) => t.name === name) ?? null
}

/** Revisión de una acción sobre un tag que ya existe aquí, en el remoto o en los dos. */
export async function planTag(runner: GitRunner, repo: Repo, policy: TransportPolicy, action: TagAction, name: string, remote: string | null, planId: string, options: TransportOptions): Promise<TagRecord> {
  const mine = await readLocal(runner, repo, name)
  const plan: TagPlan = { planId, action, name, remote, destination: null, oid: '', commits: null, notes: [] }
  const record: TagRecord = { plan, createdAt: Date.now(), pushUrl: null }
  const gone = (where: string): AppError => new AppError('NOT_FOUND', `${name} ya no está en ${where}.`)
  if (action === 'delete-local') {
    if (!mine) throw gone('este clon')
    plan.oid = mine.oid
    return record
  }
  if (remote === null) throw new AppError('BAD_REQUEST', 'Falta elegir el remoto.')
  const config = await inspectRemote(runner, repo, policy, remote)
  if (config.pushUrl === null) throw new AppError('REMOTE_UNSUPPORTED', `«${remote}» publica en ${config.pushUrlCount} direcciones a la vez. Trama exige un único destino.`)
  plan.destination = redactSecrets(action === 'fetch' ? config.fetchUrl : config.pushUrl)
  // Publicar y borrar miran donde se va a escribir, que puede no ser de donde se lee.
  if (action !== 'fetch' && !(await resolvesTo(runner, repo, remote, config.pushUrl, 'read'))) throw new AppError('REMOTE_UNSUPPORTED', 'Tu configuración reescribe la dirección de este remoto y Trama no puede consultar el destino con seguridad.')
  const theirs = await remoteTag(runner, repo, remote, name, options, action === 'fetch' ? undefined : pinnedUrl(remote, config.pushUrl, 'read'))
  if (action === 'publish') {
    if (!mine) throw gone('este clon')
    if (theirs) throw new AppError('REF_EXISTS', theirs.oid === mine.oid ? `${name} ya está publicado en ${remote}, y es el mismo.` : `${remote} ya tiene un tag ${name} y es otro. Trama no lo sustituye: quien lo haya descargado se quedaría con el antiguo sin saberlo.`)
    plan.oid = mine.oid
    record.pushUrl = config.pushUrl
    const n = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--count', mine.target, '--not', `--remotes=${remote}`, '--'] })
    plan.commits = n.code === 0 ? Number(out(n.stdout).trim()) : null
    return record
  }
  if (!theirs) throw gone(remote)
  plan.oid = theirs.oid
  if (action === 'fetch') {
    if (mine) throw new AppError('REF_EXISTS', theirs.oid === mine.oid ? `Ya tienes ${name}, y es el mismo.` : `Aquí ya hay un tag ${name} y es otro. Trama no lo sustituye: elimina antes el de este clon si es el que sobra.`)
    return record
  }
  record.pushUrl = config.pushUrl
  const known = await runner.run({ cwd: repo.root, quiet: true, args: ['cat-file', '-e', theirs.oid] })
  // Sin el objeto aquí no habría con qué volver a crearlo.
  if (known.code !== 0) throw new AppError('OBJECTS_MISSING', `Este clon no tiene el tag que hay en ${remote}. Tráelo antes: así queda una copia con la que volver a crearlo.`)
  if (mine?.oid !== theirs.oid) plan.notes.push(mine ? 'El de este clon es otro y no se toca.' : 'En este clon ya no está. Se guarda en Puntos de recuperación.')
  return record
}

const stale = (what: string): AppError => new AppError('STALE_STATE', `${what} No se ha hecho nada: revísalo otra vez.`)

export async function runTag(runner: GitRunner, repo: Repo, policy: TransportPolicy, journal: RecoveryJournal, { plan, pushUrl }: TagRecord, options: TransportOptions): Promise<TagOutcome> {
  const { name, action, oid, remote } = plan
  const ref = `refs/tags/${name}`
  const done: TagOutcome = { name, oid }
  const mine = await readLocal(runner, repo, name)
  if (action === 'delete-local') {
    if (mine?.oid !== oid) throw stale(`${name} ha cambiado o ya no está.`)
    const point = await savePoint(runner, repo, journal, { operation: 'tag', branch: name, before: oid })
    const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', '--no-deref', '-d', ref, oid] })
    if (r.code === 0) return { ...done, pointId: point.id }
    await discardIfThere(runner, repo, journal, point, ref)
    throw classifyFailure(r, 'Git no ha podido eliminar el tag. Sigue donde estaba.')
  }
  const config = await inspectRemote(runner, repo, policy, remote!)
  if (action === 'fetch') {
    const r = await runner.run({ cwd: repo.root, ...transportRequest(options), args: ['fetch', '--progress', '--atomic', '--no-tags', '--no-prune', '--no-recurse-submodules', '--', remote!, `${ref}:${ref}`] })
    if (r.code !== 0) throw /would clobber existing tag/.test(r.stderr) ? stale(`Mientras tanto ha aparecido aquí un tag ${name}.`) : classifyFailure(r, 'No se ha podido traer el tag.')
    const now = await readLocal(runner, repo, name)
    return { name, oid: now?.oid ?? oid, ...(now && now.oid !== oid ? { moved: true } : {}) }
  }
  if (config.pushUrl !== pushUrl) throw stale('La dirección del remoto ha cambiado.')
  if (!(await resolvesTo(runner, repo, remote!, pushUrl!, 'push'))) throw new AppError('REMOTE_UNSUPPORTED', 'Tu configuración reescribe dos veces la dirección de este remoto y Trama no puede fijar el destino que has revisado.')
  if (action === 'publish' && mine?.oid !== oid) throw stale(`${name} ha cambiado o ya no está.`)
  const keep = action === 'delete-remote' && mine?.oid !== oid ? await savePoint(runner, repo, journal, { operation: 'tag', branch: name, before: oid }) : null
  // Publicar crea, nunca sustituye. Borrar exige que allí siga el mismo que se revisó: el arrendamiento solo añade esa condición.
  const args = action === 'publish' ? ['--', remote!, `${oid}:${ref}`] : [`--force-with-lease=${ref}:${oid}`, '--', remote!, `:${ref}`]
  let r
  try {
    r = await runner.run({ cwd: repo.root, ...transportRequest(options), env: pinnedUrl(remote!, pushUrl!, 'push'), args: ['push', '--porcelain', '--progress', '--no-follow-tags', '--no-recurse-submodules', ...args] })
  } catch (error) {
    if (error instanceof AppError && (error.code === 'CANCELLED' || error.code === 'TIMEOUT')) throw new AppError('RESULT_UNKNOWN', `Se ha interrumpido. ${remote} puede haberlo recibido: consulta sus tags antes de repetir.`)
    throw error
  }
  const line = out(r.stdout).split('\n').map((l) => /^([ +*=!-])\t[^\t]*:([^\t]*)\t(.*)$/.exec(l)).find((m) => m?.[2] === ref)
  if (r.code === 0 && line && '*-'.includes(line[1]!)) return { ...done, ...(keep ? { pointId: keep.id } : {}) }
  const detail = safeDetail(r.stderr)
  const extra = detail ? { detail } : {}
  if (line?.[1] === '!') {
    if (keep) await dropUnused(runner, repo, journal, keep).catch(() => undefined)
    if (/already exists/.test(line[3]!)) throw new AppError('STALE_STATE', `Mientras tanto ha aparecido un tag ${name} en ${remote}. No se ha sustituido.`, extra)
    if (/stale info/.test(line[3]!)) throw new AppError('STALE_STATE', `${name} ha cambiado en ${remote} o ya no está. No se ha eliminado.`, extra)
    throw new AppError(causeOf(`${line[3]}\n${r.stderr}`) === 'protected' ? 'BRANCH_PROTECTED' : 'PUSH_REJECTED', `${remote} lo ha rechazado: una regla o un hook del servidor no lo admite.`, extra)
  }
  const failure = classifyFailure(r, 'No se ha completado.')
  // Cortado a mitad: puede haber llegado. Si ni siquiera se conectó, no.
  if (failure.code === 'NETWORK' && causeOf(r.stderr) === 'cut') throw new AppError('RESULT_UNKNOWN', `Se ha cortado la conexión. ${remote} puede haberlo recibido: consulta sus tags antes de repetir.`, extra)
  if (keep) await dropUnused(runner, repo, journal, keep).catch(() => undefined)
  throw failure
}
/** Falló al borrar: el punto solo sobra si el tag sigue en su sitio. */
async function discardIfThere(runner: GitRunner, repo: Repo, journal: RecoveryJournal, point: RecoveryEntry, ref: string): Promise<void> {
  const now = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-parse', '--quiet', '--verify', ref] }).catch(() => null)
  if (now && out(now.stdout).trim() === point.before) await dropUnused(runner, repo, journal, point).catch(() => undefined)
}

/** Vuelve a crear un tag eliminado a partir de su punto de recuperación, con el mismo objeto: mensaje, autor y firma incluidos. */
export async function restoreTag(runner: GitRunner, repo: Repo, state: RepoState, name: string, oid: string): Promise<TagOutcome> {
  await validateTagName(runner, repo, state, name)
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-ref', '--no-deref', `refs/tags/${name}`, oid, '0'.repeat(oid.length)] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido volver a crear el tag.')
  return { name, oid }
}
