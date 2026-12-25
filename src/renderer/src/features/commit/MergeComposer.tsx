import { Check, GitBranch, GitMerge } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/overlays'
import { call } from '@/lib/api'
import { commitRemarks, decidedIn } from '@/lib/resolution'
import { plural, shortOid, splitPath, visibleName } from '@/lib/utils'
import { act } from '@/state/app'
import { notify, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { MergeInfo } from '../../../../shared/types'
import { Preflight, usePreflight } from './Composer'

const pending = (n: number): string => `${n === 1 ? 'Queda' : 'Quedan'} ${plural(n, 'archivo', 'archivos')} por resolver`

/** El siguiente paso, con las mismas palabras que la cabecera del conflicto. */
function usePending(): string | null {
  const { files, counts } = useSnapshot()
  const only = counts.conflicts === 1 ? files.find((f) => f.kind === 'unmerged') : undefined
  const marks = useTab((s) => (only ? s.marks[only.path] : undefined))
  const decided = useTab((s) => (only ? decidedIn(s.resolutions[only.path]) : 0))
  if (counts.conflicts === 0) return null
  if (!only || !marks || marks.worktreeKey !== only.worktreeKey) return pending(counts.conflicts)
  const name = visibleName(splitPath(only.path).name)
  const left = marks.total - decided
  return marks.total === 0 ? `Falta marcar ${name} como resuelto` : left === 0 ? `Falta guardar ${name}` : `${left === 1 ? 'Falta un tramo' : `Faltan ${left} tramos`} de ${name}`
}

/** Mientras hay una fusión en curso, lo único que se puede confirmar es la propia fusión. */
export function MergeComposer({ staged }: { staged: number }) {
  const tab = useRepoTab()
  const { head, counts, generation, files } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const edited = useTab((s) => s.mergeMessage)
  const [info, setInfo] = useState<MergeInfo | null>(null)
  useEffect(() => { call('mergeInfo', tab.context).then(setInfo, () => setInfo(null)) }, [tab, generation])
  const left = counts.conflicts
  const step = usePending()
  const review = usePreflight(staged > 0 && left === 0)
  const message = edited ?? info?.message ?? ''
  const branch = head.kind === 'branch' ? head.branch : null
  const reason = step ? `${step}.` : !branch ? 'HEAD está separado de cualquier rama. Termina esta fusión con Git.' : message.trim() === '' ? 'Escribe un mensaje.' : null
  const finish = async (): Promise<void> => {
    if (reason || busy) return
    await act(tab, 'Terminando la fusión', async () => {
      const outcome = await call('finishMerge', tab.context, `${message.trim()}\n`)
      tab.set({ mergeMessage: null, resolutions: {}, marks: {} })
      const text = commitRemarks(outcome)?.replace('El tuyo sigue en el editor.', `El tuyo era: ${message.trim()}`)
      notify(tab, { tone: text ? 'warn' : 'ok', title: `Fusión terminada en ${outcome.branch}: ${shortOid(outcome.oid)}`, ...(text ? { text, sticky: true } : {}) })
    })
  }
  return (
    <form aria-label="Terminar la fusión" onSubmit={(e) => { e.preventDefault(); void finish() }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void finish() } }} className="flex max-h-[62%] shrink-0 flex-col border-t bg-base p-2.5">
      <div className="min-h-0 overflow-y-auto">
        <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[12px] text-fg-2">{left === 0 ? <><Check size={13} className="shrink-0 text-add" aria-hidden /><span className="min-w-0 truncate font-semibold text-add">Listo para terminar la fusión</span></> : <><GitMerge size={13} className="shrink-0 text-warn" aria-hidden /><span className="min-w-0 shrink-0 font-semibold text-warn">Fusión en curso · {plural(left, 'conflicto', 'conflictos')}</span></>}{branch && <span className="ml-auto flex min-w-0 items-center gap-1 font-semibold text-accent" title={branch}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{branch}</span></span>}</p>
        <textarea value={message} onChange={(e) => tab.set({ mergeMessage: e.target.value })} aria-label="Mensaje de la fusión" rows={3} maxLength={50_000} spellCheck={false} className="block max-h-40 min-h-16 w-full resize-none rounded-md border border-line-strong bg-panel px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:border-accent" />
        {review && staged > 0 && <Preflight report={review} files={files} />}
      </div>
      <Tip content={reason ?? 'Crea el commit de fusión con lo que has resuelto'} {...(reason ? {} : { keys: 'Ctrl Intro' })} side="top">
        <Button type="submit" variant="primary" className="mt-2 h-8.5 w-full" aria-disabled={reason !== null || busy !== null} loading={busy === 'Terminando la fusión'}><span className="truncate">{step ?? `Terminar la fusión${branch ? ` en ${branch}` : ''}`}</span></Button>
      </Tip>
      <Button variant="ghost" size="sm" className="mt-1 w-full" disabled={busy !== null} onClick={() => openDialog(tab, { kind: 'abort' })}>Abortar fusión…</Button>
    </form>
  )
}
