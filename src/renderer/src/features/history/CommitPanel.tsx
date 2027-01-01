import { Copy, GitBranchPlus, GitCompareArrows, Pencil, Undo2 } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, Tip } from '@/components/ui/overlays'
import { cn, formatFull, shortOid } from '@/lib/utils'
import { copyText } from '@/state/app'
import { commitEnd, headEnd, startCompare } from '@/state/compare'
import { openCommitFile, revealCommit, selectCommit } from '@/state/history'
import { openDialog, useHistory, useRepoTab, useSnapshot } from '@/state/store'
import type { CommitDetails } from '../../../../shared/types'
import { FileList } from '../diff/FileList'
import { HeadMark } from '../workspace/Sidebar'
import { Chip, Empty, chipsByCommit } from './HistoryView'
import { reaches } from './layout'

const MAX_REFS = 5

export function CommitPanel() {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const { details, detailsError, selected, rows, index } = useHistory((s) => s)
  const open = useHistory((s) => s.file)
  const chips = useMemo(() => chipsByCommit(snapshot), [snapshot])
  if (detailsError) return <div className="h-full bg-panel"><Empty title="No se puede leer el commit" body={detailsError.message} /></div>
  if (!selected) return <div className="h-full bg-panel"><Empty title="Elige un commit" body="Verás su mensaje, sus padres y los archivos que cambia." /></div>
  // Mientras llega el detalle se muestra lo que la fila ya sabe: la navegación no parpadea.
  const row = rows[index.get(selected) ?? -1]
  const current = details?.oid === selected ? details : null
  const refs = chips.get(selected) ?? []
  const blocked = snapshot.blocked !== null
  const head = headEnd(snapshot)
  const isHead = snapshot.head.kind !== 'unborn' && snapshot.head.oid === selected
  return (
    <section aria-label="Detalle del commit" className="flex h-full min-h-0 flex-col bg-panel">
      <Whereabouts selected={selected} />
      <div className="max-h-[56%] shrink-0 overflow-y-auto border-b px-4 pt-3 pb-3">
        {refs.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1" aria-label="Referencias de este commit" role="group">
            {refs.slice(0, MAX_REFS).map((c) => <Chip key={c.key} chip={c} full />)}
            {refs.length > MAX_REFS && <Popover label={`+${refs.length - MAX_REFS}: ver las ${refs.length} referencias`} trigger={`+${refs.length - MAX_REFS}`}><span className="flex flex-col items-start gap-1">{refs.map((c) => <Chip key={c.key} chip={c} full />)}</span></Popover>}
          </div>
        )}
        <h2 className="selectable text-[15px] leading-snug font-semibold text-pretty">{(current?.subject ?? row?.subject) || 'Sin asunto'}</h2>
        {current?.body && <p className="selectable mt-2 text-pretty break-words whitespace-pre-wrap text-fg-2">{current.body}</p>}
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
          <dt className="text-fg-3">Autor</dt>
          <dd className="selectable truncate" title={current ? `${current.author.name} <${current.author.email}>` : undefined}>{current?.author.name ?? row?.author} {current && <span className="text-fg-3">{current.author.email}</span>}</dd>
          <dt className="text-fg-3">Fecha</dt>
          <dd className="truncate">{row || current ? formatFull(current?.author.time ?? row!.time) : ''}</dd>
          {current && (current.committer.name !== current.author.name || current.committer.email !== current.author.email) && <><dt className="text-fg-3">Confirma</dt><dd className="selectable truncate">{current.committer.name} <span className="text-fg-3">{formatFull(current.committer.time)}</span></dd></>}
          <dt className="text-fg-3">OID</dt>
          <dd className="flex items-center gap-1"><span className="code selectable truncate" title={selected}>{selected}</span><Tip content="Copiar OID completo"><Button variant="ghost" size="icon-sm" className="-my-1" aria-label="Copiar OID completo" onClick={() => void copyText(tab, selected, 'OID')}><Copy size={13} /></Button></Tip></dd>
          {current && <Parents details={current} />}
        </dl>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {head && !isHead && <Button size="sm" onClick={() => void startCompare(tab, head, refs[0] && refs[0].kind !== 'tag' ? { end: refs[0].key, label: refs[0].label, kind: refs[0].kind } : commitEnd(selected))}><GitCompareArrows size={14} /> Qué aporta a {snapshot.head.kind === 'branch' ? <span className="max-w-32 truncate">{snapshot.head.branch}</span> : 'HEAD'}</Button>}
          {isHead && snapshot.head.kind === 'branch' && <Button size="sm" aria-disabled={blocked} title={snapshot.blocked ?? undefined} onClick={() => { if (!blocked) openDialog(tab, { kind: 'amend' }) }}><Pencil size={13} /> Corregir…</Button>}
          {!isHead && snapshot.head.kind === 'branch' && <Button size="sm" aria-disabled={blocked} title={snapshot.blocked ?? undefined} onClick={() => { if (!blocked) openDialog(tab, { kind: 'revert', oid: selected }) }}><Undo2 size={14} /> Revertir…</Button>}
          <Button size="sm" aria-disabled={blocked} title={snapshot.blocked ?? undefined} onClick={() => { if (!blocked) openDialog(tab, { kind: 'branch', start: selected, label: shortOid(selected) }) }}><GitBranchPlus size={14} /> Crear rama aquí</Button>
        </div>
      </div>
      {current && (current.missingParents.length > 0
        ? <p className="p-4 text-pretty text-fg-3">Falta el padre de este commit, así que no hay con qué compararlo. Descarga más historial con Git para verlo.</p>
        : <FileList name="Archivos del commit" kept={`commit:${selected}`} files={current.files} open={open} truncated={current.filesTruncated} rev={selected} onOpen={(path) => openCommitFile(tab, path)}
            empty={current.parents.length > 1 ? 'Sin diferencias frente a este padre.' : 'Este commit no cambia archivos.'} />)}
    </section>
  )
}

