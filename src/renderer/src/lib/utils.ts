import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs))

export function splitPath(path: string): { dir: string; name: string } {
  const at = path.lastIndexOf('/')
  return at < 0 ? { dir: '', name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) }
}

/** Hace visibles los caracteres de control de un nombre sin alterar el dato original. */
export function visibleName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/\n/g, '⏎').replace(/\t/g, '⇥').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '�')
}

export const plural = (n: number, one: string, many: string): string => `${formatNumber(n)} ${n === 1 ? one : many}`
const numberFormat = new Intl.NumberFormat('es-ES')
export const formatNumber = (n: number): string => numberFormat.format(n)

const day = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' })
const dayYear = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })
const full = new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const clock = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' })

export const formatFull = (seconds: number): string => full.format(seconds * 1000)
export const formatClock = (ms: number): string => clock.format(ms)
/** Fecha corta: relativa en las últimas 24 horas y de calendario después. */
export function formatWhen(seconds: number, now = Date.now()): string {
  const ms = seconds * 1000
  const minutes = Math.round((now - ms) / 60_000)
  if (minutes < 0) return dayYear.format(ms)
  if (minutes < 1) return 'ahora'
  if (minutes < 60) return `hace ${minutes} min`
  if (minutes < 24 * 60) return `hace ${Math.floor(minutes / 60)} h`
  const date = new Date(ms)
  return date.getFullYear() === new Date(now).getFullYear() ? day.format(ms) : dayYear.format(ms)
}

export const shortOid = (oid: string): string => oid.slice(0, 8)

/** Coincidencia por letras en orden, con preferencia por inicios de palabra. null si no coincide. */
export function fuzzyScore(text: string, query: string): number | null {
  const t = normalize(text)
  const q = normalize(query)
  if (q === '') return 0
  const direct = t.indexOf(q)
  if (direct >= 0) return 1000 - direct - t.length * 0.1 + (direct === 0 || /[\s/_.-]/.test(t[direct - 1]!) ? 200 : 0)
  let at = 0
  let score = 0
  let previous = -2
  for (const ch of q) {
    const found = t.indexOf(ch, at)
    if (found < 0) return null
    score += found === previous + 1 ? 8 : found === 0 || /[\s/_.-]/.test(t[found - 1]!) ? 6 : 1
    previous = found
    at = found + 1
  }
  return score - t.length * 0.05
}
export const normalize = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Git antepone la rama al título. Un stash sin título repite el último commit, que aquí solo confunde. */
export function stashTitle(raw: string): string {
  const untitled = /^WIP on ([^:]+): /.exec(raw)
  return untitled ? `Sin título, en ${untitled[1]}` : raw.replace(/^On [^:]+: /, '')
}

const openMenuOn = (element: Element): void => {
  const box = element.getBoundingClientRect()
  element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + Math.min(180, box.width / 3), clientY: box.top + box.height / 2 }))
}

/** La tecla de menú llega a la lista, no a la fila activa: se traslada a la fila para abrir su menú. */
export function openRowMenu(event: { key: string; shiftKey: boolean; preventDefault: () => void }, rowId: string | undefined): boolean {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return false
  event.preventDefault()
  const row = rowId ? document.getElementById(rowId) : null
  if (row) openMenuOn(row)
  return true
}

/** macOS no convierte Mayús+F10 en un clic derecho: sin esto, los menús de ramas y pestañas no se abrían con el teclado. */
export function openFocusedMenu(event: KeyboardEvent, platform: string | undefined): boolean {
  if (platform !== 'darwin' || event.defaultPrevented || event.key !== 'F10' || !event.shiftKey || !(event.target instanceof Element)) return false
  event.preventDefault()
  openMenuOn(event.target)
  return true
}

/** Dos letras para reconocer un proyecto de un vistazo: iniciales de palabras o las dos primeras. */
export function monogram(name: string): string {
  const words = name.normalize('NFC').split(/[\s_.-]+|(?<=\p{Ll})(?=\p{Lu})/u).filter((w) => /[\p{L}\p{N}]/u.test(w))
  const letters = words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]!) : [...(words[0] ?? '?')].slice(0, 2)
  return letters.join('').toLocaleUpperCase('es')
}

/** Nombres de pestaña. Si dos carpetas se llaman igual, se añade el primer tramo de la ruta que las distingue. */
export function tabTitles(paths: readonly { name: string; path: string }[]): { name: string; hint: string | null }[] {
  const parts = paths.map((p) => p.path.split(/[\\/]/).filter(Boolean))
  return paths.map((p, i) => {
    const same = parts.filter((_, j) => j !== i && paths[j]!.name.toLowerCase() === p.name.toLowerCase())
    if (same.length === 0) return { name: p.name, hint: null }
    const own = parts[i]!
    for (let up = 2; up <= own.length; up++) if (same.every((o) => o.at(-up)?.toLowerCase() !== own.at(-up)!.toLowerCase())) return { name: p.name, hint: own.at(-up)! }
    // Ningún tramo suelto basta: se da la ruta de la carpeta que lo contiene.
    return { name: p.name, hint: own.slice(0, -1).join('/') }
  })
}

/** En un Mac, los atajos van con ⌘. Cambiar de pestaña es la excepción: ⌘ y tabulador son del sistema. */
export const shortcut = (keys: string, platform: string | undefined): string => 
  platform === 'darwin' && !keys.includes('Tab') ? keys.replace(/Ctrl[ +](\S+)/, (_, key: string) => (/^.,?$/.test(key) ? `⌘${key}` : `⌘ ${key}`)) : keys
