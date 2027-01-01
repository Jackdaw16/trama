import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { cn, plural, shortOid } from '@/lib/utils'
import { fetchNow, runTransport } from '@/state/app'
import type { Result } from '@/state/refs'
import { confirmRemote } from '@/state/space'
import { closeDialog, useRepoTab, useSnapshot, useTab, type RepoTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { RemoteAction, RemoteDetails, RemotePlan } from '../../../../shared/types'

type Mode = { on: string | null; doing: RemoteAction['do'] } | null
/** Los remotos de este clon. Nada de lo que se hace aquí cambia algo en el servidor. */
export function RemotesDialog({ pick }: { pick?: string | undefined }) {
  const tab = useRepoTab()
  const { generation, remotes, blocked } = useSnapshot()
  const busy = useTab((s) => s.busy !== null || s.transport !== null)
  const [list, setList] = useState<RemoteDetails[] | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [chosen, setChosen] = useKept<string | null>('dialog:remotes:pick', pick ?? null)
  const [mode, setMode] = useKept<Mode>('dialog:remotes:mode', remotes.length === 0 ? { on: null, doing: 'add' } : null)
  useEffect(() => {
    let live = true
    call('remotes', tab.context).then((l) => { if (live) setList(l) }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'STALE_STATE') setError(info) })
    return () => { live = false }
  }, [tab, generation, busy])
  const remote = list?.find((r) => r.name === chosen) ?? list?.[0] ?? null
  const leave = (name: string | null): void => { setMode(null); if (name) setChosen(name) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(820px,calc(100vw-48px))]" title="Remotos" description="De dónde trae y a dónde publica este clon. Cambiarlo aquí no cambia nada en el servidor."
      footer={<><Button disabled={blocked !== null} onClick={() => setMode({ on: null, doing: 'add' })}>Añadir un remoto…</Button><span className="flex-1" /><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      {error && <Failure error={error} />}
      <div className="grid min-h-64 grid-cols-[200px_minmax(0,1fr)] gap-5">
        <ul aria-label="Remotos" className="space-y-0.5 border-r pr-3">{list?.map((r) => <li key={r.name}><button type="button" aria-current={mode?.doing !== 'add' && r === remote} onClick={() => { setChosen(r.name); setMode(null) }} className="row-item h-8 w-full px-2 text-left aria-[current=true]:bg-selected"><span className="truncate font-medium">{r.name}</span></button></li>)}{list?.length === 0 && <li className="px-2 text-pretty text-fg-3">Este clon no tiene ninguno.</li>}</ul>
        {mode ? <Form key={`${mode.on}:${mode.doing}`} tab={tab} mode={mode} remote={list?.find((r) => r.name === mode.on) ?? null} onLeave={leave} />
          : remote && (
            <section aria-label={`Remoto ${remote.name}`} className="min-w-0">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
                <dt className="text-fg-3">{remote.pushUrls.length > 0 ? 'Lee de' : 'Dirección'}</dt><dd className="code selectable break-all">{remote.fetchUrl}</dd>
                {remote.pushUrls.length > 0 && <><dt className="text-fg-3">Publica en</dt><dd className="code selectable break-all">{remote.pushUrls.map((u) => <span key={u} className="block">{u}</span>)}</dd></>}
                <dt className="text-fg-3">Ramas</dt><dd>{remote.branches === 0 ? 'Ninguna conocida todavía' : `${plural(remote.branches, 'rama conocida', 'ramas conocidas')} del último Fetch`}{remote.followers.length > 0 && <span className="text-fg-3">. La{remote.followers.length === 1 ? ' sigue' : 's siguen'} {remote.followers.slice(0, 4).join(', ')}{remote.followers.length > 4 && ` y ${remote.followers.length - 4} más`}</span>}</dd>
              </dl>
              {remote.secret && <Warn>La dirección lleva una clave dentro, y cualquiera que lea la configuración de este clon puede verla. Cámbiala por una sin clave y deja que la guarde tu gestor de credenciales.</Warn>}
              {remote.trouble && !remote.secret && <Warn>{remote.trouble}</Warn>}
              <div className="mt-4 flex flex-wrap gap-2">
                {remote.branches === 0 && <Button size="sm" variant="primary" disabled={busy || blocked !== null} onClick={() => void fetchNow(tab, remote.name)}>Traer sus ramas</Button>}
                <Button size="sm" disabled={busy || blocked !== null} onClick={() => setMode({ on: remote.name, doing: 'edit' })}>Cambiar dirección…</Button>
                <Button size="sm" disabled={busy || blocked !== null} onClick={() => setMode({ on: remote.name, doing: 'rename' })}>Renombrar…</Button>
                <Button size="sm" disabled={busy || blocked !== null || remote.branches === 0} onClick={() => setMode({ on: remote.name, doing: 'prune' })}>Limpiar ramas que ya no existen…</Button>
                <Button size="sm" variant="ghost" className="text-danger" disabled={busy || blocked !== null} onClick={() => setMode({ on: remote.name, doing: 'remove' })}>Retirar…</Button>
              </div>
            </section>
          )}
      </div>
    </Dialog>
  )
}

