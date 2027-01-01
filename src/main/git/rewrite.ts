import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { RewriteStop } from '../../shared/types'
import { readParents } from './commits'
import type { GitRunner } from './exec'
import type { Repo } from './repo'
import { blockedReason, type RepoState } from './state'

/**
 * ¿Se puede sustituir o deshacer el último commit sin estropearle nada a nadie? Solo si consta que es privado. Que la rama no siga a
 * ninguna remota no lo demuestra, y lo que este clon sabe de sus remotos es lo que vio la última vez. Ante la duda, no.
 * Todo son lecturas locales: preguntar al remoto es otra acción, y la pide quien usa Trama.
 */
export interface TipReview {
  stops: RewriteStop[]
  notes: string[]
  parents: string[]
  /** Última vez que consta que se consultó un remoto, en milisegundos. */
  lastFetch: number | null
}

/** Nunca se reescriben, tampoco sin remotos. Además, la predeterminada de cada remoto. */
const PROTECTED = ['main', 'master', 'trunk']
export function protectedNames(state: Pick<RepoState, 'refs' | 'remotes'>): Set<string> {
  const names = new Set(PROTECTED)
  for (const { name } of state.remotes) {
    const target = state.refs.find((r) => r.ref === `refs/remotes/${name}/HEAD`)?.symref
    if (target?.startsWith(`refs/remotes/${name}/`)) names.add(target.slice(`refs/remotes/${name}/`.length).toLowerCase())
  }
  return names
}

const lines = (b: Buffer): string[] => b.toString('utf8').split('\n').filter(Boolean)
const some = (names: string[]): string => `${names.slice(0, 2).join(' y en ')}${names.length > 2 ? ` y ${names.length - 2} más` : ''}`
/** Las reglas son las mismas para corregir y para deshacer. Lo que cambia es la consecuencia y qué hacer en su lugar. */
const WORDS = {
  amend: {
    again: 'Haz otro commit con la corrección, o crea una rama desde aquí.', no: 'Trama no lo sustituye', published: 'Cambiarlo aquí dejaría dos versiones del mismo commit.', tagged: 'que seguiría en la versión anterior',
    merge: 'Es un commit de fusión. Trama todavía no los corrige: hazlo con Git, o corrige en otro commit.', shallow: 'Sustituirlo cortaría la historia.', also: 'que se quedará con la versión anterior'
  },
  uncommit: {
    again: 'Reviértelo con otro commit, o crea una rama desde aquí.', no: 'Trama no lo deshace', published: 'Quitarlo de aquí no lo quita de allí.', tagged: 'que lo seguiría teniendo',
    merge: 'Es un commit de fusión, y Trama no los deshace. Reviértelo con otro commit.', shallow: 'No hay a dónde volver.', also: 'que lo conserva'
  }
} as const
export type Rewrite = keyof typeof WORDS

