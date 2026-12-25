import { describe, expect, it } from 'vitest'
import { GraphModel, INITIAL_STATE, incomingPath, laneX, lineage, outgoingPath, step, throughPath, type GraphCommit, type State } from '@/features/history/layout'

const c = (oid: string, ...parents: string[]): GraphCommit => ({ oid, parents })

/** Generador determinista (mulberry32). */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function dag(seed: number): GraphCommit[] {
  const r = random(seed)
  const n = 10 + Math.floor(r() * 90)
  return Array.from({ length: n }, (_, i) => {
    const parents = new Set<string>()
    const want = r() < 0.06 ? 0 : 1 + Math.floor(r() * r() * 4)
    for (let k = 0; k < want && i + 1 < n; k++) parents.add(`n${i + 1 + Math.floor(r() ** 2 * Math.min(25, n - i - 1))}`)
    return { oid: `n${i}`, parents: [...parents] }
  })
}

describe('carriles', () => {
  it('ejemplo de aceptación de la especificación', () => {
    const rows = [c('M', 'A', 'B'), c('B', 'C'), c('A', 'C'), c('C')]
    let state: State = INITIAL_STATE
    const xs: number[] = []
    const frontiers: string[][] = []
    for (const commit of rows) {
      const row = step(state, commit)
      xs.push(row.x)
      state = row.next
      frontiers.push(state.lanes.map((l) => l.target))
    }
    expect(xs).toEqual([0, 1, 0, 0])
    expect(frontiers).toEqual([['A', 'B'], ['A', 'C'], ['C'], []])
  })

  it('1 200 grafos: unicidad, destinos, continuidad, frontera vacía y cortes de página', () => {
    for (let seed = 1; seed <= 1200; seed++) {
      const commits = dag(seed)
      let state: State = INITIAL_STATE
      const whole = commits.map((commit) => {
        const before = state
        const row = step(state, commit)
        const lanes = row.next.lanes
        expect(new Set(lanes.map((l) => l.target)).size).toBe(lanes.length)
        // Cada salida acaba en la columna de su padre, y no falta ningún padre.
        expect(row.outgoing.map((e) => lanes[e.to]!.target)).toEqual([...new Set(commit.parents)])
        // Cada tramo ajeno conserva su destino y ninguno desaparece. El color solo cambia si en esta
        // misma fila se le une, por su primer padre, un hilo anterior.
        const others = before.lanes.filter((l) => l.target !== commit.oid)
        expect(row.through).toHaveLength(others.length)
        for (const e of row.through) {
          const from = before.lanes[e.from]!
          expect(e.ink).toBe(from.ink)
          expect(lanes[e.to]).toEqual({ target: from.target, ink: from.target === commit.parents[0] ? Math.min(from.ink, row.ink) : from.ink })
        }
        if (commit.parents.length > 0) expect(row.outgoing[0]!.ink).toBe(row.ink)
        expect(row.incoming).toBe(before.lanes.some((l) => l.target === commit.oid))
        expect(row.width).toBeGreaterThan(row.x)
        state = row.next
        return { x: row.x, ink: row.ink, incoming: row.incoming, through: row.through, outgoing: row.outgoing, width: row.width }
      })
      expect(state.lanes).toEqual([])
      const model = new GraphModel()
      const r = random(seed * 7919)
      for (let at = 0; at < commits.length; ) {
        const size = 1 + Math.floor(r() * 20)
        model.append(commits.slice(at, at + size))
        at += size
        if (r() < 0.3) model.row(Math.floor(r() * model.length))
      }
      expect(commits.map((_, i) => model.row(i))).toEqual(whole)
    }
  })

  it('el tronco conserva su color aunque la rama se liste antes', () => {
    const model = new GraphModel()
    model.append([c('M', 'A', 'B'), c('B', 'C'), c('A', 'C'), c('C')])
    const inks = [0, 1, 2, 3].map((i) => model.row(i)!.ink)
    expect(inks[2]).toBe(inks[0])
    expect(inks[3]).toBe(inks[0])
    expect(inks[1]).not.toBe(inks[0])
    // La rama `L` sigue viva a la derecha y espera el mismo padre que el tronco: el tronco no se mueve.
    const side = new GraphModel()
    side.append([c('M', 'N'), c('L', 'T'), c('N', 'T', 'R'), c('R', 'T'), c('T')])
    expect([0, 2, 4].map((i) => side.row(i)!.x)).toEqual([0, 0, 0])
  })

  it('reconstruye bloques lejanos desde su punto de control', () => {
    const commits = Array.from({ length: 5000 }, (_, i) => c(`x${i}`, ...(i % 40 === 0 ? [`x${i + 1}`, `x${i + 30}`] : [`x${i + 1}`])))
    const model = new GraphModel()
    model.append(commits)
    let state: State = INITIAL_STATE
    const expected = new Map<number, number>()
    commits.forEach((commit, i) => { const row = step(state, commit); state = row.next; if (i % 311 === 0) expected.set(i, row.x) })
    for (const i of [...expected.keys()].reverse()) expect(model.row(i)!.x).toBe(expected.get(i))
    expect(model.row(5000)).toBeUndefined()
    expect(model.pending.length).toBeGreaterThan(0)
  })

  it('los extremos de los trazos coinciden entre filas contiguas', () => {
    for (const [from, to] of [[0, 0], [0, 3], [4, 1]] as const) {
      for (const path of [throughPath(from, to), outgoingPath(from, to)]) {
        const last = path.match(/-?[\d.]+/g)!.map(Number)
        if (from === to) expect(path.endsWith('V30')).toBe(true)
        else expect(last.slice(-2)).toEqual([laneX(to), 30])
      }
      expect(throughPath(from, to).startsWith(`M${laneX(from)} 0`)).toBe(true)
    }
    expect(incomingPath(2)).toBe(`M${laneX(2)} 0V15`)
  })

  it('linaje: antepasados y descendientes, sin ramas ajenas', () => {
    const commits = [c('M', 'A', 'B'), c('X', 'C'), c('B', 'C'), c('A', 'C'), c('C', 'R'), c('R')]
    const { oids, since } = lineage(commits, 2)
    expect([...oids].sort()).toEqual(['B', 'C', 'M', 'R'])
    // X espera a C desde la fila 1, pero ese carril no es del linaje hasta que B se une en la 2.
    expect([...since]).toEqual([['B', 0], ['C', 2], ['R', 4]])
    expect(lineage(commits, 99).oids.size).toBe(0)
  })
})
