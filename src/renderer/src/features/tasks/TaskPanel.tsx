import { ChevronDown, ExternalLink, GitBranch, GitBranchPlus, GitPullRequestArrow, Pencil } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger, Tip } from '@/components/ui/overlays'
import { call, operationId, toInfo } from '@/lib/api'
import { cn, formatFull, formatWhen } from '@/lib/utils'
import { askChange, blankText, findTask, loadDetail, providerName, setTaskDraft, writeTask } from '@/state/tasks'
import { notify, openDialog, report, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { TaskDetail, TaskLink, TaskPull, TaskRow } from '../../../../shared/types'
import { Warn } from '../compare/MergeDialog'
import { Empty } from '../history/HistoryView'
import { SourceIcon, StateMark } from './TasksView'

const seconds = (iso: string | null): number | null => { const t = iso ? Date.parse(iso) : NaN; return Number.isNaN(t) ? null : t / 1000 }

export function TaskPanel() {
  const tab = useRepoTab()
  const { selected, detail, detailError, detailOp, writing, list } = useTab((s) => s.tasks)
  const row = selected ? (detail?.row.key === selected ? detail.row : list?.rows.find((r) => r.key === selected)) : undefined
  if (!row) return <div className="h-full bg-panel"><Empty title="Elige una tarea" body="Verás su texto, sus comentarios y las ramas con las que la estás haciendo." /></div>
  const current = detail?.row.key === row.key ? detail : null
  const off = writing !== null || !current
  const open = (): void => void call('openTask', row.sourceId, row.number).catch((e: unknown) => report(tab, e))
  return (
    <section id="task-panel" aria-label="Detalle de la tarea" tabIndex={-1} className="flex h-full min-h-0 flex-col bg-panel outline-none"
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !(e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); document.getElementById(`tasks-${row.sourceId}`)?.focus() } }}>
      <p className="flex min-h-9 shrink-0 items-center gap-2 border-b px-4 py-1 text-[12px] text-fg-2">
        <SourceIcon provider={row.provider} /><span className="min-w-0 flex-1 truncate" title={row.place}>{providerName(row)}, {row.place}</span>
        <Button variant="ghost" size="sm" className="-mr-2" onClick={open}>Abrir en {row.provider === 'github' ? 'GitHub' : 'Azure'} <ExternalLink size={12} /></Button>
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b px-4 pt-3 pb-3.5">
          <p className="code selectable text-fg-3">{row.ref}</p>
          <h2 className="selectable mt-0.5 text-[15px] leading-snug font-semibold text-pretty break-words">{row.title}</h2>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
            <dt className="text-fg-3">Estado</dt><dd><StateMark row={row} /></dd>
            <dt className="text-fg-3">Responsable</dt><dd className="truncate">{row.people.join(', ') || 'Sin asignar'}</dd>
            {row.type && <><dt className="text-fg-3">Tipo</dt><dd className="truncate">{row.type}</dd></>}
            {current?.fields.map((f) => <div key={f.name} className="contents"><dt className="text-fg-3">{f.name}</dt><dd className="selectable truncate" title={f.value}>{f.value}</dd></div>)}
          </dl>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" onClick={() => openDialog(tab, { kind: 'task-start', key: row.key })}><GitBranchPlus size={14} /> {row.links.length > 0 ? 'Añadir rama…' : 'Empezar…'}</Button>
            <Button size="sm" disabled={off || !current.can.assign} title={current && !current.can.assign ? 'Tu cuenta no puede asignar aquí' : undefined} onClick={() => current && askChange(tab, current, { kind: 'assign', me: row.mine !== true })}>{row.mine === true ? 'Quitármela' : 'Asignármela'}</Button>
            <Menu>
              <MenuTrigger asChild><Button size="sm" disabled={off || !current.can.move || current.moves.length === 0} title={current && !current.can.move ? 'Desde aquí no se puede cambiar su estado' : undefined}>Cambiar estado <ChevronDown size={13} /></Button></MenuTrigger>
              <MenuContent align="start"><MenuLabel>Desde «{row.state}», pasar a</MenuLabel>{current?.moves.map((m) => <MenuItem key={m} onSelect={() => askChange(tab, current, { kind: 'move', state: m })}>{m}</MenuItem>)}</MenuContent>
            </Menu>
            <Button size="sm" disabled={off || !current.can.edit} title={current && !current.can.edit ? 'Tu cuenta no puede editarla' : undefined} onClick={() => openDialog(tab, { kind: 'task-edit', key: row.key })}><Pencil size={13} /> Editar…</Button>
          </div>
          {current?.notes.map((n) => <Warn key={n}>{n}</Warn>)}
          {detailError && <div role="alert"><Warn><p>{detailError.message}</p>{detailError.detail && <pre className="code selectable mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-fg-2">{detailError.detail}</pre>}<Button size="sm" className="mt-1.5" onClick={() => void loadDetail(tab)}>Reintentar</Button></Warn></div>}
        </div>
        <Links row={row} />
        {current ? (
          <>
            <div className="border-b px-4 py-3"><h3 className="mb-1 font-medium">Descripción</h3>{current.body ? <p className="selectable text-pretty break-words whitespace-pre-wrap text-fg-2">{current.body}</p> : <p className="text-fg-3">Sin descripción.</p>}</div>
            <Comments detail={current} />
          </>
        ) : detailOp && <p role="status" className="px-4 py-3 text-fg-3">Leyendo la tarea…</p>}
      </div>
    </section>
  )
}

