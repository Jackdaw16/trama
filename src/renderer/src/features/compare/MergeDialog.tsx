import { ArrowRight, ArrowRightLeft, Check, ChevronsRight, GitMerge, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/form'
import { Dialog, Tip } from '@/components/ui/overlays'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { mergeOutlook } from '@/lib/outlook'
import { PENDING, pendingOf } from '@/lib/pending'
import { cn, plural, shortOid, stashTitle, visibleName } from '@/lib/utils'
import { act, explain, show } from '@/state/app'
import { startCompare } from '@/state/compare'
import { confirmMerge, openMerge } from '@/state/integrate'
import { closeDialog, notify, openDialog, useRepoTab, useSnapshot, useTab, type End, type Route, type TabDialog } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { AbortPlan, CompareFiles, MergePlan, MergeStop, CopyStop, RebaseStop, RevertStop } from '../../../../shared/types'
import { Outlook } from './Outlook'
import { ThreadProgress } from '../workspace/ThreadProgress'

export const Warn = ({ children }: { children: ReactNode }) => <div className="mt-2.5 flex gap-2 text-pretty text-warn"><TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden /><div className="min-w-0 flex-1">{children}</div></div>

/** Las dos ramas con su commit. El destino se puede cambiar aquí mismo. */
export function RouteBar({ route, oids, note, onTarget, onSwap }: { route: Route; oids: { source?: string | undefined; target?: string | undefined }; note?: { source?: ReactNode; target?: ReactNode }; onTarget?: () => void; onSwap?: () => void }) {
  const side = (role: string, end: End, oid: string | undefined, extra: ReactNode, tone: string, border: string, onClick?: () => void): ReactNode => {
    const body = <><span className="block text-[12px] text-fg-3">{role}{extra && <span className="ml-1.5">{extra}</span>}</span><span className="flex min-w-0 items-baseline gap-1.5"><span className={cn('min-w-0 truncate font-semibold', tone)}>{end.label}</span>{oid && <span className="code shrink-0 text-fg-3">{shortOid(oid)}</span>}</span></>
    const box = cn('min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-left', border)
    return onClick ? <button type="button" title={`${end.label}\nPulsa para elegir otro destino`} onClick={onClick} className={cn(box, 'hover:bg-hover')}>{body}</button> : <div title={end.label} className={box}>{body}</div>
  }
  return (
    <div className="flex items-stretch gap-1.5">
      {side('Origen', route.source, oids.source, note?.source, 'text-compare', 'border-compare/60')}
      <span className="flex shrink-0 items-center text-fg-3" aria-hidden><ArrowRight size={16} /></span>
      {side('Destino', route.target, oids.target, note?.target, 'text-fg', 'border-line-strong', onTarget)}
      {onSwap && <span className="flex items-center"><Tip content="Invertir dirección"><Button variant="ghost" size="icon-sm" aria-label="Invertir dirección" onClick={onSwap}><ArrowRightLeft size={14} /></Button></Tip></span>}
    </div>
  )
}

/** Revisión de una fusión local. Lo que se confirma es exactamente lo que se ve: si algo se mueve, se vuelve a pedir. */
export function MergeDialog({ route, via }: { route: Route; via?: End | undefined }) {
  const tab = useRepoTab()
  const { generation, head, counts } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<MergePlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [message, setMessage] = useKept<string | null>(`dialog:merge:${route.source.end}:${route.target.end}`, null)
  const [attempt, setAttempt] = useState(0)
  const seen = useRef<MergePlan | null>(null)
  const merging = busy === 'Fusionando'
  // Cada cambio del repositorio obliga a revisar otra vez, salvo los que produce la propia fusión.
  useEffect(() => {
    if (tab.state.busy === 'Fusionando') return
    let live = true
    call('planMerge', tab.context, route.target.end, route.source.end).then((next) => {
      if (!live) return
      const before = seen.current
      const moved = before ? [before.target, before.source].filter((e, i) => e.oid !== [next.target, next.source][i]!.oid).map((e) => e.label) : []
      if (moved.length > 0) setStale(`${moved.join(' y ')} ${moved.length === 1 ? 'se ha movido' : 'se han movido'}.`)
      seen.current = next
      setError(null); setPlan(next)
    }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, route, generation, attempt])

  const slow = useDelayed(!plan && !error, 250)
  const { source, target } = route
  const text = message ?? plan?.message ?? ''
  const ready = plan?.planId != null && (plan.kind !== 'merge' || text.trim() !== '')
  const submit = async (): Promise<void> => {
    if (!ready || busy) return
    const result = await confirmMerge(tab, plan, plan.kind === 'merge' ? `${text.trim()}\n` : null)
    if (result && typeof result === 'object') { setStale(result.stale); setAttempt((n) => n + 1) }
  }
  const here = head.kind === 'branch' ? head.branch : null
  const active = plan?.active ?? (head.kind === 'branch' && head.ref === target.end)
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !merging) closeDialog(tab) }} onEscape={(e) => { if (merging) e.preventDefault() }} className="w-[min(640px,calc(100vw-48px))]" title={`Fusionar en ${target.label}`}
      footer={<>
        <Button className="mr-auto" disabled={merging} onClick={() => { closeDialog(tab); void startCompare(tab, target, source) }}>Comparar</Button>
        <Button disabled={merging} onClick={() => closeDialog(tab)}>Cancelar</Button>
        <Button variant="primary" disabled={!ready || busy !== null} loading={merging} onClick={() => void submit()}><span className="max-w-70 truncate">{active ? `Fusionar en ${target.label}` : `Cambiar a ${target.label} y fusionar`}</span></Button>
      </>}>
      <RouteBar route={route} oids={{ source: plan?.source.oid, target: plan?.target.oid }} note={{ source: source.kind === 'remote' && 'copia local del último Fetch', target: active && <span className="text-accent">rama activa</span> }}
        onTarget={() => openDialog(tab, { kind: 'pick', other: source, goal: 'merge' })} onSwap={() => openMerge(tab, { source: target, target: source })} />
      {via && <p className="mt-2.5 text-pretty text-fg-2">{via.label} no se toca: es la copia de una rama remota. Se fusiona en <b className="font-semibold text-fg">{target.label}</b>, la rama local que la sigue.</p>}
      {stale && <div role="alert"><Warn>{stale} La propuesta se ha actualizado: revísala antes de confirmar.</Warn></div>}
      {slow && <p role="status" className="mt-3 flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Revisando…</p>}
      {error && <div role="alert"><Warn>{error.message}</Warn></div>}
      {plan && <>
        <Verdict plan={plan} />
        {plan.planId && !plan.active && <p className="mt-1 pl-[27px] text-pretty text-fg-2">{here ? `Pasarás de ${here} a ${target.label} y te quedarás ahí.` : `Pasarás a ${target.label} y te quedarás ahí.`} No se publica nada.</p>}
        {plan.stops.map((s) => <Stop key={s.code} stop={s} back={{ kind: 'merge', route, ...(via ? { via } : {}) }} />)}
        {plan.notes.map((n) => <Warn key={n}>{n}</Warn>)}
        {plan.files && plan.commits.total > 0 && <Contents plan={plan} files={plan.files} />}
        <Outlook of={mergeOutlook(plan, counts)}><p className="code selectable mt-1 break-all">git merge {plan.kind === 'fast-forward' ? '--ff-only' : '--no-ff'} {source.label}</p></Outlook>
        {plan.kind === 'merge' && plan.planId && <div className="mt-3.5 -mb-3"><Field label="Mensaje de la fusión">{(p) => <textarea {...p} value={text} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={19_000} spellCheck={false} className="block max-h-32 w-full resize-none rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:border-accent" />}</Field></div>}
      </>}
    </Dialog>
  )
}

