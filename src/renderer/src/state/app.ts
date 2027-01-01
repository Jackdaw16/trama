import type { AppEvent, DiffSide, FileRow, IndexChange, OpenOutcome, PreferencesPatch, RepoSnapshot } from '../../../shared/types'
import { call, operationId, toInfo } from '@/lib/api'
import { pendingOf } from '@/lib/pending'
import { formatNumber, plural } from '@/lib/utils'
import { commitEnd, resumeCompare, startCompare } from './compare'
import { resumeDetails, revealCommit, syncHistory } from './history'
import {
  blankHistory,
  RepoTab, activeTab, closeDialog, closeShell, findTab, isActive, notify, openDialog, openShell, report, setProposalPhase, shell, useShell, useTab,
  type Away, type Draft, type Publish, type TabState, type Transport, type TransportKind, type View
} from './store'

// ── Preferencias ───────────────────────────────────────────────────────────
export function setPreferences(patch: PreferencesPatch): void {
  const { folds, ...rest } = patch
  useShell.setState((s) => (s.boot ? { boot: { ...s.boot, preferences: { ...s.boot.preferences, ...rest, ...(folds ? { folds: { ...s.boot.preferences.folds, [folds.path]: folds.state } } : {}) } } } : {}))
  if (patch.theme) document.documentElement.dataset['theme'] = patch.theme
  void call('setPreferences', patch).catch((e: unknown) => report(activeTab(), e))
}
const updateBoot = async (): Promise<void> => {
  const boot = await call('bootstrap').catch(() => null)
  if (boot) useShell.setState({ boot })
}

// ── Borradores ─────────────────────────────────────────────────────────────
const EMPTY: Draft = { subject: '', body: '' }
const written = (d: Draft): boolean => d.subject.trim() !== '' || d.body.trim() !== ''
/** El borrador es de la rama en la que se empezó a escribir. */
export const draftKey = (s: RepoSnapshot): string => (s.head.kind === 'detached' ? `@${s.head.oid}` : s.head.ref)
export const draftOf = (s: TabState): Draft => s.drafts[draftKey(s.snapshot)] ?? EMPTY
export const useDraft = (): Draft => useTab(draftOf)
export function setDraft(tab: RepoTab, patch: Partial<Draft>, key = draftKey(tab.state.snapshot)): void {
  tab.set((s) => ({ drafts: { ...s.drafts, [key]: { ...(s.drafts[key] ?? EMPTY), ...patch } } }))
}
/** Borradores de otras ramas que siguen esperando. */
export const otherDrafts = (s: TabState): { key: string; label: string; draft: Draft }[] =>
  Object.entries(s.drafts).filter(([key, d]) => key !== draftKey(s.snapshot) && written(d)).map(([key, draft]) => ({ key, draft, label: key.startsWith('@') ? `HEAD en ${key.slice(1, 9)}` : key.replace('refs/heads/', '') }))
export const hasDrafts = (tab: RepoTab): boolean => Object.values(tab.state.drafts).some(written) || (tab.state.mergeMessage ?? '').trim() !== ''

/** Lo escrito para una tarea y no enviado. Vive en memoria, como los mensajes de commit. */
export const hasTaskDrafts = (tab: RepoTab): boolean => Object.values(tab.state.tasks.drafts).some((d) => d && (d.title.trim() !== '' || d.body.trim() !== ''))

// ── Archivos ───────────────────────────────────────────────────────────────
export const isStaged = (f: FileRow): boolean => f.kind !== 'untracked' && f.kind !== 'unmerged' && f.index !== '.'
export const isUnstaged = (f: FileRow): boolean => f.kind === 'untracked' || f.kind === 'unmerged' || f.worktree !== '.'
export const stagedRows = (s: RepoSnapshot): FileRow[] => s.files.filter(isStaged)
export const unstagedRows = (s: RepoSnapshot): FileRow[] => s.files.filter(isUnstaged)
const inSide = (f: FileRow, side: DiffSide): boolean => (side === 'index' ? isStaged(f) : isUnstaged(f))
export const openFile = (tab: RepoTab, row: Pick<FileRow, 'id' | 'path'>, side: DiffSide): void => tab.set({ file: { fileId: row.id, side, path: row.path } })

