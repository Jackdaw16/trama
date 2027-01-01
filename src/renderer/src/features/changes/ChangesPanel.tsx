import { useVirtualizer } from '@tanstack/react-virtual'
import { Archive, ChevronDown, ListFilter, Lock, Maximize2, Minimize2, Minus, Plus, X } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import { Group, Panel, Separator, type GroupImperativeHandle } from 'react-resizable-panels'
import { Button } from '@/components/ui/button'
import { ContextContent, ContextItem, ContextLabel, ContextMenu, ContextMore, ContextSeparator, ContextTrigger, Tip } from '@/components/ui/overlays'
import { FileIcon } from '@/components/FileIcon'
import { useKept, useKeptScroll } from '@/lib/hooks'
import { pendingOf, sequenceOf } from '@/lib/pending'
import { cn, formatNumber, normalize, openRowMenu, plural, splitPath, visibleName } from '@/lib/utils'
import { call } from '@/lib/api'
import { copyText, moveFiles, openFile, setPreferences, stagedRows, unstagedRows, writeBlock } from '@/state/app'
import { askDiscard, askTrash } from '@/state/integrate'
import { exportChanges } from '@/state/parts'
import { traceFile } from '@/state/trace'
import { notify, openDialog, report, shell, useRepoTab, useShell, useSnapshot, useTab } from '@/state/store'
import type { ChangesLayout, DiffSide, FileRow } from '../../../../shared/types'
import { Composer } from '@/features/commit/Composer'
import { SequenceComposer } from '../commit/SequenceComposer'
import { MergeComposer } from '@/features/commit/MergeComposer'
import { STATUS_LABEL, StatusBadge, rowCode } from './StatusBadge'

const HEIGHT = 28
/** Cabecera de una lista, que es lo que queda de ella al plegarla. */
const HEADER = 36
const LEAST = 66
const direction = (side: DiffSide): 'stage' | 'unstage' => (side === 'worktree' ? 'stage' : 'unstage')

export function ChangesPanel() {
  const snapshot = useSnapshot()
  const pending = pendingOf(snapshot.operation)
  const sequence = sequenceOf(snapshot.operation)
  const [filter, setFilter] = useKept('changes:filter', '')
  const [filtering, setFiltering] = useKept('changes:filtering', false)
  const all = useMemo(() => ({ worktree: unstagedRows(snapshot), index: stagedRows(snapshot) }), [snapshot])
  const shown = useMemo(() => {
    const q = normalize(filter.trim())
    const match = (f: FileRow): boolean => q === '' || normalize(f.path).includes(q) || (f.origPath !== undefined && normalize(f.origPath).includes(q))
    return { worktree: all.worktree.filter(match), index: all.index.filter(match) }
  }, [all, filter])
  const hiddenStaged = all.index.length - shown.index.length
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      {filtering && (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <ListFilter size={14} className="text-fg-3" aria-hidden />
          <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtrar archivos" aria-label="Filtrar archivos" spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setFilter(''); setFiltering(false) } }} className="min-w-0 flex-1 bg-transparent outline-none" />
          <Button variant="ghost" size="icon-sm" aria-label="Quitar filtro" onClick={() => { setFilter(''); setFiltering(false) }}><X size={14} /></Button>
        </div>
      )}
      <Lists worktree={shown.worktree} index={shown.index} totals={{ worktree: all.worktree.length, index: all.index.length }} onFilter={() => setFiltering((f) => !f)} filtering={filtering} />
      {pending ? <MergeComposer key={pending} kind={pending} staged={all.index.length} /> : sequence ? <SequenceComposer key={sequence} kind={sequence} /> : <Composer staged={all.index} hiddenStaged={hiddenStaged} />}
    </div>
  )
}

const weight = (n: number): number => Math.max(1, Math.min(n, 14))
const saveLayout = (patch: Partial<ChangesLayout>): void => setPreferences({ changes: { ...shell().boot!.preferences.changes, ...patch } })

/**
 * Las dos listas y el separador entre ellas. Mientras nadie lo mueva, el sitio se reparte según el número de archivos;
 * desde que se mueve, manda esa proporción: ni un filtro ni un recuento la cambian. Se guarda al soltar.
 */
