import { useVirtualizer } from '@tanstack/react-virtual'
import { Archive, BrushCleaning, ChevronRight, Cloud, Eye, Folder, FolderOpen, GitBranch, Plus, Search, Tag, X } from 'lucide-react'
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { ContextContent, ContextItem, ContextLabel, ContextMenu, ContextMore, ContextSeparator, ContextTrigger, Tip } from '@/components/ui/overlays'
import { useKept, useKeptScroll } from '@/lib/hooks'
import { cn, formatNumber, formatWhen, fuzzyScore, stashTitle } from '@/lib/utils'
import { copyText, setPreferences, switchBranch, writeBlock } from '@/state/app'
import { headEnd, refEnd, startCompare } from '@/state/compare'
import { openMerge, openPr, suggested } from '@/state/integrate'
import { revealCommit } from '@/state/history'
import { askDropStash } from '@/state/parts'
import { openBranchFolder } from '@/state/space'
import { notify, openDialog, useHistory, useRepoTab, useShell, useSnapshot, useTab, type End } from '@/state/store'
import type { RepoSnapshot } from '../../../../shared/types'
import { useRefDrag, useRefDrop, useSpring } from '../compare/drag'
import { SPACIOUS, treeRows } from './tree'

type Section = 'branches' | 'remotes' | 'tags' | 'stashes'
interface Item { type: 'item'; key: string; section: Section; name: string; /** Último tramo del nombre, en el árbol. */ label?: string; depth?: number; group?: string; oid: string; ref?: string; current?: boolean; meta?: string | undefined; guard?: string | undefined; /** Abierta en otra carpeta. */ elsewhere?: boolean | undefined; stash?: { title: string; time: number; hasUntracked: boolean } }
/** `fold` es la clave con la que se recuerda: el espacio (`l:` o `r:<remoto>:`) y la ruta de la carpeta. */
interface FolderRow { type: 'folder'; key: string; fold: string; label: string; title: string; depth: number; count: number; open: boolean; remote?: boolean }
type Row = { type: 'header'; key: string; section: Section; label: string; count: number; total: number } | { type: 'remote'; key: string; name: string } | FolderRow | Item
const NONE = {}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const [query, setQuery] = useKept('sidebar:query', '')
  const scroller = useRef<HTMLDivElement>(null)
  const initialOffset = useKeptScroll('sidebar', scroller)
  const view = useShell((s) => s.boot!.preferences.refsView)
  const folds = useShell((s) => s.boot!.preferences.folds[tab.path] ?? NONE as Record<string, boolean>)
  // Lo de cada día son las ramas propias y los stashes. Lo demás empieza plegado y, si se abre, así se queda.
  const closed = useMemo(() => new Set((['branches', 'remotes', 'tags', 'stashes'] as const).filter((s) => !(folds[`s:${s}`] ?? (s === 'branches' || s === 'stashes')))), [folds])

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    const match = (text: string): boolean => query === '' || fuzzyScore(text, query) !== null
    const head = snapshot.head.kind === 'branch' || snapshot.head.kind === 'unborn' ? snapshot.head.ref : null
    const add = (section: Section, label: string, items: Item[], total: number): void => {
      if (total === 0) return
      out.push({ type: 'header', key: section, section, label, count: items.length, total })
      if (closed.has(section) && query === '') return
      let group = ''
      for (const item of items) {
        if (item.group && item.group !== group) { group = item.group; out.push({ type: 'remote', key: `r:${group}`, name: group }) }
        out.push(item)
      }
    }
    // Al buscar se abre todo lo que coincide; al limpiar vuelve el árbol tal como estaba, porque buscar no lo cambia.
    const tree = (items: Item[], space: string, title: string, total: number, depth: number): Row[] => treeRows(items, (path, active) => query !== '' || (folds[`${space}${path}`] ?? (active || total <= SPACIOUS)))
      .map((r) => (r.kind === 'leaf' ? { ...r.item, label: r.label, depth: r.depth + depth }
        : { type: 'folder', key: `d:${space}${r.path}`, fold: `${space}${r.path}`, label: r.label, title: `${title}${r.path.slice(0, -1)}`, depth: r.depth + depth, count: r.count, open: r.open }))
    const heading = (section: Section, label: string, count: number, total: number): boolean => {
      if (total === 0) return false
      out.push({ type: 'header', key: section, section, label, count, total })
      return !closed.has(section) || query !== ''
    }
    const branches = [...snapshot.branches].sort((a, b) => Number(b.ref === head) - Number(a.ref === head) || a.name.localeCompare(b.name, 'es'))
    const twins = new Set(snapshot.remoteBranches.map((b) => b.name))
    const locals = branches.filter((b) => match(b.name)).map((b): Item => ({
      type: 'item', key: b.ref, ref: b.ref, section: 'branches', name: b.name, oid: b.oid, current: b.ref === head, guard: b.guard, elsewhere: b.busyWorktree,
      // Sin remota no es un problema. Que exista una con su nombre y no la siga, sí: Pull y Push no harían lo que se espera.
      meta: b.busyWorktree ? 'otro worktree' : b.upstreamGone ? 'remota borrada' : !b.upstream && twins.has(b.name) ? 'sin seguir' : undefined
    }))
    const remotes = [...snapshot.remoteBranches].sort((a, b) => a.remote.localeCompare(b.remote) || a.name.localeCompare(b.name, 'es'))
    const distant = remotes.filter((b) => match(`${b.remote}/${b.name}`)).map((b): Item => ({ type: 'item', key: b.ref, ref: b.ref, section: 'remotes', group: b.remote, name: b.name, oid: b.oid }))
    if (view === 'list') { add('branches', 'Ramas', locals, snapshot.branches.length); add('remotes', 'Remotas', distant, remotes.length) } else {
      if (heading('branches', 'Ramas', locals.length, snapshot.branches.length)) out.push(...tree(locals, 'l:', '', snapshot.branches.length, 0))
      if (heading('remotes', 'Remotas', distant.length, remotes.length)) for (const remote of new Set(distant.map((b) => b.group!))) {
        const own = distant.filter((b) => b.group === remote)
        const open = query !== '' || (folds[`r:${remote}:`] ?? true)
        out.push({ type: 'folder', key: `r:${remote}`, fold: `r:${remote}:`, label: remote, title: remote, depth: 0, count: own.length, open, remote: true })
        if (open) out.push(...tree(own, `r:${remote}:`, `${remote}/`, remotes.filter((b) => b.remote === remote).length, 1))
      }
    }
    add('tags', 'Tags', [...snapshot.tags].reverse().filter((t) => match(t.name)).map((t) => ({ type: 'item', key: t.ref, ref: t.ref, section: 'tags', name: t.name, oid: t.oid })), snapshot.tags.length)
    add('stashes', 'Stashes', snapshot.stashes.filter((s) => match(s.title)).map((s) => ({ type: 'item', key: s.oid, section: 'stashes', name: s.title, oid: s.oid, stash: s })), snapshot.stashes.length)
    return out
  }, [snapshot, query, closed, view, folds])

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: (i) => (rows[i]!.type === 'header' ? 32 : 28), getItemKey: (i) => rows[i]!.key, overscan: 8, initialOffset })

  const locate = (item: Item): void => {
    if (item.stash) { openDialog(tab, { kind: 'apply-stash', oid: item.oid, title: item.stash.title }); onNavigate?.(); return }
    onNavigate?.()
    void revealCommit(tab, item.oid, item.name).then((found) => { if (!found) notify(tab, { tone: 'warn', title: `No se ha localizado ${item.name} en el historial` }) })
  }
  // Al abrir, la rama activa a la vista. Después manda el desplazamiento de quien mira.
  const active = rows.findIndex((r) => r.type === 'item' && r.current)
  const shown = useRef(initialOffset > 0)
  useEffect(() => { if (!shown.current && active >= 0) { shown.current = true; virtual.scrollToIndex(active, { align: 'center' }) } }, [active, virtual])
  const fold = (row: FolderRow, open = !row.open): void => { if (query === '' && open !== row.open) setPreferences({ folds: { path: tab.path, state: trim({ ...folds, [row.fold]: open }) } }) }

  const toggle = (section: Section): void => { if (query === '') setPreferences({ folds: { path: tab.path, state: trim({ ...folds, [`s:${section}`]: closed.has(section) }) } }) }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const at = rows.findIndex((r) => r.key === (document.activeElement as HTMLElement | null)?.dataset['nav'])
      const row = rows[at]
      if (row?.type === 'folder' && row.open === (event.key === 'ArrowLeft')) { event.preventDefault(); fold(row); return }
      // Desde dentro, izquierda sube a la carpeta que lo contiene.
      const depth = row && 'depth' in row ? row.depth : undefined
      const parent = event.key === 'ArrowLeft' && depth ? rows.slice(0, at).findLast((r) => r.type === 'folder' && r.depth < depth) : undefined
      if (parent) { event.preventDefault(); scroller.current?.querySelector<HTMLElement>(`[data-nav="${CSS.escape(parent.key)}"]`)?.focus() }
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const list = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-nav]') ?? [])]
    const at = list.indexOf(document.activeElement as HTMLElement)
    const next = list[at + (event.key === 'ArrowDown' ? 1 : -1)]
    if (next) { event.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' }) }
  }

  return (
    <nav aria-label="Referencias" className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-fg-3 focus-within:text-fg-2">
        <Search size={14} aria-hidden />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filtrar referencias" aria-label="Filtrar referencias" spellCheck={false}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} className="min-w-0 flex-1 bg-transparent text-fg outline-none" />
        {query && <button type="button" aria-label="Quitar filtro" onClick={() => setQuery('')} className="rounded-sm p-0.5 hover:text-fg"><X size={13} /></button>}
      </div>
      <div ref={scroller} onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-y-auto py-1">
        <div style={{ height: virtual.getTotalSize() }} className="relative">
          {virtual.getVirtualItems().map((v) => {
            const row = rows[v.index]!
            return (
              <div key={v.key} style={{ height: v.size, transform: `translateY(${v.start}px)` }} className="absolute inset-x-0 top-0 px-1.5">
                {row.type === 'header' ? <Header row={row} open={!closed.has(row.section) || query !== ''} onToggle={() => toggle(row.section)} snapshot={snapshot} />
                  : row.type === 'folder' ? <FolderItem row={row} locked={query !== ''} onToggle={() => fold(row)} />
                  : row.type === 'remote' ? <div className="flex h-full items-center gap-2 pl-5.5 text-[12px] text-fg-3"><Cloud size={13} aria-hidden /> {row.name}</div>
                    : <RefItem item={row} snapshot={snapshot} onLocate={() => locate(row)} />}
              </div>
            )
          })}
        </div>
        {query !== '' && rows.every((r) => r.type === 'header') && <p className="px-3 py-2 text-fg-3">Nada coincide con «{query}».</p>}
        {snapshot.branches.length === 0 && query === '' && <p className="px-3 py-3 text-pretty text-fg-3">Las ramas aparecerán aquí después del primer commit.</p>}
      </div>
      <CompareHint />
    </nav>
  )
}

