import type { AmendContent, AmendOutcome, AmendPlan, RecoveryPoint } from '../../../shared/types'
import type { ErrorInfo } from '../../../shared/errors'
import { call, toInfo } from '@/lib/api'
import { commitRemarks } from '@/lib/resolution'
import { plural, shortOid } from '@/lib/utils'
import { act, explain } from './app'
import { revealCommit } from './history'
import { closeDialog, notify, openDialog, type RepoTab } from './store'

/** Nombre que se propone para abrir una versión anterior. Se puede cambiar antes de crearla. */
export const rescueName = (branch: string | null, oid: string): string => `rescate/${branch ? `${branch}-` : ''}${shortOid(oid)}`
/** Un commit que se dejó atrás, en una rama nueva: ni la activa ni el disco cambian. */
export function openInBranch(tab: RepoTab, { oid, branch, operation = 'amend' }: { oid: string; branch: string | null; operation?: string }): void {
  // Una rama borrada vuelve con su nombre, si nadie lo ha ocupado.
  const back = operation === 'clean' && branch !== null && !tab.state.snapshot.branches.some((b) => b.name === branch)
  const what = operation === 'amend' ? 'la versión anterior' : operation === 'uncommit' ? 'el commit deshecho' : operation === 'clean' ? 'la rama borrada' : operation === 'move' ? 'la rama antes de mover los commits' : operation === 'rebase' ? 'la rama antes de ordenarla' : 'el commit guardado'
  openDialog(tab, { kind: 'branch', start: oid, label: `${what}, ${shortOid(oid)}`, name: back ? branch : rescueName(branch, oid) })
}

/** `stale`: algo ha cambiado y hay que mirarlo otra vez. `error`: Git no lo ha hecho; lo escrito sigue en el diálogo. */
export type AmendResult = { stale: string } | { error: ErrorInfo } | 'done' | undefined
export async function confirmAmend(tab: RepoTab, plan: AmendPlan, content: AmendContent, message: string): Promise<AmendResult> {
  return act(tab, 'Corrigiendo el commit', async (): Promise<AmendResult> => {
    let outcome: AmendOutcome
    try {
      outcome = await call('confirmAmend', tab.id, plan.planId!, content, message)
    } catch (e) {
      const error = toInfo(e)
      if (error.code === 'STALE_STATE') return { stale: error.message }
      if (error.code !== 'RESULT_UNKNOWN') return { error }
      closeDialog(tab)
      explain(tab, e)
      return 'done'
    }
    closeDialog(tab)
    tab.set({ undo: null })
    const text = commitRemarks(outcome)
    notify(tab, {
      tone: text ? 'warn' : 'ok', sticky: true, title: `Último commit de ${outcome.branch} corregido`, text: text ?? `Ahora es ${shortOid(outcome.oid)}. No se ha publicado nada, y la versión anterior se conserva.`,
      action: { label: 'Abrir la anterior en otra rama…', run: () => openInBranch(tab, { oid: outcome.previous, branch: outcome.branch }) }
    })
    // Quien miraba el commit sustituido sigue mirando el mismo sitio.
    if (tab.state.view === 'history' && tab.history.getState().selected === outcome.previous) void revealCommit(tab, outcome.oid, shortOid(outcome.oid))
    return 'done'
  })
}

/** Quitar puntos se confirma siempre, diciendo cuántos commits dejarían de estar en ninguna parte. */
export function askForget(tab: RepoTab, points: RecoveryPoint[]): void {
  const lost = points.filter((p) => p.only)
  const { context } = tab
  openDialog(tab, {
    kind: 'confirm', danger: true, back: { kind: 'recovery' }, files: points.map((p) => `${shortOid(p.oid)}  ${p.subject || 'Sin asunto'}`), confirm: 'Quitar',
    title: points.length === 1 ? '¿Quitar este punto de recuperación?' : `¿Quitar ${points.length} puntos de recuperación?`,
    body: lost.length === 0 ? 'Sus commits están además en alguna rama, así que no se pierde ninguno.' : `${lost.length === points.length && points.length === 1 ? 'Ninguna rama lo contiene' : `${plural(lost.length, 'commit no está', 'commits no están')} en ninguna rama`}: Trama ya no podrá recuperarlo${lost.length === 1 ? '' : 's'} y Git ${lost.length === 1 ? 'lo' : 'los'} acabará borrando.`,
    run: () => void act(tab, 'Quitando puntos', async () => {
      const { count } = await call('forgetRecovery', context, points.map(({ id, oid }) => ({ id, oid })))
      notify(tab, { tone: 'ok', title: `${plural(count, 'punto quitado', 'puntos quitados')}` })
    })
  })
}
