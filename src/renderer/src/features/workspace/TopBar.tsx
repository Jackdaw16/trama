import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, CloudDownload, GitBranch, GitCommitVertical, PanelLeft, RefreshCw, X } from 'lucide-react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/overlays'
import { cn, formatClock, formatNumber, plural, shortOid } from '@/lib/utils'
import { cancelTransport, fetchNow, pullNow, refresh, remoteReasons, show } from '@/state/app'
import { refEnd } from '@/state/compare'
import { openDialog, openShell, useRepoTab, useSnapshot, useTab, type View } from '@/state/store'
import { useRefDrop } from '../compare/drag'
import { ThreadProgress } from './ThreadProgress'

/** Segunda franja: dónde estás (rama activa), qué miras (vistas) y qué haces con el remoto. */
export function TopBar({ narrow, onToggleSidebar, sidebarOpen }: { narrow: boolean; onToggleSidebar: () => void; sidebarOpen: boolean }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const transport = useTab((s) => s.transport)
  const reasons = remoteReasons(snapshot)
  const busy = transport !== null
  const { upstream } = snapshot
  const state = upstream ? `Sigue a ${upstream.name}${upstream.gone ? ', que ya no existe aquí' : ''}. ` : ''
  const seen = snapshot.lastFetch ? `Último fetch a las ${formatClock(snapshot.lastFetch)}.` : 'Sin consultar el remoto en esta sesión.'
  return (
    <header className="flex h-11 shrink-0 items-center gap-1 border-b bg-panel px-2">
      {narrow && <Button variant="ghost" size="icon" aria-label="Ramas y stashes" aria-expanded={sidebarOpen} onClick={onToggleSidebar}><PanelLeft size={16} /></Button>}
      <HeadButton />
      <span className="mx-1.5 h-5 w-px bg-line" aria-hidden />
      <Views />
      <div className="min-w-2 flex-1" />
      {transport && (
        <div role="status" className="fade mr-1 flex min-w-0 items-center gap-2 text-[12px] text-fg-2">
          <ThreadProgress percent={transport.percent} />
          <span className="max-w-56 min-w-0 truncate">{transport.phase}{transport.percent === null ? '' : `, ${transport.percent} %`}</span>
          <Button variant="ghost" size="icon-sm" aria-label="Cancelar" onClick={() => cancelTransport(transport)}><X size={14} /></Button>
        </div>
      )}
      <Remote icon={<CloudDownload size={15} />} label="Fetch" reason={reasons.fetch} disabled={busy} onClick={() => void fetchNow(tab)} tip={`Consulta el remoto sin tocar tu rama. ${seen}`} compact={narrow} />
      <Remote icon={<ArrowDownToLine size={15} />} label="Pull FF" reason={reasons.pull} disabled={busy} count={upstream?.behind} onClick={() => void pullNow(tab)} tip={`Avanza la rama solo si no ha divergido. ${state}${seen}`} compact={narrow} />
      <Remote icon={<ArrowUpFromLine size={15} />} label="Push" reason={reasons.push} disabled={busy} count={upstream?.ahead} onClick={() => openDialog(tab, { kind: 'push' })} tip={`Revisa y publica la rama. ${state}${seen}`} compact={narrow} />
      <Tip content="Actualizar" keys="Ctrl R"><Button variant="ghost" size="icon" aria-label="Actualizar" onClick={() => void refresh(tab)}><RefreshCw size={15} /></Button></Tip>
    </header>
  )
}

function Remote({ icon, label, reason, tip, count, disabled, onClick, compact }: { icon: ReactNode; label: string; reason: string | null; tip: string; count?: number | undefined; disabled: boolean; onClick: () => void; compact: boolean }) {
  const off = reason !== null || disabled
  return (
    <Tip content={reason ?? tip}>
      <Button variant="ghost" size={compact ? 'icon' : 'md'} className={compact ? 'w-auto min-w-7.5 px-1.5' : 'px-2.5'} aria-disabled={off} onClick={() => { if (!off) onClick() }}>
        {icon}<span className={cn(compact && 'sr-only')}>{label}</span>
        {count ? <span className="rounded-sm bg-accent/16 px-1 text-[12px] font-semibold text-accent">{formatNumber(count)}</span> : null}
      </Button>
    </Tip>
  )
}