function Lists({ worktree, index, totals, onFilter, filtering }: { worktree: FileRow[]; index: FileRow[]; totals: { worktree: number; index: number }; onFilter: () => void; filtering: boolean }) {
  const { share, folded } = useShell((s) => s.boot!.preferences.changes)
  const group = useRef<GroupImperativeHandle>(null)
  const frame = useRef<HTMLDivElement>(null)
  const automatic = weight(index.length) / (weight(index.length) + weight(worktree.length))
  const wanted = share ?? automatic
  const apply = useCallback((): void => {
    const height = frame.current?.clientHeight ?? 0
    if (height === 0) return
    const least = (LEAST / height) * 100
    const header = (HEADER / height) * 100
    const at = folded === 'worktree' ? 100 - header : folded === 'index' ? header : Math.max(least, Math.min(100 - least, wanted * 100))
    group.current?.setLayout({ worktree: 100 - at, index: at })
  }, [folded, wanted])
  useLayoutEffect(apply, [apply])
  // El editor del commit crece y mengua: la proporción se mantiene, pero una cabecera plegada mide siempre lo mismo.
  useEffect(() => {
    const el = frame.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(apply)
    watch.observe(el)
    return () => watch.disconnect()
  }, [apply])
  const fold = (side: DiffSide): void => saveLayout({ folded: folded === side ? null : side })
  const list = (side: DiffSide) => ({ side, folded: folded === side, onFold: () => fold(side), focused: folded === (side === 'index' ? 'worktree' : 'index') })
  return (
    <div ref={frame} className="min-h-0 flex-1">
      <Group groupRef={group} orientation="vertical" className="h-full" defaultLayout={{ worktree: 100 - wanted * 100, index: wanted * 100 }}
        onLayoutChanged={(layout, { isUserInteraction }) => {
          const at = layout['index']
          const height = frame.current?.clientHeight ?? 0
          if (!isUserInteraction || at === undefined || height === 0) return
          // Llevarlo hasta la cabecera es plegar: el reparto anterior se guarda para cuando se despliegue.
          const px = (at / 100) * height
          if (px < HEADER + 14 || height - px < HEADER + 14) saveLayout({ folded: px < HEADER + 14 ? 'index' : 'worktree' })
          else saveLayout({ share: Math.round(at * 10) / 1000, folded: null })
        }}>
        <Panel id="worktree" minSize={HEADER}><FileList {...list('worktree')} rows={worktree} total={totals.worktree} onFilter={onFilter} filtering={filtering} /></Panel>
        <Separator disableDoubleClick className="rows" aria-label="Reparto entre Sin preparar y Preparados" title="Arrastra para repartir el espacio. Doble clic: reparto automático" onDoubleClick={() => saveLayout({ share: null, folded: null })} />
        <Panel id="index" minSize={HEADER}><FileList {...list('index')} rows={index} total={totals.index} /></Panel>
      </Group>
    </div>
  )
}