// ── Ramas y PR ─────────────────────────────────────────────────────────────

function Links({ row }: { row: TaskRow }) {
  return (
    <div className="border-b px-4 py-3">
      <h3 className="font-medium">Ramas en este equipo</h3>
      {row.links.length === 0 ? <p className="mt-0.5 text-pretty text-fg-3">Ninguna vinculada. Empieza la tarea para crear una, o vincula la que ya tengas.</p> : <ul className="mt-1.5 space-y-2.5">{row.links.map((l) => <Link key={l.id} link={l} row={row} />)}</ul>}
    </div>
  )
}
function Link({ link, row }: { link: TaskLink; row: TaskRow }) {
  const tab = useRepoTab()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const put = (next: TaskLink | null): void => {
    const change = (r: TaskRow): TaskRow => (r.key === row.key ? { ...r, links: r.links.flatMap((l) => (l.id !== link.id ? [l] : next ? [next] : [])) } : r)
    tab.set((s) => ({ tasks: { ...s.tasks, detail: s.tasks.detail && { ...s.tasks.detail, row: change(s.tasks.detail.row) }, list: s.tasks.list && { ...s.tasks.list, rows: s.tasks.list.rows.map(change) } } }))
  }
  const run = async (method: 'checkTaskLink' | 'attachTaskPull'): Promise<void> => {
    const op = operationId('vinculo')
    setBusy(op); setError(null)
    try {
      const next = await call(method, link.id, op)
      put(next)
      if (!next.pull) notify(tab, { tone: 'ok', title: `No hay ninguna PR de ${link.branch}` })
    } catch (e) { const info = toInfo(e); if (info.code !== 'CANCELLED') setError(info) } finally { setBusy(null) }
  }
  const unlink = (): void => openDialog(tab, { kind: 'confirm', title: `¿Desvincular ${link.branch}?`, body: `Solo se olvida la relación en este equipo. La rama, su PR y ${row.ref} se quedan como están.`, confirm: 'Desvincular', run: () => { void call('unlinkTask', link.id).then(() => put(null), (e: unknown) => report(tab, e)) } })
  const { pull } = link
  return (
    <li data-busy={busy ?? undefined}>
      <div className="flex min-w-0 items-center gap-1.5"><GitBranch size={13} className="shrink-0 text-accent" aria-hidden /><span className="selectable min-w-0 truncate font-medium" title={link.branch}>{link.branch}</span></div>
      <p className="pl-5 text-[12px] text-fg-3">{link.repo}{link.base && `, desde ${link.base}`}{link.exists === false && <span className="text-warn">. La rama ya no existe aquí</span>}{link.repoId === null && '. El repositorio no está abierto'}</p>
      {pull && <Pull pull={pull} row={row} onOpen={() => void call('openTaskPull', link.id).catch((e: unknown) => report(tab, e))} />}
      {error && <div role="alert" className="pl-5"><Warn>{error.message}</Warn></div>}
      <div className="mt-1 flex flex-wrap gap-1 pl-3.5">
        <Button size="sm" variant="ghost" loading={busy !== null} disabled={busy !== null || link.repoId === null} onClick={() => void run('checkTaskLink')}>{pull ? 'Comprobar otra vez' : 'Buscar su PR'}</Button>
        {pull?.provider === 'azure' && row.provider === 'azure' && pull.relation === 'absent' && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void run('attachTaskPull')}>Asociar en Azure</Button>}
        <Button size="sm" variant="ghost" disabled={busy !== null} onClick={unlink}>Desvincular</Button>
      </div>
    </li>
  )
}
const RELATION = { confirmed: ['Sí, consta', 'text-add'], absent: ['No consta', 'text-fg-2'], unknown: ['No se sabe', 'text-warn'] } as const
const TEXT = { none: 'No la nombra', mention: 'La nombra', closes: 'Dice que la cierra' } as const
/** Tres cosas que no son la misma: lo que Trama asocia aquí, lo que pone en la PR y lo que el proveedor confirma. */
function Pull({ pull, row, onOpen }: { pull: TaskPull; row: TaskRow; onOpen: () => void }) {
  const [label, tone] = RELATION[pull.relation]
  return (
    <div className="mt-1 ml-5 rounded-md border bg-base px-2.5 py-1.5 text-[12px]">
      <button type="button" onClick={onOpen} className="flex max-w-full items-center gap-1.5 rounded-sm text-left hover:underline" title={`${pull.repo}: ${pull.title}`}><GitPullRequestArrow size={13} className="shrink-0 text-fg-3" aria-hidden /><span className="truncate"><b className="font-semibold">PR {pull.provider === 'azure' ? '!' : '#'}{pull.number}</b> {pull.state}</span><ExternalLink size={11} className="shrink-0" aria-hidden /></button>
      <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5"><dt className="text-fg-3">Su texto</dt><dd>{TEXT[pull.text]}</dd><dt className="text-fg-3">En {providerName(row)}</dt><dd className={tone}>{label}</dd></dl>
      {pull.note && <p className="mt-1 text-pretty text-fg-2">{pull.note}</p>}
    </div>
  )
}

