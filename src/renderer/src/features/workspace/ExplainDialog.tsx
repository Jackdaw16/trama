import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { ToldBox } from '@/features/digest/ToldBox'
import { diagnose } from '@/lib/diagnosis'
import { closeDialog, openDialog, useRepoTab, useSnapshot, type TabDialog } from '@/state/store'
import { useLocalAi, useTold } from '@/state/told'
import type { ErrorInfo } from '../../../../shared/errors'

/** Por qué ha fallado algo, qué lo demuestra en este repositorio y por dónde se sale. Todo sale de reglas; la IA local solo añade. */
export function ExplainDialog({ error, back }: { error: ErrorInfo; back?: TabDialog | undefined }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const { why, facts, ways } = diagnose(error, snapshot)
  const { ai, language } = useLocalAi()
  const told = useTold(`${error.code}:${error.message}`)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(640px,calc(100vw-48px))]" title="Qué ha pasado" description={error.message}
      footer={<>{back && <Button onClick={() => openDialog(tab, back)}>Volver</Button>}<Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      <p className="text-pretty">{why}</p>
      {ways.length > 0 && <section aria-label="Qué puedes hacer" className="mt-3.5"><h3 className="mb-1 font-medium">Qué puedes hacer</h3><ul className="divide-y border-y">{ways.map((w) => <li key={w.text} className="flex items-center gap-3 py-2"><p className="min-w-0 flex-1 text-pretty">{w.text}</p>{w.open && <Button size="sm" disabled={snapshot.head.kind === 'unborn' && w.open.kind !== 'identity' && w.open.kind !== 'remotes' && w.open.kind !== 'health'} onClick={() => openDialog(tab, w.open!)}>{w.label}</Button>}</li>)}</ul></section>}
      <section aria-label="Lo que consta aquí" className="mt-3.5"><h3 className="mb-1 font-medium">Lo que consta aquí</h3><ul className="list-disc space-y-0.5 pl-4.5 text-fg-2">{facts.map((f) => <li key={f} className="text-pretty">{f}</li>)}</ul></section>
      {error.detail && <section aria-label="Lo que ha dicho Git" className="mt-3.5"><h3 className="mb-1 font-medium">Lo que ha dicho Git</h3><pre tabIndex={0} className="code selectable max-h-44 overflow-auto rounded-md border bg-base px-2.5 py-1.5 whitespace-pre-wrap text-fg-2">{error.detail}</pre></section>}
      <ToldBox model={ai?.local ?? null} label="Explicarlo con otras palabras" told={told.told} error={told.error} asking={told.asking} onCancel={told.cancel} onAsk={() => told.ask({ kind: 'error', code: error.code, message: error.message.slice(0, 2000), detail: error.detail?.slice(0, 20_000) ?? null }, language)} />
    </Dialog>
  )
}
