import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { plural, visibleName } from '@/lib/utils'
import { draftOf, moveFiles, setDraft, show } from '@/state/app'
import { closeDialog, notify, useRepoTab, useSnapshot, useTab, type RepoTab } from '@/state/store'
import { useLocalAi } from '@/state/told'
import type { ErrorInfo } from '../../../../shared/errors'
import type { ChangeGroup } from '../../../../shared/types'
import { Failure } from './parts'

/** Deja preparados solo los archivos de un grupo. Lo demás se queda en el disco, tal cual. */
async function prepare(tab: RepoTab, g: ChangeGroup): Promise<void> {
  const own = new Set([...g.paths, ...g.origins])
  const out = tab.state.snapshot.files.filter((f) => f.index !== '.' && f.kind !== 'untracked' && !own.has(f.path)).map((f) => f.id)
  await moveFiles(tab, 'unstage', out)
  // Cada paso cambia el estado: se vuelve a mirar antes del siguiente. Lo que ya estaba preparado a medias se respeta.
  const into = tab.state.snapshot.files.filter((f) => own.has(f.path) && f.index === '.' && f.worktree !== '.').map((f) => f.id)
  await moveFiles(tab, 'stage', into)
  const now = tab.state.snapshot.files.filter((f) => f.index !== '.' && f.kind !== 'untracked')
  if (now.length === 0 || now.some((f) => !own.has(f.path))) return
  const empty = draftOf(tab.state).subject.trim() === '' && draftOf(tab.state).body.trim() === ''
  if (empty) setDraft(tab, { subject: g.title })
  closeDialog(tab)
  show(tab, 'changes')
  notify(tab, { tone: 'ok', title: `${plural(now.length, 'archivo preparado', 'archivos preparados')} de este grupo`, text: empty ? 'El asunto es provisional: cámbialo, o pide una propuesta a la IA local.' : 'El mensaje que tenías escrito sigue igual.' })
}

/** Cambios que no tienen que ver entre sí, para no meterlos en el mismo commit. */
export function GroupsDialog() {
  const tab = useRepoTab()
  const { counts, generation, blocked } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [from, setFrom] = useKept<'index' | 'all'>('dialog:groups:from', counts.staged > 0 ? 'index' : 'all')
  const { language } = useLocalAi()
  const [answer, setAnswer] = useState<{ from: string; list: ChangeGroup[] } | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    if (busy) return
    let live = true
    call('groups', tab.context, from, language).then((list) => { if (live) { setAnswer({ from, list }); setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'STALE_STATE') setError(info) })
    return () => { live = false }
  }, [tab, from, generation, busy, language])
  const list = answer?.from === from ? answer.list : null
  const slow = useDelayed(!list && !error, 250)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(680px,calc(100vw-48px))]" title="¿Es un solo cambio?" description="Junta los archivos que parecen ir de lo mismo, por su nombre y por lo que cambia en ellos. Es una propuesta: decides tú."
      footer={<Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button>}>
      <Segmented label="Qué se mira" value={from} onChange={setFrom} options={[{ value: 'index', label: `Lo preparado (${counts.staged})` }, { value: 'all', label: 'Todo lo cambiado' }]} />
      {slow && <p role="status" className="mt-3 text-fg-3">Mirando qué tienen en común…</p>}
      {error && <Failure error={error} />}
      {list?.length === 0 && <p className="mt-3 text-fg-3">No hay nada que mirar.</p>}
      {list && list.length > 0 && <p role="status" className="mt-3 font-medium">{list.length === 1 ? 'Parece un solo cambio.' : `Parecen ${list.length} cambios distintos.`}</p>}
      <ol aria-label="Grupos" className="mt-2 space-y-2">{list?.map((g) => (
        <li key={g.paths.join('\n')} className="rounded-md border px-3 py-2"><div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="truncate font-medium" title={g.title}>{g.title}</p><p className="text-[12px] text-pretty text-fg-3">{g.why.length > 0 ? g.why.join(' ') : g.paths.length === 1 ? 'No se ve qué lo une a los demás.' : ''}</p></div>
          {(list.length > 1 || from === 'all') && <Button size="sm" disabled={busy || blocked !== null} title={blocked ?? undefined} onClick={() => void prepare(tab, g)}>Preparar solo este</Button>}</div>
          <ul tabIndex={0} className="code mt-1 max-h-28 overflow-y-auto text-[12px] text-fg-2">{g.paths.map((p) => <li key={p} className="truncate" title={p}>{visibleName(p)}</li>)}</ul></li>
      ))}</ol>
    </Dialog>
  )
}
