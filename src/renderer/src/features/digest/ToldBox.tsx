import { Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Caution, ProposalError } from '@/features/commit/Proposal'
import { ThreadProgress } from '@/features/workspace/ThreadProgress'
import type { ErrorInfo } from '../../../../shared/errors'
import type { Told } from '../../../../shared/types'

/** Lo que escribe el modelo local, siempre marcado como suyo y con lo que ha leído al lado. Nunca sustituye a lo comprobado. */
export function ToldBox({ model, label, told, error, asking, onAsk, onCancel, children }: { model: string | null; label: string; told: Pick<Told, 'text' | 'seen' | 'notes'> | null; error: ErrorInfo | null; asking: boolean; onAsk: () => void; onCancel: () => void; children?: ReactNode }) {
  if (model === null) return null
  return (
    <section aria-label="Con la IA local" className="mt-4 border-t pt-3">
      <div className="flex items-center gap-2"><Sparkles size={14} className="shrink-0 text-fg-3" aria-hidden /><p className="min-w-0 flex-1 truncate text-[12px] text-fg-3" title={model}>En este equipo, sin conexión. Puede equivocarse.</p>{asking ? <Button size="sm" onClick={onCancel}>Cancelar</Button> : <Button size="sm" onClick={onAsk}>{told ? 'Pedir otra vez' : label}</Button>}</div>
      {asking && <p role="status" className="mt-2 flex items-center gap-2.5 text-fg-2"><ThreadProgress percent={null} /> Leyendo y escribiendo…</p>}
      {error && <div className="mt-2"><ProposalError error={error} /></div>}
      {told && <>
        {told.text === null ? <p role="status" className="mt-2 text-pretty text-fg-2">Lo que ha escrito no se sostenía con los datos, así que no se enseña.</p>
          : <div role="group" tabIndex={0} aria-label="Lo que dice la IA local" className="selectable mt-2 max-h-56 overflow-y-auto rounded-md border bg-base px-3 py-2 break-words whitespace-pre-wrap">{told.text}</div>}
        {told.notes.map((n) => <Caution key={n}>{n}</Caution>)}
        {children}
        {told.seen && <details className="mt-2 text-[12px]"><summary className="cursor-pointer text-fg-3 hover:text-fg">Lo que ha leído</summary><pre tabIndex={0} className="code selectable mt-1 max-h-40 overflow-auto rounded-md border bg-base p-2 break-words whitespace-pre-wrap text-fg-2">{told.seen}</pre></details>}
      </>}
    </section>
  )
}