// ── Comentarios ────────────────────────────────────────────────────────────

function Comments({ detail }: { detail: TaskDetail }) {
  const tab = useRepoTab()
  const { row } = detail
  const key = `comment:${row.key}`
  const draft = useTab((s) => s.tasks.drafts[key])
  const writing = useTab((s) => s.tasks.writing)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const text = draft?.body ?? ''
  const send = async (): Promise<void> => {
    if (!draft || text.trim() === '' || writing) return
    setError(null)
    const result = await writeTask(tab, 'Comentando', (op) => call('commentTask', row.sourceId, row.number, text, draft.attempt, op))
    if (!result) return
    if ('error' in result) { setError(result.error); return }
    setTaskDraft(tab, key, null)
    notify(tab, { tone: 'ok', title: `Comentario añadido a ${row.ref}` })
    if (findTask(tab, row.key) && tab.state.tasks.selected === row.key) await loadDetail(tab)
  }
  const hidden = detail.commentsTotal - detail.comments.length
  return (
    <div className="px-4 py-3">
      <h3 className="font-medium">Comentarios{detail.commentsTotal > 0 && <span className="ml-1.5 font-normal text-fg-3">{detail.commentsTotal}</span>}</h3>
      {hidden > 0 && <p className="mt-0.5 text-[12px] text-fg-3">Los {detail.comments.length} últimos. Los demás, en {providerName(row)}.</p>}
      <ul className="mt-1.5 space-y-2.5">{detail.comments.map((c, i) => { const at = seconds(c.at); return <li key={`${c.at}${i}`}><p className="text-[12px]"><b className="font-semibold">{c.author}</b>{at !== null && <span className="ml-1.5 text-fg-3" title={formatFull(at)}>{formatWhen(at)}</span>}</p><p className="selectable text-pretty break-words whitespace-pre-wrap text-fg-2">{c.text}</p></li> })}</ul>
      {detail.can.comment ? (
        <div className="mt-2.5">
          <textarea aria-label={`Comentario para ${row.ref}`} value={text} maxLength={60_000} onChange={(e) => setTaskDraft(tab, key, { ...(draft ?? blankText()), body: e.target.value })} spellCheck={false} placeholder="Escribe un comentario"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send() } }} className={cn('block w-full resize-y rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none focus-visible:border-accent', text ? 'h-24' : 'h-14')} />
          {error && <div role="alert"><Warn><p>{error.message}</p>{error.detail && <pre className="code selectable mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</Warn></div>}
          <div className="mt-1.5 flex justify-end"><Tip content={`Se publica en ${providerName(row)}${detail.account ? ` como ${detail.account}` : ''}`} keys="Ctrl Intro"><Button size="sm" loading={writing === 'Comentando'} disabled={text.trim() === '' || writing !== null} onClick={() => void send()}>{error?.code === 'RESULT_UNKNOWN' ? 'Comprobar y comentar' : 'Comentar'}</Button></Tip></div>
        </div>
      ) : <p className="mt-2 text-fg-3">Tu cuenta no puede comentar aquí.</p>}
    </div>
  )
}
