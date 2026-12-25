import { Copy, ShieldCheck, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call } from '@/lib/api'
import { cn, formatNumber, plural } from '@/lib/utils'
import { useDraft } from '@/state/app'
import { askMessage, cancelMessage, closeAssistant, editedSince, previewMessage, takeSuggestion } from '@/state/assistant'
import { dropProposal, propose, stagedKey, takeMessage, written } from '@/state/proposal'
import { closeDialog, notify, openShell, report, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { AiState } from '../../../../shared/types'
import { LanguagePick, LocalBadge, ProposalError, ProposalStatus, ProposalText } from './Proposal'

/** Los mismos caracteres que lleva el JSON, sin escapes. Si algo no encaja, se enseña el JSON. */
function readable(content: string): React.ReactNode {
  try {
    const { idioma, parche } = JSON.parse(content) as { idioma: string; parche: string }
    return <><span className="text-fg-3">idioma: {idioma}{'\n\n'}</span>{parche.split('\n').map((l, i) => <span key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'text-add' : l.startsWith('-') && !l.startsWith('---') ? 'text-del' : /^(diff|@@|index|similarity|rename|---|\+\+\+)/.test(l) ? 'text-fg-3' : undefined}>{l}{'\n'}</span>)}</>
  } catch { return content }
}

/** Las estrellas. En local se propone directamente; con Anthropic, antes se enseña lo que saldría del equipo. */
export function AssistantDialog() {
  const tab = useRepoTab()
  const [ai, setAi] = useState<AiState | null>(null)
  useEffect(() => { call('aiState', tab.id).then(setAi, (e: unknown) => report(tab, e)) }, [tab])
  if (!ai) return null
  return ai.engine === 'local' ? <LocalDialog ai={ai} /> : <RemoteDialog ai={ai} />
}

function LocalDialog({ ai }: { ai: AiState }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const flow = useTab((s) => s.proposals.commit)
  const draft = useDraft()
  const now = stagedKey(snapshot)
  const [language, setLanguage] = useState(flow?.language ?? ai.language)
  const ask = (to = language): void => void propose(tab, 'commit', { language: to, key: stagedKey(tab.state.snapshot), asked: written(tab) })
  // Al abrir se pide sola: no hay nada que configurar. Al volver de otra pestaña se sigue donde estaba.
  const first = useRef(ask)
  useEffect(() => { if (!tab.state.proposals.commit) first.current() }, [tab])
  const close = (): void => { dropProposal(tab, 'commit'); closeDialog(tab) }
  const made = flow?.draft ?? null
  const changed = made && flow?.key !== now ? 'Lo preparado ha cambiado desde que se hizo la propuesta: ya no lo describe.' : null
  const overwrites = made && draft.subject.trim() + draft.body.trim() !== '' ? (written(tab) !== flow?.asked ? 'Has escrito mientras llegaba la propuesta. Si la usas, sustituirá tu texto.' : 'Si la usas, sustituirá lo que tienes escrito.') : null
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }} className="w-[min(600px,calc(100vw-48px))]" title="Propuesta de mensaje" description="Hecha en tu equipo, solo con lo que está preparado. No confirma nada."
      footer={flow?.phase ? <Button onClick={close}>Cancelar</Button>
        : made && !changed ? <><Button onClick={close}>Descartar</Button><Button variant="primary" onClick={() => void takeMessage(tab)}>Usar mensaje</Button></>
          : <><Button onClick={close}>Cerrar</Button><Button variant="primary" onClick={() => ask()}><Sparkles size={14} /> Pedir otra</Button></>}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
        <LocalBadge model={ai.local} />
        <LanguagePick value={language} onChange={(v) => { setLanguage(v); void call('aiConfigure', tab.id, { language: v }).catch(() => undefined); ask(v) }} />
      </div>
      {flow?.phase && <ProposalStatus phase={flow.phase} />}
      {flow?.error && <ProposalError error={flow.error} />}
      {made && <ProposalText draft={made} changed={changed} overwrites={overwrites} />}
    </Dialog>
  )
}

