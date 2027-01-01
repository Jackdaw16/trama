import type { AmendContent, AmendPlan, CopyPlan, MergePlan, RebasePlan, RepoSnapshot, RevertPlan, UncommitKeep, UncommitPlan } from '../../../shared/types'
import { formatWhen, plural, shortOid, visibleName } from './utils'

/**
 * Lo mismo contado de la misma manera, sea cual sea la operación: qué commits cambian, qué archivos, si chocarán, qué se arriesga,
 * cómo queda el grafo y cómo se vuelve. `sure`: Git lo ha calculado sobre estos mismos commits o consta en el repositorio. Si no,
 * es una estimación y `why` dice de qué depende.
 */
export interface OutlookRow { what: 'commits' | 'files' | 'conflicts' | 'public' | 'risk' | 'back'; text: string; sure: boolean; why?: string }
export type Tone = 'old' | 'new' | 'gone'
export interface Dot { tone: Tone; label?: string }
/** `from`: de qué punto de qué línea sale esta. `into`: en qué punto de otra acaba. */
export interface Line { name: string; dots: Dot[]; from?: [line: number, dot: number]; into?: [line: number, dot: number] }
export interface Outlook { line: string; rows: OutlookRow[]; graph: Line[] }

type Counts = RepoSnapshot['counts']
const SHOWN = 4
/** Un punto por commit hasta cuatro; con más, el primero lleva la cuenta de los que faltan. */
const dots = (n: number, tone: Tone): Dot[] => Array.from({ length: Math.min(n, SHOWN) }, (_, i) => (n > SHOWN && i === 0 ? { tone, label: `+${n - SHOWN + 1}` } : { tone }))
const named = (paths: string[]): string => `${paths.slice(0, 2).map(visibleName).join(', ')}${paths.length > 2 ? ` y ${paths.length - 2} más` : ''}`
const HOOKS = 'Los hooks del repositorio, y lo que Git recuerde de conflictos anteriores, no entran en el cálculo.'
const files = (list: { files: unknown[]; truncated: boolean } | null, none = 'No cambia ningún archivo.'): OutlookRow =>
  list === null ? { what: 'files', text: 'No se sabe hasta resolver el conflicto.', sure: false, why: 'Depende de cómo lo resuelvas.' }
    : { what: 'files', text: list.truncated ? `Más de ${plural(list.files.length, 'archivo cambia', 'archivos cambian')}.` : list.files.length === 0 ? none : `${plural(list.files.length, 'archivo cambia', 'archivos cambian')}.`, sure: true }
const clashes = (paths: string[]): OutlookRow => ({ what: 'conflicts', text: paths.length === 0 ? 'Sin conflictos.' : `${plural(paths.length, 'conflicto', 'conflictos')}: ${named(paths)}.`, sure: true })
const loose = (c: Counts): OutlookRow => {
  const n = c.unstaged + c.untracked
  const parts = [c.staged > 0 && plural(c.staged, 'archivo preparado', 'archivos preparados'), n > 0 && plural(n, 'sin preparar', 'sin preparar')].filter(Boolean)
  return { what: 'risk', text: parts.length === 0 ? 'Nada: no tienes cambios sin confirmar.' : `Nada: ${parts.join(' y ')} ${c.staged + n === 1 ? 'se queda' : 'se quedan'} como ${c.staged + n === 1 ? 'está' : 'están'}.`, sure: true }
}
const say = (rows: OutlookRow[]): string => rows.filter((r) => ['commits', 'conflicts'].includes(r.what)).map((r) => r.text.replace(/\.$/, '')).map((t, i) => (i === 0 ? t : t[0]!.toLocaleLowerCase('es') + t.slice(1))).join(', ')
const make = (rows: OutlookRow[], graph: Line[]): Outlook => ({ line: say(rows), rows, graph })
const alone = (fetch: number | null, remotes: boolean): OutlookRow => remotes
  ? { what: 'public', text: 'No consta en ningún remoto.', sure: false, why: fetch ? `Según el último Fetch, ${formatWhen(fetch / 1000)}. Lo que se haya subido después no se sabe.` : 'No consta ningún Fetch: podría estar y no saberse.' }
  : { what: 'public', text: 'No: este clon no tiene remotos.', sure: true }