/** `doubtful`: commits de envíos que Trama lanzó y no sabe si llegaron. */
export async function reviewTip(runner: GitRunner, repo: Repo, state: RepoState, doubtful: string[], intent: Rewrite): Promise<TipReview> {
  const words = WORDS[intent]
  const out: TipReview = { stops: [], notes: [], parents: [], lastFetch: await lastFetch(repo) }
  const stop = (code: RewriteStop['code'], text: string): void => { out.stops.push({ code, text }) }
  const blocked = blockedReason(state)
  if (blocked) { stop('operation', blocked); return out }
  if (state.head.kind === 'unborn') { stop('nothing', 'La rama todavía no tiene ningún commit.'); return out }
  if (state.head.kind === 'detached') { stop('nothing', 'HEAD está separado de cualquier rama. Crea una rama aquí antes.'); return out }
  const { oid, branch, ref } = state.head
  if (protectedNames(state).has(branch.toLowerCase())) stop('protected', `${branch} está protegida: Trama no cambia lo que ya está en ella. ${words.again}`)

  const { parents, missing } = await readParents(runner, repo, oid)
  out.parents = parents
  if (missing.length > 0) stop('shallow', `El padre de este commit no está en este clon poco profundo. ${words.shallow}`)
  if (parents.length > 1) stop('merge', words.merge)

  const holders = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', `--contains=${oid}`, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'] })
  if (holders.code !== 0) { stop('unsure', `Git no ha podido decir qué ramas contienen este commit. ${words.again}`); return out }
  const within = lines(holders.stdout)
  const short = (space: string): string[] => within.filter((r) => r.startsWith(space) && !state.refs.find((x) => x.ref === r)?.symref).map((r) => r.slice(space.length))
  const [remote, tags, locals] = [short('refs/remotes/'), short('refs/tags/'), short('refs/heads/')]
  if (remote.length > 0) stop('published', `Ya está publicado en ${some(remote)}. ${words.published} ${words.again}`)
  if (tags.length > 0) stop('tagged', `Tiene el tag ${some(tags)}, ${words.tagged}. ${words.again}`)
  if (out.stops.length > 0) return out

  const doubt = await firstDoubt(runner, repo, state, [oid], locals, doubtful)
  if (doubt) { stop('unsure', `${doubt} Como puede que alguien ya lo tenga, ${words.no}. ${words.again}`); return out }

  const others = locals.filter((name) => name !== ref.slice(11))
  if (others.length > 0) out.notes.push(`También está en ${some(others)}, ${words.also}.`)
  return out
}

/**
 * Lo mismo para varios commits seguidos del final de una rama, esté activa o no. `oids`: del más antiguo al más reciente. Si
 * alguien tiene el más antiguo de ellos, ya no son solo de aquí.
 */
export async function reviewSeries(runner: GitRunner, repo: Repo, state: RepoState, ref: string, oids: string[], doubtful: string[]): Promise<{ stops: RewriteStop[]; notes: string[] }> {
  const branch = ref.slice(11)
  const out = { stops: [] as RewriteStop[], notes: [] as string[] }
  const stop = (code: RewriteStop['code'], text: string): void => { out.stops.push({ code, text }) }
  const instead = 'Reviértelos con commits nuevos, o trabaja en una rama creada desde aquí.'
  if (protectedNames(state).has(branch.toLowerCase())) { stop('protected', `${branch} está protegida: Trama no cambia lo que ya está en ella.`); return out }
  const list = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--no-walk=unsorted', '--parents', '--stdin'], stdin: `${oids.join('\n')}\n` })
  if (list.code !== 0) { stop('shallow', 'Falta alguno de esos commits en este clon.'); return out }
  if (lines(list.stdout).some((l) => l.split(' ').length > 2)) stop('merge', 'Entre ellos hay un commit de fusión, y Trama no reescribe historias con fusiones.')
  const oldest = oids[0]!
  const holders = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', `--contains=${oldest}`, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'] })
  if (holders.code !== 0) { stop('unsure', `Git no ha podido decir qué ramas los contienen. ${instead}`); return out }
  const within = lines(holders.stdout)
  const short = (space: string): string[] => within.filter((r) => r.startsWith(space) && !state.refs.find((x) => x.ref === r)?.symref).map((r) => r.slice(space.length))
  const [remote, tags, locals] = [short('refs/remotes/'), short('refs/tags/'), short('refs/heads/')]
  const many = oids.length > 1
  if (remote.length > 0) stop('published', `${many ? 'Alguno ya está publicado' : 'Ya está publicado'} en ${some(remote)}. Cambiarlo aquí dejaría dos versiones del mismo trabajo. ${instead}`)
  if (tags.length > 0) stop('tagged', `El tag ${some(tags)} lleva a ${many ? 'uno de ellos' : 'él'} y seguiría en la versión anterior. ${instead}`)
  if (out.stops.length > 0) return out
  const doubt = await firstDoubt(runner, repo, state, oids, locals, doubtful)
  if (doubt) { stop('unsure', `${doubt} Como puede que alguien ya ${many ? 'los' : 'lo'} tenga, Trama no ${many ? 'los' : 'lo'} cambia. ${instead}`); return out }
  const others = locals.filter((name) => name !== branch)
  if (others.length > 0) out.notes.push(`${some(others)} también ${many ? 'parte de ellos' : 'lo tiene'} y se ${others.length === 1 ? 'queda' : 'quedan'} con la versión anterior.`)
  return out
}