/** Una carpeta no se puede guardar para siempre: si el recuerdo crece demasiado, se olvidan las más antiguas. */
const trim = (folds: Record<string, boolean>): Record<string, boolean> => { const all = Object.entries(folds); return all.length > 1500 ? Object.fromEntries(all.slice(-1500)) : folds }

/** Carpeta de ramas o remoto. Solo se abre y se cierra: no es una rama, ni se arrastra, ni recibe nada. */
function FolderItem({ row, locked, onToggle }: { row: FolderRow; locked: boolean; onToggle: () => void }) {
  const Icon = row.remote ? Cloud : row.open ? FolderOpen : Folder
  const spring = useSpring(row.open, onToggle)
  return (
    <button type="button" data-nav={row.key} {...spring} title={row.title} aria-expanded={row.open} aria-disabled={locked || undefined} onClick={onToggle} style={{ paddingLeft: 6 + row.depth * 14 }} className="row-item h-full w-full gap-1.5 pr-2 text-left text-fg-2">
      <ChevronRight size={12} className={cn('shrink-0 text-fg-3 transition-transform duration-100', row.open && 'rotate-90')} aria-hidden />
      <Icon size={13} className="shrink-0 text-fg-3" aria-hidden /><span className="min-w-0 flex-1 truncate">{row.label}</span>
      <span className="shrink-0 text-[11px] text-fg-3" aria-label={row.count === 1 ? '1 rama' : `${row.count} ramas`}>{formatNumber(row.count)}</span>
    </button>
  )
}

