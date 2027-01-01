import { useEffect, useRef, useState } from 'react'
import { Group, Panel, Separator, type GroupImperativeHandle } from 'react-resizable-panels'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/overlays'
import { ChangesPanel } from '@/features/changes/ChangesPanel'
import { ComparePanel } from '@/features/compare/ComparePanel'
import { CompareView } from '@/features/compare/CompareView'
import { CommitDiff, WorktreeDiff } from '@/features/diff/DiffPane'
import { CommitPanel } from '@/features/history/CommitPanel'
import { HistoryView } from '@/features/history/HistoryView'
import { DEFAULT_LAYOUT } from '@/features/settings/SettingsDialog'
import { call } from '@/lib/api'
import { useKept, useMediaQuery } from '@/lib/hooks'
import { ongoing } from '@/lib/pending'
import { openFocusedMenu, plural, shortOid } from '@/lib/utils'
import { closeTab, cycleTab, handleEvent, openRepository, refresh, reopen, setPreferences, show, undoIndex, verifyPush } from '@/state/app'
import { openCompareFile } from '@/state/compare'
import { openCommitFile } from '@/state/history'
import { TabContext, activeTab, notify, openDialog, openShell, report, shell, useHistory, useRepoTab, useShell, useSnapshot, useTab, type View } from '@/state/store'
import { TaskPanel } from '@/features/tasks/TaskPanel'
import { TasksView } from '@/features/tasks/TasksView'
import { Dialogs } from './Dialogs'
import { Notices } from './Notices'
import { Sidebar } from './Sidebar'
import { TabStrip } from './TabStrip'
import { TopBar } from './TopBar'
import { Welcome } from './Welcome'

const editing = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
const VIEWS: Record<string, View> = { 1: 'history', 2: 'changes', 3: 'compare', 4: 'tasks' }

/** Atajos de la ventana. Los que cambian de proyecto funcionan también con un diálogo suyo abierto. */
function onKey(event: KeyboardEvent): void {
  const tab = activeTab()
  const window = shell().dialog !== null
  const dialog = window || (tab?.state.dialog ?? null) !== null
  if (event.key === 'Escape' && !event.defaultPrevented && !dialog && tab && !editing(event.target)) {
    if (tab.state.view === 'history' && tab.history.getState().file) openCommitFile(tab, null)
    else if (tab.state.view === 'compare' && tab.state.compare?.file) openCompareFile(tab, null)
    else if (tab.state.marked) tab.set({ marked: null })
    return
  }
  if (!editing(event.target) && openFocusedMenu(event, shell().boot?.platform)) return
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return
  const key = event.key.toLowerCase()
  const run = (task: () => void): void => { event.preventDefault(); task() }
  if (key === 'tab') return run(() => { if (!window) cycleTab(event.shiftKey ? -1 : 1) })
  if (key === 'w') return run(() => { if (!window && tab) closeTab(tab) })
  // Ctrl+R nunca debe recargar la ventana, haya o no un campo activo.
  if (key === 'r') return run(() => { if (tab && !dialog) void refresh(tab) })
  if (key === 'k' && !dialog) return run(() => openShell({ kind: 'palette' }))
  if (dialog) return
  if (VIEWS[key] && tab) return run(() => show(tab, VIEWS[key]!))
  if (editing(event.target)) return
  if (key === 'o') run(() => void openRepository())
  else if (key === 'z' && !event.shiftKey && tab?.state.undo) run(() => void undoIndex(tab))
}

