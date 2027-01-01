import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowLeft } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { FileIcon } from '@/components/FileIcon'
import { Button } from '@/components/ui/button'
import { Input, Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { DocPane } from '@/features/diff/DocPane'
import { Empty } from '@/features/history/HistoryView'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatFull, formatWhen, fuzzyScore, plural, shortOid, splitPath, visibleName } from '@/lib/utils'
import type { Result } from '@/state/refs'
import { closeDialog, openDialog, useRepoTab, useTab } from '@/state/store'
import { confirmRestore, goToCommit, openSearch } from '@/state/trace'
import type { ErrorInfo } from '../../../../shared/errors'
import type { Blame, DiffDoc, FileLog, LineLog, LineRange, RestorePlan } from '../../../../shared/types'

type View = 'change' | 'disk' | 'lines'
/** Lo mínimo que se enseña de un commit en estas listas. */
interface Step { oid: string; parent: string | null; author: string; time: number; subject: string; path: string; note?: string }
const PAGE = 200

/** Lo que se sabe de algo que se pide otra vez cuando cambian `deps`. La respuesta anterior no se queda a la vista. */
function useAnswer<T>(load: () => Promise<T>, key: string): { data: T | null; error: ErrorInfo | null } {
  const [state, setState] = useState<{ key: string; data: T | null; error: ErrorInfo | null }>({ key: '', data: null, error: null })
  useEffect(() => {
    let live = true
    load().then((data) => { if (live) setState({ key, data, error: null }) }, (e: unknown) => { const error = toInfo(e); if (live && error.code !== 'CANCELLED') setState({ key, data: null, error }) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return state.key === key ? state : { data: null, error: null }
}

/**
 * Un archivo a lo largo del tiempo. A la izquierda, los commits que lo han tocado, o solo los que han tocado unas líneas; a la
 * derecha, lo que hizo cada uno, cómo queda frente al disco, y quién escribió cada línea.
 */
export function FileDialog({ path, rev, now }: { path: string; rev: string; now: string }) {
  const tab = useRepoTab()
  const kept = `dialog:file:${path}`
  const [limit, setLimit] = useKept(`${kept}:limit`, PAGE)
  const [view, setView] = useKept<View>(`${kept}:view`, 'change')
  const [range, setRange] = useKept<{ rev: string; path: string; what: LineRange | { name: string } } | null>(`${kept}:range`, null)
  const [chosen, setChosen] = useKept<string | null>(`${kept}:oid`, null)
  const busy = useTab((s) => s.busy !== null)
  const [plan, setPlan] = useState<RestorePlan | null>(null)
  const [trouble, setTrouble] = useState<Result>(undefined)
  const log = useAnswer<FileLog>(() => call('fileLog', tab.context, rev, path, limit), `${rev}:${limit}`)
  const [last, setLast] = useState<FileLog | null>(null)
  if (log.data && log.data !== last) setLast(log.data)
  const file = log.data ?? last
  const lines = useAnswer<LineLog | null>(() => (range ? call('lineLog', tab.context, range.rev, range.path, range.what) : Promise.resolve(null)), JSON.stringify(range))
  const steps: Step[] | null = range ? lines.data && lines.data.rows : file && file.rows.map((r) => ({ ...r, ...(r.status === 'R' && r.origPath ? { note: `antes ${r.origPath}` } : r.status === 'A' ? { note: 'se crea' } : r.status === 'D' ? { note: 'se elimina' } : {}) }))
  const at = steps?.find((s) => s.oid === chosen) ?? steps?.[0] ?? null
  const gone = !range && file?.rows.find((r) => r.oid === at?.oid)?.status === 'D'
  const error = range ? lines.error : log.error
  const slow = useDelayed(!steps && !error, 250)
  const { dir, name } = splitPath(now)
  const settle = (r: Result): void => { if (r && r !== 'done') setTrouble(r) }
  const ready = view === 'disk' && plan?.oid === at?.oid ? plan : null
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(90vh,820px)] w-[min(1240px,calc(100vw-48px))]" title={`Historial de ${visibleName(name)}`}
      description={`${dir ? `En ${visibleName(dir.replace(/\/$/, ''))}, desde` : 'Desde'} ${shortOid(rev)} hacia atrás. Git lo sigue por sus nombres anteriores mientras el contenido se parezca.`}
      footer={<>
        {at && <Button onClick={() => goToCommit(tab, at.oid)}>Ver el commit en el historial</Button>}
        <span className="flex-1" />
        <Button onClick={() => closeDialog(tab)}>Cerrar</Button>
        {at && !gone && (view === 'disk'
          ? <Button variant="primary" disabled={!ready?.planId || busy} loading={busy} onClick={() => { setTrouble(undefined); void confirmRestore(tab, ready!.planId!).then(settle) }}>Recuperar esta versión</Button>
          : <Button variant="primary" onClick={() => setView('disk')}>Recuperar esta versión…</Button>)}
      </>}>
      <div className="grid h-full min-h-0 grid-cols-[minmax(250px,320px)_minmax(0,1fr)] gap-4">
        <div className="flex min-h-0 flex-col">
          {range && <div className="mb-1 flex items-center gap-1"><Button variant="ghost" size="sm" className="-ml-1" onClick={() => { setRange(null); setChosen(null) }}><ArrowLeft size={14} /> Todo el archivo</Button></div>}
          <h3 className="mb-1 font-medium">{range ? <>{lines.data ? (lines.data.start === lines.data.end ? `Línea ${lines.data.start}` : `Líneas ${lines.data.start} a ${lines.data.end}`) : 'Líneas elegidas'}{lines.data && <span className="font-normal text-fg-3">, {plural(lines.data.rows.length, 'cambio', 'cambios')}</span>}</> : file ? plural(file.rows.length, 'versión', 'versiones') + (file.done ? '' : ' leídas') : 'Versiones'}</h3>
          {slow && <p role="status" className="text-fg-3">{range ? 'Siguiendo esas líneas…' : 'Leyendo…'}</p>}
          {error && <Warn>{error.message}</Warn>}
          {steps && <Steps label={range ? 'Cambios en esas líneas' : 'Versiones del archivo'} steps={steps} now={path} open={at?.oid ?? null} onOpen={(oid) => { setChosen(oid); setTrouble(undefined) }}>
            {steps.length === 0 && <p className="px-2 text-pretty text-fg-3">Ningún commit anterior toca este archivo.</p>}
            {!range && file && !file.done && <Button size="sm" variant="ghost" className="m-1" loading={log.data === null} onClick={() => setLimit(Math.min(5000, limit + PAGE))}>Leer más</Button>}
            {range && lines.data?.done === false && <p className="px-2 py-1 text-[12px] text-pretty text-fg-3">Hay más. Se enseñan los primeros.</p>}
          </Steps>}
          {range && lines.data && <p className="mt-2 text-[12px] text-pretty text-fg-3">Git sigue el tramo por su posición y por los nombres del archivo. Si el código llegó desde otro, el rastro acaba donde se pegó.</p>}
        </div>
        <section aria-label="Versión elegida" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border">
          <div className="flex h-10 shrink-0 items-center gap-3 border-b px-2.5">
            <Segmented label="Qué se ve" size="sm" value={view} onChange={(v) => { setView(v); setTrouble(undefined) }} options={[{ value: 'change', label: 'Qué cambió' }, { value: 'disk', label: 'Frente al disco' }, { value: 'lines', label: 'Quién escribió cada línea' }]} />
            {at && <p className="min-w-0 flex-1 truncate text-right text-[12px] text-fg-3" title={`${at.subject}\n${formatFull(at.time)}`}><span className="code">{shortOid(at.oid)}</span> {at.author}, {formatWhen(at.time)}</p>}
          </div>
          <div className="min-h-0 flex-1">
            {at && view === 'change' && (range ? <Loaded key={at.oid} doc={lines.data?.rows.find((r) => r.oid === at.oid)?.doc ?? null} scroll={`${kept}:l:${at.oid}`} /> : <DocPane key={at.oid} load={() => call('readCommitDiff', tab.context, at.oid, 0, at.path)} scroll={`${kept}:c:${at.oid}`} />)}
            {at && view === 'disk' && <Disk key={`${at.oid}:${busy}`} oid={at.oid} from={at.path} to={now} trouble={trouble} onPlan={setPlan} />}
            {at && view === 'lines' && <Lines key={at.oid} rev={gone ? (at.parent ?? at.oid) : at.oid} path={at.path} kept={kept} mark={range && lines.data && at.oid === range.rev ? lines.data : null} onRange={(what) => { setRange({ rev: gone ? (at.parent ?? at.oid) : at.oid, path: at.path, what }); setChosen(null); setView('change') }} />}
          </div>
        </section>
      </div>
    </Dialog>
  )
}
const Loaded = ({ doc, scroll }: { doc: DiffDoc | null; scroll: string }) => (doc ? <DocPane load={() => Promise.resolve(doc)} scroll={scroll} /> : <Empty title="Sin diferencia que enseñar" body="Es un commit de fusión: reúne cambios de otros." />)

function Steps({ label, steps, now, open, onOpen, children }: { label: string; steps: Step[]; now: string; open: string | null; onOpen: (oid: string) => void; children: ReactNode }) {
  const at = steps.findIndex((s) => s.oid === open)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [open])
  const onKeyDown = (e: KeyboardEvent): void => { const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; if (delta && steps.length > 0) { e.preventDefault(); onOpen(steps[Math.max(0, Math.min(steps.length - 1, at + delta))]!.oid) } }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto rounded-md border bg-base p-1">
      <div ref={list} role="listbox" aria-label={label} tabIndex={0} onKeyDown={onKeyDown} aria-activedescendant={at >= 0 ? `v-${steps[at]!.oid}` : undefined} className="outline-none">
        {steps.map((s) => (
          <div key={s.oid} id={`v-${s.oid}`} role="option" aria-selected={s.oid === open} onClick={() => onOpen(s.oid)} title={`${s.subject}\n${s.author}, ${formatFull(s.time)}`} className="cursor-default rounded-sm px-2 py-1 hover:bg-hover aria-selected:bg-selected">
            <p className="truncate">{s.subject || 'Sin asunto'}</p>
            <p className="truncate text-[12px] text-fg-3">{s.author}, {formatWhen(s.time)}{s.note && <span className="text-fg-2">. {s.note}</span>}{!s.note && s.path !== now && <span className="text-fg-2">. {s.path}</span>}</p>
          </div>
        ))}
      </div>
      {children}
    </div>
  )
}