/** Recuerda el extremo ya elegido para comparar. */
function CompareHint() {
  const tab = useRepoTab()
  const marked = useTab((s) => s.marked)
  if (!marked) return null
  return (
    <div role="status" className="flex shrink-0 items-start gap-2 border-t border-compare/50 bg-compare/10 px-3 py-2">
      <p className="min-w-0 flex-1 text-[12px] text-pretty text-fg-2"><span className="font-semibold break-all text-fg">{marked.label}</span> espera otro extremo. Elige «Comparar con {marked.label}» en cualquier rama, tag o commit.</p>
      <button type="button" aria-label="Quitar la selección para comparar" onClick={() => tab.set({ marked: null })} className="rounded-sm p-0.5 text-fg-3 hover:text-fg"><X size={13} /></button>
    </div>
  )
}

function Header({ row, open, onToggle, snapshot }: { row: Extract<Row, { type: 'header' }>; open: boolean; onToggle: () => void; snapshot: RepoSnapshot }) {
  const tab = useRepoTab()
  const spring = useSpring(open, onToggle)
  const add = row.section === 'branches' && snapshot.head.kind !== 'unborn' ? { label: 'Crear rama', run: () => openDialog(tab, { kind: 'branch', start: null, label: null }) } : row.section === 'tags' ? { label: 'Gestionar tags', run: () => openDialog(tab, { kind: 'tags' }) } : row.section === 'remotes' ? { label: 'Gestionar remotos', run: () => openDialog(tab, { kind: 'remotes' }) } : null
  return (
    <div className="flex h-full items-center">
      <button type="button" data-nav={row.key} {...spring} onClick={onToggle} aria-expanded={open} className="flex h-6.5 min-w-0 flex-1 items-center gap-1 rounded-sm px-1 text-[12px] font-semibold text-fg-2 hover:text-fg">
        <ChevronRight size={13} className={cn('text-fg-3 transition-transform duration-100', open && 'rotate-90')} aria-hidden />{row.label}
        <span className="ml-1 font-normal text-fg-3">{row.count === row.total ? formatNumber(row.total) : `${row.count} de ${formatNumber(row.total)}`}</span>
      </button>
      {row.section === 'branches' && snapshot.branches.length > 1 && <Tip content="Limpiar ramas"><Button variant="ghost" size="icon-sm" aria-label="Limpiar ramas" onClick={() => openDialog(tab, { kind: 'clean' })}><BrushCleaning size={14} /></Button></Tip>}
      {add && <Tip content={add.label}><Button variant="ghost" size="icon-sm" aria-label={add.label} onClick={add.run}>{row.section === 'tags' ? <Tag size={13} /> : row.section === 'remotes' ? <Cloud size={13} /> : <Plus size={14} />}</Button></Tip>}
    </div>
  )
}

