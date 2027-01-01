import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { FilesPane } from '@/features/diff/FilesPane'
import { call } from '@/lib/api'
import { plural, visibleName } from '@/lib/utils'
import { confirmPatch, openPatch } from '@/state/parts'
import { closeDialog, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { PatchPlan } from '../../../../shared/types'

/** Un parche antes de aplicarlo: qué archivos cambia, cómo quedan, y si no encaja, cuáles y por qué. */
export function PatchDialog({ plan }: { plan: PatchPlan }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const submit = async (): Promise<void> => { const r = await confirmPatch(tab, plan.planId!); if (r && r !== 'done') setError('stale' in r ? { code: 'STALE_STATE', message: r.stale, recoverable: true } : r.error) }
  const close = (): void => closeDialog(tab)
  const again = <Button disabled={busy} onClick={() => { close(); void openPatch(tab) }}>Elegir otro…</Button>
  if (!plan.files) return (
    <Dialog open onOpenChange={close} title={`No se puede aplicar ${plan.file}`} footer={<>{again}<Button variant="primary" onClick={close}>Cerrar</Button></>}>
      <Warn>{plan.stop}</Warn>
      {plan.problems.length > 0 && <ul aria-label="Rutas con problemas" className="mt-3 max-h-60 divide-y overflow-y-auto border-y">{plan.problems.map((p) => <li key={p.path} className="py-1.5"><p className="code selectable break-all">{visibleName(p.path)}</p><p className="text-[12px] text-fg-2">{p.text}</p></li>)}</ul>}
    </Dialog>
  )
  return (
    <Dialog open onOpenChange={close} className="h-[min(86vh,680px)] w-[min(1040px,calc(100vw-48px))]" title={`Aplicar ${plan.file}`} description={`Cambia ${plural(plan.files.files.length, 'archivo', 'archivos')} del disco. No prepara ni confirma nada: después lo revisas en Cambios.`}
      footer={<>{again}<span className="flex-1" /><Button disabled={busy} onClick={close}>Cancelar</Button><Button variant="primary" disabled={!plan.planId || busy || error !== null} loading={busy} onClick={() => void submit()}>Aplicar al disco</Button></>}>
      <div className="flex h-full min-h-0 flex-col gap-3">
        {plan.mixed.length > 0 && <Warn>{plan.mixed.length === 1 ? 'Este archivo ya tiene' : 'Estos archivos ya tienen'} cambios tuyos sin confirmar, y se mezclarán con los del parche: {plan.mixed.slice(0, 5).map(visibleName).join(', ')}{plan.mixed.length > 5 ? ` y ${plan.mixed.length - 5} más` : ''}. Encajan, pero después no se distinguirán.</Warn>}
        {error && <Failure error={error} />}
        <div className="grid min-h-0 flex-1"><FilesPane label="Cómo quedarán los archivos" name="Archivos que cambia el parche" kept="dialog:patch" files={plan.files.files} truncated={plan.files.truncated} token={plan.planId ?? ''} tagged={{ paths: new Set(plan.mixed), label: 'con cambios tuyos' }} load={(path) => call('readPatchDiff', tab.context, plan.planId!, path)} /></div>
      </div>
    </Dialog>
  )
}
