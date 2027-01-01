import { Archive, Eraser, FolderGit2, GitBranchPlus, GitCommitHorizontal, GitMerge, ListOrdered, Pencil, RotateCcw, Tag, Trash2, Undo2, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { formatFull, formatWhen, shortOid } from '@/lib/utils'
import { openInBranch } from '@/state/amend'
import { recoverFiles, restoreStash } from '@/state/parts'
import { restoreTag } from '@/state/refs'
import { goToCommit } from '@/state/trace'
import { closeDialog, openDialog, useRepoTab, useSnapshot, useTab, type RepoTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { DeedKind, Operation, OperationWay, OperationsPage } from '../../../../shared/types'

/** `said`: lo que va delante del nombre de la rama, del tag o de la carpeta. */
const KIND: Record<DeedKind, { said: string; icon: LucideIcon }> = {
  commit: { said: 'Commit en', icon: GitCommitHorizontal }, amend: { said: 'Commit corregido en', icon: Pencil }, uncommit: { said: 'Commit deshecho en', icon: Undo2 }, merge: { said: 'Fusión en', icon: GitMerge }, pull: { said: 'Pull en', icon: GitMerge },
  rebase: { said: 'Commits ordenados o recolocados en', icon: ListOrdered }, 'cherry-pick': { said: 'Commit copiado a', icon: GitCommitHorizontal }, revert: { said: 'Reversión en', icon: RotateCcw }, reset: { said: 'Vuelta a otro commit en', icon: Undo2 }, move: { said: 'Commits movidos desde', icon: GitBranchPlus },
  clean: { said: 'Rama borrada:', icon: Trash2 }, tag: { said: 'Tag eliminado:', icon: Tag }, prune: { said: 'Copia remota retirada:', icon: Trash2 }, worktree: { said: 'Carpeta retirada:', icon: FolderGit2 }, stash: { said: 'Stash eliminado de la lista:', icon: Archive },
  discard: { said: '', icon: Eraser }, abort: { said: 'Lo que llevaba una operación abortada en', icon: Undo2 }, switch: { said: 'Cambio a', icon: GitCommitHorizontal }, branch: { said: 'Rama', icon: GitBranchPlus }, other: { said: 'Cambio en', icon: GitCommitHorizontal }
}
const WAY: Record<OperationWay, { verb: string; text: string }> = {
  undo: { verb: 'Deshacer…', text: 'Nadie más lo tiene: se puede quitar de la rama y conservar los cambios.' }, revert: { verb: 'Revertir…', text: '' },
  branch: { verb: 'Abrir en otra rama…', text: 'Trama guardó cómo estaba antes, y no caduca.' }, tag: { verb: 'Volver a crearlo', text: 'Trama guardó a qué apuntaba.' },
  stash: { verb: 'Devolver a la lista', text: 'Trama lo guardó antes de quitarlo.' }, files: { verb: 'Recuperar archivos…', text: 'Hay una copia de lo que no estaba preparado.' }
}
type Filter = 'all' | 'undo' | 'revert' | 'copy'
const fits = (o: Operation, f: Filter): boolean => f === 'all' || (f === 'copy' ? o.way !== null && o.way !== 'undo' && o.way !== 'revert' : o.way === f)
const PAGE = 60

function act(tab: RepoTab, o: Operation): void {
  if (o.way === 'undo') openDialog(tab, { kind: 'uncommit' })
  else if (o.way === 'revert') openDialog(tab, { kind: 'revert', oid: o.target! })
  else if (o.way === 'tag') void restoreTag(tab, o.name, o.target!)
  else if (o.way === 'stash') void restoreStash(tab, o.target!, o.name || 'Stash recuperado')
  else if (o.way === 'files') void recoverFiles(tab, o.target!, o.name)
  else openInBranch(tab, { oid: o.target!, branch: o.name || null, operation: o.point ? o.kind : 'other' })
}

/** Todo lo hecho en este clon, en un solo sitio, con la única salida que tiene sentido hoy para cada cosa. */
export function OperationsDialog() {
  const tab = useRepoTab()
  const { generation, blocked } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [page, setPage] = useState<OperationsPage | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [filter, setFilter] = useKept<Filter>('dialog:operations:filter', 'all')
  const [limit, setLimit] = useState(PAGE)
  const [now] = useState(() => Date.now())
  useEffect(() => {
    if (busy) return
    let live = true
    call('operations', tab.context).then((p) => { if (live) { setPage(p); setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'STALE_STATE') setError(info) })
    return () => { live = false }
  }, [tab, generation, busy])
  const items = useMemo(() => (page?.items ?? []).filter((o) => fits(o, filter)), [page, filter])
  const slow = useDelayed(!page && !error, 250)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(700px,88vh)] w-[min(800px,calc(100vw-48px))]" title="Historial de operaciones" description="Lo que se ha hecho en este clon, con Trama o con otro programa, y cómo volver atrás en cada caso. Mirarlo no cambia nada."
      footer={<><Button variant="ghost" onClick={() => openDialog(tab, { kind: 'recovery' })}>Puntos de recuperación…</Button><Button variant="ghost" onClick={() => openDialog(tab, { kind: 'moves' })}>Movimientos…</Button><span className="flex-1" /><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      <Select aria-label="Qué se ve" value={filter} onChange={(e) => { setFilter(e.target.value as Filter); setLimit(PAGE) }}><option value="all">Todo</option><option value="undo">Se puede deshacer aquí</option><option value="revert">Se revierte con un commit nuevo</option><option value="copy">Hay una copia que recuperar</option></Select>
      {slow && <p role="status" className="mt-3 text-fg-3">Leyendo lo que se ha hecho…</p>}
      {error && <Failure error={error} />}
      {page && items.length === 0 && <p className="mt-4 text-fg-3">{page.items.length === 0 ? 'Todavía no consta nada en este clon.' : 'No hay nada de eso.'}</p>}
      <ul aria-label="Operaciones" className="mt-2 divide-y border-y empty:border-0">{items.slice(0, limit).map((o) => { const { said, icon: Icon } = KIND[o.kind]; const way = o.way && WAY[o.way]; return (
        <li key={o.id} className="flex items-start gap-3 py-2">
          <Icon size={15} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-baseline gap-2"><span className="min-w-0 truncate">{said && <span className="text-fg-2">{said} </span>}<b className="font-semibold">{o.name || 'una rama que no consta'}</b></span><time className="ml-auto shrink-0 text-[12px] text-fg-3" title={formatFull(o.at)}>{formatWhen(o.at, now)}</time></p>
            {o.kind !== 'discard' && o.kind !== 'stash' && <p className="flex min-w-0 items-baseline gap-2 text-[12px]"><span className="code shrink-0 text-fg-3">{shortOid((o.after ?? o.before)!)}</span><span className="min-w-0 truncate text-fg-2" title={o.subject}>{o.subject || 'Sin asunto'}</span></p>}
            <p className="text-[12px] text-pretty text-fg-3">{o.note ?? way?.text}</p>
          </div>
          {way ? <Button size="sm" disabled={blocked !== null || busy} title={blocked ?? undefined} onClick={() => act(tab, o)}>{o.kind === 'clean' ? 'Recuperar la rama…' : way.verb}</Button> : o.after && <Button size="sm" variant="ghost" onClick={() => goToCommit(tab, o.after!)}>Ver en el historial</Button>}
        </li>
      ) })}</ul>
      {items.length > limit && <Button className="mt-2" onClick={() => setLimit((n) => n + PAGE)}>Ver más</Button>}
      {page?.truncated && items.length <= limit && <p className="mt-2 text-[12px] text-fg-3">Se enseñan las últimas. Las anteriores siguen en el registro de Git.</p>}
    </Dialog>
  )
}