/** Una de las dos listas, con su propio desplazamiento. Plegada deja la cabecera y el recuento. */
function FileList({ side, rows, total, folded, focused, onFold, onFilter, filtering = false }: { side: DiffSide; rows: FileRow[]; total: number; folded: boolean; focused: boolean; onFold: () => void; onFilter?: () => void; filtering?: boolean }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const file = useTab((s) => s.file)
  const busy = useTab((s) => s.busy !== null)
  const scroller = useRef<HTMLDivElement>(null)
  const initialOffset = useKeptScroll(`changes:${side}`, scroller)
  const [marked, setMarked] = useKept<ReadonlySet<string>>(`changes:marked:${side}`, () => new Set<string>())
  const anchor = useRef<string | null>(null)
  const openId = file?.side === side ? file.fileId : null
  const block = writeBlock(snapshot)
  const index = useMemo(() => new Map(rows.map((r, i) => [r.id, i] as const)), [rows])
  const picked = rows.filter((r) => marked.has(r.id))
  const usable = (list: FileRow[]): string[] => list.filter((r) => !r.locked).map((r) => r.id)
  const title = side === 'worktree' ? 'Sin preparar' : 'Preparados'
  const verb = side === 'worktree' ? 'Preparar' : 'Retirar'

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => HEIGHT, getItemKey: (i) => rows[i]!.id, overscan: 10, initialOffset })
  const at = openId ? (index.get(openId) ?? -1) : -1
  // Al volver a la pestaña manda el desplazamiento que se dejó; después, la selección. Salvo si se ha pulsado con el ratón:
  // mover la lista bajo el puntero haría caer el segundo clic de un doble clic en otro archivo.
  const settled = useRef(initialOffset > 0)
  useEffect(() => { if (settled.current) { settled.current = false; return } if (at >= 0) virtual.scrollToIndex(at, { align: 'auto' }) }, [at, virtual])

  const open = (row: FileRow): void => openFile(tab, row, side)
  const pick = (row: FileRow, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): void => {
    if (event.shiftKey && anchor.current && index.has(anchor.current)) {
      const [a, b] = [index.get(anchor.current)!, index.get(row.id)!].sort((x, y) => x - y) as [number, number]
      setMarked(new Set(rows.slice(a, b + 1).map((r) => r.id)))
    } else if (event.ctrlKey || event.metaKey) {
      setMarked((m) => { const next = new Set(m.size === 0 && openId ? [openId] : m); if (!next.delete(row.id)) next.add(row.id); return next })
      anchor.current = row.id
    } else { setMarked(new Set()); anchor.current = row.id }
    open(row)
  }
  const move = (list: FileRow[]): void => { if (!block && !busy) { setMarked(new Set()); void moveFiles(tab, direction(side), usable(list)) } }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (openRowMenu(event, at >= 0 ? `${side}-${rows[at]!.id}` : undefined)) return
    const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[event.key]
    if (delta !== undefined && rows.length > 0) {
      event.preventDefault(); settled.current = false
      pick(rows[Math.max(0, Math.min(rows.length - 1, at + delta))]!, event)
    } else if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
      event.preventDefault()
      if (picked.length > 1) move(picked)
      else if (at >= 0) move([rows[at]!])
    } else if (event.key === 'a' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); setMarked(new Set(rows.map((r) => r.id))) }
  }

  const batch = picked.length > 1 ? picked : rows
  const label = picked.length > 1 ? `${verb} ${formatNumber(picked.length)}` : rows.length < total ? `${verb} visibles` : `${verb} todo`
  const files = usable(batch)
  return (
    <section aria-label={title} className={cn('flex h-full min-h-0 flex-col', side === 'index' && 'bg-accent/[0.035]')}>
      <div className="flex h-9 shrink-0 items-center gap-1 pr-2 pl-1.5">
        <h2 className="min-w-0"><button type="button" aria-expanded={!folded} title={folded ? `Desplegar ${title}` : `Plegar ${title}`} onClick={onFold} className="flex h-7 max-w-full items-center gap-1.5 rounded-sm pr-1.5 pl-0.5 font-semibold hover:bg-hover">
          <ChevronDown size={13} className={cn('shrink-0 text-fg-3 transition-transform duration-100', folded && '-rotate-90')} aria-hidden />
          <span className={cn('size-2 shrink-0 rounded-full', side === 'worktree' ? 'bg-disk' : 'bg-accent', total === 0 && 'bg-line-strong')} aria-hidden />
          <span className="truncate">{title}</span>
          <span className="shrink-0 font-normal text-fg-3">{rows.length === total ? formatNumber(total) : `${formatNumber(rows.length)} de ${formatNumber(total)}`}</span>
        </button></h2>
        <span className="flex-1" />
        {side === 'index' && !folded && <Tip content={focused ? 'Volver al reparto anterior' : 'Centrar en preparados'}><Button variant="ghost" size="icon-sm" aria-label={focused ? 'Volver al reparto anterior' : 'Centrar en preparados'} aria-pressed={focused} onClick={() => saveLayout({ folded: focused ? null : 'worktree' })}>{focused ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</Button></Tip>}
        {side === 'worktree' && snapshot.files.length > 0 && !block && <Tip content="Guardar en un stash"><Button variant="ghost" size="icon-sm" aria-label="Guardar en un stash" onClick={() => openDialog(tab, { kind: 'stash' })}><Archive size={14} /></Button></Tip>}
        {onFilter && (total > 6 || filtering) && <Tip content="Filtrar archivos"><Button variant="ghost" size="icon-sm" aria-label="Filtrar archivos" aria-pressed={filtering} onClick={onFilter}><ListFilter size={14} /></Button></Tip>}
        {files.length > 0 && !snapshot.blocked && (
          <Tip content={block ?? (rows.length < total && picked.length <= 1 ? `Solo los ${rows.length} que muestra el filtro, incluidos los nuevos` : null)}>
            <Button variant="ghost" size="sm" aria-disabled={block !== null || busy} onClick={() => {
              if (block || busy) return
              const nuevos = batch.filter((r) => r.kind === 'untracked').length
              if (side === 'worktree' && files.length > 50)
                openDialog(tab, { kind: 'confirm', title: `¿Preparar ${plural(files.length, 'archivo', 'archivos')}?`, body: nuevos > 0 ? `Incluye ${plural(nuevos, 'archivo nuevo', 'archivos nuevos')} que Git todavía no sigue.` : 'Es una lista larga. Revísala antes de preparar todo.', files: batch.filter((r) => !r.locked).map((r) => r.path), confirm: 'Preparar', run: () => void moveFiles(tab, 'stage', files) })
              else move(batch)
            }}>{label}</Button>
          </Tip>
        )}
      </div>
      <div ref={scroller} hidden={folded} {...(rows.length > 0 ? { role: 'listbox', 'aria-multiselectable': true, tabIndex: 0 } : { role: 'group' })} aria-label={title} onKeyDown={onKeyDown} aria-activedescendant={at >= 0 ? `${side}-${rows[at]!.id}` : undefined} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1 outline-none">
        {rows.length === 0 && (
          <p className="px-1.5 py-1 text-pretty text-fg-3">
            {total > 0 ? 'Ningún archivo coincide con el filtro.' : side === 'worktree' ? (snapshot.counts.staged > 0 ? 'Todo lo cambiado está preparado.' : 'Sin cambios.') : 'Nada preparado.'}
          </p>
        )}
        <div style={{ height: virtual.getTotalSize() }} className="relative">
          {virtual.getVirtualItems().map((v) => {
            const row = rows[v.index]!
            return (
              <Item key={row.id} row={row} side={side} top={v.start} open={row.id === openId} marked={marked.has(row.id)} locked={block !== null || busy} frozen={snapshot.blocked !== null} position={v.index} total={rows.length}
                onPick={(e) => { settled.current = v.index !== at; pick(row, e) }} onMove={() => move(marked.has(row.id) && picked.length > 1 ? picked : [row])} group={() => (marked.has(row.id) && picked.length > 1 ? picked : [row])} markedCount={marked.has(row.id) ? picked.length : 1} />
            )
          })}
        </div>
      </div>
    </section>
  )
}

