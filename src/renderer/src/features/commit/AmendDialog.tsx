import { GitBranch, GitBranchPlus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Warn } from '@/features/compare/MergeDialog'
import { DiffBody } from '@/features/diff/DiffPane'
import { FileList } from '@/features/diff/FileList'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatFull, formatWhen, plural, shortOid } from '@/lib/utils'
import { confirmAmend } from '@/state/amend'
import { closeDialog, openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { AmendContent, AmendPlan, DiffDoc } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'

const GUIDE = 72
const split = (message: string): { subject: string; body: string } => { const at = message.indexOf('\n'); return at < 0 ? { subject: message, body: '' } : { subject: message.slice(0, at), body: message.slice(at + 1).replace(/^\n+/, '') } }

/**
 * Corregir el último commit: qué rama, qué commit, qué entra y cómo queda, antes de sustituirlo. Lo que se confirma es lo
 * que se ve: si algo se mueve, se vuelve a calcular y hace falta otra confirmación. Lo escrito no se pierde por ello.
 */
export function AmendDialog() {
  const tab = useRepoTab()
  const { generation, remotes } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const [plan, setPlan] = useState<AmendPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  /** Lo escrito es para un commit concreto. Si el último pasa a ser otro, no se le pone encima. */
  const [draft, setDraft] = useKept<{ oid: string; subject: string; body: string } | null>('dialog:amend:message', null)
  const [chosen, setChosen] = useKept<AmendContent | null>('dialog:amend:content', null)
  const [open, setOpen] = useKept<string | null>('dialog:amend:file', null)
  const running = busy === 'Corrigiendo el commit'
  const seen = useRef<AmendPlan | null>(null)
  useEffect(() => {
    if (tab.state.busy === 'Corrigiendo el commit') return
    let live = true
    call('planAmend', tab.context).then((next) => {
      if (!live) return
      // Los números del botón cambian solos: se avisa, para que nadie confirme otra cosa por inercia.
      if (seen.current?.commit?.oid === next.commit?.oid && seen.current?.files && JSON.stringify(seen.current.files.staged) !== JSON.stringify(next.files?.staged ?? null)) setStale('Lo preparado ha cambiado mientras lo mirabas. La propuesta ya es la nueva: revísala.')
      seen.current = next
      setPlan(next)
    }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, generation, attempt])
  const slow = useDelayed(!plan && !error, 250)
  const close = (): void => { if (!running) closeDialog(tab) }

  if (!plan?.planId || !plan.commit || !plan.files) return (
    <Dialog open onOpenChange={close} title="Corregir el último commit" footer={<><Button onClick={close}>Cerrar</Button></>}>
      {slow && <p role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Revisando…</p>}
      {error && <div role="alert"><Warn>{error.message}</Warn></div>}
      {plan && <Refused plan={plan} />}
    </Dialog>
  )

  const { commit, files, branch } = plan
  const usable = plan.files.staged !== null
  const content: AmendContent = usable ? (chosen ?? 'staged') : 'message'
  const original = split(commit.message)
  const mine = draft?.oid === commit.oid ? draft : null
  const { subject, body } = mine ?? original
  const write = (next: { subject: string; body: string }): void => setDraft({ oid: commit.oid, ...next })
  const same = subject.trim() === original.subject.trim() && body.trim() === original.body.trim()
  const reason = subject.trim() === '' ? 'Escribe un asunto.' : content === 'message' && same ? 'Cambia el mensaje: no hay nada más que corregir.' : null
  const shown = content === 'staged' ? files.staged! : files.message
  const added = new Set(plan.staged)
  const file = open !== null && shown.files.some((f) => f.path === open) ? open : (shown.files[0]?.path ?? null)
  const length = [...subject].length
  const submit = async (): Promise<void> => {
    if (reason || busy) return
    setError(null); setStale(null)
    const result = await confirmAmend(tab, plan, content, body.trim() ? `${subject.trim()}\n\n${body.replace(/\s+$/, '')}\n` : `${subject.trim()}\n`)
    if (!result || result === 'done') return
    if ('stale' in result) setStale(result.stale); else setError(result.error)
    setAttempt((n) => n + 1)
  }
  return (
    <Dialog open onOpenChange={close} onEscape={(e) => { if (running) e.preventDefault() }} className="h-[min(86vh,680px)] w-[min(1040px,calc(100vw-48px))]" title="Corregir el último commit"
      footer={<>
        <p className="mr-auto min-w-0 truncate text-[12px] text-fg-3" title={reason ?? undefined}>{reason ?? `Sustituye a ${shortOid(commit.oid)}, que se guarda antes. No se publica nada.`}</p>
        <Button disabled={running} onClick={close}>Cancelar</Button>
        <Button variant="primary" disabled={reason !== null || busy !== null} loading={running} onClick={() => void submit()}><span className="max-w-90 truncate">{content === 'message' ? 'Corregir solo el mensaje' : `Corregir con ${plural(plan.staged.length, 'archivo preparado', 'archivos preparados')}`} en {branch}</span></Button>
      </>}>
      <form className="grid h-full min-h-0 grid-cols-[minmax(290px,2fr)_minmax(0,3fr)] gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit() } }}>
        <div className="min-h-0 overflow-y-auto pr-1 pb-1">
          <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-3"><span className="shrink-0">Corriges en</span><span className="flex min-w-0 items-center gap-1 font-semibold text-accent" title={branch!}><GitBranch size={12} className="shrink-0" aria-hidden /><span className="truncate">{branch}</span></span><span className="min-w-0 truncate" title={plan.worktree}>de {plan.repository}</span></p>
          <p className="mt-0.5 truncate text-[12px] text-fg-3" title={`${commit.oid}\n${commit.author.name} <${commit.author.email}>\n${formatFull(commit.author.time)}`}><span className="code">{shortOid(commit.oid)}</span> de {commit.author.name}, {formatWhen(commit.author.time)}. Autor y fecha se conservan.</p>
          {draft && !mine && <div role="alert"><Warn>El último commit ya no es {shortOid(draft.oid)}: ahora es {shortOid(commit.oid)}. Lo que habías escrito era para el otro y no se le pone a este: «{draft.subject}».</Warn></div>}
          {stale && <div role="alert"><Warn>{stale}</Warn></div>}
          {error && <div role="alert" className="mt-2.5 rounded-md border border-danger/40 bg-del-bg px-3 py-2"><p className="text-pretty">{error.message}</p>{error.detail && <pre className="code selectable mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</div>}
          <div role="radiogroup" aria-label="Qué se corrige" className="mt-3 space-y-1.5">
            <Option value="staged" checked={content === 'staged'} disabled={!usable} title="El mensaje y lo preparado" onChange={setChosen}
              note={plan.stagedStop?.text ?? (usable ? `${plural(plan.staged.length, 'archivo preparado entra', 'archivos preparados entran')} en el commit.${plan.unstaged > 0 ? ' Lo que está sin preparar, no.' : ''}` : 'No hay nada preparado que añadir.')} />
            <Option value="message" checked={content === 'message'} title="Solo el mensaje" onChange={setChosen}
              note={plan.staged.length > 0 ? `${plural(plan.staged.length, 'archivo preparado sigue preparado', 'archivos preparados siguen preparados')} y fuera del commit.` : 'El contenido no cambia.'} />
          </div>
          <div className="mt-3 rounded-md border border-line-strong bg-base focus-within:border-accent">
            <div className="flex items-center">
              <input autoFocus value={subject} onChange={(e) => write({ subject: e.target.value, body })} aria-label="Asunto corregido" placeholder="Asunto del commit" maxLength={500} spellCheck={false} className="h-9 min-w-0 flex-1 bg-transparent px-2.5 font-medium outline-none" />
              <span className={cn('px-2 text-[12px]', length > GUIDE ? 'text-warn' : 'text-fg-3')} title={`Recomendado hasta ${GUIDE}`}>{length > GUIDE ? `+${length - GUIDE}` : GUIDE - length}</span>
            </div>
            <textarea value={body} onChange={(e) => write({ subject, body: e.target.value })} aria-label="Descripción corregida" placeholder="Descripción opcional" rows={4} maxLength={50_000} spellCheck={false} className="block max-h-52 w-full resize-none border-t bg-transparent px-2.5 py-1.5 outline-none [field-sizing:content] focus-visible:outline-none" />
          </div>
          {plan.notes.map((n) => <Warn key={n}>{n}</Warn>)}
          <p className="mt-3 text-[12px] text-pretty text-fg-3">{remotes.length === 0 ? 'Este clon no tiene remotos: el commit solo está aquí.' : `No consta publicado en ningún remoto que conozca este clon. ${plan.lastFetch ? `Último Fetch, ${formatWhen(plan.lastFetch / 1000)}.` : 'No consta ningún Fetch.'} Si lo enviaste y el envío se cortó, haz Fetch antes.`}</p>
          <details className="mt-3 text-[12px] text-fg-2"><summary className="cursor-pointer text-fg-3 hover:text-fg">Qué hará Git</summary>
            <p className="code selectable mt-1.5 break-all">{content === 'message' ? 'git commit --amend --allow-empty -F -' : 'git commit --amend -F -'}</p>
            <p className="mt-1 text-pretty">{content === 'message' ? 'Sobre un índice aparte con lo que ya lleva el commit: lo preparado no participa.' : 'Sobre una copia de lo preparado que acabas de revisar.'} {plan.hooks.length > 0 ? `Se ejecutará${plan.hooks.length === 1 ? ' el hook' : 'n los hooks'} ${plan.hooks.join(', ')}.` : 'El repositorio no tiene hooks de commit.'}</p>
            <p className="mt-1 text-pretty">Antes se guarda una referencia local a la versión actual. Recupera ese commit, no lo preparado ni lo que solo está en el disco.</p>
          </details>
        </div>
        <section aria-label="Cómo quedará el commit" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border">
          <div className="flex h-[38%] min-h-24 shrink-0 flex-col border-b"><FileList name="Archivos del commit corregido" kept={`dialog:amend:list:${content}`} files={shown.files} open={file} truncated={shown.truncated} empty="Este commit no cambia archivos." {...(content === 'staged' ? { tagged: { paths: added, label: 'preparado' } } : {})} onOpen={(path) => { if (path) setOpen(path) }} /></div>
          <div className="min-h-0 flex-1">{file && <Preview key={`${plan.planId}:${content}:${file}`} plan={plan} content={content} path={file} />}</div>
        </section>
      </form>
    </Dialog>
  )
}

function Option({ value, checked, disabled = false, title, note, onChange }: { value: AmendContent; checked: boolean; disabled?: boolean; title: string; note: string; onChange: (v: AmendContent) => void }) {
  return (
    <button type="button" role="radio" aria-checked={checked} disabled={disabled} onClick={() => onChange(value)} className="flex w-full items-start gap-2.5 rounded-md border px-2.5 py-1.5 text-left enabled:hover:bg-hover aria-checked:border-accent aria-checked:bg-accent/8 disabled:cursor-not-allowed">
      <span aria-hidden className={cn('mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border', checked ? 'border-accent' : 'border-line-strong')}>{checked && <span className="size-1.5 rounded-full bg-accent" />}</span>
      <span className="min-w-0"><span className={cn('block font-medium', disabled && 'text-fg-3')}>{title}</span><span className="block text-[12px] text-pretty text-fg-2">{note}</span></span>
    </button>
  )
}

function Preview({ plan, content, path }: { plan: AmendPlan; content: AmendContent; path: string }) {
  const tab = useRepoTab()
  const [doc, setDoc] = useState<DiffDoc | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    let live = true
    call('readAmendDiff', tab.context, plan.planId!, content, path).then((d) => { if (live) setDoc(d) }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
  }, [tab, plan, content, path])
  return <DiffBody doc={doc} error={error} loading={!doc && !error} action={null} scroll={`amend:${content}:${path}`} />
}

/** Por qué no, y qué se puede hacer en su lugar. */
function Refused({ plan }: { plan: AmendPlan }) {
  const tab = useRepoTab()
  const { commit, stops } = plan
  return (
    <>
      {commit && <p className="truncate text-fg-2"><span className="code text-fg-3">{shortOid(commit.oid)}</span> {split(commit.message).subject || 'Sin asunto'}</p>}
      {stops.map((s) => <Warn key={s.code}>{s.text}</Warn>)}
      {commit && !stops.some((s) => s.code === 'operation' || s.code === 'nothing') && <Button size="sm" className="mt-3" onClick={() => openDialog(tab, { kind: 'branch', start: commit.oid, label: shortOid(commit.oid) })}><GitBranchPlus size={14} /> Crear rama desde aquí…</Button>}
    </>
  )
}
