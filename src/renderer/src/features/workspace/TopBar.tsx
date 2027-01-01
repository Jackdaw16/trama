import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, CloudDownload, CloudUpload, GitBranch, GitCommitVertical, PanelLeft, RefreshCw, Split, X, type LucideIcon } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Keys, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Tip } from '@/components/ui/overlays'
import { useDelayed } from '@/lib/hooks'
import { cn, formatClock, formatNumber, plural, shortOid } from '@/lib/utils'
import { cancelTransport, fetchNow, pullNow, refresh, remoteReasons, show } from '@/state/app'
import { refEnd } from '@/state/compare'
import { openDialog, openShell, useRepoTab, useSnapshot, useTab, type View } from '@/state/store'
import type { RepoSnapshot } from '../../../../shared/types'
import { useRefDrop } from '../compare/drag'
import { ThreadProgress } from './ThreadProgress'

/** Segunda franja: dónde estás (rama activa), qué miras (vistas) y qué haces con el remoto. */
export function TopBar({ narrow, onToggleSidebar, sidebarOpen }: { narrow: boolean; onToggleSidebar: () => void; sidebarOpen: boolean }) {
  const transport = useTab((s) => s.transport)
  const writing = useTab((s) => s.busy)
  // Lo que tarda se cuenta aquí. Lo que no llega a dos décimas solo parpadearía.
  const slow = useDelayed(writing !== null && transport === null, 200)
  return (
    <header data-busy={writing ?? undefined} className="flex h-11 shrink-0 items-center gap-1 border-b bg-panel px-2">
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
      {slow && writing && <div role="status" className="fade mr-1 flex min-w-0 items-center gap-2 text-[12px] text-fg-2"><ThreadProgress percent={null} /><span className="max-w-56 min-w-0 truncate">{writing}…</span></div>}
      <Sync compact={narrow} />
    </header>
  )
}

type Step = 'fetch' | 'pull' | 'push' | 'diverged'
/** Lo que toca ahora con el remoto, según lo último que se sabe de él. Consultar es lo que queda cuando no hay nada pendiente. */
export function nextStep({ head, upstream, remotes }: Pick<RepoSnapshot, 'head' | 'upstream' | 'remotes'>): { step: Step; count: number } {
  if (upstream?.ahead && upstream.behind) return { step: 'diverged', count: 0 }
  if (upstream?.behind) return { step: 'pull', count: upstream.behind }
  if (upstream?.ahead) return { step: 'push', count: upstream.ahead }
  // Sin rama remota, o con ella borrada, lo que falta es publicar.
  if (head.kind === 'branch' && remotes.length > 0 && (!upstream || upstream.gone)) return { step: 'push', count: 0 }
  return { step: 'fetch', count: 0 }
}

