import { CircleDot, GitBranch, Plus, RefreshCw, Search, Settings2, SquareKanban, X } from 'lucide-react'
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Segmented, Select } from '@/components/ui/form'
import { Tip } from '@/components/ui/overlays'
import { useKeptScroll, useNow, useWidth } from '@/lib/hooks'
import { cn, formatNumber, formatWhen, plural } from '@/lib/utils'
import { STALE, adoptSource, cancelTasks, joinSpace, loadTasks, openTasks, providerName, selectTask, setTaskFilter, setTaskQuery, visibleTasks } from '@/state/tasks'
import { openDialog, useRepoTab, useTab } from '@/state/store'
import type { SourceStatus, TaskProvider, TaskRow, TaskStateFilter } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'
import { TaskGuide } from './TaskGuide'

export const SourceIcon = ({ provider, size = 14 }: { provider: TaskProvider; size?: number }) => (provider === 'github' ? <CircleDot size={size} className="shrink-0 text-fg-3" aria-hidden /> : <SquareKanban size={size} className="shrink-0 text-fg-3" aria-hidden />)
/** El nombre es el del proveedor. El punto dice si para él cuenta como terminada; vacío, no lo ha dicho. */
export const StateMark = ({ row, className }: { row: Pick<TaskRow, 'state' | 'open'>; className?: string }) => (
  <span className={cn('flex min-w-0 items-center gap-1.5', className)}><span aria-hidden className={cn('size-2 shrink-0 rounded-full', row.open === null ? 'border border-fg-3' : row.open ? 'bg-add' : 'bg-fg-3')} /><span className="truncate">{row.state}</span></span>
)

