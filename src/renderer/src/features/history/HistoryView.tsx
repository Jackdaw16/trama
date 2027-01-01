import { useVirtualizer } from '@tanstack/react-virtual'
import { Cloud, Columns3, GitBranch, LocateFixed, Search, Spline, Tag, TextSearch, X } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { Button } from '@/components/ui/button'
import { ContextContent, ContextItem, ContextLabel, ContextMenu, ContextMore, ContextSeparator, ContextTrigger, Menu, MenuCheckbox, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tip } from '@/components/ui/overlays'
import { useNow, useWidth } from '@/lib/hooks'
import { cn, formatFull, formatNumber, formatWhen, normalize, openRowMenu, plural, shortOid } from '@/lib/utils'
import { copyText, setPreferences } from '@/state/app'
import { commitEnd, refEnd } from '@/state/compare'
import { cancelSeek, loadMore, pickCommit, pickedCommits, revealCommit, selectCommit } from '@/state/history'
import { exportCommits } from '@/state/parts'
import { openSearch } from '@/state/trace'
import { openDialog, useHistory, useRepoTab, useShell, useSnapshot, type RepoTab } from '@/state/store'
import type { ColumnId, CommitRow, HistoryColumns, RepoSnapshot } from '../../../../shared/types'
import { useRefDrag, useRefDrop } from '../compare/drag'
import { CompareItems } from '../workspace/Sidebar'
import { INKS, LANE_START, LANE_WIDTH, ROW_HEIGHT, incomingPath, laneX, lineage, outgoingPath, throughPath, type RowGeometry, type Thread } from './layout'

export interface RefChip { key: string; kind: 'branch' | 'remote' | 'tag'; label: string; head: boolean; synced: boolean }

/** Etiquetas por commit. Una rama y su remota en el mismo punto se muestran como una sola. */
export function chipsByCommit(s: RepoSnapshot): Map<string, RefChip[]> {
  const out = new Map<string, RefChip[]>()
  const add = (oid: string, chip: RefChip): void => { const list = out.get(oid); if (list) list.push(chip); else out.set(oid, [chip]) }
  const head = s.head.kind === 'branch' ? s.head.ref : null
  const remote = new Map<string, RepoSnapshot['remoteBranches'][number]>(s.remoteBranches.map((r) => [`${r.remote}/${r.name}`, r] as const))
  const merged = new Set<string>()
  for (const b of [...s.branches].sort((a, z) => Number(z.ref === head) - Number(a.ref === head))) {
    const synced = b.upstream !== undefined && remote.get(b.upstream)?.oid === b.oid
    if (synced) merged.add(b.upstream!)
    add(b.oid, { key: b.ref, kind: 'branch', label: b.name, head: b.ref === head, synced })
  }
  for (const [name, r] of remote) if (!merged.has(name)) add(r.oid, { key: r.ref, kind: 'remote', label: name, head: false, synced: false })
  for (const t of s.tags) add(t.oid, { key: t.ref, kind: 'tag', label: t.name, head: false, synced: false })
  return out
}

const ink = (n: number): string => `var(--ink-${n % INKS})`

// ── Columnas ───────────────────────────────────────────────────────────────
export const DEFAULT_COLUMNS: HistoryColumns = { graph: null, author: 124, date: 84, oid: 78, hidden: [] }
const COLUMN_LABEL: Record<ColumnId, string> = { author: 'Autor', date: 'Fecha', oid: 'OID' }
const LIMITS: Record<ColumnId | 'graph', [number, number]> = { graph: [40, 420], author: [60, 320], date: [60, 200], oid: [64, 330] }
/** Lo mínimo que se reserva al asunto. Antes de bajar de aquí, se retiran columnas; nunca al revés. */
const SUBJECT_MIN = 300
const GRAPH_MAX = 152

