import { CircleAlert, CircleCheck, TriangleAlert, X } from 'lucide-react'
import { useEffect } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { activeTab, dismiss, useShell, type Notice, type RepoTab } from '@/state/store'

const ICON = { ok: CircleCheck, warn: TriangleAlert, error: CircleAlert }
const EMPTY = { notices: [] as Notice[] }
const NONE = { getState: () => EMPTY, getInitialState: () => EMPTY, subscribe: () => () => undefined }

/** Los avisos del proyecto a la vista, y los de la ventana si no hay ninguno abierto. */
export function Notices() {
  useShell((s) => s.active)
  const tab = activeTab()
  const own = useStore(tab?.store ?? NONE, (s) => s.notices)
  const shell = useShell((s) => s.notices)
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-20 left-1/2 z-50 flex w-[min(560px,calc(100vw-32px))] -translate-x-1/2 flex-col items-center gap-2">
      {shell.map((n) => <Item key={n.id} notice={n} tab={null} />)}
      {own.map((n) => <Item key={n.id} notice={n} tab={tab} />)}
    </div>
  )
}

function Item({ notice: n, tab }: { notice: Notice; tab: RepoTab | null }) {
  // El plazo solo corre mientras se ve: lo que llegó en segundo plano espera a que vuelvas.
  useEffect(() => {
    if (n.sticky) return
    const timer = setTimeout(() => dismiss(tab, n.id), n.action ? 9000 : 4500)
    return () => clearTimeout(timer)
  }, [n, tab])
  const Icon = ICON[n.tone]
  // Con detalle, el botón va debajo: al lado estrecharía un OID o una ruta hasta partirlos.
  const button = n.action && <Button size="sm" variant="ghost" className={cn('text-accent hover:text-accent', n.detail ? 'mt-1.5 -ml-2' : '-my-0.5')} onClick={() => { dismiss(tab, n.id); n.action!.run() }}>{n.action.label}</Button>
  return (
    <div role={n.tone === 'error' ? 'alert' : undefined} className="pop pointer-events-auto flex max-w-full items-start gap-2.5 rounded-md border border-line-strong bg-raised py-2 pr-1.5 pl-3 shadow-pop">
      <Icon size={16} className={cn('mt-0.5 shrink-0', { ok: 'text-add', warn: 'text-warn', error: 'text-danger' }[n.tone])} aria-hidden />
      <div className="min-w-0 py-px"><p className="text-pretty">{n.title}</p>{n.text && <p className="mt-0.5 text-pretty whitespace-pre-line text-fg-2">{n.text}</p>}{n.detail && <pre className="code selectable mt-1.5 max-h-40 overflow-auto font-mono whitespace-pre-wrap text-fg-2">{n.detail}</pre>}{n.detail && button}</div>
      {!n.detail && button}
      <button type="button" aria-label="Cerrar aviso" onClick={() => dismiss(tab, n.id)} className="flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-3 hover:bg-hover hover:text-fg"><X size={14} /></button>
    </div>
  )
}
