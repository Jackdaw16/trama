import { Folder, FolderOpen, FolderPlus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, plural, shortOid, visibleName } from '@/lib/utils'
import { createWorktree, openWorktree, removeWorktree, tabAt } from '@/state/space'
import { closeDialog, openDialog, report, useRepoTab, useSnapshot, useTab } from '@/state/store'
import { dropTab } from '@/state/app'
import type { ErrorInfo } from '../../../../shared/errors'
import type { WorktreeInfo, WorktreeRemoval, WorktreeStart } from '../../../../shared/types'
import { useReview } from './BranchDialogs'

const DOING: Partial<Record<NonNullable<WorktreeInfo['operation']>, string>> = { merge: 'una fusión a medias', rebase: 'un rebase a medias', 'cherry-pick': 'una copia de commits a medias', revert: 'una reversión a medias', bisect: 'un bisect a medias' }
/** Las carpetas de este repositorio. Cada una tiene su rama y sus cambios; los commits son de todas. */
export function WorktreesDialog() {
  const tab = useRepoTab()
  const { generation } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [list, setList] = useState<WorktreeInfo[] | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    if (busy) return
    let live = true
    call('worktrees', tab.context).then((l) => { if (live) setList(l) }, (e: unknown) => { if (live) setError(toInfo(e)) })
    return () => { live = false }
  }, [tab, generation, busy])
  const slow = useDelayed(!list && !error, 250)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(720px,calc(100vw-48px))]" title="Carpetas de este repositorio"
      description="Git las llama worktrees. Sirven para tener dos ramas abiertas a la vez: cada carpeta tiene sus archivos y lo que prepares en ella. Los commits, las ramas, los stashes y la configuración son de todas."
      footer={<><Button onClick={() => openDialog(tab, { kind: 'worktree-new', start: null, label: null })}><FolderPlus size={14} /> Nueva carpeta…</Button><span className="flex-1" /><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      {error && <Failure error={error} />}
      {slow && <p role="status" className="text-fg-3">Mirando las carpetas…</p>}
      {list && <ul aria-label="Carpetas" className="divide-y border-y">{list.map((w) => (
        <li key={w.path} className="flex items-start gap-3 py-2.5">
          <Folder size={16} className={cn('mt-0.5 shrink-0', w.current ? 'text-accent' : 'text-fg-3')} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-baseline gap-2"><span className="truncate font-medium">{visibleName(w.name)}</span><span className={cn('shrink-0 text-[12px]', w.current ? 'text-accent' : 'text-fg-3')}>{w.current ? 'esta pestaña' : w.main ? 'la original' : ''}</span></p>
            <p className="code mt-0.5 truncate text-left text-[11.5px] text-fg-3" dir="rtl" title={w.path}><bdi>{w.path}</bdi></p>
            <p className="mt-0.5 text-[12px] text-fg-2">{w.missing ? <span className="text-warn">La carpeta ya no está ahí</span> : <>{w.branch ? <>En <b className="font-semibold">{w.branch.slice(11)}</b></> : w.oid ? <>En el commit <span className="code">{shortOid(w.oid)}</span>, sin rama</> : 'Sin commits'}. {w.changes === null ? 'No se ha podido mirar.' : w.changes === 0 ? 'Sin cambios.' : `${plural(w.changes, 'archivo con cambios', 'archivos con cambios')}.`}{w.operation && <span className="text-warn"> Tiene {DOING[w.operation] ?? 'algo a medias'}.</span>}</>}{w.locked !== null && <> Bloqueada{w.locked && `: ${w.locked}`}.</>}</p>
          </div>
          {!w.current && !w.missing && <Button size="sm" onClick={() => void openWorktree(tab, w.path)}><FolderOpen size={14} /> Abrir</Button>}
          {!w.current && <Menu><MenuTrigger asChild><Button size="sm" variant="ghost" aria-label={`Más acciones con ${w.name}`}>Más</Button></MenuTrigger><MenuContent align="end">
            <MenuItem disabled={w.missing} onSelect={() => void call('revealWorktree', tab.context, w.path).catch((e: unknown) => report(tab, e))}>Mostrar en su carpeta</MenuItem>
            <MenuSeparator /><MenuItem disabled={w.main} className="text-danger data-disabled:text-fg-3" onSelect={() => openDialog(tab, { kind: 'worktree-remove', path: w.path })}>{w.missing ? 'Olvidar que existió…' : 'Retirar…'}</MenuItem>
          </MenuContent></Menu>}
        </li>
      ))}</ul>}
      {list?.length === 1 && <p className="mt-3 text-pretty text-fg-3">Solo hay una. Crea otra para revisar una rama, arreglar algo urgente o dejar a un agente trabajando sin mover lo que tienes aquí.</p>}
    </Dialog>
  )
}