const Item = memo(function Item({ row, side, top, open, marked, locked, frozen, position, total, onPick, onMove, group, markedCount }: {
  row: FileRow; side: DiffSide; top: number; open: boolean; marked: boolean; locked: boolean; frozen: boolean; position: number; total: number; onPick: (e: MouseEvent) => void; onMove: () => void; group: () => FileRow[]; markedCount: number
}) {
  const tab = useRepoTab()
  const { dir, name } = splitPath(row.path)
  const code = rowCode(row, side)
  const both = row.kind !== 'untracked' && row.kind !== 'unmerged' && row.index !== '.' && row.worktree !== '.'
  // Un archivo puede estar en las dos listas. Cada una nombra la otra, con palabras y no con un punto de color.
  const note = row.twin ? (side === 'index' ? { text: 'archivo en disco', why: 'El archivo vuelve a existir en el disco. Esa versión no entra.' } : { text: 'eliminación preparada', why: 'Si preparas este archivo, la eliminación pasa a ser una modificación.' })
    : both ? (side === 'index' ? { text: '+ sin preparar', why: 'Tiene además cambios sin preparar, que no entran.' } : { text: '+ preparado', why: 'Tiene además cambios preparados, que sí entran.' })
      : row.intentToAdd ? { text: 'alta pendiente', why: 'Git lo tiene en cuenta, pero su contenido no entra hasta que lo prepares.' } : null
  const verb = side === 'worktree' ? 'Preparar' : 'Retirar del índice'
  const Icon = side === 'worktree' ? Plus : Minus
  const from = side === 'index' && row.origPath ? row.origPath : null
  return (
    <ContextMenu>
      <ContextTrigger asChild>
        <div id={`${side}-${row.id}`} role="option" aria-selected={open || marked} aria-posinset={position + 1} aria-setsize={total}
          title={from ? `${from} → ${row.path}` : row.path} onMouseDown={(e) => { if (e.button === 0) onPick(e); else if (e.button === 2 && !marked) onPick({ ...e, ctrlKey: false, metaKey: false, shiftKey: false }) }} onDoubleClick={() => { if (!locked && !row.locked) onMove() }}
          style={{ height: HEIGHT, transform: `translateY(${top}px)` }} className="row-item group absolute inset-x-0 top-0 gap-2 pr-1 pl-1.5">
          <StatusBadge code={code} /><FileIcon path={row.path} />
          {/* Si la carpeta no cabe con al menos unas letras, pasa a la línea de abajo, que no se ve: mejor nada que «…s». */}
          <span className="flex h-5 min-w-0 flex-1 flex-wrap items-baseline overflow-hidden leading-5">
            <span className="max-w-full truncate">{visibleName(name)}</span>
            {(dir || from) && <span className="ml-2 min-w-0 flex-[1_1_2.5rem] truncate text-left text-[12px] text-fg-3" dir={from ? undefined : 'rtl'}><bdi>{from ? `antes ${visibleName(from)}` : visibleName(dir.replace(/\/$/, ''))}</bdi></span>}
          </span>
          <span className="sr-only">, {STATUS_LABEL[code]}{both ? ', con cambios en ambas listas' : row.twin ? `, ${side === 'index' ? 'recreado en el disco' : 'sustituye a una eliminación preparada'}` : ''}{row.locked ? `. ${row.locked}` : ''}</span>
          {note && <span aria-hidden title={note.why} className={cn('shrink-0 rounded-sm border px-1 text-[11px] leading-4', row.intentToAdd ? 'border-line-strong text-fg-2' : side === 'worktree' ? 'border-accent/45 text-accent' : 'border-disk/50 text-disk')}>{note.text}</span>}
          {row.locked ? <Tip content={row.locked} side="left"><Lock size={13} className="mx-1 shrink-0 text-fg-3" aria-hidden /></Tip> : !frozen && (
            // Atajo de ratón. Con teclado, la fila entera se prepara con Espacio; por eso no es un botón anidado.
            <span aria-hidden data-action={direction(side)} title={verb} onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={() => { if (!locked) onMove() }}
              className={cn('flex size-5.5 shrink-0 items-center justify-center rounded-sm text-fg-3 opacity-0 group-hover:opacity-100 group-aria-selected:opacity-100 hover:bg-line hover:text-fg', locked && 'pointer-events-none')}><Icon size={14} /></span>
          )}
        </div>
      </ContextTrigger>
      <ContextContent>
        <ContextLabel>{markedCount > 1 ? `${markedCount} archivos elegidos` : visibleName(row.path)}</ContextLabel>
        <ContextItem disabled={locked || row.locked !== undefined} onSelect={onMove}>{verb}{markedCount > 1 ? ` (${markedCount})` : ''}</ContextItem>
        <FileActions row={row} side={side} group={group()} disabled={locked} />
        <ContextMore>
          {row.kind !== 'untracked' && row.index !== 'A' && <ContextItem disabled={markedCount > 1} onSelect={() => traceFile(tab, row.origPath ?? row.path, undefined, row.path)}>Historial de este archivo…</ContextItem>}
          {side === 'worktree' && <ContextItem disabled={locked || group().every((r) => r.locked !== undefined)} onSelect={() => openDialog(tab, { kind: 'stash', pick: group().map((r) => r.id) })}>Guardar en un stash{markedCount > 1 ? ` (${markedCount})` : ''}…</ContextItem>}
          <ContextItem disabled={group().every((r) => r.locked !== undefined)} onSelect={() => void exportChanges(tab, group().filter((r) => !r.locked).map((r) => r.id), side)}>Exportar como parche{markedCount > 1 ? ` (${markedCount})` : ''}…</ContextItem>
        </ContextMore>
        <ContextSeparator />
        <ContextItem onSelect={() => void copyText(tab, row.path, 'Ruta')}>Copiar ruta relativa</ContextItem>
        <ContextItem onSelect={() => void call('copyFilePath', tab.context, row.id).then(() => notify(tab, { tone: 'ok', title: 'Ruta completa copiada' }), (e: unknown) => report(tab, e))}>Copiar ruta completa</ContextItem>
        {row.worktree !== 'D' && !(side === 'index' && (row.index === 'D' || row.twin)) && <Reveal row={row} />}
      </ContextContent>
    </ContextMenu>
  )
})

