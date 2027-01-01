import { Cloud, LocateFixed, Plus, Tag } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { cn, formatFull, fuzzyScore, plural, shortOid } from '@/lib/utils'
import { act, cancelTransport, runTransport } from '@/state/app'
import { revealCommit } from '@/state/history'
import { confirmTag } from '@/state/refs'
import { closeDialog, notify, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { RemoteTag, TagAction, TagDetails, TagPlan } from '../../../../shared/types'
import { ThreadProgress } from './ThreadProgress'

/** Crear un tag en un commit. Con mensaje lleva autor y fecha; sin él, solo es un nombre. */
export function NewTagDialog({ oid, label }: { oid: string; label: string }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [name, setName] = useKept('dialog:tag:name', '')
  const [annotated, setAnnotated] = useKept('dialog:tag:annotated', true)
  const [message, setMessage] = useKept('dialog:tag:message', '')
  const [error, setError] = useState<ErrorInfo | null>(null)
  const ready = name.trim() !== '' && (!annotated || message.trim() !== '') && !busy
  const wrong = error && (error.code === 'INVALID_REF_NAME' || error.code === 'REF_EXISTS') ? error.message : null
  const submit = (): Promise<unknown> => act(tab, 'Creando el tag', async () => {
    try {
      const out = await call('createTag', tab.context, name.trim(), oid, annotated ? message : null)
      closeDialog(tab)
      notify(tab, { tone: 'ok', title: `Tag ${out.name} creado en ${label}`, text: 'Solo está en este clon.', action: { label: 'Publicarlo…', run: () => openDialog(tab, { kind: 'tags', pick: out.name }) } })
    } catch (e) { setError(toInfo(e)) }
  })
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Crear tag" description={`Pone nombre a ${label}. No se publica: eso se hace aparte.`}
      footer={<><Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" disabled={!ready} loading={busy} onClick={() => void submit()}>Crear tag</Button></>}>
      <Field label="Nombre" error={wrong ?? undefined}>{(p) => <Input {...p} autoFocus value={name} onChange={(e) => { setName(e.target.value.replace(/ /g, '-')); setError(null) }} onKeyDown={(e) => { if (e.key === 'Enter' && ready) void submit() }} placeholder="v1.0.0" />}</Field>
      <div role="radiogroup" aria-label="Tipo de tag" className="space-y-1.5">
        <Choice value checked={annotated} onChange={setAnnotated} title="Con mensaje" note="Guarda quién lo hizo, cuándo y por qué. Se firma si así lo tienes configurado. Es lo habitual para una versión." />
        <Choice value={false} checked={!annotated} onChange={setAnnotated} title="Ligero" note="Solo un nombre para el commit. Útil para una marca propia." />
      </div>
      {annotated && <div className="mt-3.5"><Field label="Mensaje">{(p) => <textarea {...p} value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={50_000} spellCheck={false} className="block max-h-48 w-full resize-none rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:border-accent" />}</Field></div>}
      {error && !wrong && <Failure error={error} />}
    </Dialog>
  )
}

interface Row { name: string; mine: string | null; annotated: boolean; theirs: RemoteTag | null }
type Seen = { remote: string; tags: Map<string, RemoteTag> } | null

/** Todos los tags: los de este clon y, si se pregunta, los del remoto. Cada lado se publica, se trae y se elimina por separado. */
export function TagsDialog({ pick }: { pick?: string | undefined }) {
  const tab = useRepoTab()
  const { tags, remotes, head } = useSnapshot()
  const transport = useTab((s) => s.transport)
  const [query, setQuery] = useKept('dialog:tags:query', '')
  const [remote, setRemote] = useKept('dialog:tags:remote', () => (remotes.find((r) => r.name === 'origin') ?? remotes[0])?.name ?? '')
  const [seen, setSeen] = useKept<Seen>('dialog:tags:seen', null)
  const [chosen, setChosen] = useKept<string | null>('dialog:tags:chosen', pick ?? null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const asking = transport?.kind === 'tag'
  const known = seen?.remote === remote ? seen.tags : null
  const rows = useMemo<Row[]>(() => {
    const all = new Map<string, Row>(tags.map((t) => [t.name, { name: t.name, mine: t.oid, annotated: t.annotated, theirs: known?.get(t.name) ?? null }]))
    for (const t of known?.values() ?? []) if (!all.has(t.name)) all.set(t.name, { name: t.name, mine: null, annotated: t.oid !== t.target, theirs: t })
    return [...all.values()].sort((a, b) => b.name.localeCompare(a.name, 'es', { numeric: true }))
  }, [tags, known])
  const shown = rows.filter((r) => query === '' || fuzzyScore(r.name, query) !== null)
  const row = rows.find((r) => r.name === chosen) ?? null
  const ask = async (): Promise<void> => {
    setError(null)
    try {
      const list = await runTransport(tab, 'tag', `Consultando ${remote}`, (id) => call('remoteTags', tab.context, remote, id))
      if (list) setSeen({ remote, tags: new Map(list.map((t) => [t.name, t])) })
    } catch (e) { const info = toInfo(e); if (info.code !== 'CANCELLED') setError(info) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(620px,86vh)] w-[min(760px,calc(100vw-48px))]" title="Tags" description="Uno de este clon y uno del remoto con el mismo nombre son dos cosas: se publican y se eliminan por separado."
      footer={<>
        {head.kind !== 'unborn' && <Button variant="ghost" onClick={() => openDialog(tab, { kind: 'new-tag', oid: head.oid, label: head.kind === 'branch' ? `el último commit de ${head.branch}` : shortOid(head.oid) })}><Plus size={14} /> Crear tag…</Button>}
        <span className="flex-1" /><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button>
      </>}>
      <div className="flex flex-wrap items-center gap-2">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filtrar tags" aria-label="Filtrar tags" className="h-7.5 w-44" />
        <span className="flex-1" />
        {remotes.length > 1 && <Select aria-label="Remoto" value={remote} onChange={(e) => setRemote(e.target.value)}>{remotes.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}</Select>}
        {asking ? <span role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={transport.percent} /> {transport.phase}<Button size="sm" onClick={() => cancelTransport(transport)}>Cancelar</Button></span>
          : remotes.length > 0 && <Button disabled={transport !== null} onClick={() => void ask()}><Cloud size={14} /> {known ? `Volver a consultar ${remote}` : `Consultar los de ${remote}`}</Button>}
      </div>
      {error && <Failure error={error} />}
      {rows.length === 0 ? <p className="mt-4 text-pretty text-fg-3">Este clon no tiene ningún tag. Crea uno, o consulta los del remoto: Trama no los trae al hacer Fetch.</p> : (
        <div className="mt-3 grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-4">
          <ul aria-label="Tags" className="max-h-90 overflow-y-auto border-y py-1">{shown.map((r) => (
            <li key={r.name}><button type="button" aria-pressed={r.name === chosen} title={r.name} onClick={() => setChosen(r.name)} className="row-item h-7.5 w-full gap-2 px-2 text-left aria-pressed:bg-selected">
              <Tag size={13} className={cn('shrink-0', r.mine ? 'text-fg-3' : 'text-line-strong')} aria-hidden /><span className={cn('min-w-0 flex-1 truncate', !r.mine && 'text-fg-2')}>{r.name}</span>{known && <Where row={r} remote={remote} />}
            </button></li>
          ))}{shown.length === 0 && <li className="px-2 py-1 text-fg-3">Nada coincide con «{query}».</li>}</ul>
          {row ? <Detail key={`${row.name}:${row.mine}:${row.theirs?.oid}:${remote}`} row={row} remote={remote} asked={known !== null} onDone={(action) => {
            // Lo que se sabía del remoto ya no vale para ese tag.
            setSeen((s) => { if (!s || s.remote !== remote) return s; const next = new Map(s.tags); const t = tab.state.snapshot.tags.find((x) => x.name === row.name); if (action === 'publish' && t) next.set(row.name, { name: row.name, oid: t.oid, target: t.oid }); if (action === 'delete-remote') next.delete(row.name); return { remote, tags: next } })
            if (action === 'publish') void ask()
          }} /> : <p className="self-center text-center text-pretty text-fg-3">Elige un tag para ver a qué commit lleva.</p>}
        </div>
      )}
    </Dialog>
  )
}

function Where({ row, remote }: { row: Row; remote: string }) {
  const text = !row.theirs ? 'solo aquí' : !row.mine ? `solo en ${remote}` : row.mine === row.theirs.target ? 'en los dos' : 'distintos'
  return <span className={cn('shrink-0 text-[11px]', text === 'distintos' ? 'text-warn' : 'text-fg-3')}>{text}</span>
}

const ASK: Record<TagAction, { verb: string; danger: boolean; text: (p: TagPlan) => ReactNode }> = {
  publish: { verb: 'Publicar', danger: false, text: (p) => <>Se enviará a <b className="font-semibold break-all text-fg">{p.destination}</b>{p.commits ? <>, con {plural(p.commits, 'commit que allí no consta', 'commits que allí no constan')}</> : null}. No cambia ninguna rama.</> },
  fetch: { verb: 'Traer', danger: false, text: (p) => <>Trae solo este tag y los commits que le falten, de <b className="font-semibold break-all text-fg">{p.destination}</b>.</> },
  'delete-local': { verb: 'Eliminar de este clon', danger: true, text: () => <>El remoto no se toca. Se guarda en Puntos de recuperación, con su mensaje.</> },
  'delete-remote': { verb: 'Eliminar del remoto', danger: true, text: (p) => <>Desaparece de <b className="font-semibold break-all text-fg">{p.destination}</b> para todo el mundo. Quien ya lo haya descargado lo conserva, y puede que haya una versión publicada que dependa de él.</> }
}

function Detail({ row, remote, asked, onDone }: { row: Row; remote: string; asked: boolean; onDone: (action: TagAction) => void }) {
  const tab = useRepoTab()
  const { remotes, blocked } = useSnapshot()
  const busy = useTab((s) => s.busy !== null || s.transport !== null)
  const [info, setInfo] = useState<TagDetails | null>(null)
  const [plan, setPlan] = useState<TagPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  useEffect(() => { let live = true; if (row.mine) call('readTag', tab.context, row.name).then((i) => { if (live) setInfo(i) }, (e: unknown) => { if (live) setError(toInfo(e)) }); return () => { live = false } }, [tab, row])
  const review = async (action: TagAction): Promise<void> => {
    setError(null); setStale(null); setPlan(null)
    try {
      const local = action === 'delete-local'
      const next = local ? await call('planTag', tab.context, action, row.name, null, `tag-${Date.now()}`) : await runTransport(tab, 'tag', `Consultando ${remote}`, (id) => call('planTag', tab.context, action, row.name, remote, id))
      if (next) setPlan(next)
    } catch (e) { const problem = toInfo(e); if (problem.code !== 'CANCELLED') setError(problem) }
  }
  const go = async (): Promise<void> => {
    if (!plan) return
    const r = await confirmTag(tab, plan)
    setPlan(null)
    if (r === 'done') onDone(plan.action)
    else if (r && 'stale' in r) setStale(r.stale)
    else if (r) setError(r.error)
  }
  const target = row.theirs?.target ?? null
  const differ = row.mine !== null && target !== null && row.mine !== target
  return (
    <section aria-label={`Tag ${row.name}`} className="min-w-0">
      <h3 className="font-semibold break-all">{row.name}</h3>
      <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]">
        <dt className="text-fg-3">Aquí</dt><dd>{row.mine ? <button type="button" className="code text-accent hover:underline" onClick={() => { closeDialog(tab); void revealCommit(tab, row.mine!, row.name) }}>{shortOid(row.mine)}</button> : 'no está'}</dd>
        {remotes.length > 0 && <><dt className="text-fg-3">{remote}</dt><dd className={cn(differ && 'text-warn')}>{!asked ? <span className="text-fg-3">sin consultar</span> : target ? <><span className="code">{shortOid(target)}</span>{differ && ', y es otro'}</> : 'no está'}</dd></>}
        {info && <><dt className="text-fg-3">Tipo</dt><dd>{info.annotated ? `Con mensaje${info.signed ? ', firmado' : ''}` : 'Ligero'}</dd></>}
        {info?.tagger && <><dt className="text-fg-3">Autor</dt><dd className="break-words">{info.tagger}{info.time && <span className="text-fg-3">, {formatFull(info.time)}</span>}</dd></>}
      </dl>
      {info?.message && <p className="selectable mt-2 max-h-32 overflow-y-auto rounded-md border bg-base px-2.5 py-1.5 whitespace-pre-wrap">{info.message}</p>}
      {differ && <Warn>Son dos tags distintos con el mismo nombre. Trama no sustituye ninguno: elimina el que sobre y publica o trae el bueno.</Warn>}
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {error && <Failure error={error} />}
      {plan ? (
        <div role="group" aria-label="Confirmar" className="mt-3 rounded-md border border-line-strong bg-base px-3 py-2.5">
          <p className="font-medium">¿{ASK[plan.action].verb} {row.name}?</p><p className="mt-1 text-pretty text-fg-2">{ASK[plan.action].text(plan)}</p>{plan.notes.map((n) => <p key={n} className="mt-1 text-pretty text-fg-2">{n}</p>)}
          <div className="mt-2.5 flex gap-2"><Button size="sm" autoFocus onClick={() => setPlan(null)}>Cancelar</Button><Button size="sm" variant={ASK[plan.action].danger ? 'danger' : 'primary'} disabled={busy} onClick={() => void go()}>{ASK[plan.action].verb}</Button></div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {row.mine && remotes.length > 0 && !row.theirs && <Button size="sm" disabled={busy} onClick={() => void review('publish')}>Publicar en {remote}…</Button>}
          {!row.mine && row.theirs && <Button size="sm" disabled={busy || blocked !== null} onClick={() => void review('fetch')}>Traer a este clon…</Button>}
          {row.mine && <Button size="sm" disabled={busy} onClick={() => openDialog(tab, { kind: 'digest', mode: 'changelog', to: `refs/tags/${row.name}` })}>Notas…</Button>}
          {row.mine && <Button size="sm" disabled={busy} onClick={() => { closeDialog(tab); void revealCommit(tab, row.mine!, row.name) }}><LocateFixed size={13} /> Localizar</Button>}
          {row.mine && <Button size="sm" variant="danger" disabled={busy || blocked !== null} onClick={() => void review('delete-local')}>Eliminar de aquí…</Button>}
          {row.theirs && <Button size="sm" variant="danger" disabled={busy} onClick={() => void review('delete-remote')}>Eliminar de {remote}…</Button>}
        </div>
      )}
    </section>
  )
}
