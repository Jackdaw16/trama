import type { OperationKind, PendingKind, SequenceKind } from '../../../shared/types'

interface Words { name: string; the: string; finish: string; finishing: string; abort: string; aborting: string; aborted: string }
/** Lo que se empieza, se resuelve, se termina y se aborta desde Trama, con sus palabras. */
export const PENDING: Record<PendingKind, Words> = {
  merge: { name: 'Fusión', the: 'la fusión', finish: 'Terminar la fusión', finishing: 'Terminando la fusión', abort: 'Abortar fusión', aborting: 'Abortando la fusión', aborted: 'Fusión abortada' },
  revert: { name: 'Reversión', the: 'la reversión', finish: 'Terminar la reversión', finishing: 'Terminando la reversión', abort: 'Abortar reversión', aborting: 'Abortando la reversión', aborted: 'Reversión abortada' }
}
/** Lo que va commit a commit: se continúa, se omite uno o se aborta. */
export const ONGOING: Record<SequenceKind, { name: string; the: string; next: string; abort: string; aborted: string; done: string }> = {
  rebase: { name: 'Rebase', the: 'el rebase', next: 'Continuar el rebase', abort: 'Abortar rebase', aborted: 'Rebase abortado', done: 'Rebase terminado' },
  'cherry-pick': { name: 'Cherry-pick', the: 'el cherry-pick', next: 'Continuar el cherry-pick', abort: 'Abortar cherry-pick', aborted: 'Cherry-pick abortado', done: 'Cherry-pick terminado' },
  sequencer: { name: 'Serie de reversiones', the: 'la serie de reversiones', next: 'Continuar con las reversiones', abort: 'Abortar la serie', aborted: 'Serie de reversiones abortada', done: 'Reversiones terminadas' }
}
export const pendingOf = (operation: OperationKind | null): PendingKind | null => (operation === 'merge' || operation === 'revert' ? operation : null)
export const sequenceOf = (operation: OperationKind | null): SequenceKind | null => (operation === 'rebase' || operation === 'cherry-pick' || operation === 'sequencer' ? operation : null)
/** Nombre y artículo de lo que esté en curso, sea de un tipo o del otro. */
export const ongoing = (operation: OperationKind | null): { name: string; the: string } | null => { const p = pendingOf(operation); const s = sequenceOf(operation); return p ? PENDING[p] : s ? ONGOING[s] : null }