function Verdict({ plan }: { plan: MergePlan }) {
  const { source, target, conflicts, kind } = plan
  const [Icon, tone, title, body] = kind === 'up-to-date' ? [Check, 'text-fg-2', 'Sin cambios que integrar', `${target.label} ya contiene todo lo de ${source.label}.`]
    : kind === 'unrelated' ? [TriangleAlert, 'text-warn', 'Sin historia en común', 'Las dos ramas no comparten ningún commit y Trama no fuerza esa fusión.']
      : kind === 'fast-forward' ? [ChevronsRight, 'text-add', 'Avance rápido', `${target.label} pasa a apuntar a ${shortOid(source.oid)}. No se crea un commit de fusión, así que después no habrá nada que abortar.`]
        : conflicts.length > 0 ? [GitMerge, 'text-warn', plural(conflicts.length, 'conflicto previsto', 'conflictos previstos'), `La fusión quedará abierta en Cambios para resolverlo${conflicts.length === 1 ? '' : 's'}. Podrás abortarla.`]
          : [GitMerge, 'text-add', 'Sin conflictos', 'Se creará un commit de fusión con los dos padres.']
  return (
    <div role="status" className="mt-3 flex gap-2.5"><Icon size={17} className={cn('mt-0.5 shrink-0', tone)} aria-hidden /><div className="min-w-0"><p className={cn('font-semibold', tone)}>{title}</p><p className="text-pretty text-fg-2">{body}</p>
      {conflicts.length > 0 && <p className="code selectable mt-0.5 break-all text-fg-2">{conflicts.slice(0, 5).map(visibleName).join(', ')}{conflicts.length > 5 ? ` y ${conflicts.length - 5} más` : ''}</p>}
    </div></div>
  )
}

