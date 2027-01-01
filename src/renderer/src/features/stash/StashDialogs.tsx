import { Archive } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input } from '@/components/ui/form'
import { Dialog, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { FilesPane } from '@/features/diff/FilesPane'
import { useReview } from '@/features/workspace/BranchDialogs'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { cn, formatWhen, plural, shortOid, stashTitle, visibleName } from '@/lib/utils'
import { act, isStaged } from '@/state/app'
import { commitEnd, headEnd, startCompare } from '@/state/compare'
import { applyStashFiles, askDropStash, branchStash, saveStashFiles, saveStashPart, type Result } from '@/state/parts'
import { closeDialog, notify, openDialog, report, useRepoTab, useSnapshot, useTab, type TabDialog } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { LinePick, StashScope, StashUse, StashView } from '../../../../shared/types'

/** Apartar cambios. Van todos los seguidos salvo que se quite alguno; los archivos nuevos se ofrecen sin marcar. */
export function SaveStashDialog({ back, pick }: { back?: TabDialog | undefined; pick?: string[] | undefined }) {
  const tab = useRepoTab()
  const { files, blocked } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const leave = (): void => { closeDialog(tab); if (back) openDialog(tab, back) }
  const usable = useMemo(() => files.filter((f) => !f.locked && !f.intentToAdd && !f.path.endsWith('/')), [files])
  const tracked = usable.filter((f) => f.kind !== 'untracked')
  const fresh = usable.filter((f) => f.kind === 'untracked' && !f.twin)
  const [title, setTitle] = useKept('dialog:stash:title', '')
  const [off, setOff] = useKept<ReadonlySet<string>>('dialog:stash:off', () => new Set(pick ? tracked.filter((f) => !pick.includes(f.id)).map((f) => f.path) : []))
  const [on, setOn] = useKept<ReadonlySet<string>>('dialog:stash:on', () => new Set(pick ? fresh.filter((f) => pick.includes(f.id)).map((f) => f.path) : []))
  const [scope, setScope] = useKept<StashScope>('dialog:stash:scope', 'all')
  const [error, setError] = useState<ErrorInfo | null>(null)
  const split = tracked.some(isStaged) && tracked.some((f) => f.worktree !== '.')
  const entering = [...tracked.filter((f) => !off.has(f.path) && (scope === 'all' || f.worktree !== '.')), ...fresh.filter((f) => on.has(f.path))]
  const flip = (set: ReadonlySet<string>, put: (s: ReadonlySet<string>) => void, path: string): void => { const next = new Set(set); if (!next.delete(path)) next.add(path); put(next); setError(null) }
  const settle = (r: Result): void => { if (r === 'done') leave(); else if (r) setError('stale' in r ? { code: 'STALE_STATE', message: r.stale, recoverable: true } : r.error) }
  const save = async (): Promise<void> => {
    // Todo lo seguido y nada más es lo que hace `git stash push`: se le deja a Git.
    if (scope === 'all' && off.size === 0 && on.size === 0 && tracked.length === files.filter((f) => f.kind !== 'untracked').length) {
      await act(tab, 'Guardando', async () => { try { await call('saveStash', tab.context, title); leave(); notify(tab, { tone: 'ok', title: 'Stash guardado. El árbol vuelve al último commit.' }) } catch (e) { setError(toInfo(e)) } })
    } else settle(await saveStashFiles(tab, entering.map((f) => f.id), scope, title))
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) leave() }} title="Guardar en un stash" description="Aparta cambios para más tarde y deja esos archivos como el último commit. Lo que no elijas se queda como está."
      footer={<><Button onClick={leave}>Cancelar</Button><Button variant="primary" loading={busy} disabled={entering.length === 0 || busy || blocked !== null} onClick={() => void save()}>Guardar stash</Button></>}>
      <Field label="Título">{(p) => <Input {...p} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save() }} maxLength={200} placeholder="Opcional" />}</Field>
      {split && <div role="radiogroup" aria-label="Qué se aparta" className="mb-3.5 space-y-1.5">
        <Choice value="all" checked={scope === 'all'} onChange={setScope} title="Lo preparado y lo que no" note="Índice y disco se guardan por separado, y vuelven por separado." />
        <Choice value="disk" checked={scope === 'disk'} onChange={setScope} title="Solo lo que falta por preparar" note="El índice no se toca: puedes confirmar o probar lo preparado sin lo demás." />
      </div>}
      <p className="mb-1 font-medium">{entering.length === 0 ? 'Elige qué se aparta' : `Se aparta ${plural(entering.length, 'archivo', 'archivos')}`}</p>
      <ul aria-label="Archivos que se apartan" className="max-h-64 overflow-y-auto rounded-md border bg-base py-1">
        {tracked.map((f) => { const none = scope === 'disk' && f.worktree === '.'; return <Row key={f.id} path={f.path} checked={!off.has(f.path) && !none} disabled={none || busy} note={none ? 'todo preparado' : isStaged(f) && f.worktree !== '.' ? 'a medias' : isStaged(f) ? 'preparado' : ''} onToggle={() => flip(off, setOff, f.path)} /> })}
        {fresh.map((f) => <Row key={f.id} path={f.path} checked={on.has(f.path)} disabled={busy} note="nuevo" onToggle={() => flip(on, setOn, f.path)} />)}
        {usable.length === 0 && <li className="px-3 py-1 text-fg-3">No hay cambios que apartar.</li>}
      </ul>
      {fresh.length > 0 && <p className="mt-2 text-[12px] text-pretty text-fg-3">{on.size > 0 ? 'Los archivos nuevos marcados salen de la carpeta. Su contenido queda en el stash.' : 'Los archivos nuevos se quedan en la carpeta, salvo que los marques.'}</p>}
      {blocked && <Warn>{blocked}</Warn>}
      {error && <Failure error={error} />}
    </Dialog>
  )
}
function Row({ path, checked, disabled, note, onToggle }: { path: string; checked: boolean; disabled: boolean; note: string; onToggle: () => void }) {
  return <li className="flex items-center gap-2.5 px-2.5 py-0.5"><Checkbox label={path} checked={checked} disabled={disabled} onChange={onToggle} /><span onClick={() => { if (!disabled) onToggle() }} className={cn('code min-w-0 flex-1 cursor-default truncate', !checked && 'text-fg-3')} title={path}>{visibleName(path)}</span><span className="shrink-0 text-[11px] text-fg-3">{note}</span></li>
}

