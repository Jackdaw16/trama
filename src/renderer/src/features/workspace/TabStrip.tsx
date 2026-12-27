import { CloudDownload, FolderGit2, FolderOpen, GitBranch, GitCommitVertical, PencilLine, Plus, Search, Settings2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/button'
import { ContextContent, ContextItem, ContextMenu, ContextSeparator, ContextTrigger, Keys, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tip } from '@/components/ui/overlays'
import { cn, monogram, shortOid, shortcut, tabTitles } from '@/lib/utils'
import { activate, closeTab, copyText, moveTab, openRecent, openRepository } from '@/state/app'
import { openShell, useShell, type RepoTab } from '@/state/store'
import { Mark } from './Mark'
import { ThreadProgress } from './ThreadProgress'

const INKS = 8
/** Color estable por carpeta. No significa nada de Git: solo ayuda a reconocer el proyecto. */
const inkOf = (path: string): number => [...path].reduce((n, c) => (n * 31 + c.codePointAt(0)!) >>> 0, 7) % INKS

export function TabStrip({ narrow }: { narrow: boolean }) {
  const tabs = useShell((s) => s.tabs)
  const active = useShell((s) => s.active)
  const titles = useMemo(() => tabTitles(tabs.map((t) => ({ name: t.state.snapshot.name, path: t.path }))), [tabs])
  const strip = useRef<HTMLDivElement>(null)
  const [drop, setDrop] = useState<number | null>(null)
  useEffect(() => { strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active, tabs.length])

  const onKeyDown = (event: KeyboardEvent): void => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    const at = tabs.findIndex((t) => t.id === active)
    const next = delta ? tabs[(at + delta + tabs.length) % tabs.length] : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : undefined
    if (next) { event.preventDefault(); activate(next); requestAnimationFrame(() => document.getElementById(`repo-${next.id}`)?.focus()) }
    else if (event.key === 'Delete' && tabs[at]) { event.preventDefault(); closeTab(tabs[at]) }
  }
  return (
    // Los diálogos de un proyecto dejan esta barra libre: se puede ir a otro sin cerrarlos.
    <div data-tabstrip className="pointer-events-auto flex h-9.5 shrink-0 items-end gap-1 bg-base pr-2 pl-2.5">
      <span className="mr-1 flex h-full items-center" aria-hidden><Mark size={17} /></span>
      <div ref={strip} role="tablist" aria-label="Proyectos abiertos" onKeyDown={onKeyDown} onWheel={(e) => { if (strip.current && e.deltaY) strip.current.scrollLeft += e.deltaY }}
        onDragLeave={() => setDrop(null)} className="no-scrollbar flex h-full min-w-0 items-end overflow-x-auto">
        {tabs.map((tab, i) => <TabButton key={tab.id} tab={tab} title={titles[i]!} active={tab.id === active} index={i} drop={drop === i} onDropHint={setDrop} />)}
      </div>
      <OpenMenu />
      <span className="flex-1" />
      <div className="flex h-full items-center gap-1">
        {!narrow && (
          <button type="button" onClick={() => openShell({ kind: 'palette' })} className="flex h-7 w-54 items-center gap-2 rounded-md border bg-panel px-2.5 text-fg-3 hover:border-line-strong hover:text-fg-2">
            <Search size={14} /> <span className="flex-1 text-left">Buscar o hacer…</span> <Keys>Ctrl K</Keys>
          </button>
        )}
        {narrow && <Tip content="Buscar o hacer" keys="Ctrl K"><Button variant="ghost" size="icon" aria-label="Buscar o hacer" onClick={() => openShell({ kind: 'palette' })}><Search size={15} /></Button></Tip>}
        <Tip content="Ajustes"><Button variant="ghost" size="icon" aria-label="Ajustes" onClick={() => openShell({ kind: 'settings' })}><Settings2 size={16} /></Button></Tip>
      </div>
    </div>
  )
}

