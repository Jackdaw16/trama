import { Check, GitBranch, GitMerge } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Stop, Warn } from '@/features/compare/MergeDialog'
import { DiffBody } from '@/features/diff/DiffPane'
import { FileList } from '@/features/diff/FileList'
import { Outlook } from '@/features/compare/Outlook'
import { call, toInfo } from '@/lib/api'
import { revertOutlook } from '@/lib/outlook'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatWhen, plural, shortOid, visibleName } from '@/lib/utils'
import { REVERTING, confirmRevert } from '@/state/undo'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { DiffDoc, RevertPlan } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'
import { Choice, Failure } from './parts'

const TITLE = 'Revertir un commit'
/** Un commit nuevo que deshace otro: en qué rama, cómo queda cada archivo y con qué mensaje, antes de crearlo. */
export function RevertDialog({ oid }: { oid: string }) {
  const tab = useRepoTab()
  const { generation, counts } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<RevertPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  /** Padre que se conserva. No se propone ninguno: depende de qué se fusionó. */
  const [mainline, setMainline] = useKept<number | null>(`dialog:revert:mainline:${oid}`, null)
  const [message, setMessage] = useKept<string | null>(`dialog:revert:message:${oid}`, null)
  const [open, setOpen] = useKept<string | null>(`dialog:revert:file:${oid}`, null)
  const running = busy === REVERTING
  const seen = useRef<RevertPlan | null>(null)
  useEffect(() => {
    if (tab.state.busy === REVERTING) return
    let live = true
    call('planRevert', tab.context, oid, mainline).then((next) => {
      if (!live) return
      if (seen.current && seen.current.head !== next.head) setStale(seen.current.branch === next.branch ? `${next.branch ?? 'La rama'} se ha movido.` : 'Ya no estás en la misma rama.')
      seen.current = next
      setError(null); setPlan(next)
    }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, oid, mainline, generation, attempt])
  const slow = useDelayed(!plan && !error, 250)
  const close = (): void => { if (!running) closeDialog(tab) }
  const clashes = useMemo(() => new Set(plan?.conflicts), [plan])

  // Sin nada que enseñar, basta con decir por qué.
  if (!plan || (!plan.files && plan.parents.length === 0) || plan.stops.some((s) => s.code === 'nothing')) return (
    <Dialog open onOpenChange={close} title={TITLE} footer={<Button onClick={close}>Cerrar</Button>}>
      {slow && <p role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Revisando…</p>}
      {error && <Failure error={error} />}
      {plan && <><p className="truncate text-fg-2"><span className="code text-fg-3">{shortOid(plan.commit.oid)}</span> {plan.commit.subject || 'Sin asunto'}</p>{plan.stops.map((s) => <Stop key={s.code} stop={s} back={{ kind: 'revert', oid }} />)}</>}
    </Dialog>
  )

  const { commit, branch, conflicts, files, parents } = plan
  const text = message ?? plan.message ?? ''
  // Al cambiar de padre se recalcula. Mientras, lo que hay en pantalla es la respuesta a otra pregunta.
  const late = parents.length > 0 && plan.mainline !== mainline
  const reason = late ? 'Recalculando…' : parents.length > 0 && mainline === null ? 'Elige qué se conserva.' : !plan.planId ? 'Arregla antes lo que se indica.' : text.trim() === '' ? 'Escribe un mensaje.' : null
  const shown = late ? null : files
  const file = shown && (open !== null && shown.files.some((f) => f.path === open) ? open : (shown.files[0]?.path ?? null))
  const submit = async (): Promise<void> => {
    if (reason || busy) return
    setError(null); setStale(null)
    const result = await confirmRevert(tab, plan, `${text.trim()}\n`)
    if (!result || result === 'done') return
    if ('stale' in result) setStale(result.stale); else setError(result.error)
    setAttempt((n) => n + 1)
  }
  return (
    <Dialog open onOpenChange={close} onEscape={(e) => { if (running) e.preventDefault() }} className="h-[min(86vh,680px)] w-[min(1040px,calc(100vw-48px))]" title={TITLE}
      footer={<>
        <p className="mr-auto min-w-0 truncate text-[12px] text-fg-3">{reason ?? `${shortOid(commit.oid)} se queda en el historial. No se publica nada.`}</p>
        <Button disabled={running} onClick={close}>Cancelar</Button>
        <Button variant="primary" disabled={reason !== null || busy !== null} loading={running} onClick={() => void submit()}><span className="max-w-90 truncate">{conflicts.length > 0 ? 'Empezar a revertir' : 'Revertir'} en {branch}</span></Button>
      </>}>
      <form className="grid h-full min-h-0 grid-cols-[minmax(290px,2fr)_minmax(0,3fr)] gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit() } }}>
        <div className="min-h-0 overflow-y-auto pr-1 pb-1">
          <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-3"><span className="shrink-0">Un commit nuevo en</span><span className="flex min-w-0 items-center gap-1 font-semibold text-accent" title={branch ?? undefined}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{branch}</span></span><span className="min-w-0 truncate" title={plan.worktree}>de {plan.repository}</span></p>
          <p className="mt-0.5 text-[12px] text-fg-3">deshace <span className="code">{shortOid(commit.oid)}</span> de {commit.author}, {formatWhen(commit.time)}:</p>
          <p className="mt-0.5 font-semibold text-pretty break-words">{commit.subject || 'Sin asunto'}</p>
          {stale && <div role="alert"><Warn>{stale} La propuesta se ha actualizado: revísala antes de confirmar.</Warn></div>}
          {error && <Failure error={error} />}
          {parents.length > 0 && <>
            <p className="mt-3 text-pretty text-fg-2">Es un commit de fusión. Elige qué se conserva; lo que llegó por el otro lado es lo que se deshace.</p>
            <div role="radiogroup" aria-label="Qué se conserva" className="mt-1.5 space-y-1.5">
              {parents.map((p, i) => <Choice key={p.oid} value={i + 1} checked={mainline === i + 1} title={i === 0 ? 'La rama que recibió la fusión' : parents.length > 2 ? `La rama fusionada ${i}` : 'La rama que se fusionó'} note={`${shortOid(p.oid)} ${p.subject || 'Sin asunto'}`} onChange={setMainline} />)}
            </div>
          </>}
          {shown && <div role="status" className="mt-3 flex gap-2.5">{conflicts.length > 0 ? <GitMerge size={17} className="mt-0.5 shrink-0 text-warn" aria-hidden /> : <Check size={17} className="mt-0.5 shrink-0 text-add" aria-hidden />}
            <div className="min-w-0"><p className={cn('font-semibold', conflicts.length > 0 ? 'text-warn' : 'text-add')}>{conflicts.length > 0 ? plural(conflicts.length, 'conflicto previsto', 'conflictos previstos') : 'Sin conflictos'}</p>
              <p className="text-pretty text-fg-2">{conflicts.length > 0 ? `Un commit posterior cambió lo mismo. La reversión quedará abierta en Cambios para resolverlo${conflicts.length === 1 ? '' : 's'}, y podrás abortarla.` : 'Lo que hicieron los commits posteriores se conserva.'}</p>
              {conflicts.length > 0 && <p className="code selectable mt-0.5 break-all text-fg-2">{conflicts.slice(0, 5).map(visibleName).join(', ')}{conflicts.length > 5 ? ` y ${conflicts.length - 5} más` : ''}</p>}
            </div></div>}
          {!late && plan.stops.map((s) => <Stop key={s.code} stop={s} back={{ kind: 'revert', oid }} />)}
          {!late && plan.message !== null && <label className="mt-3 block"><span className="mb-1 block font-medium">Mensaje del commit</span>
            <textarea value={text} onChange={(e) => setMessage(e.target.value)} rows={4} maxLength={50_000} spellCheck={false} className="block max-h-52 w-full resize-none rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:border-accent" /></label>}
          {!late && plan.notes.map((n) => <Warn key={n}>{n}</Warn>)}
          <Outlook of={late ? null : revertOutlook(plan, counts)}>
            <p className="code selectable mt-1.5 break-all">git revert --no-commit {plan.mainline !== null && `-m ${plan.mainline} `}{shortOid(commit.oid)}</p>
            {conflicts.length === 0 && <p className="code selectable break-all">git commit -F -</p>}
            <p className="mt-1 text-pretty">No reescribe nada, así que vale también para lo ya publicado. Se ejecutan los hooks de commit del repositorio.</p>
          </Outlook>
        </div>
        <section aria-label="Cómo quedará la rama" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border">
          {shown ? <>
            <div className="flex h-[38%] min-h-24 shrink-0 flex-col border-b"><FileList name="Archivos que cambian al revertir" kept={`dialog:revert:list:${oid}`} files={shown.files} open={file} truncated={shown.truncated} empty="No cambia ningún archivo." clashes={clashes} onOpen={(path) => { if (path) setOpen(path) }} /></div>
            <div className="min-h-0 flex-1">{file && <Preview key={`${plan.head}:${plan.mainline}:${file}`} plan={plan} path={file} />}</div>
          </> : <p className="m-auto max-w-80 px-6 text-center text-pretty text-fg-3">{late ? 'Calculando cómo quedaría…' : 'Elige qué se conserva y aquí verás cómo queda cada archivo.'}</p>}
        </section>
      </form>
    </Dialog>
  )
}

function Preview({ plan, path }: { plan: RevertPlan; path: string }) {
  const tab = useRepoTab()
  const [doc, setDoc] = useState<DiffDoc | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    let live = true
    call('readRevertDiff', tab.context, plan.commit.oid, path).then((d) => { if (live) setDoc(d) }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, plan, path])
  return <DiffBody doc={doc} error={error} loading={!doc && !error} action={null} scroll={`revert:${plan.commit.oid}:${path}`} />
}
