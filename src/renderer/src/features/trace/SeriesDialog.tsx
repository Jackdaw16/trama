import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Warn } from '@/features/compare/MergeDialog'
import { Empty } from '@/features/history/HistoryView'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, plural, shortOid } from '@/lib/utils'
import { closeDialog, useRepoTab, type End } from '@/state/store'
import { goToCommit } from '@/state/trace'
import type { ErrorInfo } from '../../../../shared/errors'
import type { SeriesDiff, SeriesPair } from '../../../../shared/types'

const KIND: Record<SeriesPair['kind'], [text: string, tone: string]> = { same: ['igual', 'text-fg-3'], changed: ['cambia', 'text-warn'], removed: ['ya no está', 'text-del'], added: ['nuevo', 'text-add'] }

/** Dos versiones de la misma serie, commit a commit: después de un rebase, de una corrección o de que alguien la reescribiera. */
export function SeriesDialog({ before, after }: { before: End; after: End }) {
  const tab = useRepoTab()
  const [data, setData] = useState<SeriesDiff | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [at, setAt] = useKept<number | null>(`dialog:series:${before.end}:${after.end}`, null)
  const [flip, setFlip] = useKept(`dialog:series:flip:${before.end}:${after.end}`, false)
  const [old, now] = flip ? [after, before] : [before, after]
  const slow = useDelayed(!data && !error, 250)
  useEffect(() => {
    let live = true
    call('compareSeries', tab.context, old.end, now.end).then((d) => { if (live) { setData(d); setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, old.end, now.end])
  const pairs = data?.pairs ?? []
  const shown = at !== null && pairs[at] ? at : Math.max(0, pairs.findIndex((p) => p.kind === 'changed'))
  const pair = pairs[shown]
  const n = (kind: SeriesPair['kind']): number => pairs.filter((p) => p.kind === kind).length
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(86vh,700px)] w-[min(1100px,calc(100vw-48px))]" title="Comparar dos series de commits" description={`Empareja lo que había en ${old.label} con lo que hay en ${now.label}${data ? (data.base ? `, sin contar lo de ${data.base}` : ', desde lo que comparten') : ''}.`}
      footer={<><Button onClick={() => { setFlip(!flip); setAt(null); setData(null) }}>Invertir</Button><span className="flex-1" />{pair && <Button onClick={() => goToCommit(tab, (pair.after ?? pair.before)!.oid)}>Ver en el historial</Button>}<Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      {error && <Warn>{error.message}</Warn>}
      {data?.stop && <Warn>{data.stop}</Warn>}
      {slow && <p role="status" className="text-fg-3">Emparejando…</p>}
      {data && !data.stop && <div className="grid h-full min-h-0 grid-cols-[minmax(300px,2fr)_minmax(0,3fr)] gap-4">
        <div className="flex min-h-0 flex-col">
          <p role="status" className="mb-1.5 text-pretty">{pairs.length === 0 ? 'Ninguna de las dos tiene commits propios.' : n('changed') + n('removed') + n('added') === 0 ? `Son la misma serie: ${plural(pairs.length, 'commit equivalente', 'commits equivalentes')}.` : [[n('same'), 'igual', 'iguales'], [n('changed'), 'cambia', 'cambian'], [n('removed'), 'ya no está', 'ya no están'], [n('added'), 'nuevo', 'nuevos']].filter(([c]) => c !== 0).map(([c, one, many]) => plural(c as number, one as string, many as string)).join(', ') + '.'}</p>
          <div role="listbox" aria-label="Commits emparejados" tabIndex={0} onKeyDown={(e) => { const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; if (delta) { e.preventDefault(); setAt(Math.max(0, Math.min(pairs.length - 1, shown + delta))) } }} aria-activedescendant={pair ? `pair-${shown}` : undefined} className="min-h-0 flex-1 overflow-y-auto rounded-md border bg-base p-1 outline-none">
            {pairs.map((p, i) => <div key={i} id={`pair-${i}`} role="option" aria-selected={i === shown} onClick={() => setAt(i)} className="cursor-default rounded-sm px-2 py-1 hover:bg-hover aria-selected:bg-selected"><p className={cn('truncate', p.kind === 'removed' && 'text-fg-3 line-through')}>{p.subject || 'Sin asunto'}</p><p className="text-[12px] text-fg-3"><span className={KIND[p.kind][1]}>{KIND[p.kind][0]}</span> <span className="code">{p.before ? shortOid(p.before.oid) : '········'} {p.after ? shortOid(p.after.oid) : '········'}</span>{p.before && p.after && p.before.n !== p.after.n && `, pasa del puesto ${p.before.n} al ${p.after.n}`}</p></div>)}
          </div>
        </div>
        <section aria-label="Diferencia entre las dos versiones del commit" className="min-h-0 min-w-0 overflow-hidden rounded-md border">{!pair ? null : pair.diff ? <Patches text={pair.diff} /> : <Empty title={{ same: 'Hacen lo mismo', changed: 'Solo cambia el mensaje', removed: 'Ya no está', added: 'Es nuevo' }[pair.kind]} body={{ same: 'Mismo cambio y mismo mensaje. Solo es distinto el commit en el que se apoya.', changed: 'El cambio en los archivos es el mismo.', removed: `${now.label} no tiene ningún commit que se le parezca.`, added: `${old.label} no tenía ningún commit que se le parezca.` }[pair.kind]} />}</section>
      </div>}
    </Dialog>
  )
}
/** La diferencia entre dos parches: la primera columna compara las versiones; la segunda es la del propio parche. */
function Patches({ text }: { text: string }) {
  return (
    <div className="flex h-full flex-col"><p className="shrink-0 border-b px-3 py-1.5 text-[12px] text-pretty text-fg-3">En color, lo que es distinto entre las dos versiones del commit. El segundo signo es el del cambio en el archivo.</p>
      <pre tabIndex={0} className="code selectable min-h-0 flex-1 overflow-auto py-1.5 leading-[20px]"><span className="inline-block min-w-full">{text.split('\n').map((l, i) => <span key={i} className={cn('block px-3', l.startsWith('@@') ? 'bg-accent/8 text-fg-3' : l.startsWith('+') ? 'bg-add-bg' : l.startsWith('-') ? 'bg-del-bg' : 'text-fg-2')}>{l || ' '}</span>)}</span></pre></div>
  )
}