export function App() {
  const boot = useShell((s) => s.boot)
  const active = useShell((s) => s.active)
  const narrow = useMediaQuery('(max-width: 1149px)')
  useEffect(() => {
    const stop = window.trama.onEvent(handleEvent)
    call('bootstrap').then((b) => {
      document.documentElement.dataset['theme'] = b.preferences.theme
      useShell.setState({ boot: b })
      if (b.preferencesRecovered) notify(null, { tone: 'warn', title: 'Las preferencias estaban dañadas. Se han restaurado y se ha guardado una copia.' })
    }, (e: unknown) => report(null, e))
    window.addEventListener('keydown', onKey)
    return () => { stop(); window.removeEventListener('keydown', onKey) }
  }, [])
  // El visor de diferencias es pesado: se carga cuando la ventana ya está pintada y ociosa.
  useEffect(() => { const id = requestIdleCallback(() => void import('@/features/diff/PatchView'), { timeout: 1500 }); return () => cancelIdleCallback(id) }, [])

  if (!boot) return null
  // Solo se monta el proyecto a la vista. Los demás son datos en memoria: ni ventanas, ni DOM, ni procesos.
  const tab = active === null ? null : activeTab()
  return (
    <TooltipProvider delayDuration={450} skipDelayDuration={150}>
      {tab ? (
        <div className="flex h-full flex-col">
          <TabStrip narrow={narrow} />
          <TabContext value={tab}><Workspace key={tab.id} narrow={narrow} /></TabContext>
        </div>
      ) : <Welcome git={boot.git} />}
      <Dialogs />
      <Notices />
    </TooltipProvider>
  )
}

function Workspace({ narrow }: { narrow: boolean }) {
  const tab = useRepoTab()
  const { name, blocked, head, operation, counts, broken: refs } = useSnapshot()
  const pending = ongoing(operation)
  const [known, setKnown] = useKept('broken', '')
  const broken = refs.map((b) => b.ref).join()
  const view = useTab((s) => s.view)
  const lost = useTab((s) => s.lost)
  const uncertain = useTab((s) => s.uncertain)
  const asking = useTab((s) => s.transport?.kind === 'verify')
  const commitFile = useHistory((s) => s.file)
  // Se abre en una vista y vale para ella: al pasar a otra, por ejemplo a un conflicto recién aparecido, no la tapa.
  const [drawer, setDrawer] = useKept<typeof view | null>('drawer', null)
  useEffect(() => { if (drawer !== null && drawer !== view) setDrawer(null) }, [drawer, view, setDrawer])
  const [initial] = useState(() => shell().boot!.preferences.layout)
  const group = useRef<GroupImperativeHandle>(null)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { document.title = `${name} · Trama`; return () => { document.title = 'Trama' } }, [name])
  useEffect(() => {
    const reset = (): void => {
      const width = root.current?.clientWidth ?? window.innerWidth
      const details = (DEFAULT_LAYOUT.details / width) * 100
      const sidebar = narrow ? 0 : (DEFAULT_LAYOUT.sidebar / width) * 100
      group.current?.setLayout(narrow ? { center: 100 - details, details } : { sidebar, center: 100 - details - sidebar, details })
    }
    window.addEventListener('trama:reset-layout', reset)
    return () => window.removeEventListener('trama:reset-layout', reset)
  }, [narrow])

  const open = drawer === view && narrow
  const replaced = lost?.code === 'REPO_REPLACED'
  return (
    <div ref={root} id="workspace" role="tabpanel" aria-labelledby={`repo-${tab.id}`} className="flex min-h-0 flex-1 flex-col">
      <TopBar narrow={narrow} sidebarOpen={open} onToggleSidebar={() => setDrawer(open ? null : view)} />
      {lost ? <Banner text={lost.message} action={replaced ? { label: 'Cerrar y volver a abrir', run: () => void reopen(tab) } : { label: 'Reintentar', run: () => void refresh(tab) }} />
        // En Cambios la operación ya se cuenta junto al botón de terminarla: repetirlo arriba no añade nada.
        : blocked && pending ? view !== 'changes' && <Banner text={`${pending.name} en curso · ${counts.conflicts > 0 ? plural(counts.conflicts, 'conflicto', 'conflictos') : 'Sin conflictos'}. Sigue en Cambios: ahí se termina o se aborta.`} action={{ label: 'Ir a Cambios', run: () => show(tab, 'changes') }} />
          : blocked ? <Banner text={blocked} />
          : head.kind === 'detached' && <Banner text="HEAD está separado de cualquier rama. Puedes mirar; para escribir, crea una rama aquí." action={{ label: 'Crear rama…', run: () => openDialog(tab, { kind: 'branch', start: null, label: null }) }} />}
      {uncertain && (
        <Banner text={`No se sabe si el envío de ${uncertain.branch} (${shortOid(uncertain.oid)}) llegó a ${uncertain.remote}. Trama no lo ha repetido.`} busy={asking}
          action={{ label: asking ? 'Comprobando…' : 'Comprobar en el destino', run: () => void verifyPush(tab) }} dismiss={() => tab.set({ uncertain: null })} />
      )}
      {broken !== '' && broken !== known && <Banner text={refs.length === 1 ? `La referencia ${refs[0]!.ref} está rota. El historial se enseña sin ella.` : `Hay ${refs.length} referencias rotas. El historial se enseña sin ellas.`} action={{ label: 'Ver diagnóstico', run: () => openDialog(tab, { kind: 'health' }) }} dismiss={() => setKnown(broken)} />}
      <div className="relative min-h-0 flex-1">
        {open && (
          <div className="fade absolute inset-0 z-20 bg-[#05070a66]" onMouseDown={(e) => { if (e.target === e.currentTarget) setDrawer(null) }} onKeyDown={(e) => { if (e.key === 'Escape') setDrawer(null) }}>
            <div className="h-full w-65 border-r border-line-strong shadow-pop"><Sidebar onNavigate={() => setDrawer(null)} /></div>
          </div>
        )}
        <Group key={narrow ? 'narrow' : 'wide'} groupRef={group} orientation="horizontal" className="h-full"
          onLayoutChanged={(layout) => {
            const width = root.current?.clientWidth ?? window.innerWidth
            const px = (id: string): number | null => (layout[id] === undefined ? null : Math.round((layout[id] * width) / 100))
            const saved = shell().boot!.preferences.layout
            const next = { sidebar: px('sidebar') ?? saved.sidebar, details: px('details') ?? saved.details }
            if (Math.abs(next.sidebar - saved.sidebar) > 2 || Math.abs(next.details - saved.details) > 2) setPreferences({ layout: next })
          }}>
          {!narrow && <><Panel id="sidebar" defaultSize={initial.sidebar} minSize={160} maxSize={420} groupResizeBehavior="preserve-pixel-size"><Sidebar /></Panel><Separator /></>}
          <Panel id="center" minSize={380}>
            <main id="panel-center" role="tabpanel" aria-labelledby={`tab-${view}`} className="h-full bg-panel">
              {view === 'changes' ? <WorktreeDiff /> : view === 'compare' ? <CompareView /> : view === 'tasks' ? <TasksView /> : commitFile ? <CommitDiff path={commitFile} /> : <HistoryView wide={!narrow} />}
            </main>
          </Panel>
          <Separator />
          <Panel id="details" defaultSize={initial.details} minSize={280} maxSize={560} groupResizeBehavior="preserve-pixel-size">
            {view === 'changes' ? <ChangesPanel /> : view === 'compare' ? <ComparePanel /> : view === 'tasks' ? <TaskPanel /> : <CommitPanel />}
          </Panel>
        </Group>
      </div>
      <StatusBar />
    </div>
  )
}

