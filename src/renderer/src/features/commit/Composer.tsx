import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, GitBranch, Group, Info, LifeBuoy, Pencil, Sparkles, TriangleAlert, Undo, Wrench, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger, Tip } from '@/components/ui/overlays'
import { call } from '@/lib/api'
import { cn, formatNumber, plural } from '@/lib/utils'
import { commitRemarks } from '@/lib/resolution'
import { act, draftKey, openFile, otherDrafts, setDraft, useDraft, writeBlock } from '@/state/app'
import { notify, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { FileRow, PreflightReport } from '../../../../shared/types'

const GUIDE = 72

export function Composer({ staged, hiddenStaged }: { staged: FileRow[]; hiddenStaged: number }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const draft = useDraft()
  const busy = useTab((s) => s.busy)
  const block = writeBlock(snapshot)
  const report = usePreflight(staged.length > 0 && !snapshot.blocked)
  const length = [...draft.subject].length
  const reason = block ?? (staged.length === 0 ? 'Prepara al menos un archivo.' : draft.subject.trim() === '' ? 'Escribe un asunto.' : null)
  const branch = snapshot.head.kind === 'detached' ? null : snapshot.head.branch

  const submit = async (): Promise<void> => {
    if (reason || busy) return
    const subject = draft.subject.trim()
    const body = draft.body.replace(/\s+$/, '')
    // El borrador que se vacía es el de esta rama, aunque al terminar se esté en otra.
    const key = draftKey(snapshot)
    await act(tab, 'Confirmando', async () => {
      const outcome = await call('commit', tab.context, body.trim() ? `${subject}\n\n${body}\n` : `${subject}\n`)
      // Si el commit lleva otro mensaje, el tuyo no se pierde.
      if (!outcome.messageChanged) setDraft(tab, { subject: '', body: '' }, key)
      tab.set({ undo: null })
      const text = commitRemarks(outcome)
      notify(tab, { tone: text ? 'warn' : 'ok', title: `Commit ${outcome.oid.slice(0, 8)} creado${outcome.branch ? ` en ${outcome.branch}` : ''}`, ...(text ? { text, sticky: true } : {}) })
    })
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submit() }
  }

  return (
    <form aria-label="Commit" onSubmit={(e) => { e.preventDefault(); void submit() }} onKeyDown={onKeyDown} className="flex max-h-[62%] shrink-0 flex-col border-t bg-base p-2.5">
      <div className="min-h-0 overflow-y-auto">
        <OtherDrafts />
        <div className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[12px] text-fg-3">
          {branch ? <><span className="shrink-0">Irá a</span><span className="flex min-w-0 items-center gap-1 font-semibold text-accent" title={branch}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{branch}</span></span></> : <span className="text-warn">Sin rama que lo reciba</span>}
          {report && staged.length > 0 && <span className="ml-auto shrink-0" aria-label={`${report.additions} líneas añadidas, ${report.deletions} eliminadas`}><span className="text-add">+{formatNumber(report.additions)}</span> <span className="text-del">−{formatNumber(report.deletions)}</span></span>}
        </div>
        <div className="rounded-md border border-line-strong bg-panel focus-within:border-accent">
          <div className="flex items-center">
            <input value={draft.subject} onChange={(e) => setDraft(tab, { subject: e.target.value })} placeholder="Asunto del commit" aria-label="Asunto del commit" maxLength={500} spellCheck={false}
              className="h-9 min-w-0 flex-1 bg-transparent px-2.5 font-medium outline-none placeholder:font-normal" />
            {length > 0 && <span className={cn('px-1.5 text-[12px]', length > GUIDE ? 'text-warn' : 'text-fg-3')} title={length > GUIDE ? `Pasa de los ${GUIDE} caracteres recomendados` : `Recomendado hasta ${GUIDE}`}>{length > GUIDE ? `+${length - GUIDE}` : GUIDE - length}</span>}
            <Tip content="Sugerir mensaje con IA" side="top">
              <button type="button" aria-label="Sugerir mensaje con IA" disabled={staged.length === 0 || block !== null} onClick={() => openDialog(tab, { kind: 'assistant' })} className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-sm text-fg-3 hover:bg-hover hover:text-accent disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-fg-3"><Sparkles size={15} /></button>
            </Tip>
          </div>
          <textarea value={draft.body} onChange={(e) => setDraft(tab, { body: e.target.value })} placeholder="Descripción opcional" aria-label="Descripción del commit" rows={2} maxLength={50_000} spellCheck={false}
            className="block max-h-40 min-h-12 w-full resize-none border-t bg-transparent px-2.5 py-1.5 outline-none [field-sizing:content] short:min-h-8" />
        </div>
        {report && staged.length > 0 && <Preflight report={report} files={snapshot.files} />}
        {hiddenStaged > 0 && <p className="mt-1.5 text-[12px] text-warn">El filtro oculta {plural(hiddenStaged, 'archivo preparado', 'archivos preparados')} que también se confirmará{hiddenStaged === 1 ? '' : 'n'}.</p>}
      </div>
      <div className="mt-2 flex">
        <Tip content={reason ?? 'Crea el commit con lo preparado'} {...(reason ? {} : { keys: 'Ctrl Intro' })} side="top">
          <Button type="submit" variant="primary" className="h-8.5 min-w-0 flex-1 shrink rounded-r-none" aria-disabled={reason !== null || busy !== null} loading={busy === 'Confirmando'}>
            <span className="truncate">{staged.length === 0 ? 'Confirmar' : `Confirmar ${plural(staged.length, 'archivo', 'archivos')}`}{branch ? ` en ${branch}` : ''}</span>
          </Button>
        </Tip>
        <Menu>
          <MenuTrigger asChild><Button size="icon" aria-label="Más sobre el commit" title="Más sobre el commit" className="ml-px h-8.5 w-7 rounded-l-none"><ChevronDown size={14} /></Button></MenuTrigger>
          <MenuContent align="end" side="top">
            <MenuItem disabled={snapshot.blocked !== null || snapshot.head.kind !== 'branch'} onSelect={() => openDialog(tab, { kind: 'amend' })}><Pencil size={14} />Corregir el último commit…</MenuItem>
            <MenuItem disabled={block !== null || staged.length === 0 || snapshot.head.kind !== 'branch'} onSelect={() => openDialog(tab, { kind: 'fixup' })}><Wrench size={14} />Confirmar como corrección de otro…</MenuItem>
            <MenuItem disabled={snapshot.blocked !== null || snapshot.head.kind !== 'branch'} onSelect={() => openDialog(tab, { kind: 'uncommit' })}><Undo size={14} />Deshacer el último commit…</MenuItem>
            <MenuItem disabled={snapshot.counts.paths === 0} onSelect={() => openDialog(tab, { kind: 'groups' })}><Group size={14} />¿Es un solo cambio?…</MenuItem>
            <MenuItem onSelect={() => openDialog(tab, { kind: 'operations' })}><LifeBuoy size={14} />Historial de operaciones…</MenuItem>
          </MenuContent>
        </Menu>
      </div>
    </form>
  )
}

