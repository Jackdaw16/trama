import type { RenamePlan, SequenceOutcome, SequencePlan, TagAction, TagPlan, TrackingPlan } from '../../../shared/types'
import type { ErrorInfo } from '../../../shared/errors'
import { call, toInfo } from '@/lib/api'
import { ONGOING } from '@/lib/pending'
import { plural, shortOid, stashTitle } from '@/lib/utils'
import { act, copyText, explain, runTransport, show } from './app'
import { revealCommit } from './history'
import { openFirstConflict } from './integrate'
import { closeDialog, notify, openDialog, type RepoTab } from './store'

/** Nombres, seguimiento, tags y series a medias: cómo se confirma cada cosa y cómo se cuenta lo que ha pasado. */

/** `stale`: algo ha cambiado y hay que mirarlo otra vez. `error`: no se ha hecho, y el diálogo sigue abierto. */
export type Result = { stale: string } | { error: ErrorInfo } | 'done' | undefined
export const settle = (tab: RepoTab, e: unknown): Result => {
  const error = toInfo(e)
  if (error.code === 'STALE_STATE') return { stale: error.message }
  if (error.code !== 'RESULT_UNKNOWN') return { error }
  closeDialog(tab)
  explain(tab, e)
  return 'done'
}

export const TRACKING = 'Cambiando el seguimiento'
export const confirmTracking = (tab: RepoTab, plan: TrackingPlan): Promise<Result> => act(tab, TRACKING, async (): Promise<Result> => {
  try {
    const { branch, follows } = await call('confirmTracking', tab.id, plan.planId!)
    closeDialog(tab)
    notify(tab, { tone: 'ok', title: follows ? `${branch} sigue ahora a ${follows}` : `${branch} ya no sigue a ninguna rama remota` })
    return 'done'
  } catch (e) { return settle(tab, e) }
})

export const RENAMING = 'Renombrando la rama'
export const confirmRename = (tab: RepoTab, plan: RenamePlan, name: string, detach: boolean): Promise<Result> => act(tab, RENAMING, async (): Promise<Result> => {
  try {
    const out = await call('confirmRename', tab.id, plan.planId!, name, detach)
    // El mensaje a medias es de la rama, y la rama es la misma.
    tab.set((s) => { const { [plan.ref]: draft, ...rest } = s.drafts; return draft ? { drafts: { ...rest, [`refs/heads/${out.to}`]: draft } } : {} })
    closeDialog(tab)
    notify(tab, {
      tone: out.untidy ? 'warn' : 'ok', title: `${out.from} se llama ahora ${out.to}`, sticky: out.untidy,
      text: out.untidy ? `No se ha podido quitar el seguimiento: sigue a ${out.follows}.` : out.follows ? `Sigue publicando en ${out.follows}. En el remoto no ha cambiado nada.` : 'En el remoto no ha cambiado nada.'
    })
    return 'done'
  } catch (e) { return settle(tab, e) }
})

const TAGGED: Record<TagAction, (p: TagPlan) => string> = {
  publish: (p) => `Tag ${p.name} publicado en ${p.remote}`, fetch: (p) => `Tag ${p.name} traído de ${p.remote}`, 'delete-local': (p) => `Tag ${p.name} eliminado de este clon`, 'delete-remote': (p) => `Tag ${p.name} eliminado de ${p.remote}`
}
/** Devuelve 'done' también si el resultado es incierto: entonces lo que toca es volver a consultar. */
export const confirmTag = (tab: RepoTab, plan: TagPlan): Promise<Result> => act(tab, 'Cambiando tags', async (): Promise<Result> => {
  try {
    const out = await runTransport(tab, 'tag', plan.action === 'delete-local' ? 'Eliminando' : 'Conectando', (id) => call('confirmTag', tab.id, plan.planId, id))
    if (!out) return undefined
    notify(tab, { tone: out.moved ? 'warn' : 'ok', title: TAGGED[plan.action](plan), ...(out.moved ? { sticky: true, text: `${plan.remote} lo había cambiado mientras lo mirabas: ahora es ${shortOid(out.oid)}.` } : {}), ...(out.pointId ? { text: 'Se ha guardado en Puntos de recuperación.', action: { label: 'Recuperar…', run: () => openDialog(tab, { kind: 'recovery' }) } } : {}) })
    return 'done'
  } catch (e) {
    const error = toInfo(e)
    return error.code === 'STALE_STATE' ? { stale: error.message } : { error }
  }
})

export const restoreTag = (tab: RepoTab, name: string, oid: string): Promise<unknown> => act(tab, 'Recuperando el tag', async () => {
  await call('restoreTag', tab.context, name, oid)
  notify(tab, { tone: 'ok', title: `Tag ${name} creado de nuevo en este clon` })
})

export const CONTINUING = 'Continuando'
/** Lo que ha quedado después de continuar, omitir o abortar. */
export function tellSequence(tab: RepoTab, out: SequenceOutcome, verb: 'continue' | 'skip' | 'abort'): void {
  const words = ONGOING[out.kind]
  const kept = out.saved ? { text: `Lo que habías decidido está en el stash «${stashTitle(out.saved.title)}».` } : {}
  tab.set({ undo: null, resolutions: {}, marks: {} })
  if (out.status === 'conflicts') {
    openFirstConflict(tab)
    notify(tab, { tone: 'warn', title: `Paso ${out.info.done} de ${out.info.total}: ${plural(out.info.conflicts, 'conflicto', 'conflictos')} en «${out.info.current?.subject ?? ''}»`, ...kept })
  } else if (out.status === 'stopped') {
    show(tab, 'changes')
    notify(tab, { tone: 'warn', title: `${words.name} detenido en el paso ${out.info.done} de ${out.info.total}`, text: out.info.empty ? 'Este commit ya no cambia nada: omítelo para seguir.' : 'Revisa cómo está y continúa.' })
  } else if (verb === 'abort') {
    notify(tab, { tone: 'ok', sticky: out.saved !== null, title: `${words.aborted}. ${out.branch ?? 'HEAD'} está como antes de empezar.`, ...kept, ...(out.saved ? { action: { label: 'Aplicar el stash…', run: () => openDialog(tab, { kind: 'apply-stash', oid: out.saved!.oid, title: out.saved!.title }) } } : {}) })
  } else notify(tab, { tone: 'ok', title: `${words.done}${out.branch ? ` en ${out.branch}` : ''}`, ...kept, action: { label: 'Ver en historial', run: () => void revealCommit(tab, out.oid, shortOid(out.oid)) } })
}
export const continueSequence = (tab: RepoTab): Promise<unknown> => act(tab, CONTINUING, async () => tellSequence(tab, await call('continueSequence', tab.context), 'continue'))
export const confirmSequence = (tab: RepoTab, plan: SequencePlan): Promise<Result> => act(tab, plan.action === 'skip' ? 'Omitiendo el commit' : 'Abortando', async (): Promise<Result> => {
  try {
    const out = await call('confirmSequence', tab.id, plan.planId!)
    closeDialog(tab)
    tellSequence(tab, out, plan.action)
    return 'done'
  } catch (e) { return settle(tab, e) }
})

export const copyCommand = (tab: RepoTab, command: string): Promise<void> => copyText(tab, command, 'Orden')
