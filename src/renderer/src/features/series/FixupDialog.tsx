import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, toInfo } from '@/lib/api'
import { formatWhen, plural, shortOid } from '@/lib/utils'
import { writeBlock } from '@/state/app'
import { commitFixup } from '@/state/series'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { Series } from '../../../../shared/types'

/** Confirmar lo preparado como corrección de un commit propio, para unirla a él cuando convenga. */
export function FixupDialog() {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [series, setSeries] = useState<Series | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => { call('readSeries', tab.context, null, null).then(setSeries, (e: unknown) => setError(toInfo(e))) }, [tab])
  const list = [...(series?.commits ?? [])].reverse().filter((c) => !/^(?:fixup|squash|amend)! /.test(c.message))
  const target = list.find((c) => c.oid === chosen)
  const block = writeBlock(snapshot) ?? (snapshot.counts.staged === 0 ? 'No hay nada preparado. Prepara antes la corrección.' : null)
  const submit = async (): Promise<void> => { const r = await commitFixup(tab, target!); if (r && r !== 'done') setError('stale' in r ? { code: 'STALE_STATE', message: r.stale, recoverable: true } : r.error) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Confirmar como corrección" description={`${plural(snapshot.counts.staged, 'archivo preparado va', 'archivos preparados van')} en un commit que dice a cuál corrige. Después se une a él con un clic, sin perder de vista qué se corrigió.`}
      footer={<><Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" disabled={!target || block !== null || busy} loading={busy} onClick={() => void submit()}>Confirmar corrección</Button></>}>
      {block && <Warn>{block}</Warn>}
      {series?.stop ? <Warn>{series.stop}</Warn> : <div role="radiogroup" aria-label="Commit que se corrige" className="max-h-72 overflow-y-auto rounded-md border bg-base p-1">{list.map((c) => <button key={c.oid} type="button" role="radio" aria-checked={c.oid === chosen} onClick={() => { setChosen(c.oid); setError(null) }} className="flex w-full items-baseline gap-2 rounded-sm px-2 py-1 text-left hover:bg-hover aria-checked:bg-selected"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="min-w-0 flex-1 truncate">{c.message.split('\n')[0] || 'Sin asunto'}</span><span className="shrink-0 text-[12px] text-fg-3">{formatWhen(c.time)}</span></button>)}</div>}
      {error && <Failure error={error} />}
    </Dialog>
  )
}
