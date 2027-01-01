import { useEffect, useState } from 'react'
import { toInfo } from '@/lib/api'
import type { ErrorInfo } from '../../../../shared/errors'
import type { DiffDoc } from '../../../../shared/types'
import { DiffBody } from './DiffPane'

/** Una diferencia que se pide al montarse. Quien la usa le pone una clave distinta a cada pregunta. */
export function DocPane({ load, scroll }: { load: () => Promise<DiffDoc>; scroll: string }) {
  const [doc, setDoc] = useState<DiffDoc | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    let live = true
    load().then((d) => { if (live) setDoc(d) }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false }
    // Cada pregunta monta otra vista: `load` no hace falta vigilarla.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <DiffBody doc={doc} error={error} loading={!doc && !error} action={null} scroll={scroll} />
}
