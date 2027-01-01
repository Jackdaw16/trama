import { CircleCheck, CircleHelp, FolderOpen, ShieldAlert, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input } from '@/components/ui/form'
import { Dialog, DialogScope } from '@/components/ui/overlays'
import { AmendDialog } from '@/features/commit/AmendDialog'
import { AssistantDialog } from '@/features/commit/AssistantDialog'
import { RecoveryDialog } from '@/features/commit/RecoveryDialog'
import { RevertDialog } from '@/features/commit/RevertDialog'
import { SequenceDialog } from '@/features/commit/SequenceComposer'
import { UncommitDialog } from '@/features/commit/UncommitDialog'
import { SettingsDialog } from '@/features/settings/SettingsDialog'
import { call, toInfo } from '@/lib/api'
import { cn, formatClock, formatNumber, plural, shortOid, shortcut, stashTitle, visibleName } from '@/lib/utils'
import { useKept } from '@/lib/hooks'
import { act, applyOutcome, cancelTransport, planPush, runTransport, sendPush, verifyPush } from '@/state/app'
import { TabContext, activeTab, closeDialog, closeShell, notify, openDialog, report, useRepoTab, useShell, useSnapshot, useTab, type ShellDialog, type TabDialog } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { OperationRecord, PushCheck, StashPlan } from '../../../../shared/types'
import { IgnoreDialog } from '../changes/IgnoreDialog'
import { AbortDialog, MergeDialog } from '../compare/MergeDialog'
import { PickDialog } from '../compare/PickDialog'
import { DraftDialog, PrDialog } from '../compare/PrDialog'
import { DragHint, RouteMenu } from '../compare/RouteMenu'
import { SpaceDialog } from '../tasks/SpaceDialog'
import { StartDialog } from '../tasks/StartDialog'
import { TaskDialog } from '../tasks/TaskDialog'
import { RenameDialog, TrackingDialog } from './BranchDialogs'
import { CleanDialog } from './CleanDialog'
import { HealthDialog } from './HealthDialog'
import { MovesDialog } from './MovesDialog'
import { Palette } from './Palette'
import { NewTagDialog, TagsDialog } from './TagsDialog'
import { ThreadProgress } from './ThreadProgress'

type Of<K extends string> = Extract<ShellDialog | TabDialog, { kind: K }>
/** Los de la ventana y los de un proyecto comparten aspecto, pero no dueño: cada uno sabe cerrarse. */
const closeWindow = (open: boolean): void => { if (!open) closeShell() }
function useClose(): (open: boolean) => void {
  const tab = useRepoTab()
  return (open) => { if (!open) closeDialog(tab) }
}

