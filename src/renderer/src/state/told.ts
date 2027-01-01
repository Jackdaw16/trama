import { useEffect, useRef, useState } from 'react'
import { call, operationId, toInfo } from '@/lib/api'
import type { ErrorInfo } from '../../../shared/errors'
import type { AiLanguage, AiState, Telling, Told } from '../../../shared/types'
import { report, useRepoTab } from './store'

/** Si esta copia lleva el modelo local, y en qué idioma se escribe. null mientras no se sabe. */
export function useLocalAi(): { ai: AiState | null; language: AiLanguage; setLanguage: (l: AiLanguage) => void } {
  const tab = useRepoTab()
  const [ai, setAi] = useState<AiState | null>(null)
  const [own, setOwn] = useState<AiLanguage | null>(null)
  useEffect(() => { call('aiState', tab.id).then(setAi, (e: unknown) => report(tab, e)) }, [tab])
  return { ai, language: own ?? ai?.language ?? 'es', setLanguage: (l) => { setOwn(l); void call('aiConfigure', tab.id, { language: l }).catch(() => undefined) } }
}

/**
 * Pedirle algo al modelo local desde un diálogo. Al cerrarlo se cancela. Si cambia lo que se iba a contar (`key`), lo que había se
 * tira: hablaba de otra cosa.
 */
export function useTold(key: string): { told: Told | null; error: ErrorInfo | null; asking: boolean; ask: (what: Telling, language: AiLanguage) => void; cancel: () => void } {
  const tab = useRepoTab()
  const [state, setState] = useState<{ key: string; told: Told | null; error: ErrorInfo | null; asking: boolean }>({ key, told: null, error: null, asking: false })
  const op = useRef<string | null>(null)
  const cancel = (): void => { if (op.current) void call('cancelOperation', op.current).catch(() => undefined); op.current = null }
  useEffect(() => cancel, [key])
  const ask = (what: Telling, language: AiLanguage): void => {
    cancel()
    const mine = operationId('ia-cuenta')
    op.current = mine
    setState({ key, told: null, error: null, asking: true })
    call('tell', tab.context, what, language, mine).then((told) => { if (op.current === mine) { op.current = null; setState({ key, told, error: null, asking: false }) } }, (e: unknown) => {
      const error = toInfo(e)
      if (op.current !== mine && error.code !== 'CANCELLED') return
      op.current = null
      setState({ key, told: null, error: error.code === 'CANCELLED' ? null : error, asking: false })
    })
  }
  const now = state.key === key ? state : { told: null, error: null, asking: false }
  return { ...now, ask, cancel }
}
