import { ArrowRight, GitBranch } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Warn } from '@/features/compare/MergeDialog'
import { Outlook } from '@/features/compare/Outlook'
import { call, toInfo } from '@/lib/api'
import { uncommitOutlook } from '@/lib/outlook'
import { useDelayed, useKept } from '@/lib/hooks'
import { formatWhen, plural, shortOid, visibleName } from '@/lib/utils'
import { UNDOING, confirmUncommit } from '@/state/undo'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { UncommitKeep, UncommitPlan } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'
import { Choice, Failure, Files, Refused } from './parts'

const TITLE = 'Deshacer el último commit'
/** Deshacer el último commit: a dónde vuelve la rama y dónde se quedan sus cambios. El disco no cambia nunca. */
export function UncommitDialog() {
  const tab = useRepoTab()
  const { generation, remotes } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<UncommitPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [chosen, setChosen] = useKept<UncommitKeep>('dialog:uncommit:keep', 'index')
  const running = busy === UNDOING
  useEffect(() => {
    if (tab.state.busy === UNDOING) return
    let live = true
    call('planUncommit', tab.context).then((next) => {
      if (!live) return
      // Si el último commit pasa a ser otro, lo que se iba a deshacer ya no es lo que se estaba leyendo.
      setPlan((before) => { if (before?.commit && next.commit && before.commit.oid !== next.commit.oid) setStale('El último commit ya es otro.'); return next })
    }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, generation, attempt])
  const slow = useDelayed(!plan && !error, 250)
  const close = (): void => { if (!running) closeDialog(tab) }

  if (!plan?.planId || !plan.commit || !plan.files || !plan.parent) return (
    <Dialog open onOpenChange={close} title={TITLE} footer={<Button onClick={close}>Cerrar</Button>}>
      {slow && <p role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Revisando…</p>}
      {error && <Failure error={error} />}
      {plan && <Refused commit={plan.commit} stops={plan.stops} />}
    </Dialog>
  )

  const { commit, files, parent, branch, staged, hidden, diskStop } = plan
  const keep = diskStop ? 'index' : chosen
  const subject = commit.message.split('\n', 1)[0] || 'Sin asunto'
  const n = files.files.length
  const submit = async (): Promise<void> => {
    if (busy) return
    setError(null); setStale(null)
    const result = await confirmUncommit(tab, plan, keep)
    if (!result || result === 'done') return
    if ('stale' in result) setStale(result.stale); else setError(result.error)
    setAttempt((x) => x + 1)
  }
  return (
    <Dialog open onOpenChange={close} onEscape={(e) => { if (running) e.preventDefault() }} className="w-[min(600px,calc(100vw-48px))]" title={TITLE}
      footer={<>
        <Button disabled={running} onClick={close}>Cancelar</Button>
        <Button autoFocus variant="primary" disabled={busy !== null} loading={running} onClick={() => void submit()}><span className="max-w-80 truncate">Deshacer el commit en {branch}</span></Button>
      </>}>
      <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-3"><span className="shrink-0">Deshaces en</span><span className="flex min-w-0 items-center gap-1 font-semibold text-accent" title={branch!}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{branch}</span></span><span className="min-w-0 truncate" title={plan.worktree}>de {plan.repository}</span></p>
      <div className="mt-2 flex items-stretch gap-1.5">
        <Step role="Se deshace" oid={commit.oid} subject={subject} note={`${commit.author.name}, ${formatWhen(commit.author.time)}`} />
        <span className="flex shrink-0 items-center text-fg-3" aria-hidden><ArrowRight size={16} /></span>
        <Step role="La rama vuelve a" oid={parent.oid} subject={parent.subject || 'Sin asunto'} />
      </div>
      {stale && <div role="alert"><Warn>{stale} La propuesta se ha actualizado: revísala antes de confirmar.</Warn></div>}
      {error && <Failure error={error} />}
      <div role="radiogroup" aria-label="Dónde se quedan los cambios" className="mt-3 space-y-1.5">
        <Choice<UncommitKeep> value="index" checked={keep === 'index'} title="Dejar los cambios preparados" onChange={setChosen}
          note={`${n === 0 ? 'Este commit no cambia archivos.' : `${plural(n, 'archivo queda listo', 'archivos quedan listos')} para otro commit.`}${staged.length > 0 ? ` Lo que ya estaba preparado (${plural(staged.length, 'archivo', 'archivos')}) sigue igual, junto a ${n === 1 ? 'él' : 'ellos'}.` : ''}`} />
        <Choice<UncommitKeep> value="disk" checked={keep === 'disk'} disabled={diskStop !== null} title="Dejarlos sin preparar" onChange={setChosen}
          note={diskStop?.text ?? `Se quedan solo en el disco, para elegir otra vez qué entra.${staged.length > 0 ? ` También deja de estar preparado lo que ya lo estaba (${plural(staged.length, 'archivo', 'archivos')}).` : ''}`} />
      </div>
      {keep === 'disk' && hidden.length > 0 && <Warn>{hidden.length === 1 ? `${visibleName(hidden[0]!)} seguirá en el disco, pero no saldrá` : `${hidden.length} archivos seguirán en el disco, pero no saldrán`} en Cambios: un .gitignore lo{hidden.length === 1 ? '' : 's'} oculta.{hidden.length > 1 && <span className="code selectable mt-0.5 block break-all text-fg-2">{hidden.slice(0, 5).map(visibleName).join(', ')}{hidden.length > 5 ? ` y ${hidden.length - 5} más` : ''}</span>}</Warn>}
      <Files name="Archivos del commit que se deshace" files={files} />
      {plan.notes.map((x) => <Warn key={x}>{x}</Warn>)}
      <p className="mt-3 text-[12px] text-pretty text-fg-3">Ningún archivo del disco cambia. El commit se guarda antes en Puntos de recuperación. {remotes.length === 0 ? 'Este clon no tiene remotos: el commit solo está aquí.' : `No consta publicado en ningún remoto que conozca este clon. ${plan.lastFetch ? `Último Fetch, ${formatWhen(plan.lastFetch / 1000)}.` : 'No consta ningún Fetch.'}`}</p>
      <Outlook of={uncommitOutlook(plan, keep, remotes.length > 0)}>
        <p className="code selectable mt-1.5 break-all">git reset {keep === 'index' ? '--soft' : '--mixed'} {shortOid(parent.oid)}</p>
        <p className="mt-1 text-pretty">El efecto es ese, pero la rama solo se mueve si sigue en {shortOid(commit.oid)}{keep === 'disk' ? ' y lo preparado no ha cambiado' : ''}. Si otro programa confirma a la vez, no se hace nada.</p>
      </Outlook>
    </Dialog>
  )
}

function Step({ role, oid, subject, note }: { role: string; oid: string; subject: string; note?: string }) {
  return <div title={`${oid}\n${subject}`} className="min-w-0 flex-1 rounded-md border border-line-strong px-2.5 py-1.5"><span className="block text-[12px] text-fg-3">{role}</span><span className="flex min-w-0 items-baseline gap-1.5"><span className="code shrink-0 text-fg-3">{shortOid(oid)}</span><span className="min-w-0 truncate font-semibold">{subject}</span></span>{note && <span className="block truncate text-[12px] text-fg-3">{note}</span>}</div>
}