/** Un mensaje escrito en otra rama no viaja solo a esta: se avisa y se trae, o se tira, a propósito. */
function OtherDrafts() {
  const tab = useRepoTab()
  const drafts = useTab((s) => s.drafts)
  const snapshot = useSnapshot()
  const [first, ...more] = otherDrafts({ ...tab.state, drafts, snapshot })
  if (!first) return null
  const text = first.draft.subject.trim() || first.draft.body.trim()
  return (
    <div role="status" className="mb-2 rounded-md border border-disk/45 bg-disk/8 px-2.5 py-1.5 text-[12px]">
      <p className="text-pretty text-fg-2">Tienes un mensaje a medias de <b className="font-semibold break-all text-fg">{first.label}</b>{more.length > 0 && ` y ${more.length} más`}: «{text.length > 60 ? `${text.slice(0, 60)}…` : text}»</p>
      <div className="mt-1 flex items-center gap-1">
        <Button size="sm" className="h-6" onClick={() => { setDraft(tab, first.draft); setDraft(tab, { subject: '', body: '' }, first.key) }}>Traerlo a esta rama</Button>
        <button type="button" aria-label={`Descartar el mensaje de ${first.label}`} title="Descartarlo" onClick={() => setDraft(tab, { subject: '', body: '' }, first.key)} className="ml-auto flex size-6 items-center justify-center rounded-sm text-fg-3 hover:bg-hover hover:text-fg"><X size={13} /></button>
      </div>
    </div>
  )
}

