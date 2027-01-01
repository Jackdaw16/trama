import { Check, GitBranch, GitMerge, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/overlays'
import { call } from '@/lib/api'
import { PENDING } from '@/lib/pending'
import { commitRemarks, decidedIn } from '@/lib/resolution'
import { plural, shortOid, splitPath, visibleName } from '@/lib/utils'
import { act } from '@/state/app'
import { notify, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { PendingInfo, PendingKind } from '../../../../shared/types'
import { Preflight, usePreflight } from './Composer'

const pending = (n: number): string => `${n === 1 ? 'Queda' : 'Quedan'} ${plural(n, 'archivo', 'archivos')} por resolver`

/** El siguiente paso, con las mismas palabras que la cabecera del conflicto. */
export function usePending(): string | null {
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

/** Con una fusión o una reversión en curso, lo único que se puede confirmar es eso. */
export function MergeComposer({ kind, staged }: { kind: PendingKind; staged: number }) {
  const words = PENDING[kind]
  const Icon = kind === 'merge' ? GitMerge : Undo2
  const tab = useRepoTab()
  const { head, counts, generation, files } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const edited = useTab((s) => s.mergeMessage)
  const [info, setInfo] = useState<PendingInfo | null>(null)
  useEffect(() => { call('pendingInfo', tab.context).then(setInfo, () => setInfo(null)) }, [tab, generation])
  const left = counts.conflicts
  const step = usePending()
  const review = usePreflight(staged > 0 && left === 0)
  const message = edited ?? info?.message ?? ''
  const branch = head.kind === 'branch' ? head.branch : null
  const reason = step ? `${step}.` : !branch ? 'HEAD está separado de cualquier rama. Termínalo con Git.' : kind === 'revert' && staged === 0 ? 'Tal como está resuelto, la rama no cambia: no queda nada que revertir. Aborta la reversión.' : message.trim() === '' ? 'Escribe un mensaje.' : null
  const finish = async (): Promise<void> => {
    if (reason || busy) return
    await act(tab, words.finishing, async () => {
      const outcome = await call('finishPending', tab.context, `${message.trim()}\n`)
      tab.set({ mergeMessage: null, resolutions: {}, marks: {} })
      const text = commitRemarks(outcome)?.replace('El tuyo sigue en el editor.', `El tuyo era: ${message.trim()}`)
      notify(tab, { tone: text ? 'warn' : 'ok', title: `${words.name} terminada en ${outcome.branch}: ${shortOid(outcome.oid)}`, ...(text ? { text, sticky: true } : {}) })
    })
  }
  return (
    <form aria-label={words.finish} onSubmit={(e) => { e.preventDefault(); void finish() }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void finish() } }} className="flex max-h-[62%] shrink-0 flex-col border-t bg-base p-2.5">
      <div className="min-h-0 overflow-y-auto">
        <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[12px] text-fg-2">{left === 0 ? <><Check size={13} className="shrink-0 text-add" aria-hidden /><span className="min-w-0 truncate font-semibold text-add">Listo para {words.finish.toLowerCase()}</span></> : <><Icon size={13} className="shrink-0 text-warn" aria-hidden /><span className="min-w-0 shrink-0 font-semibold text-warn">{words.name} en curso · {plural(left, 'conflicto', 'conflictos')}</span></>}{branch && <span className="ml-auto flex min-w-0 items-center gap-1 font-semibold text-accent" title={branch}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{branch}</span></span>}</p>
        <textarea value={message} onChange={(e) => tab.set({ mergeMessage: e.target.value })} aria-label={`Mensaje de ${words.the}`} rows={3} maxLength={50_000} spellCheck={false} className="block max-h-40 min-h-16 w-full resize-none rounded-md border border-line-strong bg-panel px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:border-accent" />
        {review && staged > 0 && <Preflight report={review} files={files} />}
      </div>
      <Tip content={reason ?? `Crea el commit de ${kind === 'merge' ? 'fusión' : 'reversión'} con lo que has resuelto`} {...(reason ? {} : { keys: 'Ctrl Intro' })} side="top">
        <Button type="submit" variant="primary" className="mt-2 h-8.5 w-full" aria-disabled={reason !== null || busy !== null} loading={busy === words.finishing}><span className="truncate">{step ?? `${words.finish}${branch ? ` en ${branch}` : ''}`}</span></Button>
      </Tip>
      <Button variant="ghost" size="sm" className="mt-1 w-full" disabled={busy !== null} onClick={() => openDialog(tab, { kind: 'abort' })}>{words.abort}…</Button>
    </form>
  )
}