export function mergeOutlook(p: MergePlan, counts: Counts): Outlook | null {
  if (!p.planId) return null
  const ff = p.kind === 'fast-forward'
  const open = p.conflicts.length > 0
  const own = dots(Math.max(1, p.own), 'old')
  const theirs = dots(p.commits.total, ff ? 'new' : 'old')
  return make([
    { what: 'commits', text: ff ? `${p.target.label} avanza ${plural(p.commits.total, 'commit', 'commits')}, sin crear ninguno.` : `Un commit de fusión en ${p.target.label}, que trae ${p.commits.total} más.`, sure: !open, ...(open ? { why: 'Se crea cuando resuelvas los conflictos.' } : {}) },
    files(p.files), { ...clashes(p.conflicts), ...(ff ? {} : { why: HOOKS }) }, loose(counts),
    { what: 'back', text: open ? 'Se puede abortar mientras esté abierta. Después, revertir la fusión.' : ff ? `${p.target.label} estaba en ${shortOid(p.target.oid)}: consta en Historial de operaciones.` : 'Revertir la fusión con un commit nuevo.', sure: true }
  ], ff ? [{ name: p.target.label, dots: [{ tone: 'old', label: shortOid(p.target.oid) }, ...theirs] }]
    : [{ name: p.target.label, dots: [{ tone: 'old' }, ...own, { tone: 'new', label: 'fusión' }] }, { name: p.source.label, dots: theirs, from: [0, 0], into: [0, own.length + 1] }])
}

export function revertOutlook(p: RevertPlan, counts: Counts): Outlook | null {
  if (!p.planId) return null
  const open = p.conflicts.length > 0
  return make([
    { what: 'commits', text: `Un commit nuevo en ${p.branch}.`, sure: !open, why: open ? 'Se crea cuando resuelvas los conflictos.' : HOOKS }, files(p.files), clashes(p.conflicts), loose(counts),
    { what: 'back', text: open ? 'Se puede abortar mientras esté abierta.' : 'Revertir el commit nuevo. El original no se mueve del historial.', sure: true }
  ], [{ name: p.branch ?? 'HEAD', dots: [{ tone: 'old', label: shortOid(p.commit.oid) }, { tone: 'old' }, { tone: 'new', label: 'lo contrario' }] }])
}

export function copyOutlook(p: CopyPlan, move: boolean, name: string, counts: Counts): Outlook | null {
  if (p.stops.length > 0) return null
  const real = p.commits.filter((c) => c.status !== 'empty').length
  const bad = p.commits.filter((c) => c.status === 'conflict')
  const late = p.commits.some((c) => c.status === 'unknown')
  const n = p.commits.length
  const from = p.move.from ?? 'donde están'
  return make([
    { what: 'commits', text: p.same ? `${plural(n, 'commit', 'commits')}, los mismos, en ${name}.` : `${plural(real, 'commit nuevo', 'commits nuevos')} en ${name}${move ? `, y ${n === 1 ? 'sale' : 'salen'} de ${from}` : ''}.`, sure: !late, ...(late ? { why: 'Detrás de un conflicto no se puede calcular.' } : {}) },
    p.same ? { what: 'files', text: 'Los del último de ellos.', sure: true } : files(p.files), { ...clashes([...new Set(bad.flatMap((c) => c.paths))]), sure: !late, why: late ? 'Puede haber más detrás del primero.' : HOOKS }, loose(counts),
    { what: 'back', text: move ? `La punta de ${from} se guarda en Puntos de recuperación.` : bad.length > 0 ? 'Se puede abortar mientras esté abierto.' : p.target.fresh ? 'Borrar la rama nueva. Los originales no se tocan.' : 'Deshacer o revertir los nuevos. Los originales no se tocan.', sure: true }
  ], [{ name: p.same || !p.target.fresh ? p.target.name || name : name, dots: [{ tone: 'old' }, ...dots(Math.max(1, real), 'new')] }, { name: from, dots: [{ tone: 'old' }, ...dots(n, move ? 'gone' : 'old')] }])
}

