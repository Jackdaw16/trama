import { useState, type DragEvent } from 'react'
import { create } from 'zustand'
import { startCompare } from '@/state/compare'
import { isBranch, openRoute } from '@/state/integrate'
import { useRepoTab, type End } from '@/state/store'

/**
 * Arrastrar una referencia sobre otra. El origen es lo que se arrastra y el destino, donde se suelta. Entre ramas abre
 * un menú con lo que se puede hacer; si uno de los dos es un tag o un commit, los compara. Soltar no escribe nada:
 * ni cambia de rama, ni fusiona, ni publica. Esc cancela.
 */
const TYPE = 'application/x-trama-ref'
/** El navegador no deja leer los datos hasta soltar, y hace falta saber qué viene para describirlo. */
let dragged: { tab: string; end: End } | null = null
const draggedEnd = (tabId: string): End | null => (dragged?.tab === tabId ? dragged.end : null)

/** Qué pasaría al soltar aquí, junto al destino. */
export const useDragHint = create<{ over: { source: End; target: End; x: number; y: number } | null }>()(() => ({ over: null }))
const clear = (): void => { if (useDragHint.getState().over) useDragHint.setState({ over: null }) }

export function useRefDrag(end: End | null): { draggable: boolean; onDragStart?: (e: DragEvent) => void; onDragEnd?: () => void } {
  const tab = useRepoTab()
  if (!end) return { draggable: false }
  return {
    draggable: true,
    onDragStart: (event) => {
      event.stopPropagation()
      dragged = { tab: tab.id, end }
      event.dataTransfer.setData(TYPE, end.end)
      event.dataTransfer.effectAllowed = 'link'
      const label = document.createElement('div')
      label.className = 'fixed -top-20 left-0 max-w-90 truncate rounded-md border border-compare bg-raised px-2.5 py-1 text-[12px] font-semibold text-fg'
      label.textContent = `${end.label}  →`
      document.body.append(label)
      event.dataTransfer.setDragImage(label, 14, 14)
      setTimeout(() => label.remove(), 0)
    },
    onDragEnd: () => { dragged = null; clear() }
  }
}

/** Una carpeta de ramas no recibe nada, pero se abre si se espera encima. */
export function useSpring(open: boolean, onOpen: () => void): { onDragEnter?: () => void; onDragLeave?: () => void } {
  const tab = useRepoTab()
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout>>()
  if (open) return {}
  return { onDragEnter: () => { if (draggedEnd(tab.id)) { clearTimeout(timer); setTimer(setTimeout(onOpen, 550)) } }, onDragLeave: () => clearTimeout(timer) }
}

export function useRefDrop(target: End | null): { over: boolean; source: End | null; props: { onDragOver?: (e: DragEvent) => void; onDragLeave?: () => void; onDrop?: (e: DragEvent) => void } } {
  const tab = useRepoTab()
  const [source, setSource] = useState<End | null>(null)
  if (!target) return { over: false, source: null, props: {} }
  const usable = (): End | null => { const end = draggedEnd(tab.id); return end && end.end !== target.end ? end : null }
  return {
    over: source !== null, source,
    props: {
      onDragOver: (event) => {
        const end = usable()
        if (!end) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'link'
        if (source?.end !== end.end) setSource(end)
        const now = useDragHint.getState().over
        if (now?.target.end !== target.end || now.source.end !== end.end) {
          const box = event.currentTarget.getBoundingClientRect()
          useDragHint.setState({ over: { source: end, target, x: box.left, y: box.bottom } })
        }
      },
      onDragLeave: () => { setSource(null); clear() },
      onDrop: (event) => {
        const end = usable()
        setSource(null)
        clear()
        if (!end) return
        event.preventDefault()
        event.stopPropagation()
        if (isBranch(end) && isBranch(target)) openRoute(tab, { source: end, target }, { x: event.clientX, y: event.clientY })
        else void startCompare(tab, target, end)
      }
    }
  }
}