/**
 * Mantiene abierta la selección si sigue existiendo. Si el archivo cambió de lista, la sigue; si su registro es otro
 * (un archivo nuevo ya preparado), lo encuentra por la ruta y prefiere la misma lista.
 */
export function keepSelection(file: TabState['file'], snapshot: RepoSnapshot): TabState['file'] {
  if (file) {
    const same = snapshot.files.find((f) => f.id === file.fileId)
    if (same && inSide(same, file.side)) return file
    const other: DiffSide = file.side === 'index' ? 'worktree' : 'index'
    for (const side of [file.side, other]) {
      const row = snapshot.files.find((f) => f.path === file.path && inSide(f, side))
      if (row) return { fileId: row.id, side, path: row.path }
    }
  }
  const first = unstagedRows(snapshot)[0]
  if (first) return { fileId: first.id, side: 'worktree', path: first.path }
  const staged = stagedRows(snapshot)[0]
  return staged ? { fileId: staged.id, side: 'index', path: staged.path } : null
}

export function receiveSnapshot(tab: RepoTab, snapshot: RepoSnapshot): void {
  tab.set((s) => {
    if (s.snapshot.generation > snapshot.generation || (s.snapshot.generation === snapshot.generation && s.file !== null)) return s.lost ? { lost: null } : {}
    // Al acabar o abortar, lo que se había decidido para ella deja de tener sentido.
    const merging = pendingOf(snapshot.operation) !== null || snapshot.counts.conflicts > 0
    return { snapshot, lost: null, file: keepSelection(s.file, snapshot), ...(merging ? {} : { resolutions: {}, marks: {}, mergeMessage: null }) }
  })
  if (isActive(tab)) void syncHistory(tab)
}

// ── Pestañas ───────────────────────────────────────────────────────────────
const picture = (s: RepoSnapshot, where: string): Away => ({
  oid: s.head.kind === 'unborn' ? null : s.head.oid, branch: s.head.kind === 'detached' ? null : s.head.branch, where,
  // `indexKey` depende de HEAD: con un commit ajeno, todos los archivos parecerían otros.
  files: new Map(s.files.map((f) => [`${f.kind === 'untracked' ? '?' : '='}${f.path}`, `${f.index}${f.worktree}${f.worktreeKey}`]))
})

/** Pone una pestaña a la vista. Las demás se quedan como están, sin sondear ni mantener procesos. */
export function activate(tab: RepoTab | null): void {
  const before = activeTab()
  if (before === tab) return
  before?.set((s) => ({ away: picture(s.snapshot, tab?.state.snapshot.name ?? 'otra pestaña') }))
  useShell.setState({ active: tab?.id ?? null })
  void call('activateRepository', tab?.id ?? null).catch((e: unknown) => report(tab, e))
  if (!tab) return
  tab.set({ unseen: null })
  void syncHistory(tab)
  void revalidate(tab)
  resumeDetails(tab)
  resumeCompare(tab)
}
async function revalidate(tab: RepoTab): Promise<void> {
  const { away } = tab.state
  try {
    receiveSnapshot(tab, await call('refresh', tab.id))
  } catch {
    // El sondeo avisa si la carpeta ya no está o es otra.
    return
  }
  if (!away || !isActive(tab)) return
  tab.set({ away: null })
  tellWhatChanged(tab, away)
}

