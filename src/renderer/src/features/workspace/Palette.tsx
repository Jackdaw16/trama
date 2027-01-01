import { ArrowDownToLine, ArrowUpFromLine, Archive, Boxes, BrushCleaning, CircleX, Cloud, CloudDownload, Crosshair, FileClock, Group, History as HistoryIcon, NotebookText, FileDiff, FileDown, FolderGit2, Footprints, FolderOpen, FolderTree, GitBranch, GitBranchPlus, GitCommitHorizontal, GitCompareArrows, GitMerge, GitPullRequestArrow, History, LifeBuoy, Link2, ListOrdered, ListTodo, Keyboard, LocateFixed, Moon, Pencil, RefreshCw, ScrollText, Search, Settings2, ShieldCheck, Split, Stethoscope, Tag, TextSearch, Undo, Undo2, UserRound, X, type LucideIcon } from 'lucide-react'
import { Dialog as D } from 'radix-ui'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { ONGOING, PENDING, pendingOf, sequenceOf } from '@/lib/pending'
import { cn, fuzzyScore, normalize, plural, shortOid, stashTitle, visibleName } from '@/lib/utils'
import { activate, closeTab, fetchNow, openFile, openRecent, openRepository, pullNow, refresh, remoteReasons, setPreferences, show, switchBranch, writeBlock } from '@/state/app'
import { headEnd, refEnd, startCompare } from '@/state/compare'
import { pickedCommits, revealCommit } from '@/state/history'
import { openMerge, openPr } from '@/state/integrate'
import { openPatch } from '@/state/parts'
import { selectTask } from '@/state/tasks'
import { activeTab, closeShell, openDialog, openShell, useShell } from '@/state/store'

/** `quiet`: solo aparece al escribir algo que la nombre. */
interface Entry { key: string; quiet?: boolean; icon: LucideIcon; label: string; detail?: string; search?: string; group: string; disabled?: string | null; keys?: string; run: () => void }
const LIMIT = 9