/** Lo que cambiaría en el disco al recuperar esta versión. Es la revisión: el botón del diálogo la confirma. */
function Disk({ oid, from, to, trouble, onPlan }: { oid: string; from: string; to: string; trouble: Result; onPlan: (plan: RestorePlan | null) => void }) {
  const tab = useRepoTab()
  const { data: plan, error } = useAnswer<RestorePlan>(() => call('planRestore', tab.context, oid, from, to), oid)
  useEffect(() => { onPlan(plan); return () => onPlan(null) }, [plan, onPlan])
  const problem = trouble && trouble !== 'done' ? trouble : null
  if (error) return <Empty title="No se puede comparar con el disco" body={error.message} />
  if (!plan) return null
  if (plan.stop) return <Empty title="No se puede recuperar aquí" body={plan.stop} />
  if (plan.same) return <Empty title="Es lo que ya tienes" body="El archivo del disco tiene exactamente este contenido." />
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b px-3 py-1.5 text-[12px] text-pretty text-fg-2">
        {!plan.exists ? `${visibleName(to)} ya no está en el disco. Vuelve con este contenido, sin preparar.` : 'Así cambiaría el archivo del disco. No prepara nada y no toca los demás.'}
        {plan.backup && <> Tiene cambios sin guardar: antes van al stash «{plan.backup}».</>}
        {from !== to && plan.exists && <> Entonces se llamaba {visibleName(from)}; se escribe en {visibleName(to)}.</>}
        {problem && ('stale' in problem ? <Warn>{problem.stale}</Warn> : <Failure error={problem.error} />)}
      </div>
      <div className="min-h-0 flex-1"><DocPane key={plan.planId} load={() => call('readRestoreDiff', tab.context)} scroll={`restore:${oid}`} /></div>
    </div>
  )
}