function RefItem({ item, snapshot, onLocate }: { item: Item; snapshot: RepoSnapshot; onLocate: () => void }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const looking = useTab((s) => s.view === 'history')
  const selected = useHistory((s) => s.selected)
  const role = useTab((s) => (s.view === 'compare' && s.compare && item.ref ? (s.compare.target.end === item.ref ? 'recibe' : s.compare.source.end === item.ref ? 'aporta' : null) : s.marked?.end === item.ref && item.ref ? 'elegida' : null))
  const Icon = item.section === 'tags' ? Tag : item.section === 'stashes' ? Archive : GitBranch
  const { blocked } = snapshot
  const dirty = snapshot.files.length > 0
  const local = item.section === 'branches'
  const end = item.ref ? refEnd(item.ref) : null
  const drag = useRefDrag(end)
  const drop = useRefDrop(end)
  // «Mirando» es el commit elegido en el historial. No es la rama activa, y por eso no comparte ni color ni icono.
  const watching = looking && !item.stash && selected === item.oid
  const title = item.stash ? `${item.stash.title}\n${formatWhen(item.stash.time)}` : item.group ? `${item.group}/${item.name}` : item.name
  return (
    <ContextMenu>
      <ContextTrigger asChild>
        <button type="button" data-nav={item.key} title={item.guard ? `${title}\n${item.guard[0]!.toUpperCase()}${item.guard.slice(1)}` : title} style={item.depth === undefined ? undefined : { paddingLeft: 24 + item.depth * 14 }} {...drag} {...drop.props} onClick={onLocate} onDoubleClick={() => { if (local && !item.current && !blocked && !dirty) void switchBranch(tab, item.ref!) }}
          data-selected={watching} className={cn('row-item h-full w-full gap-2 pr-2 text-left', item.section === 'remotes' ? 'pl-10' : 'pl-5.5', drop.over && 'drop-target')} {...(item.current ? { 'aria-current': 'true' as const } : {})}>
          {item.current ? <HeadMark /> : <Icon size={13} className="shrink-0 text-fg-3" aria-hidden />}
          <span className={cn('min-w-0 flex-1 truncate', item.current && 'font-semibold text-accent')}>{item.stash ? stashTitle(item.stash.title) : (item.label ?? item.name) === title ? title : <><span className="sr-only">{title}</span><span aria-hidden>{item.label ?? item.name}</span></>}</span>
          {role && <span className="shrink-0 rounded-sm border border-dashed border-compare px-1 text-[11px] leading-4 text-compare">{role}</span>}
          {item.meta && <span className="shrink-0 text-[11px] text-fg-3">{item.meta}</span>}
          {watching && !item.current && <><Eye size={13} className="shrink-0 text-fg-2" aria-hidden /><span className="sr-only">, en pantalla</span></>}
          {item.current && <span className="shrink-0 text-[11px] text-accent">activa</span>}
          {item.stash && <span className="shrink-0 text-[11px] text-fg-3">{formatWhen(item.stash.time)}</span>}
        </button>
      </ContextTrigger>
      <ContextContent>
        <ContextLabel>{item.stash ? stashTitle(item.name) : title}</ContextLabel>
        {item.stash ? (
          <><ContextItem onSelect={onLocate}>Ver y aplicar…</ContextItem><ContextItem disabled={blocked !== null} onSelect={() => askDropStash(tab, item.oid, stashTitle(item.name))}>Eliminar de la lista…</ContextItem><ContextSeparator /></>
        ) : (
          <>
            {local && <ContextItem disabled={item.current || busy || blocked !== null || dirty} onSelect={() => void switchBranch(tab, item.ref!)}>Cambiar a esta rama{dirty && !item.current && <span className="ml-auto pl-3 text-[11px]">árbol con cambios</span>}</ContextItem>}
            <ContextItem onSelect={onLocate}>Localizar en el historial</ContextItem>
            {(local || item.section === 'remotes') && <><ContextSeparator /><IntegrateItems end={end!} /></>}
            <ContextSeparator />
            <CompareItems end={end!} />
            <ContextSeparator />
            <ContextItem disabled={blocked !== null && writeBlock(snapshot) !== null} onSelect={() => openDialog(tab, { kind: 'branch', start: item.oid, label: item.name })}>Crear rama desde aquí…</ContextItem>
            {local && <ContextItem disabled={blocked !== null} onSelect={() => openDialog(tab, { kind: 'rename', branch: item.ref! })}>Renombrar…</ContextItem>}
            {local && <ContextItem disabled={blocked !== null || snapshot.remotes.length === 0} onSelect={() => openDialog(tab, { kind: 'tracking', branch: item.ref! })}>Elegir a qué rama remota sigue…</ContextItem>}
            {local && <ContextItem disabled={item.current || blocked !== null} onSelect={() => openDialog(tab, { kind: 'clean', pick: item.ref! })}>Borrar esta rama…</ContextItem>}
            {item.section === 'tags' && <ContextItem onSelect={() => openDialog(tab, { kind: 'tags', pick: item.name })}>Ver, publicar o eliminar…</ContextItem>}
            <ContextMore>
              {(local || item.section === 'remotes') && !item.current && snapshot.head.kind === 'branch' && <ContextItem disabled={blocked !== null} onSelect={() => openDialog(tab, { kind: 'rebase', onto: item.ref!, label: title })}>Rehacer {snapshot.head.branch} encima…</ContextItem>}
              {item.elsewhere ? <ContextItem onSelect={() => void openBranchFolder(tab, item.ref!)}>Ir a la carpeta donde está abierta</ContextItem> : <ContextItem onSelect={() => openDialog(tab, { kind: 'worktree-new', start: local ? item.ref! : item.oid, label: local ? null : item.group ? `${item.group}/${item.name}` : item.name })}>Abrir en otra carpeta…</ContextItem>}
              {local && <ContextItem onSelect={() => openDialog(tab, { kind: 'guards', ...(item.guard ? {} : { name: item.name }) })}>{item.guard ? 'Por qué está protegida…' : 'Proteger esta rama…'}</ContextItem>}
              {item.section === 'remotes' && <ContextItem onSelect={() => openDialog(tab, { kind: 'remotes', ...(item.group ? { pick: item.group } : {}) })}>Gestionar el remoto…</ContextItem>}
            </ContextMore>
          </>
        )}
        {!item.stash && <ContextItem onSelect={() => void copyText(tab, item.name, 'Nombre')}>Copiar nombre</ContextItem>}
        <ContextItem onSelect={() => void copyText(tab, item.oid, 'OID')}>Copiar OID</ContextItem>
      </ContextContent>
    </ContextMenu>
  )
}