/** Un impedimento y, si se arregla desde aquí, cómo. `back`: la revisión a la que se vuelve después. */
export function Stop({ stop, back }: { stop: MergeStop | RevertStop | CopyStop | RebaseStop; back: TabDialog }) {
  const tab = useRepoTab()
  const { counts } = useSnapshot()
  const files = stop.files ?? []
  const go = (): void => { closeDialog(tab); show(tab, 'changes') }
  return (
    <Warn>
      <p>{stop.text}</p>
      {files.length > 0 && <ul className="code selectable mt-1 max-h-24 overflow-y-auto text-fg-2">{files.slice(0, 50).map((f) => <li key={f} className="break-all">{visibleName(f)}</li>)}{files.length > 50 && <li>y {files.length - 50} más</li>}</ul>}
      {(stop.code === 'dirty' || stop.code === 'operation') && <span className="mt-1.5 flex flex-wrap gap-2">
        <Button size="sm" onClick={go}>Ir a Cambios</Button>
        {stop.code === 'dirty' && counts.staged + counts.unstaged > 0 && <Button size="sm" onClick={() => openDialog(tab, { kind: 'stash', back })}>Guardar en un stash…</Button>}
      </span>}
    </Warn>
  )
}

const TONE: Record<string, string> = { A: 'text-add', D: 'text-del' }
function Contents({ plan, files }: { plan: MergePlan; files: CompareFiles }) {
  const box = 'max-h-34 overflow-y-auto rounded-md border bg-base py-1 short:max-h-22'
  return (
    <div className="mt-3.5 grid grid-cols-2 gap-3">
      <section aria-label="Commits" className="min-w-0"><h3 className="mb-1 font-medium">{plural(plan.commits.total, 'commit', 'commits')}</h3>
        <ul tabIndex={0} aria-label="Commits que se integran" className={box}>{plan.commits.rows.map((c) => <li key={c.oid} className="flex gap-2 px-2.5 py-0.5"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="truncate" title={c.subject}>{c.subject || 'Sin asunto'}</span></li>)}{plan.commits.total > plan.commits.rows.length && <li className="px-2.5 py-0.5 text-fg-3">y {plan.commits.total - plan.commits.rows.length} más</li>}</ul></section>
      <section aria-label="Archivos" className="min-w-0"><h3 className="mb-1 font-medium">{plural(files.files.length, 'archivo', 'archivos')}</h3>
        <ul tabIndex={0} aria-label="Archivos que cambian" className={box}>{files.files.slice(0, 500).map((f) => <li key={f.path} title={f.path} className="flex gap-2 px-2.5 py-0.5"><span className={cn('code w-3 shrink-0', TONE[f.status] ?? 'text-fg-3')}>{f.status}</span><span className="min-w-0 flex-1 truncate text-left" dir="rtl"><bdi>{visibleName(f.path)}</bdi></span></li>)}{(files.truncated || files.files.length > 500) && <li className="px-2.5 py-0.5 text-fg-3">y más</li>}</ul></section>
    </div>
  )
}

