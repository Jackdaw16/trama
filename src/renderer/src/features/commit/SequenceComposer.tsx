import { Check, GitBranch, ListOrdered } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, Tip } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { ONGOING, sequenceOf } from '@/lib/pending'
import { plural, shortOid, visibleName } from '@/lib/utils'
import { CONTINUING, confirmSequence, continueSequence } from '@/state/refs'
import { closeDialog, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { SequenceInfo, SequenceKind, SequencePlan } from '../../../../shared/types'
import { usePending } from './MergeComposer'

const ACTION: Record<string, string> = { pick: '', reword: 'otro mensaje', edit: 'parar aquí', squash: 'unir al anterior', fixup: 'absorber en el anterior', exec: 'ejecutar', break: 'parar', drop: 'quitar', revert: 'revertir', merge: 'fusionar' }

/** Con un rebase, un cherry-pick o una serie de reversiones a medias: por dónde va y las tres salidas que tiene. */
export function SequenceComposer({ kind }: { kind: SequenceKind }) {
  const words = ONGOING[kind]
  const tab = useRepoTab()
  const { generation, counts } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [info, setInfo] = useState<SequenceInfo | null>(null)
  useEffect(() => {
    let live = true
    call('sequenceInfo', tab.context).then((i) => { if (live) setInfo(i) }, () => { if (live) setInfo(null) })
    return () => { live = false }
  }, [tab, generation])
  const step = usePending()
  const left = counts.conflicts
  const reason = step ? `${step}.` : info ? info.stops.continue : 'Leyendo por dónde va.'
  const open = (action: 'skip' | 'abort'): void => openDialog(tab, { kind: 'sequence', action })
  const feminine = kind === 'sequencer'
  return (
    <section aria-label={`${words.name} en curso`} className="flex max-h-[62%] shrink-0 flex-col border-t bg-base p-2.5">
      <div className="min-h-0 overflow-y-auto px-0.5 text-[12px]">
        <p className="flex items-center gap-1.5 text-fg-2">
          {left === 0 ? <Check size={13} className="shrink-0 text-add" aria-hidden /> : <ListOrdered size={13} className="shrink-0 text-warn" aria-hidden />}
          <span className={left === 0 ? 'font-semibold text-add' : 'font-semibold text-warn'}>{words.name} en curso{info && ` · paso ${info.done} de ${info.total}`}</span>
          {info?.branch && <span className="ml-auto flex min-w-0 items-center gap-1 font-semibold text-accent" title={info.branch}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{info.branch}</span></span>}
        </p>
        {info?.current && <p className="mt-1.5 flex min-w-0 gap-2 text-fg-2"><span className="code shrink-0 text-fg-3">{shortOid(info.current.oid)}</span><span className="min-w-0 truncate text-fg" title={info.current.subject}>{info.current.subject || 'Sin asunto'}</span></p>}
        {info?.empty && left === 0 && <p className="mt-1 text-pretty text-fg-2">Tal como está resuelto, este commit ya no cambia nada{kind === 'rebase' ? ' y se quedará fuera' : ''}.</p>}
        {info && info.next.length > 0 && <details className="mt-1.5"><summary className="cursor-pointer text-fg-3 hover:text-fg">{info.next.length === 1 ? 'Falta uno más' : `Faltan ${info.next.length} más`}</summary>
          <ol className="mt-1 max-h-32 overflow-y-auto">{info.next.map((n, i) => <li key={i} className="flex min-w-0 gap-2 py-px"><span className="code w-14 shrink-0 text-fg-3">{n.oid ? shortOid(n.oid) : ''}</span><span className="min-w-0 truncate" title={n.text}>{ACTION[n.action] !== '' && <span className="text-fg-3">{ACTION[n.action] ?? n.action}: </span>}{n.text}</span></li>)}</ol></details>}
      </div>
      <Tip content={reason ?? 'Confirma este paso y sigue con los que faltan'} side="top">
        <Button variant="primary" className="mt-2 h-8.5 w-full" aria-disabled={reason !== null || busy !== null} loading={busy === CONTINUING} onClick={() => { if (!reason && !busy) void continueSequence(tab) }}><span className="truncate">{step ?? words.next}</span></Button>
      </Tip>
      {left === 0 && info?.stops.continue && <p className="mt-1.5 px-0.5 text-[12px] text-pretty text-fg-2">{info.stops.continue}</p>}
      <div className="mt-1 flex">
        <Button variant="ghost" size="sm" className="flex-1" disabled={busy !== null || !info || info.stops.skip !== null} title={info?.stops.skip ?? undefined} onClick={() => open('skip')}>Omitir este commit…</Button>
        <Button variant="ghost" size="sm" className="flex-1" disabled={busy !== null || !info} onClick={() => open('abort')}>{feminine ? 'Abortar la serie…' : `${words.abort}…`}</Button>
      </div>
    </section>
  )
}

/** Omitir o abortar: qué se pierde, qué se guarda y dónde queda la rama, antes de hacerlo. */
export function SequenceDialog({ action }: { action: 'skip' | 'abort' }) {
  const tab = useRepoTab()
  const { generation, operation } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<SequencePlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [kind] = useState(() => sequenceOf(operation) ?? 'rebase')
  const words = ONGOING[kind]
  const running = busy !== null
  const unsaved = useTab((s) => Object.values(s.resolutions).some((r) => r?.picks.some(Boolean)))
  useEffect(() => {
    if (tab.state.busy) return
    let live = true
    call('planSequence', tab.context, action).then((p) => { if (live) { setPlan(p); setError(null) } }, (e: unknown) => { if (live) setError(toInfo(e)) })
    return () => { live = false }
  }, [tab, action, generation, attempt])
  const over = operation !== kind && !running
  const submit = async (): Promise<void> => {
    if (!plan?.planId || running) return
    setStale(null); setError(null)
    const r = await confirmSequence(tab, plan)
    if (!r || r === 'done') return
    if ('stale' in r) setStale(r.stale); else setError(r.error)
    setAttempt((n) => n + 1)
  }
  const info = plan?.info
  const made = plan?.made
  const skip = action === 'skip'
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) closeDialog(tab) }} onEscape={(e) => { if (running) e.preventDefault() }} title={skip ? '¿Omitir este commit?' : `¿Abortar ${words.the}?`}
      description={over || !info ? undefined : skip ? `«${info.current?.subject ?? ''}» no estará en ${info.branch ?? 'el resultado'}. ${info.next.length > 0 ? 'Se sigue con los que faltan.' : 'Era el último.'} El commit original no se borra.` : `${info.branch ?? 'HEAD'} vuelve a ${info.original ? shortOid(info.original) : 'donde estaba'}, como antes de empezar.`}
      footer={<><Button disabled={running} onClick={() => closeDialog(tab)}>Seguir con {words.the}</Button><Button variant="danger" disabled={!plan?.planId || over || running} loading={running} onClick={() => void submit()}>{skip ? 'Omitir el commit' : words.abort}</Button></>}>
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {over && <p className="text-fg-2">Ya no hay nada en curso: se ha terminado o abortado desde otro sitio.</p>}
      {error && !over && <Failure error={error} />}
      {plan?.stop && !over && <Warn>{plan.stop}</Warn>}
      {plan && !over && <>
        {made && made.total > 0 && <section><h3 className="font-medium">{plural(made.total, 'commit ya hecho sale', 'commits ya hechos salen')} de la rama</h3><p className="text-pretty text-fg-2">Se guardan en Puntos de recuperación.</p>
          <ul className="mt-1 max-h-28 overflow-y-auto rounded-md border bg-base py-1">{made.rows.map((c) => <li key={c.oid} className="flex gap-2 px-2.5 py-0.5"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="truncate" title={c.subject}>{c.subject}</span></li>)}</ul></section>}
        {plan.edited.length > 0 ? <section className="mt-3"><h3 className="font-medium">Se pierde del disco lo editado en {plural(plan.edited.length, 'archivo', 'archivos')}</h3><p className="text-pretty text-fg-2">Antes se guarda una copia en un stash, que podrás aplicar después.</p><Names paths={plan.edited} /></section>
          : <p className="mt-2 text-pretty text-fg-2">No has editado ningún archivo desde que se detuvo.</p>}
        {unsaved && <Warn>Tienes tramos decididos que no has guardado en el disco. Esos no van en el stash.</Warn>}
        {plan.kept.length > 0 && <section className="mt-3"><h3 className="font-medium">{plural(plan.kept.length, 'archivo no se toca', 'archivos no se tocan')}</h3><Names paths={plan.kept} /></section>}
      </>}
    </Dialog>
  )
}
const Names = ({ paths }: { paths: string[] }) => <ul className="code selectable mt-1 max-h-28 overflow-y-auto rounded-md border bg-base px-2.5 py-1.5 text-fg-2">{paths.slice(0, 200).map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}{paths.length > 200 && <li>y {paths.length - 200} más</li>}</ul>
