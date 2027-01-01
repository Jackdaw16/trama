import { Archive, GitBranchPlus, GitCompareArrows, ListOrdered, Tag } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/form'
import { Dialog, Tip } from '@/components/ui/overlays'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { formatFull, formatWhen, plural, shortOid } from '@/lib/utils'
import { askForget, openInBranch } from '@/state/amend'
import { commitEnd, startCompare } from '@/state/compare'
import { recoverFiles, restoreStash } from '@/state/parts'
import { restoreTag } from '@/state/refs'
import { closeDialog, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { RecoveryPoint } from '../../../../shared/types'

/** Lo que cada versión de Trama sabe nombrar. Una posterior puede dejar otras. */
const OPERATION: Record<string, { name: string; after: string; unknown: string }> = {
  amend: { name: 'Corrección del último commit de', after: 'Pasó a', unknown: 'No consta cómo acabó.' },
  uncommit: { name: 'Se deshizo el último commit de', after: 'La rama volvió a', unknown: 'No consta cómo acabó.' },
  clean: { name: 'Se borró la rama', after: 'Estaba entera en', unknown: 'No consta que llegara a borrarse.' },
  tag: { name: 'Se eliminó el tag', after: '', unknown: '' },
  rebase: { name: 'Se ordenaron los commits de', after: 'Pasó a', unknown: 'No consta cómo acabó.' },
  prune: { name: 'Se retiró la copia de la rama remota', after: '', unknown: '' },
  worktree: { name: 'Se retiró la carpeta', after: '', unknown: '' },
  move: { name: 'Se movieron commits a otra rama desde', after: 'Pasó a', unknown: 'No consta cómo acabó.' },
  stash: { name: 'Se eliminó de la lista el stash', after: '', unknown: '' },
  discard: { name: 'Copia de lo que no estaba preparado.', after: '', unknown: '' },
  'rebase-abort': { name: 'Lo que llevaba hecho un rebase abortado en', after: '', unknown: '' },
  'pick-abort': { name: 'Lo que llevaba hecho una serie abortada en', after: '', unknown: '' }
}
const OTHER = { name: 'Otra operación en', after: 'Pasó a', unknown: 'No consta cómo acabó.' }
/** A partir de aquí se proponen para limpiar. Nunca se quitan solos. */
export const OLD_AFTER = 30 * 24 * 3600_000

export function RecoveryDialog() {
  const tab = useRepoTab()
  const { generation, blocked, tags, stashes } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [points, setPoints] = useState<RecoveryPoint[] | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [now] = useState(() => Date.now())
  // Quitar un punto no mueve ninguna rama: también hay que releer cuando acaba una escritura.
  useEffect(() => {
    if (busy) return
    let live = true
    call('recoveryPoints', tab.context).then((p) => { if (live) { setPoints(p); setError(null) } }, (e: unknown) => { if (live) setError(toInfo(e)) })
    return () => { live = false }
  }, [tab, generation, busy])
  const list = points ?? []
  const old = list.filter((p) => now - p.at > OLD_AFTER)
  const chosen = list.filter((p) => picked.has(p.id))
  const toggle = (id: string): void => setPicked((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next })
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(720px,calc(100vw-48px))]" title="Puntos de recuperación"
      description="Antes de sustituir o deshacer un commit, o de borrar una rama, un tag o un stash, Trama guarda dónde estaba. Al descartar cambios de un archivo, guarda una copia de lo que había."
      footer={<>
        {old.length > 0 && <Button variant="ghost" onClick={() => setPicked(new Set(old.map((p) => p.id)))}>Elegir los de más de 30 días ({old.length})</Button>}
        <Button variant="ghost" onClick={() => openDialog(tab, { kind: 'moves' })}>Movimientos…</Button>
        <span className="flex-1" />
        {list.length > 0 && <Button variant="danger" disabled={chosen.length === 0 || busy} onClick={() => askForget(tab, chosen)}>{chosen.length > 0 ? `Quitar ${plural(chosen.length, 'punto', 'puntos')}…` : 'Quitar…'}</Button>}
        <Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button>
      </>}>
      {error && <div role="alert"><Warn>{error.message}</Warn></div>}
      {points?.length === 0 && <p className="text-fg-3">Todavía no hay ninguno en este repositorio.</p>}
      {list.length > 0 && <p className="mb-2 text-[12px] text-pretty text-fg-3">Están solo en este clon y no caducan: se quedan hasta que los quites tú.</p>}
      <ul aria-label="Puntos guardados" className="divide-y border-y empty:border-0">
        {list.map((p) => { const words = OPERATION[p.operation] ?? OTHER; return (
          <li key={p.id} className="flex items-start gap-3 py-2">
            <Checkbox label={`Elegir ${shortOid(p.oid)}`} className="mt-0.5" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 items-baseline gap-2"><span className="code shrink-0 text-fg-3" title={p.oid}>{shortOid(p.oid)}</span><span className="min-w-0 truncate font-medium" title={p.subject}>{p.subject || 'Sin asunto'}</span></p>
              <p className="mt-0.5 text-[12px] text-pretty text-fg-2">{words.name} <b className="font-semibold text-fg">{p.branch ?? 'una rama que no consta'}</b>, <time title={formatFull(p.at / 1000)}>{formatWhen(p.at / 1000)}</time>. {p.after ? <>{words.after} <span className="code">{shortOid(p.after)}</span>.</> : words.unknown}{p.worktree && <> Se hizo en <span className="break-all">{p.worktree}</span>.</>}</p>
              <p className="mt-0.5 text-[12px] text-fg-3">{p.only ? 'Ninguna rama lo contiene: solo está aquí.' : 'También está en alguna rama.'}</p>
            </div>
            {p.after && <Tip content="Comparar los dos commits"><Button variant="ghost" size="icon-sm" aria-label={`Comparar ${shortOid(p.oid)} con ${shortOid(p.after)}`} onClick={() => { closeDialog(tab); void startCompare(tab, commitEnd(p.oid), commitEnd(p.after!), { mode: 'states' }) }}><GitCompareArrows size={14} /></Button></Tip>}
            {p.after && (p.operation === 'amend' || p.operation === 'rebase') && <Tip content="Comparar las dos series, commit a commit"><Button variant="ghost" size="icon-sm" aria-label={`Comparar las series de ${shortOid(p.oid)} y ${shortOid(p.after)}`} onClick={() => openDialog(tab, { kind: 'series', before: commitEnd(p.oid), after: commitEnd(p.after!) })}><ListOrdered size={14} /></Button></Tip>}
            {p.operation === 'tag' && p.branch && !tags.some((t) => t.name === p.branch) && <Button size="sm" aria-disabled={blocked !== null} title={blocked ?? undefined} onClick={() => { if (!blocked) void restoreTag(tab, p.branch!, p.oid) }}><Tag size={14} /> Volver a crearlo</Button>}
            {p.operation === 'stash' && !stashes.some((s) => s.oid === p.oid) && <Button size="sm" aria-disabled={blocked !== null} title={blocked ?? undefined} onClick={() => { if (!blocked) void restoreStash(tab, p.oid, p.branch ?? 'Stash recuperado') }}><Archive size={14} /> Devolver a la lista</Button>}
            {p.operation === 'discard' && !stashes.some((s) => s.oid === p.oid) && <Button size="sm" aria-disabled={blocked !== null} title={blocked ?? undefined} onClick={() => { if (!blocked) void recoverFiles(tab, p.oid, p.branch ?? 'Cambios descartados') }}><Archive size={14} /> Recuperar archivos…</Button>}
            {p.operation !== 'tag' && p.operation !== 'stash' && p.operation !== 'discard' && <Button size="sm" aria-disabled={blocked !== null} title={blocked ?? undefined} onClick={() => { if (!blocked) openInBranch(tab, p) }}><GitBranchPlus size={14} /> {p.operation === 'clean' ? 'Recuperar la rama…' : 'Abrir en otra rama…'}</Button>}
          </li>
        ) })}
      </ul>
    </Dialog>
  )
}
