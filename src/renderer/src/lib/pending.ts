import type { OperationKind, PendingKind } from '../../../shared/types'

/** Lo que se empieza, se resuelve, se termina y se aborta desde Trama, con sus palabras. */
export const PENDING: Record<PendingKind, { name: string; the: string; finish: string; finishing: string; abort: string; aborting: string; aborted: string }> = {
  merge: { name: 'Fusión', the: 'la fusión', finish: 'Terminar la fusión', finishing: 'Terminando la fusión', abort: 'Abortar fusión', aborting: 'Abortando la fusión', aborted: 'Fusión abortada' },
  revert: { name: 'Reversión', the: 'la reversión', finish: 'Terminar la reversión', finishing: 'Terminando la reversión', abort: 'Abortar reversión', aborting: 'Abortando la reversión', aborted: 'Reversión abortada' }
}
export const pendingOf = (operation: OperationKind | null): PendingKind | null => (operation === 'merge' || operation === 'revert' ? operation : null)
