import { ArrowDown, ArrowUp, Check, GitMerge, GripVertical, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Segmented, Select } from '@/components/ui/form'
import { Dialog, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Stop, Warn } from '@/features/compare/MergeDialog'
import { FilesPane } from '@/features/diff/FilesPane'
import { useReview } from '@/features/workspace/BranchDialogs'
import { ThreadProgress } from '@/features/workspace/ThreadProgress'
import { Outlook } from '@/features/compare/Outlook'
import { call, toInfo } from '@/lib/api'
import { rebaseOutlook } from '@/lib/outlook'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatWhen, plural, shortOid, visibleName } from '@/lib/utils'
import { REBASING, canJoin, confirmRebase, drop, join, joinAll, layoutOf, loose, messageOf, move, part, patch, place, restore, type Layout } from '@/state/series'
import { closeDialog, useRepoTab, useSnapshot, useTab, type TabDialog } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { CommitDetails, RebasePlan, Series, SeriesCommit } from '../../../../shared/types'
import { SplitPane } from './SplitPane'

const HERE = ''
type Dialogue = Extract<TabDialog, { kind: 'rebase' }>
const subject = (message: string): string => message.split('\n', 1)[0] || 'Sin asunto'
const STATUS: Record<RebasePlan['rows'][number]['status'], [text: string, tone: string]> = { clean: ['', ''], conflict: ['choca', 'text-warn'], empty: ['ya está, desaparece', 'text-fg-3'], unknown: ['depende del anterior', 'text-fg-3'] }

/** Abre la lista de commits propios y decide con qué se empieza. Todo lo demás vive en `Editor`, que solo existe con una lista delante. */
export function RebaseDialog({ dialog }: { dialog: Dialogue }) {
  const tab = useRepoTab()
  const { generation, head } = useSnapshot()
  const running = useTab((s) => s.busy === REBASING)
  const [onto, setOnto] = useKept<string>('dialog:rebase:onto', dialog.onto ?? HERE)
  const [series, setSeries] = useState<Series | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    if (running) return
    let live = true
    call('readSeries', tab.context, onto === HERE ? null : onto, onto === HERE ? (dialog.from ?? null) : null).then((s) => { if (live) { setSeries(s); setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, generation, onto, dialog.from, running])
  const slow = useDelayed(!series && !error, 250)
  const close = (): void => { if (!running) closeDialog(tab) }
  const choose = (next: string): void => { setOnto(next); setSeries(null) }
  if (series && series.stop === null) return <Editor key={`${series.head}:${series.onto?.oid}:${series.base}`} dialog={dialog} series={series} onto={onto} onOnto={choose} />
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }} title="Ordenar commits" footer={<>{onto !== HERE && <Button onClick={() => choose(HERE)}>Dejarlos donde están</Button>}<Button variant="primary" onClick={close}>Cerrar</Button></>}>
      {slow && <p role="status" className="text-fg-3">Leyendo tus commits…</p>}
      {series?.stop && <Stop stop={{ code: 'operation', text: series.stop }} back={dialog} />}
      {series?.stop && head.kind === 'branch' && <p className="mt-3 text-pretty text-fg-3">Solo se ordenan commits que constan como tuyos y sin publicar. Así nadie se encuentra dos versiones del mismo trabajo.</p>}
      {error && <Failure error={error} />}
    </Dialog>
  )
}