export function TasksView() {
  const tab = useRepoTab()
  const tasks = useTab((s) => s.tasks)
  const { setup, scope, state, text, provider, place, list, asked, op, error, selected, pages, writing, detailOp } = tasks
  const now = useNow()
  const frame = useRef<HTMLDivElement>(null)
  const width = useWidth(frame)
  const scroller = useRef<HTMLDivElement>(null)
  useKeptScroll('tareas', scroller)
  useEffect(() => { void openTasks(tab) }, [tab])
  // Con la ventana delante se pone al día sola. Lo que hay en pantalla se queda mientras tanto.
  useEffect(() => { if (list && list.sources.length > 0 && !op && now - asked > STALE && document.hasFocus()) void loadTasks(tab, false) }, [tab, list, op, now, asked])

  const groups = useMemo(() => visibleTasks(tasks), [tasks])
  const rows = groups.flatMap((g) => g.rows)
  const places = useMemo(() => [...new Set((list?.rows ?? []).filter((r) => provider === null || r.provider === provider).map((r) => r.place))].sort((a, b) => a.localeCompare(b, 'es')), [list, provider])
  const providers = new Set(list?.sources.map((s) => s.provider))
  const focused = rows.find((r) => r.key === selected)?.sourceId ?? groups.find((g) => g.rows.length > 0)?.status.id

  const go = (event: KeyboardEvent): void => {
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 300) / 32) - 1)
    const at = rows.findIndex((r) => r.key === selected)
    const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[event.key]
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : delta === undefined ? null : at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + delta))
    if (event.key === 'Enter' && at >= 0) { event.preventDefault(); document.getElementById('task-panel')?.focus(); return }
    const row = to === null ? undefined : rows[to]
    if (!row) return
    event.preventDefault()
    selectTask(tab, row.key)
    // Una lista por origen, y las flechas pasan de una a otra.
    document.getElementById(`tasks-${row.sourceId}`)?.focus({ preventScroll: true })
    document.getElementById(`t-${row.key}`)?.scrollIntoView({ block: 'nearest' })
  }

  const none = setup?.space.sources.length === 0
  const loaded = list?.rows.length ?? 0
  return (
    <div ref={frame} data-busy={op ?? detailOp ?? writing ?? (setup ? undefined : 'espacio')} className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-b py-1 pr-2 pl-3">
        <Segmented size="sm" label="Alcance" value={scope} onChange={(v) => setTaskQuery(tab, { scope: v })} options={[{ value: 'mine', label: 'Mis tareas', hint: 'Las que tienes asignadas en todos tus espacios' }, { value: 'space', label: 'Espacio actual', hint: setup ? `Todas las de ${setup.space.name}` : 'Todas las de este espacio' }]} />
        <div className="flex min-w-32 flex-1 items-center gap-1.5">
          <Search size={14} className="shrink-0 text-fg-3" aria-hidden />
          <input value={text} onChange={(e) => setTaskFilter(tab, { text: e.target.value })} placeholder="Buscar en lo cargado" aria-label="Buscar en las tareas cargadas" spellCheck={false} className="min-w-0 flex-1 bg-transparent outline-none"
            onKeyDown={(e) => { if (e.key === 'ArrowDown') go(e); else if (e.key === 'Escape' && text) { e.stopPropagation(); setTaskFilter(tab, { text: '' }) } }} />
          {text && <><span role="status" className="shrink-0 text-[12px] text-fg-3">{formatNumber(rows.length)} de {formatNumber(loaded)}</span><Button variant="ghost" size="icon-sm" aria-label="Quitar búsqueda" onClick={() => setTaskFilter(tab, { text: '' })}><X size={14} /></Button></>}
        </div>
        <Select aria-label="Estado" className="h-6.5 text-[12px]" value={state} onChange={(e) => setTaskQuery(tab, { state: e.target.value as TaskStateFilter })}><option value="open">Abiertas</option><option value="closed">Terminadas</option><option value="all">Todas</option></Select>
        {providers.size > 1 && <Select aria-label="Proveedor" className="h-6.5 text-[12px]" value={provider ?? ''} onChange={(e) => setTaskFilter(tab, { provider: (e.target.value || null) as TaskProvider | null, place: null })}><option value="">GitHub y Azure</option><option value="github">Solo GitHub</option><option value="azure">Solo Azure Boards</option></Select>}
        {places.length > 1 && <Select aria-label="Repositorio o proyecto" className="h-6.5 max-w-44 text-[12px]" value={place ?? ''} onChange={(e) => setTaskFilter(tab, { place: e.target.value || null })}><option value="">Todos los proyectos</option>{places.map((p) => <option key={p} value={p}>{p}</option>)}</Select>}
        <Tip content="Actualizar tareas"><Button variant="ghost" size="icon-sm" aria-label="Actualizar tareas" disabled={!setup} onClick={() => void loadTasks(tab, false)}><RefreshCw size={14} /></Button></Tip>
        <Tip content="Qué repositorios y qué tableros van juntos"><Button variant="ghost" size="icon-sm" aria-label="Configurar espacio" disabled={!setup} onClick={() => openDialog(tab, { kind: 'task-space' })}><Settings2 size={14} /></Button></Tip>
        <Button size="sm" disabled={!setup || none} onClick={() => openDialog(tab, { kind: 'task-edit', key: null })}><Plus size={13} /> Nueva</Button>
      </div>
      {op && <div role="status" className="flex h-7 shrink-0 items-center gap-2 border-b bg-raised px-3 text-[12px] text-fg-2"><ThreadProgress percent={null} /> {list ? 'Poniendo al día…' : 'Consultando tareas…'}<Button variant="ghost" size="sm" className="ml-auto h-5.5" onClick={() => cancelTasks(tab)}>Cancelar</Button></div>}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pb-2">
        {error && <TaskGuide problem={{ code: error.code, message: error.message, ...(error.detail ? { detail: error.detail } : {}), hint: null }} onRetry={() => void openTasks(tab).then(() => loadTasks(tab, false))} />}
        {none && scope === 'mine' && list && list.sources.length > 0 && <p className="flex items-center gap-2 border-b bg-raised px-3 py-1.5 text-fg-2"><span className="min-w-0 flex-1 text-pretty">Estas son de tus otros espacios. {setup.space.name} todavía no tiene de dónde sacar las suyas.</span><Button size="sm" onClick={() => setTaskQuery(tab, { scope: 'space' })}>Elegir origen…</Button></p>}
        {none && (scope === 'space' || !list || list.sources.length === 0) && !op && <FirstUse />}
        {list && groups.map(({ status, rows: own }) => (
          <section key={status.id} aria-label={`${providerName(status)}, ${status.label}`}>
            <SourceHeader status={status} now={now} shown={own.length} />
            {status.error && <TaskGuide problem={status.error} onRetry={() => void loadTasks(tab, false)} />}
            {own.length > 0 && (
              <div id={`tasks-${status.id}`} role="listbox" aria-label={`Tareas de ${status.label}`} tabIndex={status.id === focused ? 0 : -1} onKeyDown={go} aria-activedescendant={own.some((r) => r.key === selected) ? `t-${selected}` : undefined} className="px-1.5 outline-none focus-visible:outline-2">
                {own.map((r) => <Row key={r.key} row={r} selected={r.key === selected} width={width} now={now} onSelect={() => selectTask(tab, r.key)} />)}
              </div>
            )}
            {own.length === 0 && !status.error && <p className="px-3 py-1.5 text-fg-3">{status.count > 0 ? 'Ninguna coincide con los filtros.' : scope === 'mine' ? 'No tienes ninguna asignada aquí.' : 'No hay ninguna.'}</p>}
            {status.more && <div className="px-3 py-1"><Button size="sm" variant="ghost" disabled={op !== null || pages >= 20} onClick={() => setTaskQuery(tab, { pages: pages + 1 })}>Cargar más</Button></div>}
          </section>
        ))}
      </div>
    </div>
  )
}

