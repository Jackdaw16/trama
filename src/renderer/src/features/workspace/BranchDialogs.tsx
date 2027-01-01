import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { plural } from '@/lib/utils'
import { RENAMING, TRACKING, confirmRename, confirmTracking, type Result } from '@/state/refs'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { RenamePlan, TrackingPlan } from '../../../../shared/types'

/**
 * Lo común a confirmar algo que antes se ha revisado: se vuelve a mirar si cambia el repositorio o si no ha salido.
 * `plan` responde a lo que está elegido ahora mismo, y es lo único que se puede confirmar: mientras se recalcula es null.
 * `shown` es lo último que se supo, para que la ventana no parpadee. Puede ser la respuesta a otra elección.
 */
export function useReview<P>(load: () => Promise<P>, deps: readonly (string | number | boolean | null)[], running: string): { plan: P | null; shown: P | null; error: ErrorInfo | null; stale: string | null; finish: (r: Result) => void } {
  const tab = useRepoTab()
  const { generation } = useSnapshot()
  const [held, setHeld] = useState<{ key: string; plan: P } | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify([attempt, ...deps])
  useEffect(() => {
    if (tab.state.busy === running) return
    let live = true
    load().then((p) => { if (live) { setHeld({ key, plan: p }); if (attempt === 0) setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
    // `load` cambia en cada pintado: lo que decide si hay que volver a mirar son `deps`, que van en `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, generation, running, key])
  const finish = (r: Result): void => {
    if (!r || r === 'done') return
    if ('stale' in r) { setStale(r.stale); setError(null) } else { setError(r.error); setStale(null) }
    setAttempt((n) => n + 1)
  }
  return { plan: held?.key === key ? held.plan : null, shown: held?.plan ?? null, error, stale, finish }
}

/** A qué rama remota sigue una local. Solo cambia la configuración de este clon. */
export function TrackingDialog({ branch }: { branch: string }) {
  const tab = useRepoTab()
  const { remoteBranches, branches } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const name = branch.slice(11)
  const own = branches.find((b) => b.ref === branch)
  // Lo más probable: la que ya sigue o, si no, la que se llama igual.
  const [next, setNext] = useKept<string>('dialog:tracking:next', () => remoteBranches.find((b) => `${b.remote}/${b.name}` === own?.upstream)?.ref ?? remoteBranches.find((b) => b.name === name)?.ref ?? '')
  const { plan, shown, error, stale, finish } = useReview<TrackingPlan>(() => call('planTracking', tab.context, branch, next || null), [branch, next], TRACKING)
  const running = busy === TRACKING
  const same = plan !== null && plan.stop === null && plan.planId === null
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) closeDialog(tab) }} title={`Seguimiento de ${name}`} description="Decide de qué rama remota trae Pull y en cuál publica Push. Solo cambia la configuración de este clon."
      footer={<><Button disabled={running} onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" loading={running} disabled={!plan?.planId || busy !== null} onClick={() => void confirmTracking(tab, plan!).then(finish)}>{next ? 'Seguir a esta rama' : 'Dejar de seguir'}</Button></>}>
      <p className="mb-3 text-fg-2">{shown?.now ? <>Ahora sigue a <b className="font-semibold text-fg">{shown.now.name}</b>{shown.now.gone && ', que ya no existe en este clon'}.</> : shown && 'Ahora no sigue a ninguna: Pull no sabe de dónde traer.'}</p>
      <Field label="Rama remota" hint={remoteBranches.length === 0 ? 'Este clon no conoce ninguna. Haz Fetch, o publica la rama: al hacerlo la seguirá sola.' : 'Las que se conocen del último Fetch.'}>{(p) => (
        <Select {...p} className="w-full" value={next} disabled={running} onChange={(e) => setNext(e.target.value)}>
          <option value="">Ninguna</option>{remoteBranches.map((b) => <option key={b.ref} value={b.ref}>{b.remote}/{b.name}</option>)}
        </Select>
      )}</Field>
      {plan?.next && <p className="text-pretty text-fg-2">{plan.next.ahead === null ? 'No se ha podido comparar con ella.' : plan.next.ahead === 0 && plan.next.behind === 0 ? 'Están en el mismo commit.' : <>Tienes {plural(plan.next.ahead, 'commit', 'commits')} por publicar y {plan.next.behind} por traer.</>}</p>}
      {same && plan.now && <p className="text-fg-3">Ya la sigue.</p>}
      {plan?.notes.map((n) => <Warn key={n}>{n}</Warn>)}
      {shown?.stop && <Warn>{shown.stop}</Warn>}
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {error && <Failure error={error} />}
      <p className="mt-3 text-[12px] text-pretty text-fg-3">No mueve commits ni toca el remoto. Una PR abierta sigue atada a la rama remota desde la que se creó.</p>
    </Dialog>
  )
}

export function RenameDialog({ branch }: { branch: string }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy)
  const old = branch.slice(11)
  const [name, setName] = useKept('dialog:rename:name', old)
  const [detach, setDetach] = useKept('dialog:rename:detach', false)
  const { plan, shown, error, stale, finish } = useReview<RenamePlan>(() => call('planRename', tab.context, branch), [branch], RENAMING)
  const running = busy === RENAMING
  const wrong = error && (error.code === 'INVALID_REF_NAME' || error.code === 'REF_EXISTS') ? error.message : null
  const ready = plan?.planId != null && name.trim() !== '' && name.trim() !== old && busy === null
  const follows = shown?.follows
  const submit = (): void => { if (ready) void confirmRename(tab, plan, name.trim(), detach && follows !== null).then(finish) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) closeDialog(tab) }} title={`Renombrar ${old}`} description="Cambia el nombre en este clon. Los commits, los archivos y su registro de movimientos son los mismos."
      footer={<><Button disabled={running} onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" loading={running} disabled={!ready} onClick={submit}>Renombrar</Button></>}>
      <Field label="Nombre nuevo" error={wrong ?? undefined}>{(p) => <Input {...p} autoFocus value={name} disabled={running} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value.replace(/ /g, '-'))} onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />}</Field>
      {shown?.stop && <Warn>{shown.stop}</Warn>}
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {error && !wrong && <Failure error={error} />}
      {shown && !shown.stop && (follows ? <>
        <p id="en-remoto" className="mb-1.5 font-medium">En el remoto</p>
        <div role="radiogroup" aria-labelledby="en-remoto" className="space-y-1.5">
          <Choice value={false} checked={!detach} disabled={running} onChange={setDetach} title={`Seguir publicando en ${follows.name}`} note="Allí conserva el nombre antiguo. Una PR abierta desde ella no se entera y sigue funcionando." />
          <Choice value checked={detach} disabled={running} onChange={setDetach} title="Publicar con el nombre nuevo la próxima vez" note={`Deja de seguir a ${follows.name}. Esa rama y sus PR se quedan como están: no se borra nada, pero los commits nuevos ya no llegarán a ellas.`} />
        </div>
      </> : <p className="text-pretty text-fg-2">No sigue a ninguna rama remota, así que fuera de aquí no cambia nada.</p>)}
    </Dialog>
  )
}