/** Abortar la fusión o la reversión en curso: qué se pierde, qué se guarda y qué no se toca, antes de hacerlo. */
export function AbortDialog() {
  const tab = useRepoTab()
  const { generation, operation } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<AbortPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState(false)
  // Decisiones de la interfaz que todavía no se han escrito en el disco: el stash no puede llevarlas.
  const unsaved = useTab((s) => Object.values(s.resolutions).some((r) => r?.picks.some(Boolean)))
  // Al terminar de abortar ya no hay operación, y el diálogo aún está a la vista.
  const [kind] = useState(() => pendingOf(operation) ?? 'merge')
  const words = PENDING[kind]
  const aborting = busy === words.aborting
  useEffect(() => {
    let live = true
    call('planAbort', tab.context).then((p) => { if (live) { setPlan(p); setError(null) } }, (e: unknown) => { if (live) setError(toInfo(e)) })
    return () => { live = false }
  }, [tab, generation])
  const run = (): Promise<unknown> => act(tab, words.aborting, async () => {
    try {
      const { branch, saved } = await call('confirmAbort', tab.id, plan!.planId)
      closeDialog(tab)
      notify(tab, { tone: 'ok', title: `${words.aborted}. ${branch} está como antes de empezarla.`, ...(saved ? { text: `Tus ediciones están en el stash «${stashTitle(saved.title)}».`, action: { label: 'Aplicarlo…', run: () => openDialog(tab, { kind: 'apply-stash', oid: saved.oid, title: saved.title }) } } : {}) })
    } catch (e) {
      if (toInfo(e).code === 'STALE_STATE' && tab.state.snapshot.operation === kind) { setStale(true); setPlan(await call('planAbort', tab.context)); return }
      closeDialog(tab); explain(tab, e)
    }
  })
  const over = operation !== kind && !aborting
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !aborting) closeDialog(tab) }} onEscape={(e) => { if (aborting) e.preventDefault() }} title={plan ? `¿Abortar ${words.the} de ${plan.source}?` : `Abortar ${words.the}`}
      description={plan && !over ? `${plan.branch} vuelve a ${shortOid(plan.oid)}, como antes de empezarla, y te quedas en ella.` : undefined}
      footer={<><Button disabled={aborting} onClick={() => closeDialog(tab)}>Seguir con {words.the}</Button><Button variant="danger" disabled={!plan || over || busy !== null} loading={aborting} onClick={() => void run()}>{words.abort}</Button></>}>
      {stale && <div role="alert"><Warn>Los archivos han cambiado mientras lo revisabas. No se ha abortado nada: míralo otra vez.</Warn></div>}
      {over && <p className="text-fg-2">{words.name} terminada o abortada desde otro sitio: ya no hay nada en curso.</p>}
      {error && !over && <div role="alert"><Warn>{error.message}</Warn></div>}
      {plan && !over && <>
        <p className="text-pretty text-fg-2">{plan.undone === 0 ? 'No hay archivos que devolver.' : `${plural(plan.undone, 'archivo vuelve', 'archivos vuelven')} a su versión de ${plan.branch}.`}{plan.edited.length === 0 && plan.undone > 0 && ' No has editado ninguno desde que empezó.'}</p>
        {plan.edited.length > 0 && <section className="mt-3"><h3 className="font-medium">Se pierde del disco lo que has decidido en {plural(plan.edited.length, 'archivo', 'archivos')}</h3><p className="text-pretty text-fg-2">Antes se guarda una copia en un stash, que podrás aplicar después.</p><Paths paths={plan.edited} /></section>}
        {unsaved && <Warn>Has decidido tramos que todavía no están guardados en el disco. Esos no entran en el stash: guárdalos antes si los quieres conservar.</Warn>}
        {plan.kept.length > 0 && <section className="mt-3"><h3 className="font-medium">No se toca</h3><Paths paths={plan.kept} /></section>}
      </>}
    </Dialog>
  )
}
const Paths = ({ paths }: { paths: string[] }) => <ul tabIndex={0} aria-label="Archivos" className="code selectable mt-1 max-h-32 overflow-y-auto rounded-md border bg-base px-3 py-1.5">{paths.slice(0, 300).map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}{paths.length > 300 && <li className="text-fg-3">y {paths.length - 300} más</li>}</ul>