function SourceHeader({ status, now, shown }: { status: SourceStatus; now: number; shown: number }) {
  const when = status.at === null ? null : formatWhen(status.at / 1000, now)
  return (
    <header className="sticky top-0 z-10 border-b bg-panel px-3 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <SourceIcon provider={status.provider} />
        <h2 className="min-w-0 truncate font-semibold" title={`${providerName(status)}: ${status.label}`}>{status.label}</h2>
        <span className="shrink-0 text-fg-3">{status.from === 'none' ? '' : plural(shown, 'tarea', 'tareas')}</span>
        <span className="min-w-2 flex-1" />
        <span className={cn('min-w-0 truncate text-[12px]', status.from === 'cache' ? 'text-warn' : 'text-fg-3')} title={status.account ? `Cuenta: ${status.account}` : undefined}>
          {status.from === 'cache' ? `Guardada ${when}` : when && `Consultada ${when}`}{status.account && <span className="text-fg-3"> con {status.account}</span>}
        </span>
      </div>
      {status.note && <p className="mt-1 text-[12px] text-pretty text-fg-2">{status.note}</p>}
    </header>
  )
}

function Row({ row, selected, width, now, onSelect }: { row: TaskRow; selected: boolean; width: number; now: number; onSelect: () => void }) {
  const who = row.people.length > 0 ? row.people.join(', ') : 'Sin asignar'
  const branches = row.links.map((l) => `${l.repo}: ${l.branch}`).join('\n')
  return (
    <div id={`t-${row.key}`} role="option" aria-selected={selected} onMouseDown={onSelect} className="row-item h-8 gap-3 px-2 [content-visibility:auto] [contain-intrinsic-height:32px]">
      <span className="code shrink-0 truncate text-fg-3" style={{ width: row.provider === 'azure' ? 72 : Math.min(150, 40 + 6 * String(row.number).length) }} title={row.ref}>{row.provider === 'azure' ? row.ref : `#${row.number}`}</span>
      <span className="min-w-0 flex-1 truncate" title={row.title}>{row.type && <span className="mr-1.5 text-fg-3">{row.type}</span>}{row.title}</span>
      {row.links.length > 0 && <span className="flex shrink-0 items-center gap-1 text-[12px] text-accent" title={branches}><GitBranch size={13} aria-hidden />{row.links.length}<span className="sr-only"> {row.links.length === 1 ? 'rama vinculada' : 'ramas vinculadas'}</span></span>}
      <StateMark row={row} className="w-32 shrink-0 text-[12px] text-fg-2" />
      {width > 640 && <span className={cn('w-28 shrink-0 truncate text-[12px]', row.people.length > 0 ? 'text-fg-2' : 'text-fg-3')} title={who}>{who}</span>}
      {width > 760 && <span className="w-20 shrink-0 truncate text-right text-[12px] text-fg-3">{row.updatedAt ? formatWhen(Date.parse(row.updatedAt) / 1000, now) : ''}</span>}
    </div>
  )
}

/** Sin origen no se consulta nada. Los remotos sugieren, y quien elige es quien lo usa. */
function FirstUse() {
  const tab = useRepoTab()
  const { space, candidates, others } = useTab((s) => s.tasks.setup)!
  return (
    <div className="mx-auto max-w-120 px-6 pt-14">
      <h2 className="text-[16px] font-semibold text-balance">¿De dónde salen las tareas de {space.name}?</h2>
      <p className="mt-1.5 text-pretty text-fg-2">Puede ser otro sitio que el del código. Se guarda en este equipo, no en el repositorio.</p>
      <ul className="mt-4 space-y-1.5">
        {candidates.map((c) => (
          <li key={`${c.remote}${c.label}`}><button type="button" onClick={() => void adoptSource(tab, c.source)} className="flex w-full items-center gap-2.5 rounded-md border bg-base px-3 py-2 text-left hover:bg-hover">
            <SourceIcon provider={c.source.provider} size={15} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.label}</span><span className="block text-[12px] text-fg-3">{c.source.provider === 'github' ? 'GitHub Issues' : 'Azure Boards, todo el proyecto'}, según el remoto {c.remote}</span></span>
          </button></li>
        ))}
        {others.map((o) => <li key={o.id}><button type="button" onClick={() => void joinSpace(tab, o.id)} className="flex w-full items-center gap-2.5 rounded-md border bg-base px-3 py-2 text-left hover:bg-hover"><Settings2 size={15} className="shrink-0 text-fg-3" aria-hidden /><span className="min-w-0"><span className="block truncate font-medium">Añadirlo al espacio {o.name}</span><span className="block text-[12px] text-fg-3">Compartirá sus tableros</span></span></button></li>)}
      </ul>
      <Button className="mt-4" onClick={() => openDialog(tab, { kind: 'task-space' })}>Elegir otro origen…</Button>
    </div>
  )
}