export function Dialogs() {
  const dialog = useShell((s) => s.dialog)
  useShell((s) => s.active)
  const tab = activeTab()
  switch (dialog?.kind) {
    case 'trust': return <TrustDialog key={dialog.requestId} request={dialog} />
    case 'clone': return <CloneDialog />
    case 'confirm': return <ConfirmDialog dialog={dialog} onClose={closeShell} />
    case 'settings': return <SettingsDialog />
    case 'log': return <LogDialog />
    case 'shortcuts': return <ShortcutsDialog />
    case 'palette': return <Palette />
    default:
  }
  return tab && <TabContext value={tab}><DialogScope value="tab"><TabDialogs key={tab.id} /><RouteMenu key={`r${tab.id}`} /><DragHint /></DialogScope></TabContext>
}
function TabDialogs() {
  const tab = useRepoTab()
  const dialog = useTab((s) => s.dialog)
  switch (dialog?.kind) {
    case 'confirm': return <ConfirmDialog dialog={dialog} onClose={() => { closeDialog(tab); if (dialog.back) openDialog(tab, dialog.back) }} />
    case 'branch': return <BranchDialog dialog={dialog} />
    case 'stash': return <StashDialog back={dialog.back} />
    case 'apply-stash': return <ApplyStashDialog dialog={dialog} />
    case 'push': return <PushDialog dialog={dialog} />
    case 'pick': return <PickDialog key={dialog.other?.end} other={dialog.other} goal={dialog.goal} />
    case 'draft': return <DraftDialog />
    // La clave es el par de ramas: al invertir o cambiar de destino, nada de lo revisado vale para el nuevo.
    case 'pr': return <PrDialog key={`${dialog.route.source.end}:${dialog.route.target.end}`} route={dialog.route} />
    case 'merge': return <MergeDialog key={`${dialog.route.source.end}:${dialog.route.target.end}`} route={dialog.route} via={dialog.via} />
    case 'abort': return <AbortDialog />
    case 'amend': return <AmendDialog />
    case 'uncommit': return <UncommitDialog />
    case 'revert': return <RevertDialog key={dialog.oid} oid={dialog.oid} />
    case 'clean': return <CleanDialog pick={dialog.pick} />
    case 'recovery': return <RecoveryDialog />
    case 'tracking': return <TrackingDialog key={dialog.branch} branch={dialog.branch} />
    case 'rename': return <RenameDialog key={dialog.branch} branch={dialog.branch} />
    case 'new-tag': return <NewTagDialog key={dialog.oid} oid={dialog.oid} label={dialog.label} />
    case 'tags': return <TagsDialog pick={dialog.pick} />
    case 'sequence': return <SequenceDialog key={dialog.action} action={dialog.action} />
    case 'health': return <HealthDialog />
    case 'moves': return <MovesDialog />
    case 'ignore': return <IgnoreDialog files={dialog.files} context={dialog.context} />
    case 'assistant': return <AssistantDialog />
    case 'task-space': return <SpaceDialog />
    case 'task-edit': return <TaskDialog key={dialog.key} task={dialog.key} />
    case 'task-start': return <StartDialog key={dialog.key} task={dialog.key} />
    default: return null
  }
}

