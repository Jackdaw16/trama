import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatFull, formatWhen, plural, shortOid } from '@/lib/utils'
import { CLEANING, confirmClean } from '@/state/undo'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { CleanBranch, CleanPlan } from '../../../../shared/types'
import { ThreadProgress } from './ThreadProgress'

/** Borrar ramas locales ya enteras en otra. No se elige ninguna por nadie, y las que se quedan dicen por qué. */
export function CleanDialog({ pick }: { pick?: string | undefined }) {
  const tab = useRepoTab()
  const { generation, branches, remoteBranches } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<CleanPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [reference, setReference] = useKept<string | null>('dialog:clean:reference', null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(pick ? [pick] : []))
  const running = busy === CLEANING
  // La que se había elegido puede haber desaparecido desde entonces.
  const known = useMemo(() => new Set([...branches, ...remoteBranches].map((b) => b.ref)), [branches, remoteBranches])
  const against = reference !== null && known.has(reference) ? reference : null
  /** Con qué referencia se hizo lo que hay en pantalla. Si no es la elegida, no se puede confirmar. */
  const [of, setOf] = useState<string | null>(null)
  const late = plan !== null && of !== against
  useEffect(() => {
    if (tab.state.busy === CLEANING) return
    let live = true
    call('planClean', tab.context, against).then((next) => { if (live) { setPlan(next); setOf(against); setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, against, generation, attempt])
  const slow = useDelayed(!plan && !error, 250)
  const close = (): void => { if (!running) closeDialog(tab) }

  const open = plan?.branches.filter((b) => b.keep === null).sort((a, b) => a.time - b.time) ?? []
  const free = open.filter((b) => b.equal === null)
  // Lo que hacían ya está, pero con otros commits: se ofrecen aparte y «elegir todas» no las incluye.
  const equal = open.filter((b) => b.equal !== null)
  const kept = plan?.branches.filter((b) => b.keep !== null) ?? []
  const chosen = open.filter((b) => picked.has(b.ref))
  const whole = free.filter((b) => picked.has(b.ref)).length === free.length
  const asked = pick ? kept.find((b) => b.ref === pick) : undefined
  const label = plan?.reference?.label ?? ''
  const toggle = (ref: string): void => setPicked((s) => { const next = new Set(s); if (!next.delete(ref)) next.add(ref); return next })
  const submit = async (): Promise<void> => {
    if (!plan?.planId || late || chosen.length === 0 || busy) return
    setError(null); setStale(null)
    const result = await confirmClean(tab, plan, chosen)
    if (!result || result === 'done') return
    if ('stale' in result) setStale(result.stale); else setError(result.error)
    setAttempt((n) => n + 1)
  }
  return (
    <Dialog open onOpenChange={close} onEscape={(e) => { if (running) e.preventDefault() }} className="w-[min(680px,calc(100vw-48px))]" title="Limpiar ramas"
      description="Borra ramas locales que ya están enteras en otra. No toca ningún remoto."
      footer={<>
        {free.length > 1 && <Button variant="ghost" disabled={running} onClick={() => setPicked((s) => { const next = new Set(s); for (const b of free) if (whole) next.delete(b.ref); else next.add(b.ref); return next })}>{whole ? 'No elegir ninguna' : `Elegir las ${free.length}`}</Button>}
        <span className="flex-1" />
        <Button disabled={running} onClick={close}>Cancelar</Button>
        <Button variant="danger" disabled={!plan?.planId || late || chosen.length === 0 || busy !== null} loading={running} onClick={() => void submit()}>{chosen.length > 0 ? `Borrar ${plural(chosen.length, 'rama local', 'ramas locales')}` : 'Borrar'}</Button>
      </>}>
      {slow && <p role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Mirando las ramas…</p>}
      {error && <Failure error={error} />}
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {plan?.stop && <Warn>{plan.stop}</Warn>}
      {plan?.reference && <>
        <label className="flex flex-wrap items-center gap-2">Que ya estén enteras en
          <Select value={against ?? plan.reference.ref} disabled={running} onChange={(e) => setReference(e.target.value)} className="max-w-80">
            <optgroup label="Ramas">{branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}</option>)}</optgroup>
            {remoteBranches.length > 0 && <optgroup label="Remotas, según el último Fetch">{remoteBranches.map((b) => <option key={b.ref} value={b.ref}>{b.remote}/{b.name}</option>)}</optgroup>}
          </Select>
        </label>
        {asked && <Warn><b className="font-semibold">{asked.name}</b> se queda. {asked.keep!.text}.</Warn>}
        {free.length === 0 ? <p className="mt-3 text-fg-3">Ninguna se puede borrar con esa referencia.</p>
          : <ul aria-label="Ramas que se pueden borrar" className="mt-3 divide-y border-y">{free.map((b) => <Row key={b.ref} branch={b} checked={picked.has(b.ref)} disabled={running} label={label} onToggle={() => toggle(b.ref)} />)}</ul>}
        {equal.length > 0 && <section aria-label="Integradas con otros commits" className="mt-4"><h3 className="font-medium">Sus cambios ya están en {label}, con otros commits</h3><p className="text-[12px] text-pretty text-fg-3">Es lo que pasa al integrar una PR con squash o con rebase. Al borrarlas no se pierde ningún cambio, pero sí los commits con los que se hicieron.</p>
          <ul aria-label="Ramas integradas con otros commits" className="mt-1.5 divide-y border-y">{equal.map((b) => <Row key={b.ref} branch={b} checked={picked.has(b.ref)} disabled={running} label={label} onToggle={() => toggle(b.ref)} />)}</ul></section>}
        {kept.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-fg-2 hover:text-fg">{plural(kept.length, 'rama se queda', 'ramas se quedan')}</summary>
          <ul aria-label="Ramas que se quedan" className="mt-1.5 space-y-1">{kept.map((b) => <li key={b.ref} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[12px]"><span className="min-w-0 truncate font-medium" title={b.name}>{b.name}</span><span className="text-fg-3">{b.keep!.text}</span>{b.gone && <Gone />}</li>)}</ul>
        </details>}
        <p className="mt-3 text-[12px] text-pretty text-fg-3">Cada rama se guarda antes en Puntos de recuperación. {plan.reference.remote ? `${label} es la copia del último Fetch.` : ''}</p>
      </>}
    </Dialog>
  )
}

const Gone = () => <span className="shrink-0 rounded-sm border border-line-strong px-1 text-[11px] leading-4 text-fg-2" title="Seguía a una rama remota que ya no existe en este clon. Es una pista: no decide si se puede borrar.">remota borrada</span>
function Row({ branch: b, checked, disabled, label, onToggle }: { branch: CleanBranch; checked: boolean; disabled: boolean; label: string; onToggle: () => void }) {
  return (
    <li className={cn('flex items-start gap-3 py-1.5', checked && 'bg-accent/8')}>
      <Checkbox label={`Borrar ${b.name}`} className="mt-1 ml-1.5" checked={checked} disabled={disabled} onChange={onToggle} />
      <div className="min-w-0 flex-1 cursor-default" onClick={() => { if (!disabled) onToggle() }}>
        <p className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate font-medium" title={b.name}>{b.name}</span>{b.equal && <span className="shrink-0 rounded-sm border border-line-strong px-1 text-[11px] leading-4 text-fg-2">{b.equal === 'squash' ? 'con squash' : 'con rebase'}</span>}{b.gone && <Gone />}<time className="ml-auto shrink-0 pr-2 text-[12px] text-fg-3" title={formatFull(b.time)}>{formatWhen(b.time)}</time></p>
        <p className="truncate pr-2 text-[12px] text-fg-3" title={b.subject}><span className="code">{shortOid(b.oid)}</span> {b.same ? `Sin commits propios: apunta al mismo que ${label}` : b.subject || 'Sin asunto'}</p>
      </div>
    </li>
  )
}
