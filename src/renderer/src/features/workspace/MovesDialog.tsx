import { GitBranchPlus, GitCompareArrows } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { Dialog, Tip } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { formatFull, formatWhen, plural, shortOid } from '@/lib/utils'
import { commitEnd, headEnd, startCompare } from '@/state/compare'
import { closeDialog, openDialog, useRepoTab, useSnapshot } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { MoveKind, MovesPage } from '../../../../shared/types'

const KIND: Record<MoveKind, string> = { commit: 'Commit', amend: 'Commit corregido', merge: 'Fusión', switch: 'Cambio de rama', reset: 'Vuelta a otro commit', rebase: 'Rebase', pull: 'Pull', 'cherry-pick': 'Cherry-pick', revert: 'Reversión', branch: 'Rama creada o renombrada', other: 'Otro' }
const DAY = 24 * 3600
const PAGE = 100

/** Por dónde ha pasado cada rama, según el registro de Git. De ahí se recupera lo que ya no está en ninguna, siempre en una rama nueva. */
export function MovesDialog() {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const [ref, setRef] = useKept('dialog:moves:ref', 'HEAD')
  const [kind, setKind] = useKept<MoveKind | 'all' | 'lost'>('dialog:moves:kind', 'all')
  const [days, setDays] = useKept('dialog:moves:days', 0)
  const [limit, setLimit] = useState(PAGE)
  const [page, setPage] = useState<MovesPage | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [now] = useState(() => Date.now() / 1000)
  const from = ref === 'HEAD' || snapshot.branches.some((b) => b.ref === ref) ? ref : 'HEAD'
  useEffect(() => {
    let live = true
    call('moves', tab.context, from).then((p) => { if (live) { setPage(p); setError(null) } }, (e: unknown) => { if (live) setError(toInfo(e)) })
    return () => { live = false }
  }, [tab, from, snapshot.generation])
  const moves = useMemo(() => (page?.moves ?? []).filter((m) => (kind === 'all' || (kind === 'lost' ? m.only === true : m.kind === kind)) && (days === 0 || now - m.at < days * DAY)), [page, kind, days, now])
  const kinds = useMemo(() => [...new Set((page?.moves ?? []).map((m) => m.kind))], [page])
  const head = headEnd(snapshot)
  const rescue = (oid: string, subject: string, name: string): void => openDialog(tab, { kind: 'branch', start: oid, label: `${shortOid(oid)}, «${subject || 'sin asunto'}»`, name })
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(680px,86vh)] w-[min(780px,calc(100vw-48px))]" title="Movimientos" description="Lo que Git ha anotado en este clon: dónde ha estado cada rama y por qué se movió. Mirarlo no cambia nada, y recuperar crea siempre una rama nueva."
      footer={<><Button variant="ghost" onClick={() => openDialog(tab, { kind: 'recovery' })}>Puntos de recuperación…</Button><span className="flex-1" /><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      {page && page.lost.length > 0 && (
        <section aria-label="Ramas que ya no están" className="mb-4"><h3 className="font-semibold">{plural(page.lost.length, 'rama que ya no está', 'ramas que ya no están')}</h3><p className="text-[12px] text-pretty text-fg-3">El último commit que se les conoce desde esta carpeta. Lo que se hiciera después en otro sitio no consta.</p>
          <ul className="mt-1.5 max-h-40 divide-y overflow-y-auto border-y">{page.lost.map((b) => <li key={b.name} className="flex items-center gap-2 py-1.5"><div className="min-w-0 flex-1"><p className="truncate font-medium" title={b.name}>{b.name}</p><p className="truncate text-[12px] text-fg-3"><span className="code">{shortOid(b.oid)}</span> {b.subject}. {b.only ? 'Ninguna rama lo contiene.' : 'También está en otra rama.'}</p></div><time className="shrink-0 text-[12px] text-fg-3" title={formatFull(b.at)}>{formatWhen(b.at)}</time><Button size="sm" disabled={snapshot.blocked !== null} title={snapshot.blocked ?? undefined} onClick={() => rescue(b.oid, b.subject, b.name)}><GitBranchPlus size={14} /> Recuperar…</Button></li>)}</ul></section>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Rama" value={from} onChange={(e) => { setRef(e.target.value); setLimit(PAGE) }} className="max-w-64"><option value="HEAD">Todo lo hecho en esta carpeta</option>{snapshot.branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}</option>)}</Select>
        <Select aria-label="Acción" value={kind} onChange={(e) => setKind(e.target.value as MoveKind | 'all' | 'lost')}><option value="all">Cualquier acción</option><option value="lost">Solo lo que no está en ninguna rama</option>{kinds.map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</Select>
        <Select aria-label="Fecha" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={0}>Cualquier fecha</option><option value={1}>Últimas 24 horas</option><option value={7}>Últimos 7 días</option><option value={30}>Últimos 30 días</option></Select>
      </div>
      {error && <Failure error={error} />}
      {page && moves.length === 0 && <p className="mt-4 text-pretty text-fg-3">{page.moves.length === 0 ? 'Git no ha anotado ningún movimiento aquí.' : 'Ninguno coincide con esos filtros.'}</p>}
      <ul aria-label="Movimientos" className="mt-2 divide-y border-y empty:border-0">{moves.slice(0, limit).map((m, i) => (
        <li key={i} className="flex items-center gap-2.5 py-1.5">
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-baseline gap-2"><span className="code shrink-0 text-fg-3" title={m.oid}>{shortOid(m.oid)}</span><span className="min-w-0 truncate" title={m.subject}>{m.subject || 'Sin asunto'}</span>{m.only && <span className="shrink-0 rounded-sm border border-warn/50 px-1 text-[11px] leading-4 text-warn" title="Ninguna rama, tag ni copia remota lo contiene">solo aquí</span>}</p>
            <p className="truncate text-[12px] text-fg-3" title={m.why}>{KIND[m.kind]}{m.kind === 'switch' || m.kind === 'other' || m.kind === 'reset' ? `: ${m.why.replace(/^checkout: moving from (\S+) to (\S+)$/, 'de $1 a $2').replace(/^reset: moving to /, '')}` : ''}</p>
          </div>
          <time className="shrink-0 text-[12px] text-fg-3" title={formatFull(m.at)}>{formatWhen(m.at, now * 1000)}</time>
          {head && <Tip content={`Comparar con ${head.label}`}><Button variant="ghost" size="icon-sm" aria-label={`Comparar ${shortOid(m.oid)} con ${head.label}`} onClick={() => { closeDialog(tab); void startCompare(tab, commitEnd(m.oid), head, { mode: 'states' }) }}><GitCompareArrows size={14} /></Button></Tip>}
          <Button size="sm" disabled={snapshot.blocked !== null} title={snapshot.blocked ?? undefined} onClick={() => rescue(m.oid, m.subject, `rescate/${shortOid(m.oid)}`)}>Abrir en una rama…</Button>
        </li>
      ))}</ul>
      {moves.length > limit && <Button className="mt-2" onClick={() => setLimit((n) => n + PAGE)}>Ver más</Button>}
      {page?.truncated && moves.length <= limit && <p className="mt-2 text-[12px] text-fg-3">Se enseñan los últimos 1000. Los anteriores siguen en el registro de Git.</p>}
    </Dialog>
  )
}
