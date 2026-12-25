import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useRepoTab } from '@/state/store'

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', notify)
      return () => list.removeEventListener('change', notify)
    },
    () => window.matchMedia(query).matches
  )
}

/** Reloj de baja frecuencia para que las fechas relativas no envejezcan. */
export function useNow(every = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

/** Verdadero solo si `value` lleva activo cierto tiempo: evita parpadeos en operaciones rápidas. */
export function useDelayed(value: boolean, ms = 250): boolean {
  const [shown, setShown] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    clearTimeout(timer.current)
    if (value) timer.current = setTimeout(() => setShown(true), ms)
    else timer.current = setTimeout(() => setShown(false), 0)
    return () => clearTimeout(timer.current)
  }, [value, ms])
  return shown && value
}

/** Estado de un componente que sobrevive al cambio de pestaña. Vive en memoria con su proyecto. */
export function useKept<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const tab = useRepoTab()
  const [value, setValue] = useState<T>(() => (tab.memory.has(key) ? (tab.memory.get(key) as T) : initial instanceof Function ? initial() : initial))
  useEffect(() => { tab.memory.set(key, value) }, [tab, key, value])
  return [value, setValue]
}

/** Conserva el desplazamiento de un contenedor. Devuelve la posición inicial para las listas virtuales. */
export function useKeptScroll(key: string, ref: RefObject<HTMLElement | null>): number {
  const tab = useRepoTab()
  const [initial] = useState(() => (tab.memory.get(`scroll:${key}`) as number | undefined) ?? 0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    if (initial > 0) element.scrollTop = initial
    const track = (): void => { tab.memory.set(`scroll:${key}`, element.scrollTop) }
    element.addEventListener('scroll', track, { passive: true })
    return () => element.removeEventListener('scroll', track)
  }, [tab, key, ref, initial])
  return initial
}

/** Ancho de un elemento, para decidir qué cabe sin adivinarlo por el tamaño de la ventana. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}