/** Qué columnas caben. Al faltar sitio se van primero las menos útiles para leer: OID, autor y fecha. */
export function fitColumns(columns: HistoryColumns, width: number, needed: number): { graph: number; visible: ColumnId[] } {
  const graph = Math.min(needed, columns.graph ?? GRAPH_MAX, Math.max(80, width * 0.4))
  let visible = (['author', 'date', 'oid'] as const).filter((c) => !columns.hidden.includes(c))
  for (const drop of ['oid', 'author', 'date'] as const) {
    if (width - graph - visible.reduce((n, c) => n + columns[c], 0) >= SUBJECT_MIN) break
    visible = visible.filter((c) => c !== drop)
  }
  return { graph, visible: [...visible] }
}

export function HistoryView({ wide }: { wide: boolean }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const { rows, graph, index, shallow, done, loading, error, selected, picked, seeking, reveal, query, follow } = useHistory((s) => s)
  const now = useNow()
  const saved = useShell((s) => s.boot!.preferences.columns)
  const [dragging, setDragging] = useState<Partial<HistoryColumns> | null>(null)
  const columns = dragging ? { ...saved, ...dragging } : saved
  const frame = useRef<HTMLDivElement>(null)
  const width = useWidth(frame)
  const scroller = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ oid: string; offset: number } | null>(null)
  const chips = useMemo(() => chipsByCommit(snapshot), [snapshot])
  const headOid = snapshot.head.kind === 'unborn' ? null : snapshot.head.oid
  const [initialOffset] = useState(() => { const s = tab.history.getState(); return s.anchor ? (s.index.get(s.anchor.oid) ?? 0) * ROW_HEIGHT + s.anchor.offset : 0 })

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({
    count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_HEIGHT, getItemKey: (i) => rows[i]?.oid ?? i, overscan: 12, initialOffset
  })
  const items = virtual.getVirtualItems()
  const last = items.at(-1)?.index ?? 0
  useEffect(() => { if (!done && !loading && !error && rows.length > 0 && last > rows.length - 120) void loadMore(tab) }, [tab, last, rows.length, done, loading, error])

  // El ancho del grafo sale de todo lo cargado, no de las filas a la vista: al desplazarse, el asunto no se mueve.
  const needed = LANE_START + LANE_WIDTH * graph.widest + 2
  const { graph: graphWidth, visible } = fitColumns(columns, width || 800, needed)

  const matches = useMemo(() => {
    const q = normalize(query.trim())
    if (q === '') return null
    const found: number[] = []
    rows.forEach((r, i) => { if (normalize(r.subject).includes(q) || normalize(r.author).includes(q) || r.oid.startsWith(q)) found.push(i) })
    return found
  }, [rows, query])
  const matchSet = useMemo(() => (matches ? new Set(matches) : null), [matches])
  const selectedIndex = selected ? (index.get(selected) ?? -1) : -1
  const thread = useMemo(() => (follow && selectedIndex >= 0 ? lineage(rows, selectedIndex) : null), [follow, rows, selectedIndex])

  useEffect(() => {
    if (!reveal) return
    const at = index.get(reveal.oid)
    if (at !== undefined) virtual.scrollToIndex(at, { align: 'center' })
    // Al volver a la pestaña la orden ya está cumplida: no debe repetirse.
    tab.history.setState({ reveal: null })
    // Solo responde a una orden nueva, no a cada página que llega.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal])
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    // Se anota en cada desplazamiento: al desmontar, el elemento ya no está en el documento y su scrollTop es 0.
    const track = (): void => {
      const top = element.scrollTop
      const first = tab.history.getState().rows[Math.floor(top / ROW_HEIGHT)]
      anchor.current = first && top > 0 ? { oid: first.oid, offset: top % ROW_HEIGHT } : null
    }
    track()
    element.addEventListener('scroll', track, { passive: true })
    return () => { element.removeEventListener('scroll', track); tab.history.setState({ anchor: anchor.current }) }
  }, [tab])
  // Si llegan commits por encima, la lista se queda donde estaba. Arriba del todo, en cambio, se ven los nuevos.
  useLayoutEffect(() => {
    const at = anchor.current ? index.get(anchor.current.oid) : undefined
    const element = scroller.current
    if (at === undefined || !element) return
    const top = at * ROW_HEIGHT + anchor.current!.offset
    if (Math.abs(element.scrollTop - top) >= 1) element.scrollTop = top
  }, [index])

  const go = (to: number, extend = false): void => {
    const target = Math.max(0, Math.min(rows.length - 1, to))
    const row = rows[target]
    if (!row) return
    pickCommit(tab, row.oid, { range: extend })
    virtual.scrollToIndex(target, { align: 'auto' })
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 300) / ROW_HEIGHT) - 1)
    if (openRowMenu(event, selected ? `c-${selected}` : undefined)) return
    const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[event.key]
    if (delta !== undefined) { event.preventDefault(); go(selectedIndex < 0 ? 0 : selectedIndex + delta, event.shiftKey) }
    else if (event.key === 'Escape' && picked.size > 0) { event.stopPropagation(); tab.history.setState({ picked: new Set() }) }
    else if (event.key === 'Home') { event.preventDefault(); go(0) }
    else if (event.key === 'End') { event.preventDefault(); go(rows.length - 1) }
  }
  const nextMatch = (direction: 1 | -1): void => {
    if (!matches || matches.length === 0) return
    const next = direction > 0 ? (matches.find((m) => m > selectedIndex) ?? matches[0]!) : (matches.findLast((m) => m < selectedIndex) ?? matches.at(-1)!)
    selectCommit(tab, rows[next]!.oid)
    virtual.scrollToIndex(next, { align: 'center' })
  }
  const resize = (id: ColumnId | 'graph', next: number, commit: boolean): void => {
    const [min, max] = LIMITS[id]
    const value = Math.round(Math.max(min, Math.min(max, next)))
    if (commit) { setDragging(null); setPreferences({ columns: { ...saved, [id]: value } }) } else setDragging({ [id]: value })
  }

  if (rows.length === 0 && !loading && !error)
    return <Empty title="Todavía no hay commits" body="Prepara algún archivo en Cambios y confirma el primero. Aparecerá aquí." />
  if (error && rows.length === 0) return <Empty title="No se puede leer el historial" body={error.message} />
  const atHead = headOid !== null && selected === headOid
  const branch = snapshot.head.kind === 'branch' ? snapshot.head.branch : 'HEAD'

  return (
    <div ref={frame} className="flex h-full min-h-0 flex-col" style={{ '--graph': `${graphWidth}px` } as CSSProperties}>
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b pr-2 pl-3">
        <Search size={14} className="shrink-0 text-fg-3" aria-hidden />
        <input value={query} onChange={(e) => tab.history.setState({ query: e.target.value })} placeholder="Buscar en lo cargado: asunto, autor u OID" aria-label="Buscar en el historial cargado" spellCheck={false}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); nextMatch(e.shiftKey ? -1 : 1) } else if (e.key === 'Escape' && query) { e.stopPropagation(); tab.history.setState({ query: '' }) } }}
          className="min-w-0 flex-1 bg-transparent outline-none" />
        {matches && <span className="shrink-0 text-[12px] text-fg-3" role="status">{plural(matches.length, 'resultado', 'resultados')} en {formatNumber(rows.length)} cargados</span>}
        {query && <Button variant="ghost" size="icon-sm" aria-label="Quitar búsqueda" onClick={() => tab.history.setState({ query: '' })}><X size={14} /></Button>}
        <Tip content="Busca por mensaje, autor, fecha, archivo o contenido en todo el historial"><Button variant="ghost" size="sm" aria-label="Buscar en todo el historial" onClick={() => openSearch(tab, { message: query.trim() })}><TextSearch size={14} /> {width > 720 && 'Buscar en todo…'}</Button></Tip>
        <Tip content="Resalta los antepasados y descendientes del commit elegido">
          <Button variant="ghost" size="sm" aria-label="Seguir el hilo" aria-pressed={follow} onClick={() => tab.history.setState({ follow: !follow })} className={cn(follow && 'bg-accent/14 text-accent hover:bg-accent/20 hover:text-accent')}><Spline size={14} /> {width > 620 && 'Seguir el hilo'}</Button>
        </Tip>
        {headOid && (
          <Tip content={atHead ? `Ya estás viendo la punta de ${branch}` : `Selecciona la punta de ${branch}, tu rama activa`}>
            <Button variant="ghost" size="sm" aria-label="Volver a HEAD" aria-disabled={atHead && (anchor.current === null)} onClick={() => void revealCommit(tab, headOid, 'HEAD')} className={cn(!atHead && 'text-accent hover:text-accent')}><LocateFixed size={14} /> {width > 520 && 'Volver a HEAD'}</Button>
          </Tip>
        )}
        <ColumnsMenu columns={saved} />
      </div>
      {seeking && (
        <div role="status" className="flex h-8 shrink-0 items-center gap-2 border-b bg-raised px-3 text-[12px] text-fg-2">
          Buscando {seeking.label}. {plural(rows.length, 'commit leído', 'commits leídos')}. <Button variant="ghost" size="sm" className="ml-auto" onClick={() => cancelSeek(tab)}>Cancelar</Button>
        </div>
      )}
      {picked.size > 1 && (
        <div className="fade flex h-9 shrink-0 items-center gap-2 border-b bg-accent/8 px-3">
          <span role="status">{plural(picked.size, 'commit elegido', 'commits elegidos')}</span>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => tab.history.setState({ picked: new Set() })}>Quitar selección</Button>
          <Button size="sm" variant="ghost" aria-disabled={snapshot.blocked !== null} onClick={() => { const oids = pickedCommits(tab); if (!snapshot.blocked) openDialog(tab, { kind: 'rebase', from: oids[0]!, join: oids }) }}>Unir en uno…</Button>
          <Button size="sm" variant="primary" aria-disabled={snapshot.blocked !== null} title={snapshot.blocked ?? undefined} onClick={() => { if (!snapshot.blocked) openDialog(tab, { kind: 'copy', oids: pickedCommits(tab) }) }}>Llevar a otra rama…</Button>
        </div>
      )}
      <div className="flex h-7 shrink-0 items-center border-b text-[12px] text-fg-3">
        <GraphScroll needed={needed} width={graphWidth} target={scroller} />
        <Resizer label="Ancho del grafo" value={graphWidth} limits={LIMITS.graph} onChange={(v, commit) => resize('graph', v, commit)} />
        <span className="min-w-0 flex-1 truncate pl-2">Asunto y referencias</span>
        {visible.map((c) => (
          <span key={c} className="relative flex h-full shrink-0 items-center" style={{ width: columns[c] }}>
            <Resizer label={`Ancho de ${COLUMN_LABEL[c].toLowerCase()}`} value={columns[c]} limits={LIMITS[c]} reverse onChange={(v, commit) => resize(c, v, commit)} />
            <span className="truncate">{COLUMN_LABEL[c]}</span>
          </span>
        ))}
        <span className="w-[11px] shrink-0" />
      </div>
      <div ref={scroller} role="listbox" aria-label="Historial de commits" aria-multiselectable tabIndex={0} onKeyDown={onKeyDown} aria-activedescendant={selected && selectedIndex >= 0 ? `c-${selected}` : undefined}
        className="group/list min-h-0 flex-1 overflow-y-scroll outline-none">
        <div style={{ height: virtual.getTotalSize() }} className="relative">
          {items.map((v) => {
            const row = rows[v.index]!
            const geometry = graph.row(v.index)
            if (!geometry) return null
            const dim = (thread !== null && !thread.oids.has(row.oid)) || (matchSet !== null && !matchSet.has(v.index))
            return (
              <Row key={v.key} tab={tab} row={row} geometry={geometry} chips={chips.get(row.oid)} top={v.start} position={v.index} total={done ? rows.length : -1} selected={row.oid === selected} picked={picked.has(row.oid) ? picked.size : 0} isHead={row.oid === headOid}
                boundary={shallow.has(row.oid)} dim={dim} thread={thread} width={graphWidth} columns={columns} visible={visible.join()} max={wide ? 2 : 1} now={now} blocked={snapshot.blocked !== null} />
            )
          })}
        </div>
        {loading && rows.length === 0 && <Skeleton />}
        {!done && rows.length > 0 && <p className="py-2 text-center text-[12px] text-fg-3">Leyendo más commits…</p>}
      </div>
    </div>
  )
}