export function Palette() {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // Mientras está abierta no se cambia de pestaña: todo lo que se elija es para este proyecto.
  const [tab] = useState(activeTab)
  const [snapshot] = useState(() => tab?.state.snapshot ?? null)
  const [commits] = useState(() => tab?.history.getState().rows ?? [])
  // El que se está mirando. Fuera del historial no hay ninguno elegido, aunque quede marcado de antes.
  const [selected] = useState(() => (tab?.state.view === 'history' ? tab.history.getState().selected : null))
  const [some] = useState(() => (tab?.state.view === 'history' ? pickedCommits(tab) : []))
  const boot = useShell((s) => s.boot)!
  const tabs = useShell((s) => s.tabs)
  const deferred = useDeferredValue(query.trim())

  const base = useMemo<Entry[]>(() => {
    const out: Entry[] = []
    const add = (e: Entry): void => { out.push(e) }
    if (tab && snapshot) {
      const reasons = remoteReasons(snapshot)
      const dirty = snapshot.files.length > 0 ? 'El árbol tiene cambios' : null
      const head = snapshot.head.kind === 'detached' ? null : snapshot.head.ref
      for (const b of snapshot.branches) if (b.ref !== head) add({ key: b.ref, icon: GitBranch, group: 'Cambiar de rama', label: b.name, detail: b.busyWorktree ? 'en otro worktree' : dirty ? 'Localizar en el historial (hay cambios sin confirmar)' : '', run: () => void (dirty || snapshot.blocked || b.busyWorktree ? revealCommit(tab, b.oid, b.name) : switchBranch(tab, b.ref)) })
      const g = 'Acciones'
      add({ key: 'changes', icon: FileDiff, group: g, label: 'Ver cambios', keys: 'Ctrl 2', run: () => show(tab, 'changes') })
      add({ key: 'history', icon: History, group: g, label: 'Ver historial', keys: 'Ctrl 1', run: () => show(tab, 'history') })
      add({ key: 'tasks', icon: ListTodo, group: g, label: 'Ver tareas', search: 'issues azure boards mis tareas', keys: 'Ctrl 4', run: () => show(tab, 'tasks') })
      if (tab.state.tasks.setup?.space.sources.length) add({ key: 'task-new', icon: ListTodo, group: g, label: 'Nueva tarea…', search: 'issue crear work item', run: () => { show(tab, 'tasks'); openDialog(tab, { kind: 'task-edit', key: null }) } })
      for (const t of tab.state.tasks.list?.rows ?? []) add({ key: `t:${t.key}:${t.sourceId}`, quiet: true, icon: ListTodo, group: 'Tareas', label: `${t.ref} ${t.title}`, detail: t.state, run: () => { show(tab, 'tasks'); selectTask(tab, t.key) } })
      const here = headEnd(snapshot)
      add({ key: 'compare', icon: GitCompareArrows, group: g, label: 'Comparar…', search: 'diferencias pronostico chocaria', keys: 'Ctrl 3', disabled: snapshot.head.kind === 'unborn' ? 'Falta el primer commit' : null, run: () => openDialog(tab, { kind: 'pick', other: here }) })
      if (here) for (const b of snapshot.branches) if (b.ref !== here.end) add({ key: `x-${b.ref}`, quiet: true, icon: GitCompareArrows, group: 'Comparar', label: `Comparar ${b.name} con ${here.label}`, detail: `qué aporta a ${here.label}`, run: () => void startCompare(tab, here, refEnd(b.ref)) })
      const single = snapshot.branches.length + snapshot.remoteBranches.length < 2 ? 'Solo hay una rama' : null
      const offline = snapshot.remotes.length === 0 ? 'Este repositorio no tiene remotos' : null
      const mine = here?.kind === 'branch' ? here : null
      const pending = pendingOf(snapshot.operation)
      if (pending) add({ key: 'abort', icon: CircleX, group: g, label: `${PENDING[pending].abort}…`, search: 'cancelar merge revert', run: () => openDialog(tab, { kind: 'abort' }) })
      const sequence = sequenceOf(snapshot.operation)
      if (sequence) add({ key: 'abort', icon: CircleX, group: g, label: `${ONGOING[sequence].abort}…`, search: 'cancelar rebase cherry-pick revert abort', run: () => openDialog(tab, { kind: 'sequence', action: 'abort' }) })
      add({ key: 'merge', icon: GitMerge, group: g, label: 'Fusionar ramas…', search: 'merge integrar', disabled: snapshot.blocked ?? single, run: () => openDialog(tab, { kind: 'pick', other: null, goal: 'merge' }) })
      add({ key: 'pr', icon: GitPullRequestArrow, group: g, label: 'Crear PR en GitHub…', search: 'pull request', disabled: offline ?? single, run: () => openDialog(tab, { kind: 'pick', other: mine, goal: 'pr' }) })
      // Con la rama escrita, el destino que falta es la activa.
      if (mine) for (const b of [...snapshot.branches, ...snapshot.remoteBranches]) {
        const end = refEnd(b.ref)
        if (end.end === mine.end) continue
        if (!snapshot.blocked) add({ key: `m-${b.ref}`, quiet: true, icon: GitMerge, group: 'Fusionar', label: `Fusionar ${end.label} en ${mine.label}`, detail: 'revisar', run: () => openMerge(tab, { source: end, target: mine }) })
        if (!offline) add({ key: `g-${b.ref}`, quiet: true, icon: GitPullRequestArrow, group: 'Pull request', label: `Crear PR de ${mine.label} hacia ${end.label}`, detail: 'revisar', search: 'pull request', run: () => openPr(tab, { source: mine, target: end }) })
      }
      add({ key: 'new-branch', icon: GitBranchPlus, group: g, label: 'Crear rama', disabled: snapshot.blocked ?? (snapshot.head.kind === 'unborn' ? 'Falta el primer commit' : null), run: () => openDialog(tab, { kind: 'branch', start: null, label: null }) })
      add({ key: 'amend', icon: Pencil, group: g, label: 'Corregir el último commit…', search: 'amend enmendar mensaje cambiar', disabled: snapshot.blocked ?? (snapshot.head.kind !== 'branch' ? 'No hay una rama con commits' : null), run: () => openDialog(tab, { kind: 'amend' }) })
      add({ key: 'uncommit', icon: Undo, group: g, label: 'Deshacer el último commit…', search: 'reset soft mixed quitar uncommit volver atras', disabled: snapshot.blocked ?? (snapshot.head.kind !== 'branch' ? 'No hay una rama con commits' : null), run: () => openDialog(tab, { kind: 'uncommit' }) })
      const chosen = snapshot.head.kind === 'branch' ? (selected ?? snapshot.head.oid) : null
      add({ key: 'rebase', icon: ListOrdered, group: g, label: 'Ordenar mis commits…', search: 'rebase interactivo squash fixup unir dividir reordenar split reword mensaje historia', disabled: snapshot.blocked ?? (snapshot.head.kind !== 'branch' ? 'No hay una rama con commits' : null), run: () => openDialog(tab, { kind: 'rebase' }) })
      if (mine && !snapshot.blocked) for (const b of [...snapshot.branches, ...snapshot.remoteBranches]) { const end = refEnd(b.ref); if (end.end !== mine.end) add({ key: `o-${b.ref}`, quiet: true, icon: ListOrdered, group: 'Rebase', label: `Rehacer ${mine.label} encima de ${end.label}`, detail: 'revisar', search: 'rebase', run: () => openDialog(tab, { kind: 'rebase', onto: b.ref, label: end.label }) }) }
      add({ key: 'revert', icon: Undo2, group: g, label: chosen && selected ? `Revertir ${shortOid(chosen)}…` : 'Revertir el último commit…', search: 'revert commit inverso deshacer publicado', disabled: snapshot.blocked ?? (chosen ? null : 'No hay una rama con commits'), run: () => { if (chosen) openDialog(tab, { kind: 'revert', oid: chosen }) } })
      add({ key: 'clean', icon: BrushCleaning, group: g, label: 'Limpiar ramas…', search: 'borrar eliminar ramas fusionadas delete branch', disabled: snapshot.blocked ?? (snapshot.branches.length < 2 ? 'Solo hay una rama local' : null), run: () => openDialog(tab, { kind: 'clean' }) })
      const at = snapshot.head.kind === 'unborn' ? null : (selected ?? snapshot.head.oid)
      add({ key: 'tag', icon: Tag, group: g, label: at && selected ? `Crear tag en ${shortOid(at)}…` : 'Crear tag…', search: 'etiqueta version release', disabled: snapshot.blocked ?? (at ? null : 'Falta el primer commit'), run: () => { if (at) openDialog(tab, { kind: 'new-tag', oid: at, label: shortOid(at) }) } })
      add({ key: 'tags', icon: Tag, group: g, label: 'Gestionar tags…', search: 'etiquetas publicar eliminar traer remoto', run: () => openDialog(tab, { kind: 'tags' }) })
      if (mine) add({ key: 'rename', icon: Pencil, group: g, label: `Renombrar ${mine.label}…`, search: 'cambiar nombre rama rename', disabled: snapshot.blocked, run: () => openDialog(tab, { kind: 'rename', branch: mine.end }) })
      if (mine) add({ key: 'tracking', icon: Link2, group: g, label: `Seguimiento de ${mine.label}…`, search: 'upstream rama remota seguir set-upstream', disabled: snapshot.blocked ?? offline, run: () => openDialog(tab, { kind: 'tracking', branch: mine.end }) })
      add({ key: 'health', icon: Stethoscope, group: g, label: 'Diagnóstico…', search: 'problemas errores bloqueo index.lock conexion ssh fsck integridad referencia rota salud', run: () => openDialog(tab, { kind: 'health' }) })
      add({ key: 'groups', icon: Group, group: g, label: '¿Es un solo cambio?…', search: 'separar dividir inconexos mezclados grupos', disabled: snapshot.counts.paths === 0 ? 'No hay cambios' : null, run: () => openDialog(tab, { kind: 'groups' }) })
      add({ key: 'operations', icon: HistoryIcon, group: g, label: 'Historial de operaciones…', search: 'deshacer volver atras recuperar descartado que he hecho', run: () => openDialog(tab, { kind: 'operations' }) })
      add({ key: 'moves', icon: Footprints, group: g, label: 'Movimientos…', search: 'reflog registro recuperar rama borrada commit perdido', run: () => openDialog(tab, { kind: 'moves' }) })
      add({ key: 'recovery', icon: LifeBuoy, group: g, label: 'Puntos de recuperación…', search: 'respaldo deshacer version anterior amend', run: () => openDialog(tab, { kind: 'recovery' }) })
      add({ key: 'stash', icon: Archive, group: g, label: 'Guardar en un stash', search: 'apartar cambios', disabled: writeBlock(snapshot) ?? (snapshot.files.length === 0 ? 'No hay cambios' : null), run: () => openDialog(tab, { kind: 'stash' }) })
      for (const s of snapshot.stashes) add({ key: `s-${s.oid}`, quiet: true, icon: Archive, group: 'Stashes', label: stashTitle(s.title), detail: 'ver y aplicar', search: 'stash recuperar', run: () => openDialog(tab, { kind: 'apply-stash', oid: s.oid, title: s.title }) })
      const born = snapshot.head.kind === 'unborn' ? 'Falta el primer commit' : null
      add({ key: 'activity', icon: NotebookText, group: g, label: 'Resumir mi actividad…', search: 'daily semana que he hecho trabajo dias', disabled: born, run: () => openDialog(tab, { kind: 'digest', mode: 'activity' }) })
      add({ key: 'digest', icon: NotebookText, group: g, label: 'Resumir lo que aporta una rama…', search: 'comparar ramas resumen', disabled: born, run: () => openDialog(tab, { kind: 'digest', mode: 'compare' }) })
      add({ key: 'changelog', icon: NotebookText, group: g, label: 'Notas de una versión…', search: 'changelog release cambios entre tags', disabled: born, run: () => openDialog(tab, { kind: 'digest', mode: 'changelog' }) })
      add({ key: 'search', icon: TextSearch, group: g, label: 'Buscar en todo el historial…', search: 'log grep pickaxe contenido autor fecha mensaje commit', disabled: born, run: () => openDialog(tab, { kind: 'search' }) })
      add({ key: 'file-log', icon: FileClock, group: g, label: 'Historial de un archivo…', search: 'blame autoria lineas quien escribio version anterior recuperar follow', disabled: born, run: () => openDialog(tab, { kind: 'pick-file' }) })
      add({ key: 'worktrees', icon: FolderTree, group: g, label: 'Carpetas de este repositorio…', search: 'worktree worktrees otra carpeta agente paralelo', run: () => openDialog(tab, { kind: 'worktrees' }) })
      add({ key: 'worktree-new', icon: FolderTree, group: g, label: 'Abrir una rama en otra carpeta…', search: 'worktree add nueva carpeta', disabled: born, run: () => openDialog(tab, { kind: 'worktree-new', start: null, label: null }) })
      add({ key: 'remotes', icon: Cloud, group: g, label: 'Remotos…', search: 'origin upstream añadir direccion url retirar renombrar prune limpiar', run: () => openDialog(tab, { kind: 'remotes' }) })
      add({ key: 'sync', icon: Split, group: g, label: 'Qué llega y qué sale…', search: 'sincronizar divergencia pull rebase merge entrantes salientes', disabled: snapshot.upstream ? null : 'La rama no sigue a ninguna remota', run: () => openDialog(tab, { kind: 'sync' }) })
      add({ key: 'guards', icon: ShieldCheck, group: g, label: 'Ramas protegidas…', search: 'proteger proteccion patron release', run: () => openDialog(tab, { kind: 'guards' }) })
      add({ key: 'identity', icon: UserRound, group: g, label: 'Identidad y firma…', search: 'autor correo email nombre perfil personal trabajo gpg ssh firmar user', run: () => openDialog(tab, { kind: 'identity' }) })
      add({ key: 'bisect', icon: Crosshair, group: g, label: 'Buscar dónde se rompió…', search: 'bisect regresion culpable pruebas maven dotnet test fallo', disabled: born, run: () => openDialog(tab, { kind: 'bisect' }) })
      add({ key: 'submodules', icon: Boxes, group: g, label: 'Submódulos…', search: 'submodule submodulos init update dentro', disabled: born, run: () => openDialog(tab, { kind: 'inside', view: 'submodules' }) })
      add({ key: 'lfs', icon: Boxes, group: g, label: 'Archivos grandes (Git LFS)…', search: 'lfs punteros descargar binarios', disabled: born, run: () => openDialog(tab, { kind: 'inside', view: 'lfs' }) })
      add({ key: 'folders', icon: Boxes, group: g, label: 'Carpetas en el disco…', search: 'sparse checkout monorepo arbol completo parcial', disabled: born, run: () => openDialog(tab, { kind: 'inside', view: 'folders' }) })
      add({ key: 'patch', icon: FileDown, group: g, label: 'Aplicar un parche…', search: 'patch importar apply diff', disabled: snapshot.blocked, run: () => void openPatch(tab) })
      add({ key: 'copy', icon: GitBranchPlus, group: g, label: some.length > 1 ? `Llevar ${some.length} commits a otra rama…` : at ? `Llevar ${shortOid(some[0] ?? at)} a otra rama…` : 'Llevar commits a otra rama…', search: 'cherry-pick copiar mover', disabled: snapshot.blocked ?? (at ? null : 'Falta el primer commit'), run: () => { if (at) openDialog(tab, { kind: 'copy', oids: some.length > 0 ? some : [at] }) } })
      add({ key: 'fetch', icon: CloudDownload, group: g, label: 'Fetch', search: 'consultar remoto', disabled: reasons.fetch, run: () => void fetchNow(tab) })
      add({ key: 'pull', icon: ArrowDownToLine, group: g, label: 'Pull', search: 'traer avanzar ff fast forward', disabled: reasons.pull, run: () => void pullNow(tab) })
      add({ key: 'push', icon: ArrowUpFromLine, group: g, label: 'Push', search: 'publicar enviar', disabled: reasons.push, run: () => openDialog(tab, { kind: 'push' }) })
      if (snapshot.head.kind === 'branch') { const { oid } = snapshot.head; add({ key: 'head', icon: LocateFixed, group: g, label: 'Volver a HEAD', search: 'ir', run: () => void revealCommit(tab, oid, 'HEAD') }) }
      add({ key: 'refresh', icon: RefreshCw, group: g, label: 'Releer la carpeta', search: 'actualizar refrescar', keys: 'Ctrl R', run: () => void refresh(tab) })
      add({ key: 'close', icon: X, group: g, label: `Cerrar ${snapshot.name}`, search: 'pestaña', keys: 'Ctrl W', run: () => closeTab(tab) })
    }
    for (const t of tabs) if (t !== tab) { const { name, head } = t.state.snapshot; add({ key: `t-${t.id}`, icon: FolderGit2, group: 'Proyectos abiertos', label: name, detail: head.kind === 'detached' ? 'HEAD separado' : head.branch, search: t.path, run: () => activate(t) }) }
    const g = 'Trama'
    add({ key: 'open', icon: FolderOpen, group: g, label: 'Abrir repositorio', keys: 'Ctrl O', run: () => void openRepository() })
    add({ key: 'clone', icon: CloudDownload, group: g, label: 'Clonar repositorio', run: () => openShell({ kind: 'clone' }) })
    add({ key: 'theme', icon: Moon, group: g, label: boot.preferences.theme === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro', search: 'tema', run: () => setPreferences({ theme: boot.preferences.theme === 'dark' ? 'light' : 'dark' }) })
    add({ key: 'log', icon: ScrollText, group: g, label: 'Registro de Git', search: 'ordenes comandos', run: () => openShell({ kind: 'log' }) })
    add({ key: 'settings', icon: Settings2, group: g, label: 'Ajustes', run: () => openShell({ kind: 'settings' }) })
    add({ key: 'shortcuts', icon: Keyboard, group: g, label: 'Atajos de teclado', run: () => openShell({ kind: 'shortcuts' }) })
    for (const r of boot.recents) if (!tabs.some((t) => t.path === r.path)) add({ key: r.id, icon: FolderGit2, group: 'Repositorios recientes', label: r.name, detail: r.path, run: () => void openRecent(r.id) })
    return out
  }, [tab, snapshot, tabs, boot, selected, some])

  const search = useCallback((text: string): Entry[] => {
    if (text === '') return base.filter((e, i) => !e.quiet && (e.group !== 'Cambiar de rama' || i < 6))
    const ranked = base.map((e) => ({ e, score: fuzzyScore(e.search ? `${e.label} ${e.search}` : e.label, text) })).filter((r): r is { e: Entry; score: number } => r.score !== null).sort((a, b) => b.score - a.score)
    const out: Entry[] = []
    const used = new Map<string, number>()
    for (const { e } of ranked) { const n = used.get(e.group) ?? 0; if (n < LIMIT) { used.set(e.group, n + 1); out.push(e) } }
    if (tab && snapshot) {
      const q = normalize(text)
      for (const r of [...snapshot.remoteBranches.map((b) => ({ ...b, label: `${b.remote}/${b.name}`, icon: GitBranch })), ...snapshot.tags.map((t) => ({ ...t, label: t.name, icon: Tag }))].filter((r) => fuzzyScore(r.label, text) !== null).slice(0, LIMIT))
        out.push({ key: `r-${r.ref}`, icon: r.icon, group: 'Localizar', label: r.label, run: () => void revealCommit(tab, r.oid, r.label) })
      for (const f of snapshot.files.filter((f) => normalize(f.path).includes(q)).slice(0, LIMIT))
        out.push({ key: `f-${f.id}`, icon: FileDiff, group: 'Archivos con cambios', label: visibleName(f.path), run: () => { show(tab, 'changes'); openFile(tab, f, f.kind === 'untracked' || f.kind === 'unmerged' || f.worktree !== '.' ? 'worktree' : 'index') } })
      let n = 0
      for (const c of commits) {
        if (n >= LIMIT) break
        if (q.length >= 4 && c.oid.startsWith(q) || q.length >= 3 && normalize(c.subject).includes(q)) { n++; out.push({ key: `c-${c.oid}`, icon: GitCommitHorizontal, group: `Commits cargados (${plural(commits.length, 'leído', 'leídos')})`, label: c.subject || 'Sin asunto', detail: `${shortOid(c.oid)}, ${c.author}`, run: () => void revealCommit(tab, c.oid, shortOid(c.oid)) }) }
      }
    }
    const order = [...new Set(out.map((e) => e.group))]
    return out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
  }, [base, tab, snapshot, commits])
  const results = useMemo(() => search(deferred), [search, deferred])

  const at = Math.min(cursor, results.length - 1)
  useEffect(() => { list.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [at])
  // La lista pintada puede ir un instante por detrás de lo tecleado. Intro actúa sobre lo escrito, nunca sobre lo anterior.
  const current = (): Entry | undefined => (deferred === query.trim() ? results[at] : search(query.trim())[0])
  const choose = (e: Entry | undefined): void => { if (e && !e.disabled) { closeShell(); e.run() } }

  return (
    <D.Root open onOpenChange={(o) => { if (!o) closeShell() }}>
      <D.Portal>
        <D.Overlay className="fade fixed inset-0 z-40 bg-[#05070a80] light:bg-[#1a2a3a40]" />
        <D.Content aria-describedby={undefined} onOpenAutoFocus={(e) => { e.preventDefault(); input.current?.focus() }} className="pop fixed top-[12vh] left-1/2 z-40 flex max-h-[62vh] w-[min(620px,calc(100vw-48px))] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-line-strong bg-raised shadow-pop">
          <D.Title className="sr-only">Buscar o hacer</D.Title>
          <div className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
            <Search size={16} className="text-fg-3" aria-hidden />
            <input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setCursor(0) }} role="combobox" aria-expanded aria-controls="palette" aria-activedescendant={results[at] ? `p-${at}` : undefined} aria-label="Buscar o hacer" placeholder="Rama, archivo, commit o acción" spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((at + 1) % Math.max(1, results.length)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((at - 1 + results.length) % Math.max(1, results.length)) } else if (e.key === 'Enter') { e.preventDefault(); choose(current()) }
              }} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
          </div>
          {/* Una lista sin opciones no es una lista para quien la oye: el aviso va fuera. */}
          {results.length === 0 && <p role="status" className="px-4.5 py-5.5 text-fg-3">Nada coincide con «{query}».</p>}
          <div ref={list} id="palette" role="listbox" aria-label="Resultados" hidden={results.length === 0} className="min-h-0 overflow-y-auto p-1.5">
            {results.map((e, i) => (
              <div key={e.key}>
                {results[i - 1]?.group !== e.group && <div aria-hidden className="px-2.5 pt-2 pb-1 text-[12px] text-fg-3">{e.group}</div>}
                <div id={`p-${i}`} role="option" aria-selected={i === at} data-selected={i === at} aria-disabled={Boolean(e.disabled)} onMouseMove={() => { if (cursor !== i) setCursor(i) }} onClick={() => choose(e)}
                  className={cn('flex h-8.5 items-center gap-2.5 rounded-md px-2.5 data-[selected=true]:bg-hover', e.disabled && 'text-fg-3')}>
                  <e.icon size={15} className="shrink-0 text-fg-3" aria-hidden /><span className="shrink-0 truncate" style={{ maxWidth: '70%' }}>{e.label}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-fg-3">{e.disabled ?? e.detail}</span>{e.keys && <kbd className="font-sans text-[11px] text-fg-3">{e.keys}</kbd>}
                </div>
              </div>
            ))}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