function TabButton({ tab, title, active, index, drop, onDropHint }: { tab: RepoTab; title: { name: string; hint: string | null }; active: boolean; index: number; drop: boolean; onDropHint: (at: number | null) => void }) {
  const { snapshot, busy, transport, unseen, lost, uncertain } = useStore(tab.store)
  const draft = useStore(tab.store, (s) => Object.values(s.drafts).some((d) => d.subject.trim() !== '' || d.body.trim() !== ''))
  const { head } = snapshot
  const branch = head.kind === 'detached' ? shortOid(head.oid) : head.branch
  const ink = `var(--ink-${inkOf(tab.path)})`
  const working = transport !== null || busy !== null
  const alert = lost ? 'error' : uncertain ? 'warn' : unseen
  const state = [lost && 'no se puede leer', working && (transport?.phase ?? busy), !active && unseen && { ok: 'ha terminado algo', warn: 'tiene un aviso', error: 'tiene un error' }[unseen], uncertain && 'envío sin comprobar', draft && 'mensaje sin confirmar'].filter(Boolean).join(', ')
  const platform = useShell((s) => s.boot?.platform)
  const full = title.hint ? `${title.hint}/${title.name}` : title.name

  const onDrop = (event: DragEvent): void => {
    const id = event.dataTransfer.getData('application/x-trama-tab')
    onDropHint(null)
    if (id) { event.preventDefault(); moveTab(id, index) }
  }
  return (
    <ContextMenu>
      <ContextTrigger asChild>
        <div role="presentation" className={cn('group/tab relative flex h-8.5 max-w-64 min-w-34 shrink items-center rounded-t-md', active ? 'bg-panel' : 'text-fg-2 hover:bg-hover', drop && 'shadow-[inset_2px_0_0_var(--accent)]')}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-trama-tab')) { e.preventDefault(); onDropHint(index) } }} onDrop={onDrop}
          onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab) } }}>
          <button id={`repo-${tab.id}`} data-name={full} type="button" role="tab" aria-selected={active} aria-controls="workspace" tabIndex={active ? 0 : -1} aria-keyshortcuts="Delete" title={`${tab.path}\n${head.kind === 'detached' ? 'HEAD separado en' : 'Rama'} ${branch}`}
            draggable onDragStart={(e) => { e.dataTransfer.setData('application/x-trama-tab', tab.id); e.dataTransfer.effectAllowed = 'move' }}
            onClick={() => activate(tab)} className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-t-md pl-2 text-left">
            <span aria-hidden className={'relative flex size-5 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold tracking-tight'} style={{ background: `color-mix(in oklab, ${ink} 22%, var(--panel))`, color: `color-mix(in oklab, ${ink} 55%, var(--fg))` }}>
              {monogram(title.name)}
              {alert && !working && <span className={cn('absolute -top-0.5 -right-0.5 size-2 rounded-full border border-base', { ok: 'bg-add', warn: 'bg-warn', error: 'bg-danger' }[alert])} />}
            </span>
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
              <span className={cn('min-w-7 truncate', active && 'font-semibold text-fg')}>{title.hint && <span className="font-normal text-fg-3">{title.hint}/</span>}{title.name}</span>
              {/* La rama de la pestaña activa está justo debajo, y en grande. */}
              {!active && <span className="flex min-w-7 shrink-[6] items-center gap-1 text-[12px] text-fg-3">{head.kind === 'detached' ? <GitCommitVertical size={11} className="shrink-0 text-warn" aria-hidden /> : <GitBranch size={11} className="shrink-0" aria-hidden />}<span className="truncate">{branch}</span></span>}
            </span>
            {working && <ThreadProgress percent={transport?.percent ?? null} width={26} />}
            {draft && !working && <PencilLine size={12} className="shrink-0 text-fg-3" aria-hidden />}
            {state && <span className="sr-only">, {state}</span>}
          </button>
          {/* Atajo de ratón. Con teclado, Supr o Ctrl+W; una pestaña no puede contener otro botón. */}
          <span aria-hidden data-close title={`Cerrar ${full} (${shortcut('Ctrl W', platform)})`} onClick={() => closeTab(tab)}
            className={cn('mr-1 ml-0.5 flex size-5.5 shrink-0 items-center justify-center rounded-sm text-fg-3 hover:bg-line hover:text-fg', !active && 'opacity-0 group-hover/tab:opacity-100')}><X size={13} /></span>
        </div>
      </ContextTrigger>
      <ContextContent>
        <ContextItem onSelect={() => closeTab(tab)}>Cerrar pestaña <Keys className="ml-auto pl-4">Ctrl W</Keys></ContextItem>
        <ContextItem disabled={index === 0} onSelect={() => moveTab(tab.id, index - 1)}>Mover a la izquierda</ContextItem>
        <ContextItem onSelect={() => moveTab(tab.id, index + 1)}>Mover a la derecha</ContextItem>
        <ContextSeparator />
        <ContextItem onSelect={() => void copyText(tab, tab.path, 'Ruta')}>Copiar ruta de la carpeta</ContextItem>
      </ContextContent>
    </ContextMenu>
  )
}

function OpenMenu() {
  const recents = useShell((s) => s.boot?.recents ?? [])
  const open = useShell((s) => s.tabs)
  const others = recents.filter((r) => !open.some((t) => t.path === r.path))
  return (
    <Menu>
      <Tip content="Abrir otro proyecto" keys="Ctrl O">
        <MenuTrigger asChild><Button variant="ghost" size="icon" className="mb-1 size-7" aria-label="Abrir otro proyecto"><Plus size={16} /></Button></MenuTrigger>
      </Tip>
      <MenuContent align="start" className="w-84">
        <MenuItem onSelect={() => void openRepository()}><FolderOpen size={15} /> Abrir repositorio… <Keys className="ml-auto">Ctrl O</Keys></MenuItem>
        <MenuItem onSelect={() => openShell({ kind: 'clone' })}><CloudDownload size={15} /> Clonar…</MenuItem>
        {others.length > 0 && <><MenuSeparator /><MenuLabel>Recientes</MenuLabel></>}
        {others.map((r) => (
          <MenuItem key={r.id} className="h-auto py-1.5" onSelect={() => void openRecent(r.id)}>
            <FolderGit2 size={15} /><span className="min-w-0 flex-1"><span className="block truncate">{r.name}</span><span className="block truncate text-[12px] text-fg-3" dir="rtl"><bdi>{r.path}</bdi></span></span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}