function ColumnsMenu({ columns }: { columns: HistoryColumns }) {
  const toggle = (id: ColumnId): void => setPreferences({ columns: { ...columns, hidden: columns.hidden.includes(id) ? columns.hidden.filter((c) => c !== id) : [...columns.hidden, id] } })
  return (
    <Menu>
      <Tip content="Columnas"><MenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Columnas del historial"><Columns3 size={14} /></Button></MenuTrigger></Tip>
      <MenuContent align="end">
        <MenuLabel>Columnas</MenuLabel>
        {(['author', 'date', 'oid'] as const).map((id) => <MenuCheckbox key={id} checked={!columns.hidden.includes(id)} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggle(id)}>{COLUMN_LABEL[id]}</MenuCheckbox>)}
        <MenuSeparator />
        <MenuItem onSelect={() => setPreferences({ columns: DEFAULT_COLUMNS })}>Restaurar columnas</MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** Separador de columna: se arrastra con el ratón y se mueve con las flechas. */
function Resizer({ label, value, limits, reverse = false, onChange }: { label: string; value: number; limits: [number, number]; reverse?: boolean; onChange: (value: number, commit: boolean) => void }) {
  const start = useRef<{ x: number; value: number } | null>(null)
  const at = (event: PointerEvent): number => start.current!.value + (event.clientX - start.current!.x) * (reverse ? -1 : 1)
  return (
    <span role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={limits[0]} aria-valuemax={limits[1]} tabIndex={0}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = { x: e.clientX, value } }}
      onPointerMove={(e) => { if (start.current) onChange(at(e), false) }}
      onPointerUp={(e) => { if (start.current) { const next = at(e); start.current = null; if (Math.abs(next - value) > 0 || next !== value) onChange(next, true); else onChange(value, true) } }}
      onKeyDown={(e) => { const delta = e.key === 'ArrowRight' ? 8 : e.key === 'ArrowLeft' ? -8 : 0; if (delta) { e.preventDefault(); onChange(value + delta * (reverse ? -1 : 1), true) } }}
      className={cn('z-10 flex h-full w-2 shrink-0 cursor-col-resize touch-none justify-center py-1.5 after:h-full after:w-px after:bg-line-strong hover:after:bg-accent focus-visible:after:bg-accent', reverse && '-ml-1 mr-0.5')} />
  )
}