function Banner({ text, action, busy = false, dismiss }: { text: string; action?: { label: string; run: () => void }; busy?: boolean; dismiss?: () => void }) {
  return (
    <div role="status" className="flex min-h-9 shrink-0 items-center gap-2 border-b border-warn/35 bg-warn/12 px-3 py-1.5">
      <p className="min-w-0 flex-1 text-pretty">{text}</p>
      {action && <Button size="sm" disabled={busy} onClick={action.run}>{action.label}</Button>}
      {dismiss && <Button size="sm" variant="ghost" onClick={dismiss}>Descartar</Button>}
    </div>
  )
}

/** Franja inferior, solo si este clon no es uno corriente: lo que no se ve en él puede existir en otro sitio. */
function StatusBar() {
  const { shallow, partialClone, linkedWorktree } = useSnapshot()
  const limits = [shallow && 'Clon poco profundo: falta historial antiguo', partialClone && 'Clon parcial: faltan contenidos que Git descarga al pedirlos', linkedWorktree && 'Worktree enlazado: comparte ramas y stashes con otra carpeta'].filter(Boolean)
  if (limits.length === 0) return null
  return <footer className="flex h-6 shrink-0 items-center border-t bg-base px-3 text-[12px] text-warn"><span className="truncate">{limits.join('. ')}.</span></footer>
}