const slug = (name: string): string => name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60)
/** Una carpeta nueva junto a esta, en una rama que ya existe, en una nueva o en un commit suelto. */
export function NewWorktreeDialog({ start, label }: { start: string | null; label: string | null }) {
  const tab = useRepoTab()
  const { branches, head, name: project } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const active = head.kind === 'branch' ? head.ref : null
  const free = branches.filter((b) => !b.busyWorktree && b.ref !== active)
  const given = start !== null && free.some((b) => b.ref === start)
  const [kind, setKind] = useKept<WorktreeStart['kind']>('dialog:worktree:kind', given ? 'branch' : 'new')
  const [ref, setRef] = useKept('dialog:worktree:ref', given ? start : (free[0]?.ref ?? ''))
  const [name, setName] = useKept('dialog:worktree:name', '')
  const [from, setFrom] = useKept('dialog:worktree:from', start ?? active ?? (head.kind === 'detached' ? head.oid : (branches[0]?.ref ?? '')))
  const [own, setOwn] = useKept<string | null>('dialog:worktree:folder', null)
  const [parent, setParent] = useKept<{ token: string; path: string } | null>('dialog:worktree:parent', null)
  const [enter, setEnter] = useKept('dialog:worktree:enter', true)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => { if (!parent) call('worktreeHome', tab.context).then((p) => setParent((q) => q ?? p), (e: unknown) => setError(toInfo(e))) }, [tab, parent, setParent])
  const what = kind === 'branch' ? ref.slice(11) : kind === 'new' ? name.trim() : from.startsWith('refs/') ? from.replace(/^refs\/(heads|remotes|tags)\//, '') : shortOid(from)
  const folder = own ?? (what ? `${slug(project)}-${slug(what)}` : '')
  const ready = parent !== null && folder !== '' && (kind === 'branch' ? ref !== '' : kind === 'new' ? name.trim() !== '' && from !== '' : from !== '')
  const submit = async (): Promise<void> => {
    if (!ready || busy) return
    const r = await createWorktree(tab, parent.token, folder, kind === 'branch' ? { kind, ref } : kind === 'new' ? { kind, name: name.trim(), start: from } : { kind, start: from }, enter)
    if (r && r !== 'done') setError('stale' in r ? { code: 'STALE_STATE', message: r.stale, recoverable: true } : r.error)
  }
  const field = error?.code === 'INVALID_REF_NAME' || error?.code === 'REF_EXISTS' ? 'name' : error?.code === 'INVALID_FOLDER' ? 'folder' : null
  const pick = (id: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined }) => (
    <Select {...id} className="w-full" value={from} onChange={(e) => { setFrom(e.target.value); setError(null) }}>{from !== '' && !branches.some((b) => b.ref === from) && <option value={from}>{label ?? (from.startsWith('refs/') ? from.replace(/^refs\/(heads|remotes|tags)\//, '') : `El commit ${shortOid(from)}`)}</option>}{branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}{b.ref === active ? ' (activa)' : ''}</option>)}</Select>
  )
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Nueva carpeta de trabajo" description="Otra carpeta con los mismos commits y su propia rama. Lo que tienes en esta no se mueve."
      footer={<><Button onClick={() => openDialog(tab, { kind: 'worktrees' })}>Ver las que hay…</Button><span className="flex-1" /><Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" disabled={!ready || busy} loading={busy} onClick={() => void submit()}>Crear carpeta</Button></>}>
      <div role="radiogroup" aria-label="Qué se abre en ella" className="mb-3.5 space-y-1.5">
        <Choice<WorktreeStart['kind']> value="new" checked={kind === 'new'} onChange={setKind} title="Una rama nueva" note="Para empezar algo aparte." />
        <Choice<WorktreeStart['kind']> value="branch" checked={kind === 'branch'} disabled={free.length === 0} onChange={setKind} title="Una rama que ya existe" note={free.length === 0 ? 'Todas están ya abiertas en alguna carpeta.' : 'Mientras esté en esa carpeta no se puede abrir en otra.'} />
        <Choice<WorktreeStart['kind']> value="detached" checked={kind === 'detached'} onChange={setKind} title="Un commit, sin rama" note="Para mirar o compilar una versión. Si haces commits ahí, crea una rama antes de retirar la carpeta." />
      </div>
      {kind === 'branch' ? <Field label="Rama">{(p) => <Select {...p} className="w-full" value={ref} onChange={(e) => { setRef(e.target.value); setError(null) }}>{free.map((b) => <option key={b.ref} value={b.ref}>{b.name}</option>)}</Select>}</Field>
        : kind === 'new' ? <div className="grid grid-cols-2 gap-3"><Field label="Nombre de la rama" error={field === 'name' ? error!.message : undefined}>{(p) => <Input {...p} autoFocus value={name} onChange={(e) => { setName(e.target.value.replace(/ /g, '-')); setError(null) }} placeholder="feat/nombre-corto" />}</Field><Field label="Nace en">{pick}</Field></div>
          : <Field label="Versión">{pick}</Field>}
      <Field label="Dentro de">{(p) => <div className="flex gap-2"><Input {...p} readOnly value={parent?.path ?? ''} /><Button onClick={() => void call('chooseWorktreeParent').then((r) => { if (r) setParent(r) }, (e: unknown) => setError(toInfo(e)))}>Cambiar…</Button></div>}</Field>
      <Field label="Nombre de la carpeta" error={field === 'folder' ? error!.message : undefined}>{(p) => <Input {...p} value={folder} onChange={(e) => { setOwn(e.target.value); setError(null) }} maxLength={200} />}</Field>
      <label className="flex items-center gap-2.5"><Checkbox label="Abrirla en una pestaña" checked={enter} onChange={setEnter} />Abrirla en una pestaña</label>
      {error && !field && <Failure error={error} />}
    </Dialog>
  )
}

/** Retirar una carpeta: qué hay en ella que no esté en otro sitio. */
export function RemoveWorktreeDialog({ path }: { path: string }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [attempt, setAttempt] = useState(0)
  const { plan: ready, shown: plan, error, stale, finish } = useReview<WorktreeRemoval>(() => call('planWorktreeRemoval', tab.context, path), [path, attempt], 'Retirando la carpeta')
  const back = (): void => openDialog(tab, { kind: 'worktrees' })
  const name = path.split(/[\\/]/).at(-1)!
  const twin = tabAt(path)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) back() }} title={plan?.missing ? `¿Olvidar la carpeta ${visibleName(name)}?` : `¿Retirar la carpeta ${visibleName(name)}?`} description={plan?.stop ? undefined : plan?.missing ? 'Ya no está en el disco. Git dejará de contar con ella y su rama quedará libre.' : 'Se borra la carpeta del disco. Los commits y las ramas no se tocan.'}
      footer={<><Button onClick={back}>Volver</Button>{plan?.stop && twin && twin !== tab && <Button onClick={() => { dropTab(twin); setAttempt((n) => n + 1) }}>Cerrar su pestaña</Button>}<Button variant="danger" disabled={!ready?.planId || busy} loading={busy} onClick={() => void removeWorktree(tab, ready!).then(finish)}>{plan?.missing ? 'Olvidar' : 'Retirar carpeta'}</Button></>}>
      <p className="code selectable rounded-md border bg-base px-3 py-2 break-all">{path}</p>
      {plan?.stop && <Warn>{plan.stop}</Warn>}
      {plan && !plan.stop && <>
        {plan.ignored.length > 0 && <><Warn>Se borran también {plural(plan.ignored.length, 'elemento que Git ignora', 'elementos que Git ignora')}. No están guardados en ningún commit.</Warn><ul aria-label="Archivos ignorados que se borran" className="code mt-1.5 max-h-36 overflow-y-auto rounded-md border bg-base px-3 py-1.5">{plan.ignored.map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}</ul></>}
        {plan.alone && <Warn>Su último commit, {shortOid(plan.alone)}, no está en ninguna rama. Antes se apunta en Puntos de recuperación.</Warn>}
        {plan.notes.map((n) => <p key={n} className="mt-3 text-pretty text-fg-2">{n}</p>)}
      </>}
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {error && <Failure error={error} />}
    </Dialog>
  )
}