/** Barra horizontal propia del grafo, solo cuando hay más carriles de los que caben. */
function GraphScroll({ needed, width, target }: { needed: number; width: number; target: React.RefObject<HTMLDivElement | null> }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { target.current?.style.setProperty('--gx', `${-(ref.current?.scrollLeft ?? 0)}px`) }, [needed, width, target])
  return (
    <div ref={ref} style={{ width: width - 4 }} onScroll={(e) => target.current?.style.setProperty('--gx', `${-e.currentTarget.scrollLeft}px`)}
      className="h-full shrink-0 overflow-x-auto overflow-y-hidden [scrollbar-width:thin]" {...(needed > width ? { tabIndex: 0, role: 'group', 'aria-label': 'Desplazar el grafo' } : {})}>
      <div style={{ width: needed - 4 }} className={cn('flex items-center pl-2', needed > width ? 'h-4' : 'h-full')}>{width > 52 && 'Grafo'}</div>
    </div>
  )
}

interface RowProps {
  tab: RepoTab; row: CommitRow; geometry: RowGeometry; chips: RefChip[] | undefined; top: number; position: number; total: number; selected: boolean; /** Cuántos hay elegidos, si este es uno de ellos. */ picked: number; isHead: boolean; boundary: boolean
  dim: boolean; thread: Thread | null; width: number; columns: HistoryColumns; visible: string; max: number; now: number; blocked: boolean
}
const Row = memo(function Row({ tab, row, geometry, chips, top, position, total, selected, picked, isHead, boundary, dim, thread, width, columns, visible, max, now, blocked }: RowProps) {
  // El grafo es un dibujo: su información llega a un lector de pantalla como texto al final de la fila.
  const summary = `${isHead ? 'HEAD. ' : ''}${row.parents.length === 0 ? (boundary ? 'Límite del clon' : 'Commit raíz') : `Padres: ${row.parents.map(shortOid).join(', ')}`}`
  const shows = visible.split(',')
  const cell = cn('shrink-0 truncate pr-3 transition-opacity', dim && 'opacity-35')
  return (
    <ContextMenu>
      <ContextTrigger asChild>
        <div id={`c-${row.oid}`} role="option" aria-selected={selected || picked > 0} aria-posinset={position + 1} aria-setsize={total} onMouseDown={(e) => { if (e.button === 0) pickCommit(tab, row.oid, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey }); else if (e.button === 2 && picked < 2) pickCommit(tab, row.oid, {}) }}
          style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }} className="group absolute inset-x-0 top-0 flex items-center text-fg hover:bg-hover aria-selected:bg-selected aria-selected:shadow-[inset_2px_0_0_var(--fg)]">
          <div style={{ width }} className="h-full shrink-0 overflow-hidden"><Graph oid={row.oid} row={position} geometry={geometry} isHead={isHead} merge={row.parents.length > 1} boundary={boundary} dim={dim} thread={thread} /></div>
          <div className={cn('flex min-w-0 flex-1 items-center gap-2 pr-3 pl-2 transition-opacity', dim && 'opacity-35')}>
            <span title={row.subject} className={cn('min-w-0 flex-1 truncate', row.parents.length > 1 && 'text-fg-2', row.subject === '' && 'text-fg-3 italic')}>{row.subject || 'Sin asunto'}</span>
            {chips && <Chips chips={chips} color={ink(geometry.ink)} max={max} className="max-w-[46%] shrink-0" />}
          </div>
          {shows.includes('author') && <span className={cn(cell, 'text-fg-2')} style={{ width: columns.author }}>{row.author}</span>}
          {shows.includes('date') && <time title={formatFull(row.time)} className={cn(cell, 'text-fg-3')} style={{ width: columns.date }}>{formatWhen(row.time, now)}</time>}
          {shows.includes('oid') && <span className={cn(cell, 'code text-fg-3')} style={{ width: columns.oid }}>{columns.oid > 120 ? row.oid : shortOid(row.oid)}</span>}
          <span className="sr-only">{summary}</span>
        </div>
      </ContextTrigger>
      <ContextContent>{picked > 1 ? <>
        <ContextLabel>{picked} commits elegidos</ContextLabel>
        <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'copy', oids: pickedCommits(tab) })}>Llevar a otra rama…</ContextItem>
        <ContextItem disabled={blocked} onSelect={() => { const oids = pickedCommits(tab); openDialog(tab, { kind: 'rebase', from: oids[0]!, join: oids }) }}>Unir en uno…</ContextItem>
        <ContextItem onSelect={() => void exportCommits(tab, pickedCommits(tab))}>Exportar como parche…</ContextItem>
        <ContextSeparator />
        <ContextItem onSelect={() => void copyText(tab, pickedCommits(tab).join('\n'), 'OID')}>Copiar los OID</ContextItem>
      </> : <>
        <ContextLabel>{row.subject || shortOid(row.oid)}</ContextLabel>
        {isHead && <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'amend' })}>Corregir este commit…</ContextItem>}
        {isHead && <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'uncommit' })}>Deshacer este commit…</ContextItem>}
        <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'revert', oid: row.oid })}>Revertir con otro commit…</ContextItem>
        <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'branch', start: row.oid, label: shortOid(row.oid) })}>Crear rama desde aquí…</ContextItem>
        <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'new-tag', oid: row.oid, label: shortOid(row.oid) })}>Crear tag aquí…</ContextItem>
        <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'copy', oids: [row.oid] })}>Llevar a otra rama…</ContextItem>
        <ContextItem disabled={blocked} onSelect={() => openDialog(tab, { kind: 'rebase', from: row.oid })}>Ordenar, unir o dividir…</ContextItem>
        <ContextMore>
          <ContextItem onSelect={() => void exportCommits(tab, [row.oid])}>Exportar como parche…</ContextItem>
          {!isHead && <ContextItem onSelect={() => openDialog(tab, { kind: 'bisect', good: row.oid })}>Aquí funcionaba: buscar dónde se rompió…</ContextItem>}
          <ContextItem onSelect={() => openDialog(tab, { kind: 'worktree-new', start: row.oid, label: `El commit ${shortOid(row.oid)}` })}>Abrir en otra carpeta…</ContextItem>
          <ContextItem onSelect={() => { selectCommit(tab, row.oid); tab.history.setState({ follow: true }) }}>Seguir el hilo</ContextItem>
          <ContextItem onSelect={() => void copyText(tab, row.subject, 'Asunto')}>Copiar asunto</ContextItem>
        </ContextMore>
        <ContextSeparator />
        <CompareItems end={commitEnd(row.oid)} />
        <ContextSeparator />
        <ContextItem onSelect={() => void copyText(tab, row.oid, 'OID')}>Copiar OID completo</ContextItem>
      </>}</ContextContent>
    </ContextMenu>
  )
})

