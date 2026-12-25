import type { AiLanguage } from '../../../shared/types'
import { call, toInfo } from '@/lib/api'
import { draftOf, setDraft } from './app'
import { closeDialog, isActive, notify, type AssistantFlow, type RepoTab } from './store'

/**
 * El recorrido del asistente vive en su pestaña: se puede ir a otro proyecto mientras llega la propuesta. La
 * respuesta solo se escribe aquí, y colocarla en el mensaje exige un gesto en este mismo diálogo.
 */
const update = (tab: RepoTab, flow: AssistantFlow, patch: Partial<AssistantFlow>): AssistantFlow | null => {
  if (tab.state.assistant !== flow) return null
  const next = { ...flow, ...patch }
  tab.set({ assistant: next })
  return next
}
const written = (tab: RepoTab): string => { const d = draftOf(tab.state); return `${d.subject}\u0000${d.body}` }
/** El borrador ha cambiado desde que se pidió la propuesta. */
export const editedSince = (tab: RepoTab, flow: AssistantFlow): boolean => flow.suggestion !== null && written(tab) !== flow.asked

const signatures = new WeakMap<RepoTab, string>()
/** Prepara la vista previa del contenido exacto. No se repite si lo preparado y el idioma son los mismos. */
export async function previewMessage(tab: RepoTab, language: AiLanguage): Promise<void> {
  const current = tab.state.assistant
  if (current?.waiting || current?.suggestion) return
  const { snapshot } = tab.state
  const signature = `${language}|${snapshot.head.kind === 'unborn' ? '' : snapshot.head.oid}|${snapshot.files.filter((f) => f.index !== '.').map((f) => `${f.id}${f.indexKey}`).join()}`
  if (current?.preview && signatures.get(tab) === signature) return
  signatures.set(tab, signature)
  const flow: AssistantFlow = { language, preview: null, suggestion: null, error: null, waiting: false, asked: '' }
  tab.set({ assistant: flow })
  try {
    update(tab, flow, { preview: await call('previewMessage', tab.context, language) })
  } catch (error) {
    signatures.delete(tab)
    update(tab, flow, { error: toInfo(error) })
  }
}

export async function askMessage(tab: RepoTab): Promise<void> {
  const { assistant } = tab.state
  if (!assistant?.preview || assistant.waiting) return
  const flow = update(tab, assistant, { waiting: true, error: null, asked: written(tab) })
  if (!flow) return
  try {
    const suggestion = await call('generateMessage', assistant.preview.previewId)
    if (update(tab, flow, { waiting: false, suggestion }) && !isActive(tab)) tab.set({ unseen: 'ok' })
  } catch (error) {
    const info = toInfo(error)
    signatures.delete(tab)
    if (update(tab, flow, { waiting: false, error: info.code === 'CANCELLED' ? null : info }) && info.code !== 'CANCELLED' && !isActive(tab)) tab.set({ unseen: 'error' })
  }
}
export const cancelMessage = (tab: RepoTab): void => {
  const { assistant } = tab.state
  if (assistant?.preview && assistant.waiting) void call('cancelMessage', assistant.preview.previewId).catch(() => undefined)
}
export function closeAssistant(tab: RepoTab): void {
  cancelMessage(tab)
  tab.set({ assistant: null })
  closeDialog(tab)
}
export function takeSuggestion(tab: RepoTab): void {
  const suggestion = tab.state.assistant?.suggestion
  if (!suggestion) return
  setDraft(tab, { subject: suggestion.subject, body: suggestion.body })
  closeAssistant(tab)
  notify(tab, { tone: 'ok', title: 'Mensaje colocado. Revísalo antes de confirmar.' })
}