const Cancel = ({ onClose, children = 'Cancelar' }: { onClose: (open: boolean) => void; children?: ReactNode }) => <Button onClick={() => onClose(false)}>{children}</Button>
const Problem = ({ error }: { error: ErrorInfo | null }) => error && (
  <div role="alert" className="mt-3 rounded-md border border-danger/40 bg-del-bg px-3 py-2"><p className="text-pretty">{error.message}</p>{error.detail && <pre className="code selectable mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</div>
)
function PathList({ paths, label }: { paths: string[]; label?: string }) {
  if (paths.length === 0) return null
  return (
    <div className="mt-2">{label && <p className="mb-1 text-fg-2">{label}</p>}
      <ul className="code selectable max-h-44 overflow-y-auto rounded-md border bg-base px-3 py-2 leading-relaxed">{paths.slice(0, 400).map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}{paths.length > 400 && <li className="text-fg-3">y {formatNumber(paths.length - 400)} más</li>}</ul>
    </div>
  )
}

function TrustDialog({ request }: { request: Of<'trust'> }) {
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const accept = async (): Promise<void> => {
    setBusy(true)
    try { await applyOutcome(await call('confirmTrust', request.requestId)) } catch (e) { setError(toInfo(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={closeWindow} title="¿Confías en este repositorio?"
      description={request.reason === 'moved' ? 'La carpeta de esta ruta no es la misma que abriste la última vez. Compruébalo antes de seguir.' : 'Al abrirlo, Git puede ejecutar la configuración, los hooks y los filtros que contenga. Ábrelo solo si conoces su origen.'}
      footer={<><Cancel onClose={closeWindow} /><Button variant="primary" loading={busy} disabled={busy} onClick={() => void accept()}>Confiar y abrir</Button></>}>
      <p className="code selectable rounded-md border bg-base px-3 py-2 break-all">{request.root}</p>
      {request.widened && <p className="mt-3 flex gap-2 text-pretty text-warn"><ShieldAlert size={16} className="mt-0.5 shrink-0" aria-hidden /> La raíz del repositorio es más amplia que la carpeta elegida. Se abrirá entera.</p>}
      <Problem error={error} />
    </Dialog>
  )
}

function ConfirmDialog({ dialog, onClose }: { dialog: Of<'confirm'>; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }} title={dialog.title} description={dialog.body}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant={dialog.danger ? 'danger' : 'primary'} onClick={() => { onClose(); dialog.run() }}>{dialog.confirm}</Button></>}>
      {dialog.files && dialog.files.length > 0 && <PathList paths={dialog.files} />}
    </Dialog>
  )
}

const folderName = (url: string): string => (url.trim().replace(/[/\\]+$/, '').split(/[/\\:]/).at(-1) ?? '').replace(/\.git$/i, '').replace(/[<>:"|?*]/g, '-')
const hostOf = (url: string): string | null => /^https:\/\/(?:[^@/]*@)?([^/]+)/i.exec(url.trim())?.[1] ?? /^ssh:\/\/(?:[^@/]*@)?([^:/]+)/i.exec(url.trim())?.[1] ?? /^(?:[^@\s:/]+@)?([^:/@\s]{2,}):(?!\/\/)/.exec(url.trim())?.[1] ?? null

function CloneDialog() {
  const [url, setUrl] = useState('')
  const [folder, setFolder] = useState<string | null>(null)
  const [parent, setParent] = useState<{ token: string; path: string } | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const transport = useShell((s) => s.transport)
  const name = folder ?? folderName(url)
  const host = hostOf(url)
  const running = transport?.kind === 'clone'
  const start = async (): Promise<void> => {
    if (!parent || running) return
    setError(null)
    try {
      const outcome = await runTransport(null, 'clone', 'Conectando', (id) => call('clone', { url: url.trim(), parentToken: parent.token, folder: name, operationId: id }))
      if (outcome) { await applyOutcome(outcome); notify(activeTab(), { tone: 'ok', title: `${name} clonado` }) }
    } catch (e) { const info = toInfo(e); if (info.code !== 'CANCELLED' || info.message.length > 25) setError(info) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!running) closeWindow(o) }} title="Clonar repositorio" onEscape={(e) => { if (running) e.preventDefault() }}
      footer={running
        ? <><span className="mr-auto flex items-center gap-2 text-fg-2" role="status"><ThreadProgress percent={transport.percent} width={90} /> {transport.phase}{transport.percent === null ? '' : `, ${transport.percent} %`}</span><Button onClick={() => cancelTransport(transport)}>Cancelar</Button></>
        : <><Cancel onClose={closeWindow} /><Button variant="primary" disabled={!parent || url.trim() === '' || name === ''} onClick={() => void start()}>{host ? `Clonar desde ${host}` : 'Clonar'}</Button></>}>
      <Field label="Dirección" hint="HTTPS o SSH. Las credenciales las gestiona Git, no las escribas aquí.">{(p) => <Input {...p} autoFocus value={url} onChange={(e) => { setUrl(e.target.value); setError(null) }} placeholder="https://servidor/grupo/repositorio.git" disabled={running} />}</Field>
      <Field label="Dentro de">{(p) => (
        <div className="flex gap-2"><Input {...p} readOnly value={parent?.path ?? ''} placeholder="Elige una carpeta" /><Button disabled={running} onClick={() => void call('chooseCloneParent').then((r) => { if (r) setParent(r) }, (e: unknown) => setError(toInfo(e)))}><FolderOpen size={15} /> Elegir…</Button></div>
      )}</Field>
      <Field label="Nombre de la carpeta" hint="Se creará nueva. Trama nunca clona encima de algo que ya existe.">{(p) => <Input {...p} value={name} onChange={(e) => setFolder(e.target.value)} disabled={running} />}</Field>
      <Problem error={error} />
    </Dialog>
  )
}

function BranchDialog({ dialog }: { dialog: Of<'branch'> }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const close = useClose()
  const detached = snapshot.head.kind === 'detached'
  const fromHead = dialog.start === null
  const dirty = snapshot.files.length > 0
  const canSwitch = !dirty || (detached && fromHead)
  const [name, setName] = useKept('dialog:branch:name', dialog.name ?? '')
  const [switchTo, setSwitchTo] = useKept('dialog:branch:switch', canSwitch)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    if (name.trim() === '' || busy) return
    setBusy(true); setError(null)
    try {
      await call('createBranch', tab.context, name.trim(), dialog.start, switchTo && canSwitch)
      closeDialog(tab); notify(tab, { tone: 'ok', title: switchTo && canSwitch ? `Rama ${name.trim()} creada. Ya estás en ella.` : `Rama ${name.trim()} creada` })
    } catch (e) { setError(toInfo(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={close} title={detached && fromHead ? 'Crear una rama para este trabajo' : 'Crear rama'}
      description={dialog.label ? `Nace en ${dialog.label}.` : detached ? 'Nace en el commit actual. Los cambios del disco se quedan como están.' : `Nace en el último commit de ${snapshot.head.kind === 'branch' ? snapshot.head.branch : 'HEAD'}.`}
      footer={<><Cancel onClose={close} /><Button variant="primary" loading={busy} disabled={name.trim() === '' || busy} onClick={() => void submit()}>Crear rama</Button></>}>
      <Field label="Nombre" error={error?.message}>{(p) => <Input {...p} autoFocus value={name} onChange={(e) => { setName(e.target.value.replace(/ /g, '-')); setError(null) }} onKeyDown={(e) => { if (e.key === 'Enter') void submit() }} placeholder="feat/nombre-corto" />}</Field>
      <label className="flex items-start gap-2.5"><Checkbox label="Cambiar a ella" className="mt-0.5" checked={switchTo && canSwitch} disabled={!canSwitch} onChange={setSwitchTo} /><span>Cambiar a ella<span className="block text-[12px] text-fg-3">{canSwitch ? 'Si la desmarcas, sigues en la rama actual.' : 'El árbol tiene cambios. Se creará sin moverte de rama.'}</span></span></label>
    </Dialog>
  )
}

function StashDialog({ back }: { back: TabDialog | undefined }) {
  const tab = useRepoTab()
  const leave = (): void => { closeDialog(tab); if (back) openDialog(tab, back) }
  const close = (open: boolean): void => { if (!open) leave() }
  const [plan, setPlan] = useState<StashPlan | null>(null)
  const [title, setTitle] = useKept('dialog:stash:title', '')
  const [error, setError] = useState<ErrorInfo | null>(null)
  const busy = useTab((s) => s.busy !== null)
  useEffect(() => { call('planStash', tab.context).then(setPlan, (e: unknown) => setError(toInfo(e))) }, [tab])
  const paths = useMemo(() => (plan ? [...new Set([...plan.staged, ...plan.unstaged])].sort() : []), [plan])
  const save = (): Promise<unknown> => act(tab, 'Guardando', async () => {
    try { await call('saveStash', tab.context, title); leave(); notify(tab, { tone: 'ok', title: 'Stash guardado. El árbol vuelve al último commit.' }) } catch (e) { setError(toInfo(e)) }
  })
  return (
    <Dialog open onOpenChange={close} title="Guardar en un stash" description="Aparta los cambios de los archivos con seguimiento y deja el árbol como el último commit. Índice y disco se guardan por separado."
      footer={<><Cancel onClose={close} /><Button variant="primary" loading={busy} disabled={!plan || busy} onClick={() => void save()}>Guardar stash</Button></>}>
      {plan && (
        <>
          <Field label="Título">{(p) => <Input {...p} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save() }} maxLength={200} placeholder="Opcional" />}</Field>
          <PathList paths={paths} label={`Se retirarán del árbol ${plural(paths.length, 'archivo', 'archivos')}:`} />
          {plan.excludedUntracked > 0 && <p className="mt-3 flex gap-2 text-pretty text-warn"><TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden /> {plural(plan.excludedUntracked, 'archivo nuevo queda', 'archivos nuevos quedan')} fuera y seguirá{plan.excludedUntracked === 1 ? '' : 'n'} en disco.</p>}
        </>
      )}
      <Problem error={error} />
    </Dialog>
  )
}

function ApplyStashDialog({ dialog }: { dialog: Of<'apply-stash'> }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const close = useClose()
  const entry = snapshot.stashes.find((s) => s.oid === dialog.oid)
  const why = !entry ? 'Ese stash ya no está en la lista.' : entry.hasUntracked ? 'Incluye archivos sin seguimiento. Aplícalo con Git para decidir qué ocurre con ellos.' : snapshot.blocked ?? (snapshot.files.length > 0 ? 'El árbol tiene cambios. Confírmalos o apártalos antes de aplicar otro stash.' : null)
  const busy = useTab((s) => s.busy !== null)
  const apply = (): Promise<unknown> => act(tab, 'Aplicando', async () => {
    try { await call('applyStash', tab.context, dialog.oid); closeDialog(tab); tab.set({ view: 'changes' }); notify(tab, { tone: 'ok', title: 'Stash aplicado. La entrada se conserva en la lista.' }) } catch (e) { closeDialog(tab); report(tab, e) }
  })
  return (
    <Dialog open onOpenChange={close} title="Aplicar stash" description={stashTitle(dialog.title)} footer={<><Cancel onClose={close} /><Button variant="primary" loading={busy} disabled={why !== null || busy} onClick={() => void apply()}>Aplicar</Button></>}>
      <p className={cn('text-pretty', why ? 'text-warn' : 'text-fg-2')}>{why ?? 'Recupera por separado lo que estaba preparado y lo que solo estaba en disco. La entrada no se borra.'}</p>
    </Dialog>
  )
}

const CHECK: Record<PushCheck['status'], (c: PushCheck, oid: string) => { tone: 'ok' | 'warn'; title: string; body: string }> = {
  confirmed: (_c, oid) => ({ tone: 'ok', title: 'El envío llegó', body: `La rama remota apunta a ${oid}, el commit que revisaste.` }),
  contained: (c, oid) => ({ tone: 'ok', title: 'El envío llegó', body: `La rama remota ya va por ${shortOid(c.remoteOid!)}, que incluye ${oid}.` }),
  different: (c, oid) => ({ tone: 'warn', title: 'No se puede saber', body: `La rama remota apunta a ${shortOid(c.remoteOid!)}, no a ${oid}. Puede que el envío no llegara o que alguien haya publicado después. Haz Fetch y mira el historial antes de decidir.` }),
  absent: () => ({ tone: 'warn', title: 'La rama no está en el destino', body: 'Ahora mismo no existe allí. Pudo no llegar a crearse o haberse borrado después.' }),
  unknown: (c) => ({ tone: 'warn', title: 'No se pudo verificar', body: `${c.reason ?? 'El destino no ha contestado.'} El resultado del envío sigue sin conocerse.` })
}

/** Todo el recorrido vive en la pestaña: se puede ir a otro proyecto a mitad de un envío y encontrarlo igual al volver. */
function PushDialog({ dialog }: { dialog: Of<'push'> }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const close = useClose()
  const flow = useTab((s) => s.push)
  const uncertain = useTab((s) => s.uncertain)
  const transport = useTab((s) => s.transport)
  // Publicar una rama concreta trae ya su remoto y su destino. Da igual cuál esté activa.
  const publish = dialog.publish ?? null
  const needsRemote = !publish && !snapshot.upstream && snapshot.remotes.length > 1
  useEffect(() => { if (publish ? tab.state.push?.publish !== publish : !tab.state.push && !needsRemote) void planPush(tab, null, publish) }, [tab, needsRemote, publish])
  const { plan = null, error = null, check = null, remote = null } = flow ?? {}
  const sending = transport?.kind === 'push'
  const asking = transport?.kind === 'verify'
  const leave = (open: boolean): void => { if (open || sending) return; tab.set({ push: null }); close(false); if (dialog.back) openDialog(tab, dialog.back) }
  const unknown = plan !== null && uncertain?.planId === plan.planId
  const target = plan?.destinationRef.replace('refs/heads/', '')
  const nothing = plan !== null && plan.outgoingTotal === 0 && !plan.setUpstream && plan.behind !== null
  const verdict = check && plan ? CHECK[check.status](check, shortOid(plan.oid)) : null
  return (
    <Dialog open onOpenChange={leave} title={verdict ? 'Resultado del envío' : publish ? `Publicar ${publish.ref.slice(11)}` : plan?.setUpstream ? 'Publicar la rama' : 'Enviar al remoto'} onEscape={(e) => { if (sending) e.preventDefault() }}
      footer={<>
        {(sending || asking) && <span className="mr-auto flex min-w-0 items-center gap-2 text-fg-2" role="status"><ThreadProgress percent={transport.percent} /> <span className="truncate">{transport.phase}</span></span>}
        {sending ? <Button onClick={() => cancelTransport(transport)}>Interrumpir</Button> : <Button onClick={() => leave(false)}>{verdict || unknown ? 'Cerrar' : 'Cancelar'}</Button>}
        {unknown ? <Button variant="primary" loading={asking} disabled={asking} onClick={() => void verifyPush(tab)}>{verdict ? 'Volver a comprobar' : 'Comprobar en el destino'}</Button>
          : !verdict && (error
            // Cada plan vale para un envío: tras un fallo se revisa uno nuevo, no se reenvía el anterior.
            ? <Button variant="primary" onClick={() => void planPush(tab, remote, publish)}>Revisar de nuevo</Button>
            : <Button variant="primary" disabled={!plan || sending || nothing} loading={sending} onClick={() => void sendPush(tab)}>{plan ? `Enviar a ${plan.remote}/${target}` : 'Enviar'}</Button>)}
      </>}>
      {needsRemote && !verdict && !unknown && (
        <fieldset className="mb-3" disabled={sending}><legend className="mb-1.5 font-medium">¿En qué remoto?</legend>
          {snapshot.remotes.map((r) => <label key={r.name} className="flex items-center gap-2.5 py-1"><input type="radio" name="remote" className="accent-(--accent)" checked={remote === r.name} onChange={() => void planPush(tab, r.name)} /> <span className="font-medium">{r.name}</span> <span className="truncate text-fg-3">{r.url}</span></label>)}
        </fieldset>
      )}
      {verdict && <p className="mb-3 flex gap-2.5 text-pretty" role="status">{verdict.tone === 'ok' ? <CircleCheck size={18} className="mt-0.5 shrink-0 text-add" aria-hidden /> : <CircleHelp size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden />}<span><b className="font-semibold">{verdict.title}.</b> {verdict.body}</span></p>}
      {plan && (
        <>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-md border bg-base px-3 py-2.5">
            <dt className="text-fg-3">Commit</dt><dd className="flex min-w-0 gap-2"><span className="code">{shortOid(plan.oid)}</span><span className="truncate text-fg-2">{plan.outgoing?.[0]?.oid === plan.oid ? plan.outgoing[0].subject : ''}</span></dd>
            <dt className="text-fg-3">Rama</dt><dd className="truncate">{plan.branch}</dd>
            <dt className="text-fg-3">Destino</dt><dd className="selectable break-all">{plan.destination}</dd>
            <dt className="text-fg-3">Rama remota</dt><dd>{target}{plan.setUpstream ? <span className="text-fg-3"> (nueva; la rama local la seguirá)</span> : publish && snapshot.head.kind === 'branch' && snapshot.head.ref !== publish.ref && <span className="text-fg-3"> (sigues en {snapshot.head.branch})</span>}</dd>
          </dl>
          {plan.readsFrom && !verdict && <p className="mt-3 flex gap-2 text-pretty text-warn"><TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden /><span>{plan.remote} lee de <span className="break-all">{plan.readsFrom}</span>, que es otra dirección. Lo que sigue se calcula con el último fetch y puede no describir el destino.</span></p>}
          {!verdict && !unknown && <>
            {plan.behind ? <p className="mt-3 flex gap-2 text-pretty text-warn"><TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden /> Según el último fetch, el remoto tiene {plural(plan.behind, 'commit', 'commits')} que tú no tienes. Lo rechazará; Trama nunca fuerza un envío.</p> : null}
            {plan.outgoing === null ? <p className="mt-3 text-fg-2">No se sabe qué commits faltan en el remoto.</p> : plan.outgoing.length === 0 ? <p className="mt-3 text-fg-2">{nothing ? 'No hay commits nuevos que enviar, según el último fetch.' : 'No hay commits nuevos. Solo se creará la rama en el remoto.'}</p> : (
              <div className="mt-3"><p className="mb-1 text-fg-2">Se enviará{plan.outgoingTotal === 1 ? '' : 'n'} {plural(plan.outgoingTotal ?? plan.outgoing.length, 'commit', 'commits')}, según lo que se conoce del remoto. Si la rama avanza mientras tanto, lo nuevo no sale:</p>
                <ul className="max-h-52 overflow-y-auto rounded-md border bg-base py-1">{plan.outgoing.map((c) => <li key={c.oid} className="flex gap-2.5 px-3 py-0.5"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="truncate">{c.subject || 'Sin asunto'}</span></li>)}
                  {(plan.outgoingTotal ?? 0) > plan.outgoing.length && <li className="px-3 py-0.5 text-fg-3">y {formatNumber(plan.outgoingTotal! - plan.outgoing.length)} más</li>}</ul></div>
            )}
          </>}
        </>
      )}
      {!verdict && <Problem error={error} />}
    </Dialog>
  )
}

function LogDialog() {
  const [log, setLog] = useState<OperationRecord[] | null>(null)
  const [reads, setReads] = useState(false)
  useEffect(() => { call('operationLog').then(setLog, (e: unknown) => report(activeTab(), e)) }, [])
  const several = new Set((log ?? []).map((r) => r.folder)).size > 1
  const shown = (log ?? []).filter((r) => reads || r.kind !== 'read').reverse()
  return (
    <Dialog open onOpenChange={closeWindow} className="w-[min(860px,calc(100vw-48px))]" title="Registro de Git" description="Lo que Trama ha pedido a Git en esta sesión, en orden inverso. Vive en memoria y no guarda mensajes, parches ni credenciales."
      footer={<><label className="mr-auto flex items-center gap-2"><Checkbox label="Mostrar lecturas" checked={reads} onChange={setReads} /> Mostrar lecturas</label><Button variant="primary" onClick={closeShell}>Cerrar</Button></>}>
      {log && shown.length === 0 && <p className="text-fg-3">{reads ? 'Todavía no hay órdenes.' : 'Todavía no se ha escrito nada en ningún repositorio.'}</p>}
      <ol className="selectable">
        {shown.map((r) => (
          <li key={r.id} className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-baseline gap-3 border-b py-1.5 last:border-0">
            <time className="text-[12px] text-fg-3">{formatClock(r.at)}</time>
            <span className={cn('text-[12px]', r.outcome === 'ok' ? 'text-add' : r.outcome === 'cancelled' ? 'text-fg-3' : 'text-danger')}>{{ ok: 'bien', failed: `código ${r.exitCode ?? '?'}`, cancelled: 'cancelada', timeout: 'sin respuesta' }[r.outcome]}</span>
            <span className="min-w-0">{several && <span className="mr-2 text-[12px] text-fg-3">{r.folder}</span>}<code className="code break-all text-fg">{r.command}</code></span><span className="text-[12px] text-fg-3">{formatNumber(r.ms)} ms</span>
          </li>
        ))}
      </ol>
    </Dialog>
  )
}

export const SHORTCUTS: [string, string][] = [
  ['Ctrl K', 'Buscar ramas, archivos, commits y acciones'], ['Ctrl O', 'Abrir repositorio'], ['Ctrl R', 'Releer la carpeta'], ['Ctrl 1, 2, 3, 4', 'Historial, Cambios, Comparar y Tareas'],
  ['Ctrl Tab', 'Proyecto siguiente; con Mayús, el anterior'], ['Ctrl W', 'Cerrar la pestaña del proyecto'],
  ['Ctrl Intro', 'Confirmar, desde el mensaje'], ['← →', 'Plegar y abrir carpetas de ramas'], ['Mayús F10', 'Menú del archivo, la rama o el commit elegido'], ['Ctrl Z', 'Deshacer la última preparación, fuera de campos de texto'], ['↑ ↓', 'Moverse por listas'], ['Espacio', 'Preparar o retirar el archivo elegido'], ['Mayús + clic', 'Elegir varios archivos'], ['Esc', 'Cerrar el diálogo o volver']
]
function ShortcutsDialog() {
  const platform = useShell((s) => s.boot?.platform)
  return <Dialog open onOpenChange={closeWindow} title="Atajos de teclado"><dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 pb-1">{SHORTCUTS.map(([k, d]) => <div key={k} className="contents"><dt className="text-right font-medium">{shortcut(k, platform)}</dt><dd className="text-fg-2">{d}</dd></div>)}</dl></Dialog>
}

