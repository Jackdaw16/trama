import { ShieldCheck, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Segmented } from '@/components/ui/form'
import type { LocalFlow } from '@/state/store'
import type { AiLanguage } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'

/** Piezas comunes de una propuesta local: se ven igual en un commit y en una pull request. */
export function LocalBadge({ model }: { model: string | null }) {
  return <p className="flex min-w-0 items-center gap-1.5 text-fg-2" title={model ? `Modelo: ${model}` : undefined}><ShieldCheck size={15} className="shrink-0 text-add" aria-hidden /><span className="truncate"><b className="font-semibold text-fg">Local · sin conexión</b>{model && <span className="text-fg-3"> · {model}</span>}</span></p>
}
export function LanguagePick({ value, disabled, onChange }: { value: AiLanguage; disabled?: boolean; onChange: (v: AiLanguage) => void }) {
  return <div className={disabled ? 'pointer-events-none opacity-60' : undefined}><Segmented label="Idioma de la propuesta" size="sm" value={value} onChange={onChange} options={[{ value: 'es', label: 'Español' }, { value: 'en', label: 'Inglés' }]} /></div>
}
export function ProposalStatus({ phase }: { phase: NonNullable<LocalFlow['phase']> }) {
  return <p role="status" className="flex items-center gap-2.5 text-fg-2"><ThreadProgress percent={null} /> {phase === 'loading' ? 'Cargando modelo…' : 'Generando…'}</p>
}
export function ProposalError({ error }: { error: NonNullable<LocalFlow['error']> }) {
  return <div role="alert" className="rounded-md border border-danger/40 bg-del-bg px-3 py-2"><p className="text-pretty">{error.message}</p>{error.detail && <pre className="code selectable mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</div>
}
export const Caution = ({ children }: { children: ReactNode }) => <p className="mt-2 flex gap-2 text-pretty text-fg-2"><TriangleAlert size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden /><span>{children}</span></p>

export function ProposalText({ draft, changed, overwrites }: { draft: NonNullable<LocalFlow['draft']>; changed: string | null; overwrites: string | null }) {
  return (
    <>
      <div aria-label="Propuesta" role="group" className="selectable max-h-72 overflow-y-auto rounded-md border bg-base px-3.5 py-3"><p className="font-semibold break-words">{draft.subject}</p>{draft.body && <p className="mt-2 break-words whitespace-pre-wrap text-fg-2">{draft.body}</p>}</div>
      {draft.source === 'summary' && <p className="mt-2 text-[12px] font-medium text-fg-3">Resumen automático, sin modelo</p>}
      {draft.notes.map((n) => <Caution key={n}>{n}</Caution>)}
      {changed ? <Caution>{changed}</Caution> : overwrites && <Caution>{overwrites}</Caution>}
      {draft.seen !== null && <details className="mt-3"><summary className="text-fg-2">Lo que ha leído el modelo</summary><pre tabIndex={0} aria-label="Lo que ha leído el modelo" className="code selectable mt-1.5 max-h-48 overflow-auto rounded-md border bg-base p-3 break-words whitespace-pre-wrap">{draft.seen}</pre></details>}
    </>
  )
}