/** La lista: el más reciente arriba, como en el historial. Lo que se cambia se calcula entero antes de tocar la rama. */
function Editor({ dialog, series, onto, onOnto }: { dialog: Dialogue; series: Series; onto: string; onOnto: (next: string) => void }) {
  const tab = useRepoTab()
  const { branches, remoteBranches, head, counts } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const running = busy === REBASING
  const { commits } = series
  const known = useMemo(() => new Map(commits.map((c) => [c.oid, c] as const)), [commits])
  const first = useMemo<Layout>(() => { const all = layoutOf(commits); return dialog.place ? place(all, commits, known) : dialog.join ? joinAll(all, dialog.join, known) : all }, [commits, known, dialog.place, dialog.join])
  const id = `dialog:rebase:${series.head}:${onto}`
  const [layout, setLayout] = useKept<Layout>(`${id}:layout`, first)
  const [chosen, setChosen] = useKept<string>(`${id}:chosen`, () => (dialog.join ? first.steps.find((s) => dialog.join!.includes(s.oid))?.oid : dialog.place ? first.steps.find((s) => s.absorb.length > 0)?.oid : dialog.from) ?? first.steps.at(-1)!.oid)
  const [view, setView] = useKept<'edit' | 'result'>(`${id}:view`, 'edit')
  const [splitting, setSplitting] = useKept<string | null>(`${id}:splitting`, null)
  const [over, setOver] = useState<number | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const turn = useRef(0)
  const request = JSON.stringify(layout.steps)
  // Al escribir un mensaje no se recalcula en cada letra.
  const { plan, error, stale, finish } = useReview<RebasePlan>(async () => { const mine = ++turn.current; await new Promise((r) => setTimeout(r, 220)); return mine === turn.current ? call('planRebase', tab.context, onto === HERE ? null : onto, layout.steps) : new Promise<never>(() => undefined) }, [request, onto], REBASING)
  const [settled, setSettled] = useState<{ key: string; plan: RebasePlan } | null>(null)
  if (plan && settled?.plan !== plan) setSettled({ key: request, plan })
  const fresh = settled?.key === request ? settled.plan : null
  const waiting = useDelayed(!fresh && !error, 400)
  const at = layout.steps.findIndex((s) => s.oid === chosen)
  const step = layout.steps[at] ?? layout.steps.at(-1)
  const apply = (next: Layout, focus?: string): void => { setLayout(next); if (focus) setChosen(focus) }
  const fixes = loose(layout, commits)
  const dirty = request !== JSON.stringify(layoutOf(commits).steps) || layout.dropped.length > 0
  const conflict = fresh?.rows.some((r) => r.status === 'conflict') ?? false
  const close = (): void => { if (!running) closeDialog(tab) }
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!step || e.target !== e.currentTarget) return
    const i = layout.steps.indexOf(step)
    const delta = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
    if (delta !== 0) { e.preventDefault(); if (e.altKey) apply(move(layout, step.oid, i + delta), step.oid); else { const next = layout.steps[i + delta]; if (next) setChosen(next.oid) } }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (layout.steps.length > 1) apply(drop(layout, step.oid), (layout.steps[i - 1] ?? layout.steps[i + 1])!.oid) }
  }
  const row = (oid: string) => fresh?.rows.filter((r) => r.oid === oid) ?? []
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }} onEscape={(e) => { if (running) e.preventDefault(); else if (splitting) { e.preventDefault(); setSplitting(null) } }} className="h-[min(90vh,820px)] w-[min(1180px,calc(100vw-48px))]" title={`Ordenar los commits de ${series.branch!}`}
      description="Solo los tuyos sin publicar. Nada cambia hasta que lo confirmes, y antes se guarda dónde estaba la rama."
      footer={<>
        {dirty && <Button variant="ghost" disabled={running} onClick={() => { apply(layoutOf(commits)); setSplitting(null) }}><Undo2 size={14} /> Restablecer la lista</Button>}
        {fixes.length > 0 && <Button disabled={running} onClick={() => apply(place(layout, commits, known), fixes[0]!.fixes!)}>Unir {plural(fixes.length, 'corrección', 'correcciones')} a su commit</Button>}
        <p className="min-w-0 flex-1 truncate text-right text-[12px] text-fg-3">{fresh && !fresh.unchanged && fresh.stops.length === 0 && `${plural(fresh.rewritten, 'commit pasa', 'commits pasan')} a ser ${fresh.rewritten === 1 ? 'otro' : 'otros'}. No se publica nada.`}</p>
        <Button disabled={running} onClick={close}>Cancelar</Button>
        <Button variant="primary" disabled={!fresh?.planId || busy !== null} loading={running} onClick={() => void confirmRebase(tab, fresh!).then(finish)}>{conflict ? 'Empezar' : 'Aplicar a la rama'}</Button>
      </>}>
      <div className="grid h-full min-h-0 grid-cols-[minmax(320px,2fr)_minmax(0,3fr)] gap-5">
        <div className="flex min-h-0 flex-col">
          <label className="mb-2 flex items-center gap-2"><span className="shrink-0 text-fg-2">Se apoyan en</span><Select aria-label="Dónde se apoyan" className="min-w-0 flex-1" value={onto} disabled={running} onChange={(e) => onOnto(e.target.value)}><option value={HERE}>donde están, {shortOid(series.onto ? series.base! : (series.base ?? ''))}</option>{[...branches.filter((b) => head.kind !== 'branch' || b.ref !== head.ref).map((b) => [b.ref, b.name] as const), ...remoteBranches.map((b) => [b.ref, `${b.remote}/${b.name}`] as const)].map(([ref, name]) => <option key={ref} value={ref}>la punta de {name}</option>)}</Select></label>
          <ul role="listbox" aria-label="Commits, del más reciente al más antiguo" tabIndex={0} onKeyDown={onKeyDown} aria-activedescendant={step ? `r-${step.oid}` : undefined} className="min-h-0 flex-1 overflow-y-auto rounded-md border bg-base p-1 outline-none focus-visible:border-accent">
            {[...layout.steps].reverse().map((s) => {
              const i = layout.steps.indexOf(s)
              const message = messageOf(s, known)
              const own = row(s.oid)
              const bad = own.find((r) => r.status !== 'clean')
              const edited = s.message !== null && s.absorb.length === 0 && s.parts.length === 0 && s.message !== known.get(s.oid)!.message
              const moved = commits.findIndex((c) => c.oid === s.oid) !== i && layout.steps.length === commits.length
              const tags = [s.absorb.length > 0 && `une ${s.absorb.length + 1}`, s.parts.length > 0 && `en ${s.parts.length + 1} partes`, edited && 'mensaje nuevo', moved && 'movido'].filter(Boolean)
              return (
                <li key={s.oid} id={`r-${s.oid}`} role="option" aria-selected={s === step} onClick={() => { setChosen(s.oid); if (splitting !== s.oid) setSplitting(null) }} draggable={!running}
                  onDragStart={(e: DragEvent) => { setDragging(s.oid); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', subject(message)) }} onDragEnd={() => { setDragging(null); setOver(null) }}
                  onDragOver={(e) => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(i) } }} onDrop={(e) => { e.preventDefault(); if (dragging) apply(move(layout, dragging, i), dragging); setOver(null) }}
                  className={cn('group flex cursor-default items-start gap-1.5 rounded-sm py-1 pr-1.5 pl-0.5 hover:bg-hover aria-selected:bg-selected', over === i && dragging !== s.oid && 'outline-2 outline-accent')}>
                  <GripVertical size={14} className="mt-0.5 shrink-0 cursor-grab text-fg-3 opacity-40 group-hover:opacity-100" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate" title={message}>{subject(message)}</p>
                    <p className="truncate text-[12px] text-fg-3"><span className="code">{shortOid(s.oid)}</span> {formatWhen(known.get(s.oid)!.time)}{tags.length > 0 && <span className="text-accent">. {tags.join(', ')}</span>}{bad && <span className={STATUS[bad.status][1]}>. {STATUS[bad.status][0]}{bad.paths.length > 0 && ` en ${bad.paths.slice(0, 2).map(visibleName).join(', ')}`}</span>}</p>
                  </div>
                </li>
              )
            })}
            <li role="presentation" className="mt-1 border-t px-1.5 pt-1.5 text-[12px] text-fg-3">{series.onto ? <>Encima de {series.onto.label}</> : <>Encima de <span className="code">{shortOid(series.base!)}</span>{series.clipped ? '. Hay más atrás, que no se pueden ordenar aquí' : ', que ya no es solo tuyo'}</>}</li>
          </ul>
          {layout.dropped.length > 0 && <section aria-label="Quitados de la rama" className="mt-2 max-h-28 shrink-0 overflow-y-auto"><h3 className="text-[12px] text-fg-3">Fuera de la rama</h3><ul>{layout.dropped.map((o) => <li key={o} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-fg-3 line-through">{subject(known.get(o)!.message)}</span><Button size="sm" variant="ghost" disabled={running} onClick={() => apply(restore(layout, o, commits), o)}>Devolver</Button></li>)}</ul></section>}
          <div className="mt-2 min-h-6 shrink-0 space-y-1" role="status">
            {waiting && <p className="flex items-center gap-2 text-fg-3"><ThreadProgress percent={null} /> Calculando cómo quedaría…</p>}
            {fresh && !fresh.unchanged && fresh.stops.length === 0 && <p className="flex gap-2 text-pretty">{conflict ? <GitMerge size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden /> : <Check size={15} className="mt-0.5 shrink-0 text-add" aria-hidden />}{conflict ? 'Se parará donde choca. Lo resuelves en Cambios y sigues, o abortas y todo vuelve a como está.' : fresh.same ? 'Encaja, y los archivos quedan exactamente como ahora.' : fresh.onto ? 'Encaja sin conflictos.' : 'Encaja, pero los archivos no quedan como ahora.'}</p>}
            {fresh?.stops.map((s) => <Stop key={s.code + s.text} stop={s} back={dialog} />)}
            {fresh?.notes.map((n) => <Warn key={n}>{n}</Warn>)}
            {stale && <div role="alert"><Warn>{stale}</Warn></div>}
            {error && <Failure error={error} />}
          </div>
          {fresh && !fresh.unchanged && <div className="max-h-[45%] shrink-0 overflow-y-auto"><Outlook of={rebaseOutlook(fresh, counts)}><p className="code selectable mt-1">git rebase -i {fresh.onto ? `--onto ${fresh.onto.label} ` : ''}{shortOid(series.base!)}</p></Outlook></div>}
        </div>
        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="mb-2 flex h-7.5 shrink-0 items-center gap-2">
            <Segmented label="Qué se ve" value={view} onChange={setView} options={[{ value: 'edit', label: 'Este commit' }, { value: 'result', label: 'Antes y después' }]} />
            {step && view === 'edit' && <div className="ml-auto flex items-center gap-1">
              <Button variant="ghost" size="icon-sm" aria-label="Mover hacia arriba" title="Hacerlo más reciente (Alt ↑)" disabled={running || layout.steps.indexOf(step) === layout.steps.length - 1} onClick={() => apply(move(layout, step.oid, layout.steps.indexOf(step) + 1), step.oid)}><ArrowUp size={14} /></Button>
              <Button variant="ghost" size="icon-sm" aria-label="Mover hacia abajo" title="Hacerlo más antiguo (Alt ↓)" disabled={running || layout.steps.indexOf(step) === 0} onClick={() => apply(move(layout, step.oid, layout.steps.indexOf(step) - 1), step.oid)}><ArrowDown size={14} /></Button>
              <Menu><MenuTrigger asChild><Button size="sm" disabled={running || !canJoin(layout, step.oid)}>Unir con el anterior</Button></MenuTrigger><MenuContent align="end">
                <MenuItem onSelect={() => { const host = layout.steps[layout.steps.indexOf(step) - 1]!.oid; apply(join(layout, step.oid, true, known), host) }}>Juntar los dos mensajes</MenuItem>
                <MenuItem onSelect={() => { const host = layout.steps[layout.steps.indexOf(step) - 1]!.oid; apply(join(layout, step.oid, false, known), host) }}>Quedarse con el mensaje del anterior</MenuItem>
              </MenuContent></Menu>
              <Menu><MenuTrigger asChild><Button size="sm" variant="ghost" disabled={running}>Más</Button></MenuTrigger><MenuContent align="end">
                <MenuItem disabled={step.absorb.length > 0} onSelect={() => setSplitting(step.oid)}>{step.parts.length > 0 ? 'Cambiar el reparto…' : 'Dividir en varios…'}</MenuItem>
                <MenuItem disabled={step.message === null || step.parts.length > 0} onSelect={() => apply(patch(layout, step.oid, { message: null }))}>Volver a su mensaje</MenuItem>
                <MenuSeparator /><MenuItem className="text-danger data-disabled:text-fg-3" disabled={layout.steps.length === 1} onSelect={() => { const i = layout.steps.indexOf(step); apply(drop(layout, step.oid), (layout.steps[i - 1] ?? layout.steps[i + 1])!.oid) }}>Quitar de la rama</MenuItem>
              </MenuContent></Menu>
            </div>}
          </div>
          {view === 'result' ? <Result plan={fresh} layout={layout} commits={commits} series={series} />
            : step && (splitting === step.oid || step.parts.length > 0 ? <SplitPane key={step.oid} commit={known.get(step.oid)!} step={step} disabled={running} onChange={(change) => apply(patch(layout, step.oid, change))} onCancel={() => { apply(patch(layout, step.oid, { parts: [], message: null })); setSplitting(null) }} />
              : <CommitPane key={step.oid} layout={layout} oid={step.oid} known={known} disabled={running} onMessage={(message) => apply(patch(layout, step.oid, { message: message === known.get(step.oid)!.message && step.absorb.length === 0 ? null : message }))} onPart={(o) => apply(part(layout, step.oid, o), o)} />)}
        </div>
      </div>
    </Dialog>
  )
}

function CommitPane({ layout, oid, known, disabled, onMessage, onPart }: { layout: Layout; oid: string; known: ReadonlyMap<string, SeriesCommit>; disabled: boolean; onMessage: (message: string) => void; onPart: (oid: string) => void }) {
  const tab = useRepoTab()
  const step = layout.steps.find((s) => s.oid === oid)!
  const [shown, setShown] = useState(oid)
  const at = step.absorb.includes(shown) ? shown : oid
  const [details, setDetails] = useState<CommitDetails | null>(null)
  useEffect(() => {
    let live = true
    call('inspectCommit', tab.context, at, 0).then((d) => { if (live) setDetails(d) }, () => undefined)
    return () => { live = false }
  }, [tab, at])
  const ready = details?.oid === at ? details : null
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <textarea aria-label="Mensaje del commit" value={messageOf(step, known)} disabled={disabled} onChange={(e) => onMessage(e.target.value)} rows={4} maxLength={50_000} spellCheck={false} className="block max-h-44 min-h-22 w-full shrink-0 resize-none rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:border-accent" />
      {step.absorb.length > 0 && <section aria-label="Commits que se unen en este" className="max-h-32 shrink-0 overflow-y-auto rounded-md border"><ul className="divide-y">{[oid, ...step.absorb].map((o) => <li key={o} className={cn('flex items-center gap-2 px-2.5 py-1', o === at && 'bg-selected')}><button type="button" aria-current={o === at} onClick={() => setShown(o)} className="min-w-0 flex-1 truncate text-left"><span className="code text-fg-3">{shortOid(o)}</span> {subject(known.get(o)!.message)}</button>{o !== oid && <Button size="sm" variant="ghost" className="h-6" disabled={disabled} onClick={() => onPart(o)}>Separar</Button>}</li>)}</ul></section>}
      <div className="grid min-h-0 flex-1"><FilesPane label="Lo que hace" name="Archivos del commit" kept={`dialog:rebase:files:${at}`} files={ready?.files ?? null} truncated={ready?.filesTruncated ?? false} empty="No cambia ningún archivo." token={at} load={(path) => call('readCommitDiff', tab.context, at, 0, path)} /></div>
    </div>
  )
}