/** La rama activa. Es la única etiqueta rellena de azul de toda la interfaz: seleccionar o comparar otra no la mueve. */
function HeadButton() {
  const tab = useRepoTab()
  const { head, upstream, remotes } = useSnapshot()
  const detached = head.kind === 'detached'
  const drop = useRefDrop(head.kind === 'branch' ? refEnd(head.ref) : null)
  const tip = detached ? 'HEAD apunta directamente a un commit. Crea una rama para guardar trabajo aquí.' : head.kind === 'unborn' ? 'La rama nacerá con el primer commit.' : 'Rama activa: aquí irán tus commits. Pulsa para cambiar de rama.'
  return (
    <Tip content={tip}>
      <button type="button" {...drop.props}
        onClick={() => { if (detached) openDialog(tab, { kind: 'branch', start: null, label: null }); else openShell({ kind: 'palette' }) }}
        className={cn('flex h-8 min-w-0 shrink items-center gap-2 rounded-md pr-1.5 pl-1 text-left hover:bg-hover', drop.over && 'drop-target')}>
        <span className={cn('flex h-6 min-w-0 items-center gap-1.5 rounded-sm px-2 font-semibold', detached ? 'border border-warn/60 text-warn' : 'bg-accent text-on-accent')}>
          {detached ? <GitCommitVertical size={14} className="shrink-0" aria-hidden /> : <GitBranch size={13} className="shrink-0" aria-hidden />}
          <span className="sr-only">{detached ? 'Sin rama:' : 'Rama activa:'} </span><span className={cn('truncate', detached && 'code')}>{detached ? `HEAD en ${shortOid(head.oid)}` : head.branch}</span>
        </span>
        {upstream && !upstream.gone && upstream.ahead !== undefined && (
          <span className="flex shrink-0 gap-1.5 text-[12px] text-fg-3" title={`${upstream.ahead} por publicar, ${upstream.behind} por traer`}>
            <span className={upstream.ahead ? 'text-accent' : ''}>↑{formatNumber(upstream.ahead)}<span className="sr-only"> por publicar</span></span><span className={upstream.behind ? 'text-accent' : ''}>↓{formatNumber(upstream.behind ?? 0)}<span className="sr-only"> por traer</span></span>
          </span>
        )}
        {head.kind === 'unborn' && <span className="shrink-0 text-[12px] text-fg-3">sin commits</span>}
        {head.kind === 'branch' && !upstream && remotes.length > 0 && <span className="shrink-0 text-[12px] text-fg-3">sin publicar</span>}
        <ChevronDown size={14} className="shrink-0 text-fg-3" aria-hidden />
      </button>
    </Tip>
  )
}

/** Archivos distintos, no apariciones. Cuando los números no coinciden, se explica por qué. */
export function countLabel({ paths, staged, unstaged, untracked, conflicts }: { paths: number; staged: number; unstaged: number; untracked: number; conflicts: number }): string {
  const twice = staged + unstaged + untracked + conflicts - paths
  return `${plural(paths, 'archivo con cambios', 'archivos con cambios')}${twice > 0 ? `. ${twice === 1 ? 'Uno aparece' : `${twice} aparecen`} en las dos listas: una parte preparada y otra sin preparar` : ''}`
}
function Views() {
  const tab = useRepoTab()
  const view = useTab((s) => s.view)
  const { counts } = useSnapshot()
  const comparing = useTab((s) => s.compare !== null)
  const views: { id: View; label: string; keys: string; count?: number; note?: string }[] = [
    { id: 'history', label: 'Historial', keys: 'Ctrl 1' }, { id: 'changes', label: 'Cambios', keys: 'Ctrl 2', count: counts.paths, note: countLabel(counts) }, { id: 'compare', label: 'Comparar', keys: 'Ctrl 3' }, { id: 'tasks', label: 'Tareas', keys: 'Ctrl 4' }
  ]
  const onKeyDown = (event: KeyboardEvent): void => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!delta) return
    event.preventDefault()
    const next = views[(views.findIndex((v) => v.id === view) + delta + views.length) % views.length]!.id
    show(tab, next)
    document.getElementById(`tab-${next}`)?.focus()
  }
  return (
    <div role="tablist" aria-label="Vista" onKeyDown={onKeyDown} className="flex h-full shrink-0 items-stretch">
      {views.map((v) => (
        <Tip key={v.id} content={v.count ? v.note : v.label} keys={v.keys}>
          <button id={`tab-${v.id}`} type="button" role="tab" aria-selected={view === v.id} aria-controls="panel-center" tabIndex={view === v.id ? 0 : -1} onClick={() => show(tab, v.id)}
            className="relative flex items-center gap-1.5 px-2.5 font-medium text-fg-3 hover:text-fg aria-selected:text-fg aria-selected:after:absolute aria-selected:after:inset-x-1.5 aria-selected:after:-bottom-px aria-selected:after:h-0.5 aria-selected:after:rounded-full aria-selected:after:bg-accent">
            {v.label}{v.count ? <span className="font-normal text-fg-3">{formatNumber(v.count)}</span> : null}
            {v.id === 'compare' && comparing && <span aria-hidden className="size-1.5 rounded-full bg-compare" />}
          </button>
        </Tip>
      ))}
    </div>
  )
}
