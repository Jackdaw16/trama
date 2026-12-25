import { Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { call } from '@/lib/api'
import { shortOid } from '@/lib/utils'
import { dropProposal, propose, takeProposal } from '@/state/proposal'
import { report, useRepoTab, useSnapshot, useTab, type Route } from '@/state/store'
import type { AiState, PrCompare } from '../../../../shared/types'
import { LanguagePick, LocalBadge, ProposalError, ProposalStatus, ProposalText } from '../commit/Proposal'

/**
 * Título y descripción con el modelo local. Es otra cosa que consultar GitHub o publicar: solo lee commits que ya están en
 * este clon, y funciona aunque no haya red, sesión ni GitHub CLI. Describe lo mismo que se ha revisado: lo publicado, si
 * GitHub lo ha dicho, y si no, las ramas tal como están aquí.
 */
export function PrProposal({ route, compare, text, disabled, onApply }: { route: Route; compare: PrCompare | null; text: { title: string; body: string; edited: boolean }; disabled: boolean; onApply: (text: { title: string; body: string }) => void }) {
  const tab = useRepoTab()
  const flow = useTab((s) => s.proposals.pr)
  const { branches, remoteBranches } = useSnapshot()
  const [ai, setAi] = useState<AiState | null>(null)
  useEffect(() => { call('aiState', tab.id).then(setAi, (e: unknown) => report(tab, e)) }, [tab])
  const oid = (end: string): string => [...branches, ...remoteBranches].find((b) => b.ref === end)?.oid ?? end
  const missing = compare?.from === 'github'
  const ends = compare && !missing ? { target: compare.base, source: compare.head } : { target: route.target.end, source: route.source.end }
  const key = `${oid(ends.target)}..${oid(ends.source)}`
  const written = `${text.title}\u0000${text.body}`
  if (!ai) return null
  const language = flow?.language ?? ai.language
  const ask = (to = language): void => void propose(tab, 'pr', { language: to, key, asked: written, ends })
  const made = flow?.draft ?? null
  const changed = made && flow?.key !== key ? 'Las ramas ya no son las que describe esta propuesta.' : null
  const overwrites = made && text.edited ? (written !== flow?.asked ? 'Has escrito mientras llegaba la propuesta. Si la usas, sustituirá tu título y tu descripción.' : 'Si la usas, sustituirá el título y la descripción que has escrito.') : null
  return (
    <section aria-label="Propuesta del modelo local" className="mt-3.5 rounded-md border px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <LocalBadge model={ai.local} />
        <div className="flex items-center gap-2">
          <LanguagePick value={language} disabled={disabled} onChange={(v) => { void call('aiConfigure', tab.id, { language: v }).then(setAi, () => undefined); if (flow) ask(v) }} />
          {!flow && <Button size="sm" disabled={disabled || missing || ai.local === null} onClick={() => ask()}><Sparkles size={13} /> Proponer texto</Button>}
          {flow?.phase && <Button size="sm" onClick={() => dropProposal(tab, 'pr')}>Cancelar</Button>}
        </div>
      </div>
      {!flow && <p className="mt-1.5 text-pretty text-fg-3">{ai.local === null ? 'Esta copia de Trama no lleva el modelo. Puedes escribir el texto.' : missing ? 'Este clon no tiene los commits que hay en GitHub. Haz Fetch para poder proponer un texto, o escríbelo.' : 'Lee los commits de este clon. No consulta GitHub ni publica nada.'}</p>}
      {flow?.phase && <div className="mt-2.5"><ProposalStatus phase={flow.phase} /></div>}
      {flow?.error && <div className="mt-2.5"><ProposalError error={flow.error} /></div>}
      {made && (
        <div className="mt-2.5">
          {made.range && <p className="mb-2 text-fg-2">Lo que aporta <span className="code">{shortOid(made.range.to)}</span> a <span className="code">{shortOid(made.range.from)}</span> desde su base común, <span className="code">{shortOid(made.range.base)}</span>.</p>}
          <ProposalText draft={made} changed={changed} overwrites={overwrites} />
        </div>
      )}
      {flow && !flow.phase && (
        <div className="mt-2.5 flex justify-end gap-2">
          <Button size="sm" onClick={() => dropProposal(tab, 'pr')}>{made ? 'Descartar' : 'Cerrar'}</Button>
          {made && !changed ? <Button size="sm" variant="primary" disabled={disabled} onClick={() => void takeProposal(tab, 'pr', ({ subject, body }) => onApply({ title: subject, body }))}>{text.edited ? 'Sustituir mi texto' : 'Usar texto'}</Button>
            : <Button size="sm" disabled={disabled || missing} onClick={() => ask()}>Pedir otra</Button>}
        </div>
      )}
    </section>
  )
}