/** La primera razón para no fiarse de que los commits sean privados, o null si no hay ninguna. */
async function firstDoubt(runner: GitRunner, repo: Repo, state: RepoState, oids: string[], locals: string[], doubtful: string[]): Promise<string | null> {
  const oid = oids[0]!
  // ¿Lo incluye alguno de estos commits? Que falte alguno en el clon no cambia la respuesta de los demás.
  const within = async (oids: string[]): Promise<boolean> => {
    if (oids.length === 0) return false
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--max-count=1', '--ignore-missing', '--stdin'], stdin: `${oid}\n--not\n${[...new Set(oids)].join('\n')}\n` })
    return r.code !== 0 || r.stdout.length === 0
  }
  if (await within(doubtful)) return 'Trama lo envió antes y no sabe si llegó.'
  const own = state.refs.filter((r) => r.ref.startsWith('refs/heads/') && locals.includes(r.ref.slice(11)))
  const known = new Set(state.refs.map((r) => r.ref))
  const gone = own.find((r) => r.upstream.startsWith('refs/remotes/') && !known.has(r.upstream))
  if (gone) return `${gone.ref.slice(11)} seguía a ${gone.upstream.slice(13)}, que ya no existe aquí: pudo publicarse antes de que la borraran.`
  // Una rama remota que alguien reescribió puede haberlo tenido. Queda en su registro.
  const followed = new Set([...own.map((r) => r.upstream), ...own.flatMap((r) => state.remotes.map(({ name }) => `refs/remotes/${name}/${r.ref.slice(11)}`))])
  for (const ref of followed) if (known.has(ref) && (await within((await reflog(runner, repo, ref)).map(([at]) => at)))) return `${ref.slice(13)} lo tuvo en algún momento.`
  for (const { name } of state.remotes) {
    const r = await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--get-all', `remote.${name}.fetch`] })
    if (!lines(r.stdout).some((spec) => /^\+?refs\/heads\/\*:refs\/remotes\//.test(spec))) return `Este clon no guarda copia de todas las ramas de ${name}, así que no se puede saber si está allí.`
  }
  // Lo que se hizo aquí deja su línea en el registro. Lo que llegó de fuera deja otra: avance rápido, reset, clonado…
  const left = new Set(oids)
  for (const ref of ['HEAD', ...own.map((r) => r.ref)]) {
    for (const [at, why] of await reflog(runner, repo, ref)) if (MADE_HERE.test(why)) left.delete(at)
    if (left.size === 0) return null
  }
  return oids.length === 1 ? 'No consta que se hiciera en este clon: pudo llegar de otro sitio.' : `No consta que ${[...left][0]!.slice(0, 8)} se hiciera en este clon: pudo llegar de otro sitio.`
}
const MADE_HERE = /^(?:commit(?: \((?:initial|amend|merge)\))?|cherry-pick|revert|am|(?:rebase|pull)\b[^:(]*\((?:pick|reword|edit|squash|fixup|continue)\)): (?!fast-forward)/

/** Movimientos anotados de una referencia: a dónde fue y por qué. Vacío si no hay registro. */
async function reflog(runner: GitRunner, repo: Repo, ref: string): Promise<[oid: string, why: string][]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '--walk-reflogs', '--max-count=2000', '--no-show-signature', '--no-color', '--format=%H %gs', ref, '--'] }).catch(() => null)
  return r?.code === 0 ? lines(r.stdout).map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)]) : []
}

/** Cada worktree tiene su FETCH_HEAD; vale el más reciente de los que se conocen. */
async function lastFetch(repo: Repo): Promise<number | null> {
  const seen = await Promise.all([repo.gitDir, repo.commonDir].map((dir) => stat(join(dir, 'FETCH_HEAD')).then((s) => s.mtimeMs, () => null)))
  const times = seen.filter((t): t is number => t !== null)
  return times.length > 0 ? Math.max(...times) : null
}