/** La rama ahora y la rama después, una al lado de la otra, y los archivos que cambiarían. */
function Result({ plan, layout, commits, series }: { plan: RebasePlan | null; layout: Layout; commits: SeriesCommit[]; series: Series }) {
  const tab = useRepoTab()
  const gone = new Set(layout.dropped)
  const into = new Set(layout.steps.flatMap((s) => s.absorb))
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className={cn('grid grid-cols-2 gap-4 overflow-y-auto rounded-md border bg-base px-3 py-2.5', plan?.files ? 'max-h-[50%] shrink-0' : 'min-h-0 flex-1')}>
        <Column title="Ahora" base={`${shortOid(series.base!)}`} rows={[...commits].reverse().map((c) => ({ key: c.oid, oid: c.oid, text: subject(c.message), dot: gone.has(c.oid) ? 'bg-fg-3' : 'bg-accent', dim: gone.has(c.oid), note: gone.has(c.oid) ? 'se queda fuera' : into.has(c.oid) ? 'se une a otro' : '' }))} />
        <Column title="Después" base={plan?.onto?.label ?? shortOid(series.base!)} rows={[...(plan?.rows ?? [])].reverse().map((r, i) => ({ key: `${r.oid}:${i}`, oid: r.kept ? r.oid : null, text: r.subject, dot: r.status === 'conflict' ? 'bg-warn' : r.status === 'clean' ? (r.kept ? 'bg-accent' : 'bg-add') : 'bg-fg-3', dim: r.status === 'empty', note: r.kept ? 'el mismo' : STATUS[r.status][0] || 'rehecho' }))} />
      </div>
      {plan?.files && <div className="grid min-h-0 flex-1"><FilesPane label="Cómo cambiarían los archivos" name="Archivos que quedan distintos" kept="dialog:rebase:result" files={plan.files.files} truncated={plan.files.truncated} token={plan.planId ?? plan.rows.map((r) => r.oid).join()} load={(path) => call('readRebaseDiff', tab.context, path)} /></div>}
      <p className="shrink-0 text-[12px] text-pretty text-fg-3">{plan?.rows.some((r) => r.status === 'conflict') ? 'Detrás de un conflicto no se puede calcular: depende de cómo lo resuelvas.' : 'Calculado con las mismas reglas que usará Git.'} Los hooks del repositorio y las resoluciones que Git recuerde de otras veces no entran en el cálculo.</p>
    </div>
  )
}
function Column({ title, base, rows }: { title: string; base: string; rows: { key: string; oid: string | null; text: string; dot: string; dim: boolean; note: string }[] }) {
  return (
    <section aria-label={title} className="min-w-0"><h3 className="mb-1.5 font-medium">{title}</h3>
      <ol className="relative before:absolute before:top-2.5 before:bottom-2.5 before:left-[4px] before:w-0.5 before:bg-line-strong">
        {rows.map((r) => <li key={r.key} className="relative flex items-start gap-2.5 py-0.5"><span aria-hidden className={cn('relative mt-1.5 size-2.5 shrink-0 rounded-full', r.dot)} /><span className={cn('min-w-0 flex-1', r.dim && 'text-fg-3')}><span className="block truncate" title={r.text}>{r.text || 'Sin asunto'}</span><span className="block truncate text-[11.5px] text-fg-3">{r.oid && <span className="code">{shortOid(r.oid)} </span>}{r.note}</span></span></li>)}
        <li className="relative flex items-center gap-2.5 py-0.5 text-fg-3"><span aria-hidden className="relative size-2.5 shrink-0 rounded-full border-2 border-line-strong bg-base" /><span className="truncate">{base}</span></li>
      </ol>
    </section>
  )
}