/** Apartar unos bloques o unas líneas de la diferencia abierta. */
export function StashPartDialog({ path, patchId, hunks, lines }: { path: string; patchId: string; hunks: number[]; lines: LinePick[] | null }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<ErrorInfo | null>(null)
  const count = lines?.reduce((n, l) => n + l.lines.length, 0)
  const what = count === undefined ? plural(hunks.length, 'bloque', 'bloques') : plural(count, 'línea', 'líneas')
  const save = async (): Promise<void> => { const r = await saveStashPart(tab, patchId, hunks, lines, title); if (r && r !== 'done') setError('stale' in r ? { code: 'STALE_STATE', message: r.stale, recoverable: true } : r.error) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title={`Guardar ${what} en un stash`} description={`Salen de ${visibleName(path)} y se pueden recuperar después. El resto del archivo, y lo que ya esté preparado, no se toca.`}
      footer={<><Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" loading={busy} disabled={busy} onClick={() => void save()}>Guardar stash</Button></>}>
      <Field label="Título">{(p) => <Input {...p} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save() }} maxLength={200} placeholder="Opcional" />}</Field>
      {error && <Failure error={error} />}
    </Dialog>
  )
}

const HERE: Record<StashView['here'], string> = { same: 'Se guardó en el commit en el que estás.', later: 'Se guardó en un commit anterior de esta rama.', elsewhere: 'Se guardó en otra rama, o en un commit que esta no tiene.' }
/** Qué lleva un stash y cómo recuperarlo: entero y tal como estaba, o solo algunos archivos sobre lo que haya ahora. */
export function StashViewDialog({ oid }: { oid: string }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [use, setUse] = useKept<StashUse | null>(`dialog:stash-view:use:${oid}`, null)
  const [off, setOff] = useKept<ReadonlySet<string>>(`dialog:stash-view:off:${oid}`, () => new Set())
  const { plan: ready, shown: plan, error, stale, finish } = useReview<StashView>(() => call('viewStash', tab.context, oid, use), [oid, use], 'Recuperando')
  const entry = snapshot.stashes.find((s) => s.oid === oid)
  const title = stashTitle(entry?.title ?? '')
  const files = plan?.files ?? []
  const chosen = files.filter((f) => f.problem === null && !off.has(f.path))
  const clash = files.filter((f) => f.problem !== null)
  const clean = snapshot.files.length === 0 && snapshot.blocked === null
  const head = headEnd(snapshot)
  const whole = async (): Promise<void> => { await act(tab, 'Aplicando', async () => { try { await call('applyStash', tab.context, oid); closeDialog(tab); tab.set({ view: 'changes' }); notify(tab, { tone: 'ok', title: 'Stash aplicado. La entrada se conserva en la lista.' }) } catch (e) { closeDialog(tab); report(tab, e) } }) }
  // Git lo devuelve tal cual solo con el árbol limpio y sin archivos nuevos de por medio.
  const exact = clean && entry?.hasUntracked === false && clash.length === 0
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(86vh,680px)] w-[min(1040px,calc(100vw-48px))]" title={title || 'Stash'} description={entry ? `Guardado ${formatWhen(entry.time)}. ${plan ? HERE[plan.here] : ''}` : 'Ese stash ya no está en la lista.'}
      footer={<>
        <Menu><MenuTrigger asChild><Button disabled={!entry || busy}>Más</Button></MenuTrigger><MenuContent align="start" side="top">
          <MenuItem disabled={!clean} onSelect={() => openDialog(tab, { kind: 'stash-branch', oid, title })}>Abrirlo en una rama…</MenuItem>
          {head && <MenuItem onSelect={() => { closeDialog(tab); void startCompare(tab, head, { ...commitEnd(oid), label: `stash ${shortOid(oid)}` }, { mode: 'states' }) }}>Comparar con {head.label}</MenuItem>}
          <MenuSeparator /><MenuItem className="text-danger" disabled={snapshot.blocked !== null} onSelect={() => askDropStash(tab, oid, title)}>Eliminar de la lista…</MenuItem>
        </MenuContent></Menu>
        <span className="flex-1" />
        <Button onClick={() => closeDialog(tab)}>Cerrar</Button>
        {exact && <Button variant={off.size === 0 ? 'primary' : 'secondary'} disabled={busy} loading={busy} onClick={() => void whole()}>Aplicar</Button>}
        {(!exact || off.size > 0) && <Button variant="primary" disabled={!ready?.planId || chosen.length === 0 || busy} loading={busy} onClick={() => void applyStashFiles(tab, ready!.planId!, chosen.map((f) => f.path)).then(finish)}>{chosen.length > 0 ? `Traer ${plural(chosen.length, 'archivo', 'archivos')}` : 'Traer'}</Button>}
      </>}>
      <div className="grid h-full min-h-0 grid-cols-[minmax(260px,2fr)_minmax(0,3fr)] gap-5">
        <div className="min-h-0 overflow-y-auto pr-1">
          <p className="text-pretty text-fg-2">{exact && off.size === 0 ? 'Recupera por separado lo que estaba preparado y lo que solo estaba en disco. La entrada no se borra.' : 'Trae al disco los archivos marcados, mezclados con lo que haya ahora y sin preparar nada. La entrada no se borra.'}</p>
          {plan?.split && !(exact && off.size === 0) && <div role="radiogroup" aria-label="Qué se recupera" className="mt-3 space-y-1.5">
            <Choice<StashUse> value="all" checked={(use ?? plan.use) === 'all'} onChange={setUse} title="Todo lo que se apartó" note="Lo que estaba preparado y lo que no." />
            <Choice<StashUse> value="disk" checked={(use ?? plan.use) === 'disk'} onChange={setUse} title="Solo lo que no estaba preparado" note="Lo que estaba preparado entonces se deja fuera." /></div>}
          {plan && <><h3 className="mt-3.5 mb-1 font-medium">{plural(files.length, 'archivo', 'archivos')}</h3>
            <ul aria-label="Archivos del stash" className="rounded-md border bg-base py-1">{files.map((f) => <li key={f.path} className="flex items-start gap-2.5 px-2.5 py-0.5"><Checkbox label={f.path} className="mt-0.5" checked={f.problem === null && !off.has(f.path)} disabled={f.problem !== null || busy} onChange={() => setOff((s) => { const next = new Set(s); if (!next.delete(f.path)) next.add(f.path); return next })} /><span className="min-w-0 flex-1"><span className={cn('code block truncate', f.problem && 'text-fg-3')} title={f.path}>{visibleName(f.path)}</span>{(f.problem || f.fresh) && <span className={cn('block text-[12px] text-pretty', f.problem ? 'text-warn' : 'text-fg-3')}>{f.problem ?? 'Archivo nuevo'}</span>}</span></li>)}{files.length === 0 && <li className="px-2.5 text-fg-3">No lleva cambios en esta parte.</li>}</ul></>}
          {clash.length > 0 && <p className="mt-2 text-[12px] text-pretty text-fg-3">Lo que choca se queda en el stash. Ábrelo en una rama para tenerlo como estaba, o confirma antes lo que tienes ahora.</p>}
          {plan?.stop && <Warn>{plan.stop}</Warn>}
          {stale && <div role="alert"><Warn>{stale}</Warn></div>}
          {error && <Failure error={error} />}
        </div>
        <FilesPane label="Contenido del stash" name="Archivos que cambia" kept={`dialog:stash-view:${oid}`} files={plan ? files : null} token={`${oid}:${plan?.from}`} clashes={new Set(clash.map((f) => f.path))}
          load={(path) => { const f = files.find((x) => x.path === path)!; return f.fresh ? call('readCommitDiff', tab.context, plan!.fresh!, 0, path) : call('readCompareDiff', tab.context, plan!.from, oid, path) }}><Archive size={18} className="mx-auto mb-2" aria-hidden />Leyendo el stash…</FilesPane>
      </div>
    </Dialog>
  )
}

export function StashBranchDialog({ oid, title }: { oid: string; title: string }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [name, setName] = useKept('dialog:stash-branch:name', '')
  const [error, setError] = useState<ErrorInfo | null>(null)
  const submit = async (): Promise<void> => { const r = await branchStash(tab, oid, name.trim()); if (r && r !== 'done') setError('stale' in r ? { code: 'STALE_STATE', message: r.stale, recoverable: true } : r.error) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Abrir el stash en una rama" description={`La rama nace en el commit donde se guardó «${title}», con todo como estaba: lo preparado, lo que no y los archivos nuevos. Ahí no puede chocar con nada.`}
      footer={<><Button onClick={() => openDialog(tab, { kind: 'apply-stash', oid, title })}>Volver</Button><Button variant="primary" disabled={name.trim() === '' || busy} loading={busy} onClick={() => void submit()}>Crear rama y cambiar a ella</Button></>}>
      <Field label="Nombre" error={error?.message}>{(p) => <Input {...p} autoFocus value={name} onChange={(e) => { setName(e.target.value.replace(/ /g, '-')); setError(null) }} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) void submit() }} placeholder="feat/nombre-corto" />}</Field>
    </Dialog>
  )
}