/** «Qué ha pasado aquí mientras no miraba»: lo que otro programa hizo en el proyecto, con un clic para verlo. */
function tellWhatChanged(tab: RepoTab, away: Away): void {
  const now = picture(tab.state.snapshot, '')
  const parts: string[] = []
  let action: { label: string; run: () => void } | undefined
  if (now.branch !== away.branch) parts.push(now.branch ? `la rama es ahora ${now.branch}` : 'HEAD se ha separado de la rama')
  if (now.oid !== away.oid && now.oid && away.oid) {
    const [from, to] = [away.oid, now.oid]
    if (now.branch === away.branch) parts.push(`${now.branch ?? 'HEAD'} se ha movido`)
    action = { label: 'Ver qué ha entrado', run: () => void startCompare(tab, commitEnd(from), commitEnd(to)) }
  }
  let files = 0
  // Si HEAD se ha movido, los que ya no están se habrán confirmado: eso ya lo dice el movimiento.
  for (const key of new Set([...now.files.keys(), ...(now.oid === away.oid ? away.files.keys() : [])])) if (now.files.get(key) !== away.files.get(key)) files++
  if (files > 0) parts.push(files === 1 ? 'un archivo es distinto' : `${formatNumber(files)} archivos son distintos`)
  if (parts.length > 0) notify(tab, { tone: 'ok', title: `Mientras estabas en ${away.where}, ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}` : parts[0]}.`, ...(action ? { action } : {}) })
}
/** Una operación propia que termina en segundo plano no es una novedad ajena. */
const settleAway = (tab: RepoTab): void => { if (!isActive(tab)) tab.set((s) => (s.away ? { away: picture(s.snapshot, s.away.where) } : {})) }

export function cycleTab(step: 1 | -1): void {
  const { tabs, active } = shell()
  if (tabs.length < 2) return
  const at = tabs.findIndex((t) => t.id === active)
  activate(tabs[(at + step + tabs.length) % tabs.length]!)
}
export function moveTab(id: string, to: number): void {
  useShell.setState((s) => {
    const tab = s.tabs.find((t) => t.id === id)
    if (!tab) return {}
    const rest = s.tabs.filter((t) => t !== tab)
    return { tabs: [...rest.slice(0, to), tab, ...rest.slice(to)] }
  })
}

/** Qué se perdería al cerrar una pestaña. */
function pending(tab: RepoTab): string[] {
  const { transport: moving, busy, uncertain } = tab.state
  return [
    moving && (moving.kind === 'pr' ? 'Se está creando una PR en GitHub: si se corta, no sabrás si ha quedado creada.' : moving.kind === 'push' ? 'Hay un envío en marcha: si se corta, no sabrás si el remoto lo recibió.' : 'Hay una operación con el remoto en marcha.'),
    busy && !moving && `Hay una escritura en marcha (${busy.toLowerCase()}). Git la terminará, pero no verás el resultado.`,
    uncertain && `No se sabe si el envío de ${uncertain.branch} llegó. Al cerrar se pierde lo necesario para comprobarlo.`,
    Object.values(tab.state.resolutions).some((r) => r?.picks.some(Boolean)) && 'Tienes tramos de un conflicto decididos y sin guardar en el disco.',
    tab.state.tasks.writing && 'Se está escribiendo en una tarea: si se corta, no sabrás si ha llegado.',
    hasTaskDrafts(tab) && 'Tienes una tarea o un comentario a medio escribir.',
    hasDrafts(tab) && 'Tienes un mensaje de commit sin usar. Los borradores solo se guardan mientras la pestaña está abierta.'
  ].filter((x): x is string => Boolean(x))
}
export function closeTab(tab: RepoTab): void {
  const reasons = pending(tab)
  if (reasons.length === 0) { dropTab(tab); return }
  openShell({ kind: 'confirm', title: `¿Cerrar ${tab.state.snapshot.name}?`, body: reasons.join(' '), confirm: hasDrafts(tab) ? 'Cerrar y perderlo' : 'Cerrar igualmente', danger: true, run: () => dropTab(tab) })
}
export function dropTab(tab: RepoTab): void {
  const { tabs, active } = shell()
  if (!tabs.includes(tab)) return
  if (tab.state.transport) void call('cancelOperation', tab.state.transport.id).catch(() => undefined)
  for (const op of [tab.state.tasks.op, tab.state.tasks.detailOp]) if (op) void call('cancelOperation', op).catch(() => undefined)
  tab.reading++
  const at = tabs.indexOf(tab)
  const rest = tabs.filter((t) => t !== tab)
  useShell.setState({ tabs: rest })
  // Cerrar la última lleva a la bienvenida, con los recientes a mano.
  if (active === tab.id) { useShell.setState({ active: null }); activate(rest[at] ?? rest[at - 1] ?? null) }
  if (rest.length === 0) void call('activateRepository', null).catch(() => undefined)
  void call('closeRepository', tab.id).catch(() => undefined)
  // Ya desmontada: miles de filas del historial y el último diff no esperan a que el siguiente repintado suelte la pestaña.
  setTimeout(() => { tab.memory.clear(); tab.history.setState(blankHistory(), true) })
}

export function requestClose(): void {
  const all = shell().tabs.flatMap((t) => pending(t).map((why) => ({ name: t.state.snapshot.name, why })))
  if (shell().transport) all.push({ name: 'Clonar', why: 'Hay un clon en marcha.' })
  if (all.length === 0) { void call('allowClose'); return }
  const drafts = shell().tabs.filter(hasDrafts)
  const only = drafts.length === all.length
  openShell({
    kind: 'confirm', danger: true,
    title: only ? (drafts.length === 1 ? '¿Cerrar con un mensaje a medias?' : `¿Cerrar con ${drafts.length} mensajes a medias?`) : 'Hay algo sin terminar',
    body: only ? 'Los borradores solo se guardan mientras Trama está abierta.' : 'Si cierras ahora, esto se queda a medias o no verás cómo acaba.',
    files: all.map((a) => `${a.name}: ${a.why}`), confirm: only ? 'Cerrar y perderlo' : 'Cerrar igualmente', run: () => void call('allowClose')
  })
}

export function handleEvent(event: AppEvent): void {
  if (event.type === 'snapshot') { const tab = findTab(event.snapshot.repoId); if (tab) receiveSnapshot(tab, event.snapshot) }
  else if (event.type === 'repo-lost') findTab(event.repoId)?.set({ lost: event.error })
  else if (event.type === 'progress') {
    const progress = { phase: event.phase, percent: event.percent }
    if (shell().transport?.id === event.operationId) useShell.setState((s) => ({ transport: s.transport && { ...s.transport, ...progress } }))
    else shell().tabs.find((t) => t.state.transport?.id === event.operationId)?.set((s) => ({ transport: s.transport && { ...s.transport, ...progress } }))
    for (const tab of shell().tabs) setProposalPhase(tab, event.operationId, event.phase)
  } else if (event.type === 'close-requested') requestClose()
}

// ── Abrir ──────────────────────────────────────────────────────────────────
export async function applyOutcome(outcome: OpenOutcome): Promise<void> {
  if (outcome.status === 'cancelled') return
  if (outcome.status === 'trust') {
    const { status: _status, ...request } = outcome
    openShell({ kind: 'trust', ...request })
    return
  }
  closeShell()
  // La misma raíz física ya abierta: se va a su pestaña, no se abre otra.
  let tab = findTab(outcome.snapshot.repoId)
  if (tab) receiveSnapshot(tab, outcome.snapshot)
  else {
    tab = new RepoTab(outcome.snapshot)
    tab.set((s) => ({ file: keepSelection(null, s.snapshot) }))
    const added = tab
    useShell.setState((s) => ({ tabs: [...s.tabs, added] }))
  }
  activate(tab)
  await updateBoot()
}
async function opening(task: () => Promise<OpenOutcome>): Promise<void> {
  if (shell().opening) return
  useShell.setState({ opening: true })
  try { await applyOutcome(await task()) } catch (error) { report(activeTab(), error) } finally { useShell.setState({ opening: false }) }
}
export const openRepository = (): Promise<void> => opening(() => call('chooseRepository'))
export const openRecent = (id: string): Promise<void> => opening(() => call('openRecent', id))
/** La carpeta de esta pestaña es ahora otra: se cierra y se vuelve a pedir confianza. */
export async function reopen(tab: RepoTab): Promise<void> {
  const recent = shell().boot?.recents.find((r) => r.path === tab.path)
  dropTab(tab)
  if (recent) await openRecent(recent.id)
}

// ── Acciones de un proyecto ────────────────────────────────────────────────
/** Cuenta un fallo. Si hay un commit que mirar antes de seguir, lleva hasta él. */
export function explain(tab: RepoTab, error: unknown): void {
  const { commit, message, detail } = toInfo(error)
  if (!commit) { report(tab, error); return }
  notify(tab, {
    tone: 'error', title: message, ...(detail ? { detail } : {}),
    action: { label: 'Ver en el historial', run: () => void revealCommit(tab, commit, commit.slice(0, 8)).then((found) => { if (!found) notify(tab, { tone: 'warn', sticky: true, title: 'No se ha encontrado ese commit en el historial. Si ninguna rama lo contiene, Git lo conserva un tiempo.', detail: `git show ${commit}` }) }) }
  })
}
/** Ejecuta una escritura local con exclusión en su pestaña. Los errores se muestran en ella, no se lanzan. */
export async function act<T>(tab: RepoTab, label: string, task: () => Promise<T>): Promise<T | undefined> {
  const { busy } = tab.state
  if (busy) {
    // La misma orden otra vez es un doble clic. Cualquier otra se ha pedido a propósito, quizá confirmando un diálogo que
    // ya se ha cerrado: si no se hace, hay que decirlo. No se deja en cola, porque se haría sobre algo que aún no se ha visto.
    if (busy !== label) notify(tab, { tone: 'warn', title: `No se ha hecho: «${busy}» sigue en marcha. Repite cuando termine.` })
    return undefined
  }
  tab.set({ busy: label })
  try {
    return await task()
  } catch (error) {
    explain(tab, error)
    return undefined
  } finally {
    tab.set({ busy: null })
    settleAway(tab)
    if (again.delete(tab)) void refresh(tab)
  }
}
const again = new WeakSet<RepoTab>()
/**
 * Relee el proyecto. Si se pide con algo en marcha, se hace en cuanto termina: lo que se lee mientras otro programa aún
 * escribe puede quedar a medias, y perder la pulsación dejaba esa lista en pantalla. Solo lee, así que puede esperar.
 */
export async function refresh(tab: RepoTab): Promise<unknown> {
  if (tab.state.busy) { again.add(tab); return undefined }
  return act(tab, 'Actualizando', async () => { receiveSnapshot(tab, await call('refresh', tab.id)) })
}

export function afterIndex(tab: RepoTab, change: IndexChange): void {
  tab.set({ undo: change.undo })
  if (change.review.length > 0) {
    notify(tab, { tone: 'warn', sticky: true, title: 'Otro programa ha cambiado el índice a la vez. Su versión se ha respetado; revisa esto antes de confirmar.', detail: change.review.slice(0, 20).map((p) => (change.gone?.includes(p) ? `${p}  (eliminación preparada)` : p)).join('\n') })
    return
  }
  const { undo, replaced } = change
  const note = replaced.length === 0 ? '' : replaced.length === 1 ? '. Sustituye a la eliminación que estaba preparada' : `. ${replaced.length} sustituyen a eliminaciones preparadas`
  if (undo) notify(tab, { tone: 'ok', title: `${undo.label}${note}`, action: { label: 'Deshacer', run: () => void undoIndex(tab) } })
  else if (note) notify(tab, { tone: 'ok', title: `Preparado${note}` })
}
export async function undoIndex(tab: RepoTab): Promise<void> {
  const { undo } = tab.state
  if (!undo) return
  tab.set((s) => ({ undo: null, notices: s.notices.filter((n) => !n.title.startsWith(undo.label)) }))
  await act(tab, 'Deshaciendo', async () => {
    const { review } = await call('undoIndex', tab.context, undo.id)
    if (review.length > 0) notify(tab, { tone: 'warn', title: 'Deshecho, pero otro programa ha cambiado el índice a la vez. Revísalo.', detail: review.slice(0, 20).join('\n') })
    else notify(tab, { tone: 'ok', title: 'El índice vuelve a estar como antes' })
  })
}

type Direction = 'stage' | 'unstage'
/** Prepara o retira una lista congelada de archivos. Si pisa una versión preparada, pregunta antes. */
export async function moveFiles(tab: RepoTab, direction: Direction, fileIds: string[], confirmed = false): Promise<void> {
  const ids = [...fileIds]
  if (ids.length === 0) return
  const next = neighbour(tab, direction, ids)
  await act(tab, direction === 'stage' ? 'Preparando' : 'Retirando', async () => {
    try {
      afterIndex(tab, await call(direction, tab.context, ids, confirmed))
      const { file, snapshot } = tab.state
      const row = next && snapshot.files.find((f) => f.id === next.fileId)
      // Si el archivo abierto ha salido de su lista, se sigue con el de al lado: preparar varios seguidos no obliga a buscarlos.
      if (next && row && inSide(row, next.side) && file?.side !== next.side) tab.set({ file: next })
    } catch (error) {
      const info = toInfo(error)
      if (info.code !== 'OVERWRITES_STAGED') throw error
      openDialog(tab, {
        kind: 'confirm',
        title: direction === 'stage' ? 'Se sustituirá la versión preparada' : 'Se retirará la versión preparada',
        body: `${info.message} El archivo en disco no cambia, y podrás deshacerlo mientras no toques nada más.`,
        files: info.detail?.split('\n') ?? [],
        confirm: direction === 'stage' ? 'Preparar la del disco' : 'Retirar del índice',
        run: () => void moveFiles(tab, direction, ids, true)
      })
    }
  })
}
function neighbour(tab: RepoTab, direction: Direction, ids: string[]): TabState['file'] {
  const { file, snapshot } = tab.state
  const side: DiffSide = direction === 'stage' ? 'worktree' : 'index'
  if (!file || file.side !== side || !ids.includes(file.fileId)) return null
  const rows = side === 'worktree' ? unstagedRows(snapshot) : stagedRows(snapshot)
  const at = rows.findIndex((r) => r.id === file.fileId)
  const row = rows.slice(at + 1).find((r) => !ids.includes(r.id)) ?? rows.slice(0, at).findLast((r) => !ids.includes(r.id))
  return row ? { fileId: row.id, side, path: row.path } : null
}
export async function moveHunks(tab: RepoTab, direction: Direction, patchId: string, hunks: number[]): Promise<void> {
  await act(tab, direction === 'stage' ? 'Preparando' : 'Retirando', async () => {
    tab.set({ picked: null })
    afterIndex(tab, await call(direction === 'stage' ? 'stageHunks' : 'unstageHunks', tab.context, patchId, hunks))
  })
}

export async function switchBranch(tab: RepoTab, ref: string): Promise<void> {
  await act(tab, 'Cambiando de rama', async () => {
    const { name } = await call('switchBranch', tab.context, ref)
    notify(tab, { tone: 'ok', title: `Ahora estás en ${name}` })
  })
}

// ── Remotos ────────────────────────────────────────────────────────────────
/** Operación con progreso y cancelación. Sin pestaña solo se clona. */
export async function runTransport<T>(tab: RepoTab | null, kind: TransportKind, phase: string, task: (id: string) => Promise<T>): Promise<T | undefined> {
  const now = (): Transport | null => (tab ? tab.state.transport : shell().transport)
  const put = (transport: Transport | null): void => { if (tab) tab.set({ transport }); else useShell.setState({ transport }) }
  if (now()) return undefined
  const id = operationId(kind)
  put({ id, kind, phase, percent: null })
  try {
    return await task(id)
  } finally {
    put(null)
    if (tab) settleAway(tab)
  }
}
export const cancelTransport = (transport: Transport | null): void => { if (transport) void call('cancelOperation', transport.id).catch(() => undefined) }

export async function fetchNow(tab: RepoTab, name?: string): Promise<void> {
  const { snapshot } = tab.state
  const remote = name ?? (snapshot.upstream?.remote && snapshot.upstream.remote !== '.' ? snapshot.upstream.remote : (snapshot.remotes.find((r) => r.name === 'origin') ?? snapshot.remotes[0])?.name)
  if (!remote) return
  try {
    const result = await runTransport(tab, 'fetch', `Consultando ${remote}`, (id) => call('fetchRemote', tab.context, remote, id))
    if (result) notify(tab, { tone: 'ok', title: result.updated === 0 ? `${remote} no tiene novedades` : `${plural(result.updated, 'rama actualizada', 'ramas actualizadas')} desde ${remote}` })
  } catch (error) {
    report(tab, error)
  }
}
export async function pullNow(tab: RepoTab): Promise<void> {
  try {
    const result = await runTransport(tab, 'pull', 'Consultando el remoto', (id) => call('pullFF', tab.context, id))
    if (result) notify(tab, { tone: 'ok', title: `Rama avanzada ${plural(result.commits, 'commit', 'commits')}`, action: { label: 'Ver qué ha entrado', run: () => void startCompare(tab, commitEnd(result.from), commitEnd(result.to)) } })
  } catch (error) {
    const info = toInfo(error)
    if (info.code === 'UP_TO_DATE') notify(tab, { tone: 'ok', title: info.message })
    // No hay nada roto: hay que elegir cómo se juntan, y para eso se enseñan los dos lados.
    else if (info.code === 'DIVERGED') openDialog(tab, { kind: 'sync' })
    else explain(tab, error)
  }
}

/** Prepara un envío para revisarlo. Cada plan sirve para una sola confirmación. */
export async function planPush(tab: RepoTab, remote: string | null, publish: Publish | null = null): Promise<void> {
  const flow = { remote: publish?.remote ?? remote, publish, plan: null, error: null, check: null }
  tab.set({ push: flow })
  const current = (): boolean => tab.state.push === flow
  try {
    const plan = await call('planPush', tab.context, flow.remote, publish && { ref: publish.ref, destinationRef: publish.destinationRef })
    if (current()) tab.set({ push: { ...flow, plan } })
  } catch (error) {
    if (current()) tab.set({ push: { ...flow, error: toInfo(error) } })
  }
}
export async function sendPush(tab: RepoTab): Promise<void> {
  const { push } = tab.state
  const plan = push?.plan
  if (!plan || push.error || tab.state.transport) return
  tab.set({ push: { ...push, error: null } })
  try {
    const r = await runTransport(tab, 'push', 'Conectando', (id) => call('confirmPush', tab.id, plan.planId, id))
    if (!r) return
    const { dialog } = tab.state
    if (dialog?.kind === 'push') { if (dialog.back) openDialog(tab, dialog.back); else closeDialog(tab) }
    tab.set({ push: null })
    if (r.tracking === 'pending')
      notify(tab, { tone: 'warn', sticky: true, title: `${r.branch} publicada. Seguimiento local pendiente`, text: `${r.trackingReason ?? ''} El envío llegó y no hace falta repetirlo.`.trim() })
    else notify(tab, { tone: 'ok', title: r.upToDate ? `${r.branch} ya estaba publicada` : `${r.branch} publicada en ${plan.remote}` })
  } catch (error) {
    const info = toInfo(error)
    tab.set((s) => ({ push: s.push ? { ...s.push, error: info } : null, ...(info.code === 'RESULT_UNKNOWN' ? { uncertain: plan } : {}) }))
    if (tab.state.dialog?.kind !== 'push') report(tab, error)
  }
}
/** Pregunta al destino aprobado. No repite el envío ni lo ofrece. */
export async function verifyPush(tab: RepoTab): Promise<void> {
  const plan = tab.state.uncertain
  if (!plan) return
  try {
    const check = await runTransport(tab, 'verify', 'Preguntando al destino', (id) => call('verifyPush', tab.id, plan.planId, id))
    if (!check) return
    tab.set((s) => ({ push: s.push ? { ...s.push, check } : { remote: plan.remote, publish: null, plan, error: null, check } }))
    if (check.published === true) {
      tab.set({ uncertain: null })
      if (tab.state.dialog?.kind !== 'push') notify(tab, { tone: 'ok', title: `El envío de ${plan.branch} llegó` })
    } else if (tab.state.dialog?.kind !== 'push') openDialog(tab, { kind: 'push' })
  } catch (error) {
    report(tab, error)
  }
}

export async function copyText(tab: RepoTab | null, text: string, what: string): Promise<void> {
  try {
    await call('copyText', text)
    notify(tab, { tone: 'ok', title: `${what} copiado` })
  } catch (error) {
    report(tab, error)
  }
}
export const show = (tab: RepoTab, view: View): void => tab.set({ view })

// ── Motivos ────────────────────────────────────────────────────────────────
/** Por qué está desactivada cada acción remota. null significa disponible. */
export function remoteReasons(s: RepoSnapshot): { fetch: string | null; pull: string | null; push: string | null } {
  const none = s.remotes.length === 0 ? 'Este repositorio no tiene remotos configurados.' : null
  const branch = s.head.kind === 'branch' ? null : s.head.kind === 'unborn' ? 'La rama todavía no tiene commits.' : 'HEAD está separado de cualquier rama.'
  const upstream = !s.upstream ? 'La rama no sigue a ninguna rama remota.' : s.upstream.remote === '.' ? 'La rama sigue a otra rama local.' : null
  const dirty = s.files.length > 0 ? 'Pull necesita el árbol limpio. Confirma los cambios o guárdalos en un stash.' : null
  const diverged = s.upstream?.ahead && s.upstream.behind ? `La rama ha divergido: ${s.upstream.ahead} propios y ${s.upstream.behind} remotos. Resuélvelo con Git.` : null
  return {
    fetch: none,
    pull: none ?? branch ?? upstream ?? s.blocked ?? diverged ?? dirty,
    push: none ?? branch ?? s.blocked ?? (s.upstream?.remote === '.' ? upstream : null)
  }
}
/** Motivo por el que no se puede escribir en el índice, o null. */
export const writeBlock = (s: RepoSnapshot): string | null =>
  s.blocked ?? (s.head.kind === 'detached' ? 'HEAD está separado de cualquier rama. Crea una rama aquí para poder escribir.' : null)