export function Graph({ oid, row, geometry: g, isHead, merge, boundary, dim, thread }: { oid: string; row: number; geometry: RowGeometry; isHead: boolean; merge: boolean; boundary: boolean; dim: boolean; thread: Thread | null }) {
  const cx = laneX(g.x)
  const faded = (on: boolean): number => (thread === null ? (dim ? 0.4 : 1) : on ? 1 : 0.2)
  /** El carril hacia `target` ya forma parte del linaje al llegar a esta fila. */
  const inside = (target: string, at = row): boolean => (thread?.since.get(target) ?? Infinity) < at
  return (
    <svg width={LANE_START + LANE_WIDTH * g.width + 4} height={ROW_HEIGHT} aria-hidden className="block overflow-visible" style={{ transform: 'translateX(var(--gx, 0px))' }} fill="none" strokeWidth={2} strokeLinecap="butt">
      {g.through.map((e) => <path key={e.target} d={throughPath(e.from, e.to)} stroke={ink(e.ink)} opacity={thread === null ? 1 : faded(inside(e.target))} />)}
      {g.outgoing.map((e) => <path key={e.target} d={outgoingPath(e.from, e.to)} stroke={ink(e.ink)} opacity={faded(!dim && inside(e.target, row + 1))} />)}
      {g.incoming && <path d={incomingPath(g.x)} stroke={ink(g.ink)} opacity={faded(inside(oid))} />}
      {boundary && <path d={`M${cx} ${ROW_HEIGHT / 2}V${ROW_HEIGHT}`} stroke={ink(g.ink)} strokeDasharray="2 3" />}
      <circle cx={cx} cy={ROW_HEIGHT / 2} r={isHead ? 7.5 : 6} fill="var(--panel)" className="group-hover:fill-hover group-aria-selected:fill-selected" />
      {isHead && <circle cx={cx} cy={ROW_HEIGHT / 2} r={6.5} stroke={ink(g.ink)} strokeWidth={1.5} opacity={faded(!dim)} />}
      <circle cx={cx} cy={ROW_HEIGHT / 2} r={isHead ? 3.5 : merge ? 3 : 4} fill={merge && !isHead ? 'var(--panel)' : ink(g.ink)} stroke={ink(g.ink)} strokeWidth={merge && !isHead ? 2 : 0} opacity={faded(!dim)} />
    </svg>
  )
}

