import type { CleanBranch, CleanPlan, RevertPlan, UncommitKeep, UncommitPlan } from '../../../shared/types'
import type { ErrorInfo } from '../../../shared/errors'
import { call, toInfo } from '@/lib/api'
import { pendingOf } from '@/lib/pending'
import { commitRemarks } from '@/lib/resolution'
import { plural, shortOid } from '@/lib/utils'
import { act, draftKey, draftOf, explain, setDraft, show } from './app'
import { openInBranch } from './amend'
import { revealCommit } from './history'
import { openFirstConflict } from './integrate'
import { closeDialog, notify, openDialog, type RepoTab } from './store'

/** Deshacer, revertir y limpiar: tres formas de volver atrás, y cómo se cuenta lo que ha pasado. */
export const UNDOING = 'Deshaciendo el commit'
export const REVERTING = 'Revirtiendo'
export const CLEANING = 'Borrando ramas'

/** `stale`: algo ha cambiado y hay que mirarlo otra vez. `error`: Git no lo ha hecho, y el diálogo sigue abierto. */
type Result = { stale: string } | { error: ErrorInfo } | 'done' | undefined
const settle = (tab: RepoTab, e: unknown): Result => {
  const error = toInfo(e)
  if (error.code === 'STALE_STATE') return { stale: error.message }
  if (error.code !== 'RESULT_UNKNOWN') return { error }
  closeDialog(tab)
  explain(tab, e)
  return 'done'
}

export function confirmUncommit(tab: RepoTab, plan: UncommitPlan, keep: UncommitKeep): Promise<Result> {
  return act(tab, UNDOING, async (): Promise<Result> => {
    try {
      const outcome = await call('confirmUncommit', tab.id, plan.planId!, keep)
      closeDialog(tab)
      // El mensaje vuelve al editor para no escribirlo otra vez, salvo que ya hubiera otro a medias.
      const { subject, body } = draftOf(tab.state)
      const free = subject.trim() === '' && body.trim() === ''
      const [first = '', ...rest] = plan.commit!.message.split('\n')
      if (free) setDraft(tab, { subject: first, body: rest.join('\n').replace(/^\n+/, '') }, draftKey(tab.state.snapshot))
      tab.set({ undo: null })
      show(tab, 'changes')
      notify(tab, {
        tone: 'ok', sticky: true, title: `Commit deshecho: ${outcome.branch} vuelve a ${shortOid(outcome.now)}`,
        text: `Sus cambios están ${keep === 'index' ? 'preparados' : 'en el disco, sin preparar,'}${free ? ' y su mensaje ha vuelto al editor.' : ' y el editor conserva lo que ya tenías escrito.'} El commit se conserva.`,
        action: { label: 'Abrirlo en otra rama…', run: () => openInBranch(tab, { oid: outcome.previous, branch: outcome.branch, operation: 'uncommit' }) }
      })
      return 'done'
    } catch (e) { return settle(tab, e) }
  })
}

export function confirmRevert(tab: RepoTab, plan: RevertPlan, message: string): Promise<Result> {
  return act(tab, REVERTING, async (): Promise<Result> => {
    try {
      const outcome = await call('confirmRevert', tab.id, plan.planId!, message)
      closeDialog(tab)
      const what = `${shortOid(outcome.reverted)} en ${outcome.branch}`
      if (outcome.status === 'conflicts') {
        openFirstConflict(tab)
        // Git escribe su propio mensaje. El que se ha revisado es este.
        tab.set({ mergeMessage: message.trim() })
        notify(tab, { tone: 'warn', title: `Reversión en curso · ${plural(outcome.conflicts, 'conflicto', 'conflictos')}`, text: `${outcome.conflicts === 1 ? 'Resuélvelo' : 'Resuélvelos'} y termina la reversión, o abórtala.` })
        return 'done'
      }
      const text = commitRemarks(outcome.commit)
      const { oid } = outcome.commit
      notify(tab, { tone: text ? 'warn' : 'ok', title: `Revertido ${what}`, text: text ?? `El commit nuevo es ${shortOid(oid)}. No se ha publicado nada.`, ...(text ? { sticky: true } : {}), action: { label: 'Ver en historial', run: () => void revealCommit(tab, oid, shortOid(oid)) } })
      return 'done'
    } catch (e) {
      // Se calculó y no se pudo confirmar, por ejemplo por un hook: sigue abierta en Cambios, con el mensaje revisado.
      if (pendingOf(tab.state.snapshot.operation) !== 'revert') return settle(tab, e)
      closeDialog(tab)
      openFirstConflict(tab)
      tab.set({ mergeMessage: message.trim() })
      explain(tab, e)
      return 'done'
    }
  })
}

export function confirmClean(tab: RepoTab, plan: CleanPlan, branches: CleanBranch[]): Promise<Result> {
  return act(tab, CLEANING, async (): Promise<Result> => {
    try {
      const { deleted, untidy } = await call('confirmClean', tab.id, plan.planId!, branches.map((b) => b.ref))
      closeDialog(tab)
      const [only] = deleted
      notify(tab, {
        tone: untidy.length > 0 ? 'warn' : 'ok', sticky: true, title: deleted.length === 1 ? `Rama local ${only!.name} borrada` : `${deleted.length} ramas locales borradas`,
        text: untidy.length > 0 ? `Ha quedado su configuración en .git/config: ${untidy.join(', ')}. No molesta, pero una rama nueva con ese nombre la heredaría.` : `Sus commits siguen en ${plan.reference!.label}. No se ha tocado ningún remoto.`,
        action: { label: 'Recuperar…', run: () => openDialog(tab, { kind: 'recovery' }) }
      })
      return 'done'
    } catch (e) { return settle(tab, e) }
  })
}
