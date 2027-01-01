import { ArrowDownToLine, ArrowUpFromLine, Check, CloudDownload, GitMerge } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { formatClock, formatNumber, formatWhen, plural, shortOid, visibleName } from '@/lib/utils'
import { fetchNow, pullNow } from '@/state/app'
import { headEnd, refEnd, startCompare } from '@/state/compare'
import { openMerge } from '@/state/integrate'
import { goToCommit } from '@/state/trace'
import { closeDialog, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { CompareCommits, Comparison, MergeForecast } from '../../../../shared/types'

type Way = 'forward' | 'merge' | 'rebase'
/**
 * Qué llega y qué sale antes de traer nada. Avanzar es lo que se propone siempre que se pueda; con las dos puntas separadas hay que
 * elegir entre juntarlas o rehacer lo propio encima, y se dice qué deja cada opción.
 */
export function SyncDialog() {
  const tab = useRepoTab()
  const { head, upstream, generation, blocked, lastFetch, branches } = useSnapshot()
  const transport = useTab((s) => s.transport)
  const [data, setData] = useState<Comparison | null>(null)
  const [forecast, setForecast] = useState<MergeForecast | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [way, setWay] = useKept<Way | null>('dialog:sync:way', null)
  const here = head.kind === 'branch' ? head : null
  const from = upstream && !upstream.gone && upstream.ref.startsWith('refs/remotes/') ? upstream : null
  const guard = branches.find((b) => b.ref === here?.ref)?.guard
  useEffect(() => {
    if (!here || !from) return
    let live = true
    call('compare', tab.context, here.ref, from.ref).then((d) => {
      if (!live) return
      setData(d); setError(null); setForecast(null)
      if (d.sourceOnly.total > 0 && d.targetOnly.total > 0) call('forecastMerge', tab.context, d.target.oid, d.source.oid).then((f) => { if (live) setForecast(f) }, () => undefined)
    }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, generation, here, from])
  const slow = useDelayed(here !== null && from !== null && !data && !error, 250)
  const close = (): void => closeDialog(tab)
  if (!here || !from) return (
    <Dialog open onOpenChange={close} title="Sincronizar" footer={<Button variant="primary" onClick={close}>Cerrar</Button>}>
      <p className="text-pretty text-fg-2">{!here ? 'HEAD no está en una rama con commits, así que no hay con qué comparar.' : upstream?.gone ? `${upstream.name} ya no existe en este clon.` : `${here.branch} no sigue a ninguna rama remota.`}</p>
      {here && <Button className="mt-3" onClick={() => openDialog(tab, { kind: 'tracking', branch: here.ref })}>Elegir a qué rama remota sigue…</Button>}
    </Dialog>
  )
  const [coming, going] = [data?.sourceOnly.total ?? 0, data?.targetOnly.total ?? 0]
  const split = coming > 0 && going > 0
  const chosen: Way = split ? (way === 'rebase' && !guard ? 'rebase' : 'merge') : 'forward'
  const go = (): void => {
    if (chosen === 'forward') { close(); void pullNow(tab) }
    else if (chosen === 'merge') openMerge(tab, { source: refEnd(from.ref), target: headEnd(tab.state.snapshot)! })
    else openDialog(tab, { kind: 'rebase', onto: from.ref, label: from.name })
  }
  const clash = forecast?.status === 'conflicts' ? `Chocarían en ${plural(forecast.conflicts.length, 'archivo', 'archivos')}: ${forecast.conflicts.slice(0, 3).map(visibleName).join(', ')}${forecast.conflicts.length > 3 ? '…' : ''}.` : forecast?.status === 'clean' ? 'Encajan sin conflictos.' : ''
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }} className="w-[min(820px,calc(100vw-48px))]" title={`Sincronizar ${here.branch} con ${from.name}`} description={`Según lo que se vio ${lastFetch ? `a las ${formatClock(lastFetch)}` : 'en el último Fetch'}. Nada cambia hasta que lo confirmes.`}
      footer={<>
        <Button disabled={transport !== null} loading={transport?.kind === 'fetch'} onClick={() => void fetchNow(tab)}><CloudDownload size={14} /> Consultar ahora</Button>
        <span className="flex-1" />
        <Button onClick={close}>{coming === 0 ? 'Cerrar' : 'Cancelar'}</Button>
        {coming > 0 ? <Button variant="primary" disabled={blocked !== null || transport !== null} title={blocked ?? undefined} onClick={go}>{chosen === 'forward' ? `Traer ${plural(coming, 'commit', 'commits')}` : chosen === 'merge' ? 'Revisar la fusión…' : 'Revisar cómo quedan…'}</Button>
          : going > 0 && <Button variant="primary" disabled={transport !== null} onClick={() => openDialog(tab, { kind: 'push' })}>Revisar y publicar…</Button>}
      </>}>
      {error && <Failure error={error} />}
      {slow && <p role="status" className="text-fg-3">Comparando…</p>}
      {data && <>
        <div className="grid grid-cols-2 gap-5">
          <Side icon={<ArrowDownToLine size={14} className="text-compare" aria-hidden />} title="Por traer" list={data.sourceOnly} empty={`${here.branch} ya tiene todo lo de ${from.name}.`} />
          <Side icon={<ArrowUpFromLine size={14} className="text-accent" aria-hidden />} title="Por publicar" list={data.targetOnly} empty="No tienes nada que no esté allí." />
        </div>
        {coming === 0 && going === 0 && <p role="status" className="mt-4 flex items-center gap-2 text-fg-2"><Check size={16} className="text-add" aria-hidden /> Están en el mismo commit.</p>}
        {coming > 0 && !split && <p className="mt-4 text-pretty text-fg-2">Tu rama puede avanzar sin más: no hay nada tuyo de por medio y no se crea ningún commit.</p>}
        {split && <>
          <p className="mt-4 mb-2 flex items-center gap-2"><GitMerge size={15} className="shrink-0 text-warn" aria-hidden /> Las dos han avanzado por separado. No se puede traer sin decidir cómo se juntan.{clash && ` ${clash}`}</p>
          <div role="radiogroup" aria-label="Cómo se juntan" className="space-y-1.5">
            <Choice<Way> value="merge" checked={chosen === 'merge'} onChange={setWay} title="Fusionar" note="Crea un commit que reúne las dos. Los tuyos no cambian, así que vale también si alguien ya los tiene." />
            <Choice<Way> value="rebase" checked={chosen === 'rebase'} disabled={guard !== undefined} onChange={setWay} title={`Rehacer ${going === 1 ? 'el tuyo' : 'los tuyos'} encima`} note={guard ? `${here.branch} ${guard}, así que Trama no reescribe lo que hay en ella.` : `La historia queda en línea recta, con ${going === 1 ? 'tu commit rehecho' : `tus ${formatNumber(going)} commits rehechos`} detrás de lo que llega. Solo si nadie más los tiene: se comprueba en el paso siguiente.`} />
          </div>
        </>}
        {data.notes.map((n) => <Warn key={n}>{n}</Warn>)}
        {coming > 0 && <button type="button" className="mt-3 rounded-sm text-accent hover:underline" onClick={() => { close(); void startCompare(tab, headEnd(tab.state.snapshot)!, refEnd(from.ref)) }}>Ver qué cambia en los archivos</button>}
      </>}
    </Dialog>
  )
}

function Side({ icon, title, list, empty }: { icon: React.ReactNode; title: string; list: CompareCommits; empty: string }) {
  const tab = useRepoTab()
  return (
    <section aria-label={title} className="min-w-0"><h3 className="mb-1 flex items-center gap-1.5 font-medium">{icon} {title} <span className="font-normal text-fg-3">{formatNumber(list.total)}</span></h3>
      {list.rows.length === 0 ? <p className="text-pretty text-fg-3">{empty}</p> : <ul className="max-h-48 overflow-y-auto rounded-md border bg-base py-1">{list.rows.map((c) => <li key={c.oid}><button type="button" title={`${c.subject}\n${c.author}. Ver en el historial`} onClick={() => goToCommit(tab, c.oid)} className="row-item h-7 w-full gap-2 px-2.5 text-left"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="min-w-0 flex-1 truncate">{c.subject || 'Sin asunto'}</span><span className="shrink-0 text-[12px] text-fg-3">{formatWhen(c.time)}</span></button></li>)}{list.total > list.rows.length && <li className="px-2.5 text-[12px] text-fg-3">y {formatNumber(list.total - list.rows.length)} más</li>}</ul>}
    </section>
  )
}
