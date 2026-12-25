/** Lógica pura de carriles. Sin React, sin DOM y sin fechas: solo el orden topológico de Git. */
export type Oid = string
export interface Lane { target: Oid; ink: number }
export interface Edge { from: number; to: number; ink: number; target: Oid }
export interface GraphCommit { oid: Oid; parents: Oid[] }
export interface State { lanes: Lane[]; serial: number }
export interface RowGeometry {
  x: number
  ink: number
  /** Hay un hijo visible por encima. Una punta sin hijos no lleva línea superior. */
  incoming: boolean
  through: Edge[]
  outgoing: Edge[]
  width: number
}

export const INITIAL_STATE: State = { lanes: [], serial: 0 }

/** Consume un commit y devuelve su fila y la frontera siguiente. Coste: carriles × padres. */
export function step(state: State, c: GraphCommit): RowGeometry & { next: State } {
  const before = state.lanes
  let serial = state.serial
  const i = before.findIndex((l) => l.target === c.oid)
  const x = i < 0 ? before.length : i
  const ink = before[x]?.ink ?? serial++
  const after = before.filter((_, j) => j !== x)
  const parents = [...new Set(c.parents)]
  let at = x
  for (const [k, target] of parents.entries()) {
    const known = after.findIndex((l) => l.target === target)
    if (known < 0) after.splice(at++, 0, { target, ink: k === 0 ? ink : serial++ })
    // Si dos hilos comparten primer padre, sigue el que empezó antes: el tronco conserva color y
    // columna aunque Git liste primero la rama que nació de él.
    else if (k === 0 && ink < after[known]!.ink) {
      after.splice(known, 1)
      after.splice(known < x ? known : at++, 0, { target, ink })
    }
  }
  const pos = new Map(after.map((l, j) => [l.target, j] as const))
  const through: Edge[] = []
  before.forEach((l, j) => {
    if (j !== x) through.push({ from: j, to: pos.get(l.target)!, ink: l.ink, target: l.target })
  })
  // El primer padre se dibuja con el color propio hasta que se une; los demás, con el del hilo que traen.
  const outgoing: Edge[] = parents.map((p, k) => {
    const to = pos.get(p)!
    return { from: x, to, ink: k === 0 ? ink : after[to]!.ink, target: p }
  })
  return { x, ink, incoming: i >= 0, through, outgoing, width: Math.max(x + 1, before.length, after.length), next: { lanes: after, serial } }
}

const BLOCK = 256
const CACHED_BLOCKS = 24

/**
 * Grafo incremental. Guarda un punto de control cada 256 filas y recalcula la geometría del bloque
 * que se mira, así que 100 000 commits no dejan 100 000 dibujos en memoria.
 */
export class GraphModel {
  readonly #checkpoints: State[] = []
  readonly #cache = new Map<number, RowGeometry[]>()
  readonly #commits: GraphCommit[] = []
  #state: State = INITIAL_STATE
  #widest = 1

  get length(): number {
    return this.#commits.length
  }
  /** Carriles que siguen esperando un commit. Al final de una página no son raíces: queda historial por cargar. */
  get pending(): readonly Lane[] {
    return this.#state.lanes
  }

  /** Máximo de carriles en lo cargado. Fija el ancho del grafo para que el asunto no baile al desplazarse. */
  get widest(): number {
    return this.#widest
  }

  append(commits: readonly GraphCommit[]): void {
    for (const commit of commits) {
      if (this.#commits.length % BLOCK === 0) this.#checkpoints.push(this.#state)
      this.#commits.push(commit)
      const { next, width } = step(this.#state, commit)
      this.#widest = Math.max(this.#widest, width)
      this.#state = next
    }
    // El último bloque pudo quedar en caché a medio llenar.
    if (commits.length > 0) for (const key of this.#cache.keys()) if (this.#cache.get(key)!.length < BLOCK) this.#cache.delete(key)
  }

  row(index: number): RowGeometry | undefined {
    if (index < 0 || index >= this.#commits.length) return undefined
    const block = Math.floor(index / BLOCK)
    let rows = this.#cache.get(block)
    if (!rows) {
      rows = []
      let state = this.#checkpoints[block]!
      for (let i = block * BLOCK; i < Math.min((block + 1) * BLOCK, this.#commits.length); i++) {
        const { next, ...geometry } = step(state, this.#commits[i]!)
        rows.push(geometry)
        state = next
      }
      if (this.#cache.size >= CACHED_BLOCKS) this.#cache.delete(this.#cache.keys().next().value!)
      this.#cache.set(block, rows)
    }
    return rows[index % BLOCK]
  }
}

// ── Dibujo ─────────────────────────────────────────────────────────────────
export const ROW_HEIGHT = 30
export const LANE_WIDTH = 14
export const LANE_START = 12
export const INKS = 10
export const laneX = (lane: number): number => LANE_START + LANE_WIDTH * lane
const MID = ROW_HEIGHT / 2

/** Tramo ajeno: baja recto hasta la mitad y enlaza con su columna inferior. */
export function throughPath(from: number, to: number): string {
  const a = laneX(from)
  const b = laneX(to)
  if (a === b) return `M${a} 0V${ROW_HEIGHT}`
  return `M${a} 0V${MID - 4}C${a} ${MID + 6} ${b} ${MID + 4} ${b} ${ROW_HEIGHT}`
}
/** Del centro del nodo al borde inferior de la columna del padre. */
export function outgoingPath(from: number, to: number): string {
  const a = laneX(from)
  const b = laneX(to)
  if (a === b) return `M${a} ${MID}V${ROW_HEIGHT}`
  return `M${a} ${MID}C${b} ${MID} ${b} ${MID + 3} ${b} ${ROW_HEIGHT}`
}
export const incomingPath = (x: number): string => `M${laneX(x)} 0V${MID}`

// ── Linaje ─────────────────────────────────────────────────────────────────
export interface Thread {
  oids: Set<Oid>
  /** Fila desde la que un carril hacia ese commit pertenece al linaje. Antes, lo usan otras ramas. */
  since: Map<Oid, number>
}

/** Antepasados y descendientes de un commit dentro de lo cargado. Recorre cada fila una vez. */
export function lineage(commits: readonly GraphCommit[], index: number): Thread {
  const start = commits[index]
  if (!start) return { oids: new Set(), since: new Map() }
  const ancestors = new Set<Oid>([start.oid])
  for (let i = index; i < commits.length; i++) if (ancestors.has(commits[i]!.oid)) for (const p of commits[i]!.parents) ancestors.add(p)
  const descendants = new Set<Oid>([start.oid])
  for (let i = index - 1; i >= 0; i--) if (commits[i]!.parents.some((p) => descendants.has(p))) descendants.add(commits[i]!.oid)
  const oids = ancestors.union(descendants)
  const since = new Map<Oid, number>()
  commits.forEach((c, i) => { if (oids.has(c.oid)) for (const p of c.parents) if (oids.has(p) && !since.has(p)) since.set(p, i) })
  return { oids, since }
}

/** ¿Está `target` en la historia de `head`? El orden topológico garantiza que todo camino entre ambos ya está cargado. */
export function reaches(commits: readonly GraphCommit[], head: number, target: number): boolean {
  if (head < 0 || target < head) return false
  const goal = commits[target]?.oid
  const seen = new Set<Oid>([commits[head]!.oid])
  for (let i = head; i <= target; i++) {
    const c = commits[i]!
    if (!seen.has(c.oid)) continue
    if (c.oid === goal) return true
    for (const p of c.parents) seen.add(p)
  }
  return false
}
