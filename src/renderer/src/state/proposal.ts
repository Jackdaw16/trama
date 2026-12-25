import type { AiLanguage, RepoSnapshot } from '../../../shared/types'
import { call, operationId, toInfo } from '@/lib/api'
import { draftOf, setDraft } from './app'
import { closeDialog, isActive, notify, type LocalFlow, type ProposalKind, type RepoTab } from './store'

/**
 * Propuestas del modelo local. El recorrido vive en su pestaña, igual que el resto: se puede ir a otro proyecto mientras
 * llega. Lo que llega solo se enseña; ponerlo en su sitio exige un gesto, y antes se comprueba que sigue valiendo.
 */
const put = (tab: RepoTab, kind: ProposalKind, flow: LocalFlow | null): void => tab.set((s) => ({ proposals: { ...s.proposals, [kind]: flow ?? undefined } }))
const patch = (tab: RepoTab, kind: ProposalKind, op: string, change: Partial<LocalFlow>): boolean => {
  const flow = tab.state.proposals[kind]
  if (flow?.op !== op) return false
  put(tab, kind, { ...flow, ...change })
  return true
}

/** Qué describe una propuesta de commit: HEAD y la versión preparada de cada archivo. */
export const stagedKey = (snapshot: RepoSnapshot): string =>
  `${snapshot.head.kind === 'unborn' ? '' : snapshot.head.oid}|${snapshot.files.filter((f) => f.index !== '.').map((f) => `${f.id}${f.indexKey}`).join()}`
export const written = (tab: RepoTab): string => { const d = draftOf(tab.state); return `${d.subject}\u0000${d.body}` }

export interface Ask { language: AiLanguage; key: string; asked: string; ends?: { target: string; source: string } }
export async function propose(tab: RepoTab, kind: ProposalKind, { language, key, asked, ends }: Ask): Promise<void> {
  cancelProposal(tab, kind)
  const op = operationId(`ia-${kind}`)
  put(tab, kind, { op, language, key, asked, phase: 'loading', draft: null, error: null })
  try {
    const draft = kind === 'commit' ? await call('draftCommit', tab.context, language, op) : await call('draftPr', tab.context, ends!.target, ends!.source, language, op)
    if (patch(tab, kind, op, { phase: null, draft }) && !isActive(tab)) tab.set({ unseen: 'ok' })
  } catch (error) {
    const info = toInfo(error)
    if (info.code === 'CANCELLED') { if (tab.state.proposals[kind]?.op === op) put(tab, kind, null) }
    else if (patch(tab, kind, op, { phase: null, error: info }) && !isActive(tab)) tab.set({ unseen: 'error' })
  }
}
export function cancelProposal(tab: RepoTab, kind: ProposalKind): void {
  const flow = tab.state.proposals[kind]
  if (flow?.phase) void call('cancelOperation', flow.op).catch(() => undefined)
}
export function dropProposal(tab: RepoTab, kind: ProposalKind): void {
  cancelProposal(tab, kind)
  put(tab, kind, null)
}
/** El proceso principal tiene la última palabra: si lo descrito ya no es lo que hay, no se aplica nada. */
export async function takeProposal(tab: RepoTab, kind: ProposalKind, apply: (text: { subject: string; body: string }) => void): Promise<void> {
  const flow = tab.state.proposals[kind]
  if (!flow?.draft) return
  try {
    await call('confirmDraft', tab.id, flow.draft.draftId)
    if (tab.state.proposals[kind] !== flow) return
    put(tab, kind, null)
    apply({ subject: flow.draft.subject, body: flow.draft.body })
  } catch (error) {
    patch(tab, kind, flow.op, { draft: null, error: toInfo(error) })
  }
}
export function takeMessage(tab: RepoTab): Promise<void> {
  return takeProposal(tab, 'commit', (text) => {
    setDraft(tab, text)
    closeDialog(tab)
    notify(tab, { tone: 'ok', title: 'Mensaje colocado. Revísalo antes de confirmar.' })
  })
}