/** Un solo botón con el siguiente paso, y los demás en su menú. Fetch, Pull y Push no cambian: solo cuál está a la vista. */
function Sync({ compact }: { compact: boolean }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const busy = useTab((s) => s.transport !== null)
  const reasons = remoteReasons(snapshot)
  const { upstream } = snapshot
  const { step, count } = nextStep(snapshot)
  const seen = snapshot.lastFetch ? `Último fetch a las ${formatClock(snapshot.lastFetch)}.` : 'Sin consultar el remoto en esta sesión.'
  const follows = upstream ? `Sigue a ${upstream.name}${upstream.gone ? ', que ya no existe aquí' : ''}. ` : ''
  const run = { fetch: () => void fetchNow(tab), pull: () => void pullNow(tab), push: () => openDialog(tab, { kind: 'push' }) }
  const steps: Record<Exclude<Step, 'diverged'>, { icon: LucideIcon; label: string; tip: string }> = {
    fetch: { icon: CloudDownload, label: 'Fetch', tip: `Consulta el remoto sin tocar tu rama. ${seen}` },
    pull: { icon: ArrowDownToLine, label: 'Pull', tip: `Avanza la rama, solo si no ha divergido. ${follows}${seen}` },
    push: count > 0 ? { icon: ArrowUpFromLine, label: 'Push', tip: `Revisa y publica la rama. ${follows}${seen}` } : { icon: CloudUpload, label: 'Publicar', tip: `${upstream ? `Seguía a ${upstream.name}, que ya no existe aquí.` : 'La rama no sigue a ninguna del remoto.'} Verás dónde irá antes de enviarla. ${seen}` }
  }
  const item = (kind: Exclude<Step, 'diverged'>, label: string, note: string) => {
    const Icon = steps[kind].icon
    return <MenuItem disabled={busy || reasons[kind] !== null} title={reasons[kind] ?? undefined} onSelect={run[kind]}><Icon size={14} className="shrink-0" />{label}<span className="ml-auto pl-5 text-[12px] text-fg-3">{note}</span></MenuItem>
  }
  const menu = (
    <MenuContent align="end">
      {item('fetch', 'Fetch', 'solo consulta')}
      {item('pull', 'Pull', upstream?.behind ? `${formatNumber(upstream.behind)} por traer` : 'si no ha divergido')}
      {item('push', 'Push…', upstream?.ahead ? `${formatNumber(upstream.ahead)} por publicar` : 'con revisión')}
      <MenuItem disabled={upstream === null} onSelect={() => openDialog(tab, { kind: 'sync' })}><Split size={14} className="shrink-0" />Qué llega y qué sale…</MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => void refresh(tab)}><RefreshCw size={14} className="shrink-0" />Releer la carpeta<Keys className="ml-auto pl-5">Ctrl R</Keys></MenuItem>
    </MenuContent>
  )
  if (step === 'diverged') return (
    <Menu>
      <Tip content={`Tu rama y ${upstream!.name} han avanzado por separado: ${plural(upstream!.ahead!, 'commit tuyo', 'commits tuyos')} y ${plural(upstream!.behind!, 'commit remoto', 'commits remotos')}. ${seen}`}>
        <MenuTrigger asChild><Button size="md" className="shrink-0 border-warn/50 px-2.5"><Split size={15} className="text-warn" /><span className={cn(compact && 'sr-only')}>Divergida</span><span className="text-[12px] font-semibold text-warn">↑{formatNumber(upstream!.ahead!)} ↓{formatNumber(upstream!.behind!)}</span><ChevronDown size={13} className="text-fg-3" aria-hidden /></Button></MenuTrigger>
      </Tip>
      {menu}
    </Menu>
  )
  const { icon: Icon, label, tip } = steps[step]
  const reason = reasons[step]
  const off = reason !== null || busy
  return (
    <div className="flex shrink-0 items-center">
      <Tip content={reason ?? tip}>
        <Button size="md" className="rounded-r-none px-2.5" aria-disabled={off} onClick={() => { if (!off) run[step]() }}>
          <Icon size={15} /><span className={cn(compact && 'sr-only')}>{label}</span>
          {count > 0 && <span className="rounded-sm bg-accent/16 px-1 text-[12px] font-semibold text-accent">{formatNumber(count)}</span>}
        </Button>
      </Tip>
      <Menu>
        <MenuTrigger asChild><Button size="icon" aria-label="Más acciones con el remoto" title="Más acciones con el remoto" className="w-6.5 rounded-l-none border-l-0"><ChevronDown size={13} /></Button></MenuTrigger>
        {menu}
      </Menu>
    </div>
  )
}

/** La rama activa. Es la única etiqueta rellena de azul de toda la interfaz: seleccionar o comparar otra no la mueve. */
function HeadButton() {
  const tab = useRepoTab()
  const { head } = useSnapshot()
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
        {head.kind === 'unborn' && <span className="shrink-0 text-[12px] text-fg-3">sin commits</span>}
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
/** Comparar solo tiene pestaña mientras se compara: se empieza desde una rama, arrastrando o con Ctrl 3. */
function Views() {
  const tab = useRepoTab()
  const view = useTab((s) => s.view)
  const { counts } = useSnapshot()
  const comparing = useTab((s) => s.compare !== null)
  const views: { id: View; label: string; keys: string; count?: number; note?: string }[] = [
    { id: 'history', label: 'Historial', keys: 'Ctrl 1' }, { id: 'changes', label: 'Cambios', keys: 'Ctrl 2', count: counts.paths, note: countLabel(counts) }, ...(comparing || view === 'compare' ? [{ id: 'compare' as const, label: 'Comparar', keys: 'Ctrl 3' }] : []), { id: 'tasks', label: 'Tareas', keys: 'Ctrl 4' }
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
          </button>
        </Tip>
      ))}
    </div>
  )
}