/** Revisión local de lo preparado. Se repite cuando cambia el índice, nunca al escribir el mensaje. */
export function usePreflight(enabled: boolean): PreflightReport | null {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const key = enabled ? snapshot.files.filter((f) => f.index !== '.').map((f) => `${f.id}:${f.indexKey}:${f.worktree === '.' ? '' : 'd'}${f.twin ? 't' : ''}`).join() : null
  const [state, setState] = useState<{ key: string; report: PreflightReport } | null>(null)
  const latest = useRef(key)
  useEffect(() => { latest.current = key }, [key])
  useEffect(() => {
    if (key === null) return
    const timer = setTimeout(() => {
      call('preflight', tab.context).then((report) => { if (latest.current === key) setState({ key, report }) }, () => undefined)
    }, 180)
    return () => clearTimeout(timer)
  }, [key, tab])
  return key !== null && state?.key === key ? state.report : null
}

const ICON = { block: CircleAlert, warn: TriangleAlert, info: Info }
const TONE = { block: 'text-danger', warn: 'text-warn', info: 'text-fg-3' }
/**
 * Un solo veredicto. Que un archivo entre a medias no es un problema de lo revisado, pero tampoco «sin avisos»: se dice
 * qué se incluirá. Si son varios se cuentan, y las rutas están a un clic.
 */
export function Preflight({ report, files }: { report: PreflightReport; files: FileRow[] }) {
  const tab = useRepoTab()
  const [all, setAll] = useState(false)
  const [listed, setListed] = useState(false)
  const partial = report.findings.some((f) => f.code === 'partial') ? files.filter((f) => f.index !== '.' && f.kind !== 'untracked' && f.kind !== 'unmerged' && (f.worktree !== '.' || f.twin)) : []
  const [only] = partial
  const findings = report.findings.filter((f) => f.code !== 'partial')
  const shown = all ? findings : findings.slice(0, 2)
  const go = (path: string, side: 'index' | 'worktree'): void => { const row = files.find((r) => r.path === path && (side === 'index' ? r.kind !== 'untracked' : r.worktree !== '.')); if (row) openFile(tab, row, side) }
  return (
    <div className="mt-2 text-[12px]" aria-label="Revisión previa" role="group">
      {findings.length === 0 && !only && <p className="flex items-center gap-1.5 px-0.5 text-fg-2"><CircleCheck size={13} className="text-add" aria-hidden /> Revisado, sin avisos.</p>}
      {only && (
        <button type="button" title={partial.length === 1 ? only.path : 'Ver los archivos'} {...(partial.length > 1 ? { 'aria-expanded': listed } : {})} onClick={() => { if (partial.length === 1) go(only.path, 'worktree'); else setListed(!listed) }} className="flex w-full items-start gap-1.5 rounded-sm px-0.5 text-left text-fg-2 hover:bg-hover">
          <CircleDashed size={13} className="mt-0.5 shrink-0 text-disk" aria-hidden />
          <span className="min-w-0 text-pretty"><span className="font-semibold break-all text-fg">{partial.length === 1 ? only.path.split('/').at(-1) : `${partial.length} archivos`}</span> · Solo se incluirá lo preparado</span>
        </button>
      )}
      {listed && partial.length > 1 && (
        <ul aria-label="Archivos con cambios sin preparar" className="max-h-28 overflow-y-auto pl-5">
          {partial.map((f) => <li key={f.id}><button type="button" title={f.path} onClick={() => go(f.path, 'worktree')} className="block w-full truncate rounded-sm px-0.5 text-left text-fg-2 [direction:rtl] hover:bg-hover hover:text-fg"><bdi>{f.path}</bdi></button></li>)}
        </ul>
      )}
      {shown.map((f, i) => {
        const Icon = ICON[f.level]
        return (
          <button key={i} type="button" disabled={!f.path} onClick={() => { if (f.path) go(f.path, 'index') }} className="mt-0.5 flex w-full items-start gap-1.5 rounded-sm px-0.5 py-0.5 text-left text-fg-2 enabled:hover:bg-hover">
            <Icon size={13} className={cn('mt-0.5 shrink-0', TONE[f.level])} aria-hidden />
            <span className="min-w-0 text-pretty">{f.path && <span className="font-semibold break-all text-fg">{f.path}{f.line ? `:${f.line}` : ''}</span>}{f.path && ' '}{f.message}</span>
          </button>
        )
      })}
      {findings.length > 2 && <button type="button" onClick={() => setAll(!all)} className="mt-0.5 rounded-sm px-0.5 text-accent hover:underline">{all ? 'Ver menos' : `Ver ${findings.length - 2} más`}</button>}
    </div>
  )
}