/** Nada sale del equipo sin pasar por esta vista: enseña el contenido exacto y espera un gesto. */
function RemoteDialog({ ai }: { ai: AiState }) {
  const tab = useRepoTab()
  const { generation } = useSnapshot()
  const flow = useTab((s) => s.assistant)
  const draft = useDraft()
  const [raw, setRaw] = useState(false)
  const language = flow?.language ?? ai.language
  // Una vista previa por idioma y por versión del índice.
  useEffect(() => { void previewMessage(tab, language) }, [tab, language, generation])

  const { preview = null, suggestion = null, error = null, waiting = false } = flow ?? {}
  const overwrites = draft.subject.trim() !== '' || draft.body.trim() !== ''
  const edited = flow !== null && editedSince(tab, flow)
  const close = (): void => closeAssistant(tab)

  if (suggestion)
    return (
      <Dialog open onOpenChange={(o) => { if (!o) close() }} title="Propuesta de mensaje" description={edited ? 'Has escrito mientras llegaba la propuesta. Si la usas, sustituirá tu texto.' : overwrites ? 'Si la usas, sustituirá lo que tienes escrito.' : 'Compruébala: el modelo solo ha visto el parche.'}
        footer={<><Button onClick={close}>Descartar</Button><Button variant="primary" onClick={() => takeSuggestion(tab)}>Usar mensaje</Button></>}>
        <div className="selectable rounded-md border bg-base px-3.5 py-3"><p className="font-semibold">{suggestion.subject}</p>{suggestion.body && <p className="mt-2 break-words whitespace-pre-wrap text-fg-2">{suggestion.body}</p>}</div>
      </Dialog>
    )
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }} className="w-[min(760px,calc(100vw-48px))]" title="Sugerir mensaje" description="Esto es exactamente lo que saldría de tu equipo. No se envía nada hasta que lo pidas."
      footer={preview && <>
        <Button className="mr-auto" disabled={waiting} onClick={() => { void call('copyMessageRequest', preview.previewId).then(() => notify(tab, { tone: 'ok', title: 'Solicitud copiada. Pégala en el asistente que uses.' }), (e: unknown) => report(tab, e)) }}><Copy size={14} /> Copiar solicitud</Button>
        {waiting ? <Button onClick={() => cancelMessage(tab)}>Cancelar envío</Button> : <Button onClick={close}>Cancelar</Button>}
        {ai.hasKey ? <Button variant="primary" loading={waiting} disabled={waiting} onClick={() => void askMessage(tab)}>{!waiting && <Sparkles size={14} />} Enviar a Anthropic</Button> : <Button variant="primary" onClick={() => openShell({ kind: 'settings' })}>Añadir clave…</Button>}
      </>}>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Segmented label="Idioma del mensaje" size="sm" value={language} onChange={(v) => { void previewMessage(tab, v); void call('aiConfigure', tab.id, { language: v }) }} options={[{ value: 'es', label: 'Español' }, { value: 'en', label: 'Inglés' }]} />
        {preview && <p className="text-fg-2">{preview.provider}, modelo <span className="code text-fg">{preview.model}</span>, {formatNumber(preview.bytes)} bytes, {plural(preview.files.length, 'archivo', 'archivos')}</p>}
      </div>
      {error && <div role="alert" className="mb-3 rounded-md border border-danger/40 bg-del-bg px-3 py-2"><p>{error.message}</p>{error.detail && <pre className="code selectable mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</div>}
      {preview && (
        <>
          <ul className="mb-3 space-y-1 text-fg-2">{preview.warnings.map((w) => <li key={w} className="flex gap-2 text-pretty"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />{w}</li>)}</ul>
          <details className="mb-2"><summary className="text-fg-2">Instrucciones para el modelo</summary><pre className="code selectable mt-1.5 max-h-44 overflow-auto rounded-md border bg-base p-3 whitespace-pre-wrap">{preview.system}</pre></details>
          <div className="mb-1.5 flex items-center gap-3">
            <p className="min-w-0 flex-1 text-fg-2">Contenido enviado a {preview.endpoint.replace('https://', '')}</p>
            <Segmented label="Formato del contenido" size="sm" value={raw ? 'raw' : 'readable'} onChange={(v) => setRaw(v === 'raw')} options={[{ value: 'readable', label: 'Legible' }, { value: 'raw', label: 'JSON exacto' }]} />
          </div>
          <pre tabIndex={0} aria-label={raw ? 'Contenido exacto' : 'Contenido legible'} className={cn('code selectable max-h-72 overflow-auto rounded-md border bg-base p-3 leading-relaxed whitespace-pre-wrap', raw ? 'break-all' : 'break-words')}>{raw ? preview.content : readable(preview.content)}</pre>
        </>
      )}
    </Dialog>
  )
}