/** Fusionar o proponer esta rama. Sin destino dicho, la activa es la sugerencia; cualquiera otra se elige. */
export function IntegrateItems({ end }: { end: End }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const to = suggested(snapshot, end)
  const pick = (goal: 'route' | 'merge' | 'pr'): void => openDialog(tab, { kind: 'pick', other: end, goal })
  const alone = snapshot.branches.length + snapshot.remoteBranches.length < 2
  const offline = snapshot.remotes.length === 0
  if (!to) return <><ContextItem disabled={alone} onSelect={() => pick('merge')}>Fusionar en otra rama…</ContextItem><ContextItem disabled={alone || offline} onSelect={() => pick('pr')}>Crear PR en GitHub…</ContextItem></>
  return (
    <>
      <ContextItem onSelect={() => openMerge(tab, { source: end, target: to })}><span className="truncate">Fusionar en {to.label}…</span></ContextItem>
      <ContextItem disabled={offline} onSelect={() => openPr(tab, { source: end, target: to })}><span className="truncate">Crear PR en GitHub hacia {to.label}…</span></ContextItem>
      <ContextItem onSelect={() => pick('route')}>Llevar a otra rama…</ContextItem>
    </>
  )
}

/** Las mismas opciones de comparación en ramas, tags y commits. */
export function CompareItems({ end }: { end: ReturnType<typeof refEnd> }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const marked = useTab((s) => s.marked)
  const head = headEnd(snapshot)
  return (
    <>
      {marked && marked.end !== end.end && <ContextItem onSelect={() => void startCompare(tab, end, marked)}>Comparar con {marked.label}</ContextItem>}
      {head && head.end !== end.end && <ContextItem onSelect={() => void startCompare(tab, head, end)}>Ver qué aporta a {head.label}</ContextItem>}
      <ContextItem onSelect={() => openDialog(tab, { kind: 'pick', other: end })}>Comparar con…</ContextItem>
      <ContextItem disabled={marked?.end === end.end} onSelect={() => tab.set({ marked: end })}>Seleccionar para comparar</ContextItem>
    </>
  )
}

/** El mismo anillo con el que el grafo señala HEAD. */
export function HeadMark({ size = 13 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 13 13" className="shrink-0 text-accent" aria-hidden><circle cx={6.5} cy={6.5} r={5.4} fill="none" stroke="currentColor" strokeWidth={1.5} /><circle cx={6.5} cy={6.5} r={2.6} fill="currentColor" /></svg>
}