const WORDS: Record<RemoteAction['do'], { title: (name: string) => string; go: string }> = {
  add: { title: () => 'Añadir un remoto', go: 'Añadir' }, edit: { title: (n) => `Cambiar la dirección de ${n}`, go: 'Guardar' }, rename: { title: (n) => `Renombrar ${n}`, go: 'Renombrar' }, remove: { title: (n) => `Retirar ${n} de este clon`, go: 'Retirar' }, prune: { title: (n) => `Ramas que ya no existen en ${n}`, go: 'Retirar las copias' }
}
function Form({ tab, mode, remote, onLeave }: { tab: RepoTab; mode: NonNullable<Mode>; remote: RemoteDetails | null; onLeave: (name: string | null) => void }) {
  const { doing } = mode
  const busy = useTab((s) => s.busy !== null || s.transport !== null)
  const [name, setName] = useKept('dialog:remotes:name', doing === 'add' ? (tab.state.snapshot.remotes.length === 0 ? 'origin' : '') : (remote?.name ?? ''))
  const [url, setUrl] = useKept('dialog:remotes:url', doing === 'edit' && !remote?.secret ? (remote?.fetchUrl ?? '') : '')
  const [split, setSplit] = useKept('dialog:remotes:split', (remote?.pushUrls.length ?? 0) > 0)
  const [push, setPush] = useKept('dialog:remotes:push', remote?.secret ? '' : (remote?.pushUrls[0] ?? ''))
  const [plan, setPlan] = useState<RemotePlan | null>(null)
  const [problem, setProblem] = useState<Exclude<Result, 'done'>>(undefined)
  const [asked, setAsked] = useState(0)
  const action: RemoteAction = doing === 'add' ? { do: doing, name: name.trim(), url } : doing === 'edit' ? { do: doing, name: mode.on!, url, pushUrl: split ? push : null } : doing === 'rename' ? { do: doing, name: mode.on!, to: name.trim() } : { do: doing, name: mode.on! }
  // Retirar y renombrar enseñan lo que arrastran antes de pedir el sí. Limpiar pregunta al servidor: se hace al pedirlo.
  const immediate = doing === 'remove' || (doing === 'prune' && asked > 0)
  useEffect(() => {
    if (!immediate) return
    let live = true
    const ask = doing === 'prune' ? runTransport(tab, 'fetch', 'Preguntando qué ramas siguen allí', (id) => call('planRemote', tab.context, action, id)) : call('planRemote', tab.context, action, crypto.randomUUID())
    ask.then((p) => { if (live && p) setPlan(p) }, (e: unknown) => { if (live) setProblem({ error: toInfo(e) }) })
    return () => { live = false }
    // La acción no cambia mientras está montado: solo retirar y limpiar entran aquí.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, immediate, doing, asked])
  const submit = async (): Promise<void> => {
    if (busy) return
    setProblem(undefined)
    if (doing === 'prune' && !plan?.planId) { setPlan(null); setAsked((n) => n + 1); return }
    try {
      const next = immediate ? plan : await call('planRemote', tab.context, action, crypto.randomUUID())
      if (!next) return
      setPlan(next)
      if (!next.planId) return
      const r = await confirmRemote(tab, next)
      if (r === 'done') onLeave(doing === 'add' || doing === 'rename' ? name.trim() : mode.on)
      else { setProblem(r); if (immediate) { setPlan(null); setAsked((n) => n + 1) } }
    } catch (e) { setProblem({ error: toInfo(e) }) }
  }
  const wrong = (field: RemotePlan['field']): string | undefined => (plan?.field === field ? (plan?.stop ?? undefined) : undefined)
  const edit = (put: (v: string) => void) => (e: { target: { value: string } }): void => { put(e.target.value); setPlan(null); setProblem(undefined) }
  const only = plan?.branches.filter((b) => b.only) ?? []
  return (
    <section aria-label={WORDS[doing].title(mode.on ?? '')} className="min-w-0">
      <h3 className="mb-3 text-[14px] font-semibold">{WORDS[doing].title(mode.on ?? '')}</h3>
      {(doing === 'add' || doing === 'rename') && <Field label={doing === 'add' ? 'Nombre' : 'Nombre nuevo'} error={wrong('name')}>{(p) => <Input {...p} autoFocus value={name} onChange={edit(setName)} maxLength={200} />}</Field>}
      {(doing === 'add' || doing === 'edit') && <Field label={doing === 'edit' && split ? 'Dirección de la que se lee' : 'Dirección'} error={wrong('url')} hint={remote?.secret ? 'La que hay lleva una clave dentro y no se enseña. Escribe la nueva.' : 'HTTPS o SSH, sin claves dentro.'}>{(p) => <Input {...p} value={url} onChange={edit(setUrl)} maxLength={4096} className="code" placeholder="https://servidor/grupo/repositorio.git" />}</Field>}
      {doing === 'edit' && <>
        <div role="radiogroup" aria-label="Dónde se publica" className="mb-3.5 space-y-1.5"><Choice value={false} checked={!split} onChange={(v) => { setSplit(v); setPlan(null) }} title="Publicar en la misma" note="Lo habitual." /><Choice value checked={split} onChange={(v) => { setSplit(v); setPlan(null) }} title="Publicar en otra" note="Leer de una copia y enviar a otra, por ejemplo por SSH." /></div>
        {split && <Field label="Dirección en la que se publica" error={wrong('push')}>{(p) => <Input {...p} value={push} onChange={edit(setPush)} maxLength={4096} className="code" />}</Field>}
      </>}
      {doing === 'rename' && remote && <p className="text-pretty text-fg-2">Sus {plural(remote.branches, 'copia de rama cambia', 'copias de ramas cambian')} de nombre a la vez{remote.followers.length > 0 && `, y ${remote.followers.length === 1 ? `${remote.followers[0]!} la sigue` : `las ${remote.followers.length} ramas que las siguen lo hacen`} con el nuevo`}.</p>}
      {doing === 'prune' && !plan && <p className="text-pretty text-fg-2">{busy ? 'Preguntando al servidor…' : 'Este clon guarda una copia de cada rama del remoto. Cuando alguien borra una allí, aquí se queda. Trama pregunta al servidor cuáles ya no existen y te las enseña antes de quitar nada.'}</p>}
      {plan && immediate && !plan.stop && <>
        {plan.branches.length === 0 ? <p className="text-fg-2">{doing === 'prune' ? 'Todas siguen en el servidor. No hay nada que limpiar.' : 'No tiene ramas conocidas. Solo se olvida su dirección.'}</p>
          : <><p className="mb-1.5">{doing === 'prune' ? 'Ya no están en el servidor' : 'Se retiran también sus copias de ramas'}:</p><ul aria-label="Copias que se retiran" className="max-h-44 overflow-y-auto rounded-md border bg-base py-1">{plan.branches.map((b) => <li key={b.name} className="flex items-baseline gap-2 px-2.5 py-0.5"><span className="code shrink-0 text-fg-3">{shortOid(b.oid)}</span><span className="min-w-0 flex-1 truncate">{b.name}</span>{b.only && <span className="shrink-0 text-[12px] text-warn">solo está aquí</span>}</li>)}</ul></>}
        {only.length > 0 && <Warn>{only.length === 1 ? 'Una tiene commits que no están' : `${only.length} tienen commits que no están`} en ninguna rama de este clon. Su punta se guarda antes en Puntos de recuperación.</Warn>}
        {plan.followers.length > 0 && <p className="mt-3 text-pretty text-fg-2">{plan.followers.join(', ')} {plan.followers.length === 1 ? 'deja' : 'dejan'} de tener a quien seguir. {plan.followers.length === 1 ? 'La rama local no se toca' : 'Las ramas locales no se tocan'}.</p>}
      </>}
      {plan?.notes.map((n) => <p key={n} className={cn('mt-2 text-pretty text-fg-3')}>{n}</p>)}
      {plan?.stop && !plan.field && <Warn>{plan.stop}</Warn>}
      {problem && ('stale' in problem ? <div role="alert"><Warn>{problem.stale}</Warn></div> : <Failure error={problem.error} />)}
      <div className="mt-4 flex gap-2"><Button disabled={busy} onClick={() => onLeave(null)}>Volver</Button><Button variant={doing === 'remove' ? 'danger' : 'primary'} disabled={busy || (immediate && doing !== 'prune' && !plan?.planId) || (doing === 'prune' && plan !== null && !plan.planId)} loading={busy} onClick={() => void submit()}>{doing === 'prune' && !plan ? 'Preguntar al servidor' : WORDS[doing].go}</Button></div>
    </section>
  )
}