export function rebaseOutlook(p: RebasePlan, counts: Counts): Outlook | null {
  if (!p.planId) return null
  const bad = p.rows.filter((r) => r.status === 'conflict')
  const late = p.rows.some((r) => r.status === 'unknown')
  const kept = p.rows.filter((r) => r.kept).length
  const made = p.rows.filter((r) => !r.kept && r.status !== 'empty').length
  return make([
    { what: 'commits', text: `${plural(made, 'commit se rehace', 'commits se rehacen')}${kept > 0 ? ` y ${kept} no ${kept === 1 ? 'cambia' : 'cambian'}` : ''}.`, sure: !late, ...(late ? { why: 'Detrás de un conflicto no se puede calcular.' } : {}) },
    p.same ? { what: 'files', text: 'Quedan exactamente igual: solo cambia la historia.', sure: true } : files(p.files), { ...clashes([...new Set(bad.flatMap((r) => r.paths))]), sure: !late, why: late ? 'Puede haber más detrás del primero.' : HOOKS }, loose(counts),
    { what: 'back', text: 'La versión de ahora se guarda en Puntos de recuperación. Mientras esté en marcha, se puede abortar.', sure: true }
  ], [{ name: 'Después', dots: [{ tone: 'old', label: p.onto?.label ?? 'base' }, ...dots(kept, 'old'), ...dots(made, 'new')] }, { name: 'Ahora', dots: dots(Math.max(1, p.rewritten), 'gone'), from: [0, Math.min(kept, SHOWN)] }])
}

export function uncommitOutlook(p: UncommitPlan, keep: UncommitKeep, remotes: boolean): Outlook | null {
  if (!p.planId || !p.commit || !p.parent) return null
  const n = p.files?.files.length ?? 0
  return make([
    { what: 'commits', text: `${shortOid(p.commit.oid)} deja de estar en ${p.branch}.`, sure: true },
    { what: 'files', text: 'Ninguno cambia en el disco.', sure: true },
    { what: 'risk', text: keep === 'index' ? `Nada: ${plural(n, 'archivo queda preparado', 'archivos quedan preparados')}.` : `${p.staged.length > 0 ? `Lo que ya estaba preparado (${p.staged.length}) deja de estarlo.` : `Nada: ${plural(n, 'archivo queda', 'archivos quedan')} en el disco, sin preparar.`}`, sure: true },
    alone(p.lastFetch, remotes), { what: 'back', text: 'El commit se guarda en Puntos de recuperación.', sure: true }
  ], [{ name: p.branch ?? 'HEAD', dots: [{ tone: 'old' }, { tone: 'old', label: shortOid(p.parent.oid) }, { tone: 'gone', label: shortOid(p.commit.oid) }] }])
}

export function amendOutlook(p: AmendPlan, content: AmendContent, remotes: boolean): Outlook | null {
  if (!p.planId || !p.commit || !p.files) return null
  const hooks = p.hooks.length > 0
  return make([
    { what: 'commits', text: `${shortOid(p.commit.oid)} se sustituye por otro en ${p.branch}.`, sure: !hooks, ...(hooks ? { why: `El hook ${p.hooks.join(', ')} puede cambiarlo o pararlo.` } : {}) },
    { what: 'files', text: content === 'staged' ? `${plural(p.staged.length, 'archivo preparado entra', 'archivos preparados entran')} en él.` : 'Su contenido no cambia.', sure: true },
    { what: 'risk', text: content === 'message' && p.staged.length > 0 ? 'Nada: lo preparado sigue preparado, fuera del commit.' : p.unstaged + p.untracked > 0 ? 'Nada: lo que está sin preparar se queda como está.' : 'Nada.', sure: true },
    alone(p.lastFetch, remotes), { what: 'back', text: 'La versión de ahora se guarda en Puntos de recuperación.', sure: true }
  ], [{ name: p.branch ?? 'HEAD', dots: [{ tone: 'old' }, { tone: 'new', label: 'corregido' }] }, { name: 'Ahora', dots: [{ tone: 'gone', label: shortOid(p.commit.oid) }], from: [0, 0] }])
}