/** Dónde queda lo que miras respecto a la rama activa. Seleccionar no cambia HEAD, y aquí se dice. */
function Whereabouts({ selected }: { selected: string }) {
  const tab = useRepoTab()
  const { head } = useSnapshot()
  const rows = useHistory((s) => s.rows)
  const index = useHistory((s) => s.index)
  const oid = head.kind === 'unborn' ? null : head.oid
  const included = useMemo(() => (oid ? reaches(rows, index.get(oid) ?? -1, index.get(selected) ?? -1) : false), [rows, index, oid, selected])
  if (!oid || !index.has(oid)) return null
  const name = head.kind === 'branch' ? head.branch : 'HEAD'
  const here = oid === selected
  return (
    <p className={cn('flex min-h-9 shrink-0 items-center gap-2 border-b px-4 py-1.5 text-[12px]', here ? 'bg-accent/8 text-fg-2' : 'text-fg-2')}>
      {here ? <><HeadMark /> <span className="min-w-0 truncate">Punta de <b className="font-semibold text-accent">{name}</b>, tu rama activa</span></>
        : <><span className={cn('size-2 shrink-0 rounded-full', included ? 'bg-accent' : 'border-[1.5px] border-fg-3')} aria-hidden /><span className="min-w-0 flex-1 truncate">{included ? <><b className="font-semibold">{name}</b> ya lo incluye</> : <><b className="font-semibold">{name}</b> no lo incluye</>}</span>
          <button type="button" onClick={() => void revealCommit(tab, oid, 'HEAD')} className="shrink-0 rounded-sm text-accent hover:underline">Ir a {head.kind === 'branch' ? 'tu rama' : 'HEAD'}</button></>}
    </p>
  )
}

function Parents({ details }: { details: CommitDetails }) {
  const tab = useRepoTab()
  if (details.missingParents.length > 0)
    return <><dt className="text-fg-3">Padres</dt><dd className="text-pretty text-warn">Fuera de este clon poco profundo</dd></>
  if (details.parents.length === 0) return <><dt className="text-fg-3">Padres</dt><dd className="text-fg-2">Ninguno, es un commit raíz</dd></>
  return (
    <>
      <dt className="self-start pt-0.5 text-fg-3">{details.parents.length === 1 ? 'Padre' : 'Padres'}</dt>
      <dd className="flex flex-wrap gap-1.5">
        {details.parents.map((p) => <button key={p} type="button" title={`Ir a ${p}`} onClick={() => void revealCommit(tab, p, shortOid(p))} className="code rounded-sm text-accent hover:underline">{shortOid(p)}</button>)}
      </dd>
      {details.parents.length > 1 && (
        <>
          <dt className="text-fg-3">Comparar</dt>
          <dd role="radiogroup" aria-label="Padre con el que se compara" className="flex flex-wrap gap-1">
            {details.parents.map((p, i) => (
              <button key={p} type="button" role="radio" aria-checked={details.parentIndex === i} onClick={() => selectCommit(tab, details.oid, i)} className="h-6 rounded-sm border border-line-strong px-2 text-[12px] text-fg-2 hover:bg-hover aria-checked:border-accent aria-checked:bg-accent/14 aria-checked:text-accent">con el {i + 1}.º</button>
            ))}
          </dd>
        </>
      )}
    </>
  )
}