/**
 * Referencias de un commit. La rama activa va rellena de azul, siempre igual; las demás, solo con el borde de su hilo.
 * Lo que no cabe se agrupa en «+N»: el ratón enseña los nombres enteros ahí mismo y, con teclado, el panel del
 * commit elegido los lista todos sin recortar.
 */
export function Chips({ chips, color, max, className }: { chips: RefChip[]; color?: string; max: number; className?: string }) {
  // Dos nombres enteros o uno solo: dos recortados no dicen nada.
  const fits = max > 1 && chips.length > 1 && chips[0]!.label.length + chips[1]!.label.length <= 22 ? 2 : 1
  const shown = chips.slice(0, fits)
  const rest = chips.slice(fits)
  return (
    <span className={cn('flex min-w-0 items-center justify-end gap-1', className)} style={color ? ({ '--chip': color } as CSSProperties) : undefined}>
      {shown.map((c) => <Chip key={c.key} chip={c} />)}
      {rest.length > 0 && (
        <Tip side="left" content={<span className="block break-all whitespace-pre-line">{rest.map((c) => c.label).join('\n')}</span>}>
          <span className="flex h-5 shrink-0 items-center rounded-sm border border-line-strong px-1 text-[12px] text-fg-2">+{rest.length}<span className="sr-only"> referencias: {rest.map((c) => c.label).join(', ')}</span></span>
        </Tip>
      )}
    </span>
  )
}
export function Chip({ chip: c, full = false }: { chip: RefChip; full?: boolean }) {
  const Icon = c.kind === 'tag' ? Tag : c.kind === 'remote' ? Cloud : GitBranch
  const drag = useRefDrag(refEnd(c.key))
  const drop = useRefDrop(refEnd(c.key))
  return (
    <span title={`${c.head ? 'Rama activa: ' : ''}${c.label}${c.synced ? ', igual que en el remoto' : ''}`} {...drag} {...drop.props}
      className={cn('flex h-5 items-center gap-1 rounded-sm border px-1.5 text-[12px] leading-none', full ? 'max-w-full' : 'max-w-40 min-w-12 shrink',
        c.head ? 'border-accent bg-accent font-semibold text-on-accent' : c.kind === 'branch' ? 'border-(--chip,var(--line-strong)) text-fg' : 'border-line-strong text-fg-2', drop.over && 'drop-target')}>
      <Icon size={11} aria-hidden className={cn('shrink-0', !c.head && c.kind === 'branch' && 'text-(--chip,var(--fg-3))')} /><span className="sr-only">{c.kind === 'tag' ? 'tag ' : 'rama '}</span><span className={full ? 'break-all' : 'truncate'}>{c.label}</span>{c.synced && <Cloud size={11} aria-hidden className="shrink-0 opacity-75" />}
    </span>
  )
}
export function Empty({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 text-center">
      <h2 className="text-[15px] font-semibold">{title}</h2><p className="mt-1 max-w-100 text-pretty text-fg-2">{body}</p>{children && <div className="mt-4 flex gap-2">{children}</div>}
    </div>
  )
}
function Skeleton() {
  return <div aria-hidden className="space-y-0">{Array.from({ length: 14 }, (_, i) => <div key={i} style={{ height: ROW_HEIGHT }} className="flex items-center gap-3 px-3"><span className="size-2 rounded-full bg-line-strong" /><span className="h-2 rounded-full bg-line" style={{ width: `${30 + ((i * 37) % 45)}%` }} /></div>)}</div>
}