const ROW = 20
/** Cada línea con el commit que la dejó como está. Se eligen líneas para seguir solo esas. */
function Lines({ rev, path, kept, mark, onRange }: { rev: string; path: string; kept: string; mark: LineRange | null; onRange: (what: LineRange | { name: string }) => void }) {
  const tab = useRepoTab()
  const { data: blame, error } = useAnswer<Blame>(() => call('blame', tab.context, rev, path), rev)
  const slow = useDelayed(!blame && !error, 250)
  const [picked, setPicked] = useKept<LineRange | null>(`${kept}:lines:${rev}`, mark)
  const [name, setName] = useKept(`${kept}:function`, '')
  const scroller = useRef<HTMLDivElement>(null)
  const count = blame?.lines.length ?? 0
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({ count, getScrollElement: () => scroller.current, estimateSize: () => ROW, overscan: 30 })
  if (error) return <Empty title="No se puede leer" body={error.message} />
  if (!blame) return slow ? <p role="status" className="p-4 text-fg-3">Buscando quién escribió cada línea…</p> : null
  if (blame.stop) return <Empty title="Sin esta vista" body={blame.stop} />
  const pick = (n: number, extend: boolean): void => setPicked((p) => (extend && p ? { start: Math.min(p.start, n), end: Math.max(p.end, n) } : { start: n, end: n }))
  const move = (e: KeyboardEvent): void => {
    const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 20, PageUp: -20 }[e.key]
    if (delta === undefined) return
    e.preventDefault()
    const next = Math.max(1, Math.min(count, (picked ? (delta > 0 ? picked.end : picked.start) : 0) + delta))
    pick(next, e.shiftKey); virtual.scrollToIndex(next - 1)
  }
  const one = picked && blame.lines[picked.start - 1] ? blame.commits[blame.lines[picked.start - 1]!.commit]! : null
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-2.5 py-1">
        {picked && one ? <>
          <p role="status" className="min-w-0 flex-1 truncate text-[12px]" title={one.subject}>{picked.start === picked.end ? `Línea ${picked.start}: ` : `Líneas ${picked.start} a ${picked.end}. La primera: `}<b className="font-semibold">{one.subject || 'Sin asunto'}</b> <span className="text-fg-3">{one.author}, {formatFull(one.time)}{one.boundary ? '. El clon no llega más atrás, o es el primer commit' : ''}</span></p>
          <Button size="sm" variant="ghost" onClick={() => goToCommit(tab, one.oid)}>Ver ese commit</Button>
          <Button size="sm" onClick={() => onRange(picked)}>{picked.start === picked.end ? 'Historial de esta línea' : 'Historial de estas líneas'}</Button>
        </> : <p className="min-w-0 flex-1 text-[12px] text-pretty text-fg-3">Pulsa una línea para ver de dónde viene. Con Mayús se elige un tramo.</p>}
        <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onRange({ name: name.trim() }) }}><Input aria-label="Historial de una función" placeholder="Función…" value={name} onChange={(e) => setName(e.target.value)} className="h-6.5 w-36 text-[12px]" maxLength={200} /></form>
      </div>
      <div ref={scroller} role="listbox" aria-label="Líneas del archivo" aria-multiselectable tabIndex={0} onKeyDown={move} aria-activedescendant={picked ? `line-${picked.end}` : undefined} className="min-h-0 flex-1 overflow-auto bg-panel outline-none">
        <div style={{ height: virtual.getTotalSize() }} className="relative w-max min-w-full">
          {virtual.getVirtualItems().map((v) => {
            const { commit: c, text } = blame.lines[v.index]!
            const commit = blame.commits[c]!
            const first = v.index === 0 || blame.lines[v.index - 1]!.commit !== c
            const on = picked !== null && v.index + 1 >= picked.start && v.index + 1 <= picked.end
            return (
              <div key={v.key} id={`line-${v.index + 1}`} role="option" aria-selected={on} aria-posinset={v.index + 1} aria-setsize={count} onMouseDown={(e) => { if (e.button === 0) pick(v.index + 1, e.shiftKey) }}
                style={{ height: ROW, transform: `translateY(${v.start}px)` }} className={cn('absolute left-0 flex min-w-full cursor-default items-center hover:bg-hover aria-selected:bg-selected', first && v.index > 0 && 'shadow-[inset_0_1px_0_var(--line)]')}>
                <span className="sr-only">Línea {v.index + 1}, de {commit.author}: </span>
                <span aria-hidden title={`${commit.subject}\n${commit.author}, ${formatFull(commit.time)}`} className="sticky left-0 flex h-full w-58 shrink-0 items-center gap-2 border-r bg-panel px-2 text-[11.5px] text-fg-3">{first && <><span className="min-w-0 flex-1 truncate">{commit.author}</span><span className="shrink-0">{formatWhen(commit.time)}</span></>}</span>
                <span aria-hidden className="code w-12 shrink-0 pr-2.5 text-right text-fg-3 select-none">{v.index + 1}</span><span className="code pr-6 whitespace-pre">{text || ' '}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** Elegir un archivo de la versión en la que se está, también los que no tienen cambios. */
export function PickFileDialog() {
  const tab = useRepoTab()
  const { data: files, error } = useAnswer<string[]>(() => call('trackedFiles', tab.context), 'files')
  const [text, setText] = useState('')
  const [cursor, setCursor] = useState(0)
  const wanted = useDeferredValue(text.trim())
  const found = useMemo(() => {
    if (!files) return []
    if (wanted === '') return files.slice(0, 60)
    return files.map((p) => ({ p, score: fuzzyScore(splitPath(p).name, wanted) ?? (fuzzyScore(p, wanted) ?? -1e6) - 50 })).filter((r) => r.score > -1e5).sort((a, b) => b.score - a.score || a.p.length - b.p.length).slice(0, 60).map((r) => r.p)
  }, [files, wanted])
  const at = Math.min(cursor, found.length - 1)
  const open = (p: string | undefined): void => { const { head } = tab.state.snapshot; if (p && head.kind !== 'unborn') openDialog(tab, { kind: 'file', path: p, rev: head.oid, now: p }) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Historial de un archivo" description="Elige el archivo. Para uno que ya no existe, busca su ruta en todo el historial." footer={<><Button onClick={() => openSearch(tab, { path: text.trim() })}>Buscar en todo el historial…</Button><span className="flex-1" /><Button onClick={() => closeDialog(tab)}>Cancelar</Button></>}>
      <Input autoFocus role="combobox" aria-expanded aria-controls="tracked" aria-activedescendant={found[at] ? `t-${at}` : undefined} aria-label="Archivo" placeholder="Nombre o ruta" value={text} onChange={(e) => { setText(e.target.value); setCursor(0) }}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(Math.min(found.length - 1, at + 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(Math.max(0, at - 1)) } else if (e.key === 'Enter') { e.preventDefault(); open(found[at]) } }} />
      {error && <Failure error={error} />}
      <div id="tracked" role="listbox" aria-label="Archivos del repositorio" className="mt-2 h-72 overflow-y-auto rounded-md border bg-base p-1">
        {files && found.length === 0 && <p className="px-2 py-1 text-fg-3">{files.length === 0 ? 'Todavía no hay ningún commit.' : 'Ningún archivo se llama así.'}</p>}
        {found.map((p, i) => { const { dir, name } = splitPath(p); return <div key={p} id={`t-${i}`} role="option" aria-selected={i === at} title={p} onMouseMove={() => { if (cursor !== i) setCursor(i) }} onClick={() => open(p)} ref={(el) => { if (i === at) el?.scrollIntoView({ block: 'nearest' }) }} className="flex h-7 items-center gap-2 rounded-sm px-2 aria-selected:bg-hover"><FileIcon path={p} /><span className="max-w-full shrink-0 truncate">{visibleName(name)}</span><span className="min-w-0 truncate text-[12px] text-fg-3">{visibleName(dir.replace(/\/$/, ''))}</span></div> })}
      </div>
    </Dialog>
  )
}
