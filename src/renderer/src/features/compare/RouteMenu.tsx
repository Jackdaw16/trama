import { ArrowRight, ArrowRightLeft, GitCompareArrows, GitMerge, GitPullRequestArrow } from 'lucide-react'
import { DropdownMenu as DM } from 'radix-ui'
import { useLayoutEffect, useRef, useState } from 'react'
import { MenuContent, MenuItem, MenuSeparator } from '@/components/ui/overlays'
import { cn } from '@/lib/utils'
import { startCompare } from '@/state/compare'
import { isBranch, mergeTarget, openMerge, openPr, sameTip } from '@/state/integrate'
import { useRepoTab, useSnapshot, useTab, type Route } from '@/state/store'
import { useDragHint } from './drag'

/** Origen y destino en una línea que se lee igual en el menú, en el aviso del arrastre y en los diálogos. */
export function RouteLabel({ route, className }: { route: Route; className?: string }) {
  return (
    <span className={cn('flex min-w-0 flex-wrap items-center gap-x-1.5', className)}>
      <span className="min-w-0 font-semibold break-all text-compare">{route.source.label}</span>
      <ArrowRight size={13} className="shrink-0 text-fg-3" aria-hidden /><span className="sr-only">hacia</span>
      <span className="min-w-0 font-semibold break-all text-fg">{route.target.label}</span>
    </span>
  )
}

/** Lo que se puede hacer al soltar una rama sobre otra. Ninguna opción escribe: cada una abre su propia revisión. */
export function RouteMenu() {
  const route = useTab((s) => s.route)
  return route && <Opened key={`${route.x},${route.y}`} initial={route} />
}
function Opened({ initial }: { initial: Route & { x: number; y: number } }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const [route, setRoute] = useState<Route>({ source: initial.source, target: initial.target })
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  const chosen = useRef(false)
  const same = sameTip(snapshot, route)
  const to = mergeTarget(snapshot, route)
  const local = 'target' in to ? to.target.label : null
  const blocked = same ? null : 'reason' in to ? to.reason : null
  const close = (): void => tab.set({ route: null })
  const pick = (run: () => void) => (): void => { chosen.current = true; close(); run() }
  return (
    <DM.Root open modal onOpenChange={(o) => { if (!o) close() }}>
      <DM.Trigger asChild><span aria-hidden className="pointer-events-none fixed size-px" style={{ left: initial.x, top: initial.y }} /></DM.Trigger>
      <MenuContent align="start" sideOffset={4} aria-label={`De ${route.source.label} a ${route.target.label}`} className="w-72"
        // Quien abre el siguiente diálogo se queda con el foco. Al cancelar, vuelve a donde estaba.
        onCloseAutoFocus={(e) => { e.preventDefault(); if (!chosen.current) before?.focus() }}>
        <DM.Label className="border-b px-2 pt-1 pb-2"><span className="block text-[11px] text-fg-3">Origen → destino</span><RouteLabel route={route} className="mt-0.5" /></DM.Label>
        {same && <p role="status" className="px-2 pt-2 pb-1 text-[12px] text-fg-2">Sin cambios que integrar. Las dos apuntan al mismo commit.</p>}
        <div className="pt-1">
          <MenuItem disabled={same || blocked !== null} onSelect={pick(() => openMerge(tab, route))} className="h-auto min-h-7.5 py-1">
            <GitMerge size={14} className="shrink-0" /><span className="min-w-0"><span className="block break-all">Fusionar en {local ?? route.target.label}{route.target.kind === 'remote' && local ? ' local' : ''}…</span>{blocked && <span className="block text-[11px] text-pretty">{blocked}</span>}</span>
          </MenuItem>
          <MenuItem disabled={same || snapshot.remotes.length === 0} onSelect={pick(() => openPr(tab, route))}><GitPullRequestArrow size={14} className="shrink-0" /> Crear PR en GitHub…</MenuItem>
          <MenuItem onSelect={pick(() => void startCompare(tab, route.target, route.source))}><GitCompareArrows size={14} className="shrink-0" /> Comparar</MenuItem>
        </div>
        <MenuSeparator />
        <MenuItem onSelect={(e) => { e.preventDefault(); setRoute({ source: route.target, target: route.source }) }}><ArrowRightLeft size={14} className="shrink-0" /> Invertir dirección</MenuItem>
      </MenuContent>
    </DM.Root>
  )
}

/** Junto al destino, mientras se arrastra: qué va a dónde. No recibe eventos, para no estorbar al gesto. */
export function DragHint() {
  const over = useDragHint((s) => s.over)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !over) return
    const { width, height } = el.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(over.x + 12, window.innerWidth - width - 8))}px`
    el.style.top = `${over.y + 6 + height > window.innerHeight - 8 ? over.y - height - 34 : over.y + 6}px`
  }, [over])
  if (!over) return null
  const both = isBranch(over.source) && isBranch(over.target)
  return (
    <div ref={box} role="status" className="pointer-events-none fixed z-50 max-w-90 rounded-md border border-compare/60 bg-raised px-2.5 py-1.5 shadow-pop">
      <RouteLabel route={over} />
      <p className="text-[12px] text-fg-2">{both ? 'Suelta para elegir qué hacer' : 'Suelta para comparar'}</p>
    </div>
  )
}
