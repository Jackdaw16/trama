/**
 * Árbol de ramas aplanado: solo las filas que se ven, para que la lista siga siendo virtual con miles de ramas. Las
 * carpetas salen de cada `/` del nombre y no son referencias: ni se arrastran ni reciben.
 */
export interface Branchlike { /** Nombre completo dentro de su espacio, sin el remoto. */ name: string; current?: boolean }
export type TreeRow<T> =
  | { kind: 'folder'; /** Con su barra final, para que no coincida con ninguna rama. */ path: string; label: string; depth: number; count: number; open: boolean; active: boolean }
  | { kind: 'leaf'; item: T; label: string; depth: number }

interface Folder<T> { path: string; label: string; folders: Map<string, Folder<T>>; leaves: { item: T; label: string }[]; count: number; active: boolean }

function only<T>(folder: Folder<T>, prefix: string): { item: T; label: string } {
  const [leaf] = folder.leaves
  if (leaf) return { item: leaf.item, label: prefix + leaf.label }
  const [next] = folder.folders.values()
  return only(next!, `${prefix}${next!.label}/`)
}

/** `isOpen` recibe la ruta y si dentro está la rama activa. */
export function treeRows<T extends Branchlike>(items: readonly T[], isOpen: (path: string, active: boolean) => boolean): TreeRow<T>[] {
  const root: Folder<T> = { path: '', label: '', folders: new Map(), leaves: [], count: 0, active: false }
  for (const item of items) {
    const parts = item.name.split('/')
    const label = parts.pop()!
    let at = root
    for (const part of parts) {
      let next = at.folders.get(part)
      if (!next) { next = { path: `${at.path}${part}/`, label: part, folders: new Map(), leaves: [], count: 0, active: false }; at.folders.set(part, next) }
      next.count++
      if (item.current) next.active = true
      at = next
    }
    at.leaves.push({ item, label })
  }
  const out: TreeRow<T>[] = []
  const compare = new Intl.Collator('es', { numeric: true }).compare
  const walk = (folder: Folder<T>, depth: number): void => {
    for (const { item, label } of folder.leaves.sort((a, b) => compare(a.label, b.label))) out.push({ kind: 'leaf', item, label, depth })
    for (const next of [...folder.folders.values()].sort((a, b) => compare(a.label, b.label))) {
      // Una carpeta con una sola rama dentro no agrupa nada: la rama ocupa su fila, con el resto de su nombre.
      if (next.count === 1) { out.push({ kind: 'leaf', ...only(next, `${next.label}/`), depth }); continue }
      const open = isOpen(next.path, next.active)
      out.push({ kind: 'folder', path: next.path, label: next.label, depth, count: next.count, open, active: next.active })
      if (open) walk(next, depth + 1)
    }
  }
  walk(root, 0)
  return out
}

/** Con pocas ramas se ven todas; con muchas, solo el camino hasta la activa. Lo que se pliegue o abra a mano manda. */
export const SPACIOUS = 40