function Reveal({ row }: { row: FileRow }) {
  const tab = useRepoTab()
  const platform = useShell((s) => s.boot?.platform)
  return <ContextItem onSelect={() => void call('revealFile', tab.context, row.id).catch((e: unknown) => report(tab, e))}>{platform === 'win32' ? 'Mostrar en el Explorador' : platform === 'darwin' ? 'Mostrar en Finder' : 'Mostrar en su carpeta'}</ContextItem>
}

/**
 * Lo que se puede hacer con el disco, según lo que sea cada archivo. Con varios elegidos, cada opción dice a cuántos
 * afecta: nunca toca uno que no se vea en la lista. Cuando algo no se puede hacer sin riesgo, se dice por qué.
 */
function FileActions({ row, side, group, disabled }: { row: FileRow; side: DiffSide; group: FileRow[]; disabled: boolean }) {
  const tab = useRepoTab()
  if (side === 'index') return null
  const free = group.filter((r) => !r.locked && !r.twin && !r.intentToAdd)
  const fresh = free.filter((r) => r.kind === 'untracked' && !r.path.endsWith('/'))
  const gone = free.filter((r) => r.worktree === 'D')
  const edited = free.filter((r) => r.kind !== 'untracked' && r.worktree !== 'D' && r.worktree !== '.')
  const n = (rows: FileRow[]): string => (group.length > 1 ? ` (${rows.length})` : '')
  const why = free.length > 0 && !row.path.endsWith('/') ? null : row.kind === 'unmerged' ? 'En conflicto: resuélvelo, o aborta lo que está en curso.' : row.submodule ? 'Es un submódulo: gestiónalo con Git.' : row.twin ? 'Su eliminación está preparada: retírala antes.' : row.intentToAdd ? 'Alta pendiente: prepárala o retírala con Git.' : row.path.endsWith('/') ? 'Es otro repositorio: gestiónalo aparte.' : (row.locked ?? null)
  return (
    <>
      <ContextSeparator />
      {why && <p className="max-w-72 px-2 py-1 text-[12px] text-pretty text-fg-3">{why}</p>}
      {edited.length > 0 && <ContextItem disabled={disabled} className="text-danger data-disabled:text-fg-3" onSelect={() => askDiscard(tab, edited)}>Descartar cambios sin preparar{n(edited)}…</ContextItem>}
      {gone.length > 0 && <ContextItem disabled={disabled} onSelect={() => askDiscard(tab, gone)}>Restaurar {gone.length > 1 ? 'archivos' : 'archivo'}{n(gone)}…</ContextItem>}
      {fresh.length > 0 && <ContextItem disabled={disabled} onSelect={() => openDialog(tab, { kind: 'ignore', files: fresh.map(({ id, path }) => ({ id, path })), context: tab.context })}>Añadir a .gitignore{n(fresh)}…</ContextItem>}
      {fresh.length === 0 && edited.length > 0 && <ContextItem disabled className="justify-between gap-4">Añadir a .gitignore…<span className="text-[11px]">Git ya sigue {group.length > 1 ? 'estos archivos' : 'este archivo'}</span></ContextItem>}
      {fresh.length > 0 && <ContextItem disabled={disabled} className="text-danger data-disabled:text-fg-3" onSelect={() => askTrash(tab, fresh)}>Mover a la papelera{n(fresh)}…</ContextItem>}
    </>
  )
}
