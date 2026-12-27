import { describe, expect, it, vi } from 'vitest'
import { nextStep } from '@/features/workspace/TopBar'
import { treeRows } from '@/features/workspace/tree'
import { commitRemarks } from '@/lib/resolution'
import { refEnd } from '@/state/compare'
import { act, refresh } from '@/state/app'
import { mergeTarget, sameTip, suggested, tellFiles } from '@/state/integrate'
import { RepoTab } from '@/state/store'
import type { RepoSnapshot } from '../../../src/shared/types'

const [A, B] = ['a'.repeat(40), 'b'.repeat(40)]
const branch = (name: string, upstream?: string, oid = A) => ({ ref: `refs/heads/${name}`, name, oid, time: 0, ...(upstream ? { upstream, upstreamGone: false } : {}) })
const snap = (branches: ReturnType<typeof branch>[], over: Partial<RepoSnapshot> = {}): RepoSnapshot => ({ branches, remoteBranches: [{ ref: 'refs/remotes/origin/main', name: 'main', remote: 'origin', oid: B, time: 0 }], head: { kind: 'branch', branch: 'main', ref: 'refs/heads/main', oid: A }, ...over }) as RepoSnapshot
const [main, feat, origin] = [refEnd('refs/heads/main'), refEnd('refs/heads/feature/x'), refEnd('refs/remotes/origin/main')]

describe('dónde se puede fusionar', () => {
  it('en una rama local, tal cual', () => { expect(mergeTarget(snap([branch('main')]), { source: feat, target: main })).toEqual({ target: main }) })
  it('sobre una remota, solo en la única local que la sigue', () => {
    expect(mergeTarget(snap([branch('main', 'origin/main'), branch('feature/x')]), { source: feat, target: origin })).toEqual({ target: main, via: origin })
    expect(mergeTarget(snap([branch('main'), branch('feature/x')]), { source: feat, target: origin })).toEqual({ reason: 'Ninguna rama local sigue a origin/main.' })
    expect(mergeTarget(snap([branch('main', 'origin/main'), branch('otra', 'origin/main')]), { source: feat, target: origin })).toHaveProperty('reason', expect.stringContaining('Varias ramas'))
    expect(mergeTarget(snap([branch('main', 'origin/main')]), { source: main, target: origin })).toHaveProperty('reason', expect.stringContaining('main es la rama que aporta'))
  })
  it('dos nombres para el mismo commit no tienen nada que llevarse', () => {
    expect(sameTip(snap([branch('main'), branch('feature/x')]), { source: feat, target: main })).toBe(true)
    expect(sameTip(snap([branch('main'), branch('feature/x', undefined, B)]), { source: feat, target: main })).toBe(false)
    expect(sameTip(snap([branch('main')]), { source: refEnd('refs/heads/ya-no'), target: refEnd('refs/heads/tampoco') })).toBe(false)
  })
  it('la activa es la sugerencia, salvo que sea la que aporta o no haya', () => {
    expect(suggested(snap([]), feat)).toEqual(main); expect(suggested(snap([]), main)).toBeNull(); expect(suggested(snap([], { head: { kind: 'detached', oid: A } }), feat)).toBeNull()
  })
})

describe('árbol de ramas', () => {
  const names = ['main', 'feature/auth/login', 'feature/auth/registro', 'feature/carrito', 'fix/iva', 'develop', 'fix/10', 'fix/9']
  const show = (open: (path: string, active: boolean) => boolean, active?: string): string[] => treeRows(names.map((name) => ({ name, current: name === active })), open).map((r) => `${'  '.repeat(r.depth)}${r.kind === 'folder' ? `${r.open ? '-' : '+'} ${r.label} (${r.count})` : r.label}`)
  it('una carpeta por cada barra, con sus ramas contadas y en orden natural', () => {
    expect(show(() => true)).toEqual(['develop', 'main', '- feature (3)', '  carrito', '  - auth (2)', '    login', '    registro', '- fix (3)', '  9', '  10', '  iva'])
  })
  it('plegada no enseña lo de dentro; se sabe si guarda la activa', () => {
    expect(show((_p, active) => active, 'feature/auth/login')).toEqual(['develop', 'main', '- feature (3)', '  carrito', '  - auth (2)', '    login', '    registro', '+ fix (3)'])
  })
  it('una carpeta y una rama que se llamen igual no se confunden, ni un nombre especial rompe nada', () => {
    const rows = treeRows([{ name: 'x' }, { name: 'x/y' }, { name: 'x/z' }, { name: '__proto__/constructor' }, { name: '__proto__/a' }, { name: 'ñandú/a [1]' }], () => true)
    expect(rows.map((r) => (r.kind === 'folder' ? r.path : r.item.name))).toEqual(['x', '__proto__/', '__proto__/a', '__proto__/constructor', 'ñandú/a [1]', 'x/', 'x/y', 'x/z'])
  })
  it('una carpeta con una sola rama no ocupa fila: la rama lleva el resto de su nombre, también si cuelga de varias', () => {
    const rows = treeRows([{ name: 'main', current: true }, { name: 'release/2026.12' }, { name: 'a/b/c/sola' }, { name: 'fix/1' }, { name: 'fix/2' }], () => false)
    expect(rows.map((r) => [r.kind, r.label, r.depth])).toEqual([['leaf', 'main', 0], ['leaf', 'a/b/c/sola', 0], ['folder', 'fix', 0], ['leaf', 'release/2026.12', 0]])
  })
  it('diez mil ramas se aplanan sin que se note', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ name: `equipo-${i % 50}/persona-${i % 7}/tarea-${i}` })); const t0 = performance.now()
    expect(treeRows(many, () => false)).toHaveLength(50); expect(performance.now() - t0).toBeLessThan(400)
  })
})

describe('el botón del remoto', () => {
  const at = (over: Parameters<typeof nextStep>[0]['upstream'] | null, remotes = 1) => nextStep({ head: { kind: 'branch', branch: 'x', ref: 'refs/heads/x', oid: A }, upstream: over, remotes: Array.from({ length: remotes }, () => ({ name: 'origin', url: 'u' })) })
  const up = (ahead: number, behind: number) => ({ name: 'origin/x', ref: 'refs/remotes/origin/x', remote: 'origin', remoteRef: 'refs/heads/x', gone: false, ahead, behind })
  it('enseña lo que toca: traer, publicar, consultar, o que han divergido', () => {
    expect(at(up(0, 3))).toEqual({ step: 'pull', count: 3 }); expect(at(up(2, 0))).toEqual({ step: 'push', count: 2 }); expect(at(up(0, 0))).toEqual({ step: 'fetch', count: 0 }); expect(at(up(2, 1)).step).toBe('diverged')
  })
  it('sin rama remota, publicarla; sin remotos no hay nada que publicar', () => {
    expect(at(null)).toEqual({ step: 'push', count: 0 }); expect(at({ ...up(0, 0), gone: true })).toEqual({ step: 'push', count: 0 }); expect(at(null, 0).step).toBe('fetch')
  })
})

describe('lo que otro programa deja a la vez', () => {
  const outcome = { oid: 'a', subject: 's', branch: 'main', contentChanged: false, aside: [] }
  it('una baja preparada no se cuenta como otra versión', () => {
    expect(commitRemarks({ ...outcome, aside: [{ path: 'f.txt', committed: true, deleted: true }] })).toBe('Otro programa ha preparado una eliminación mientras confirmabas: f.txt. El commit lleva el archivo; si confirmas lo que queda en el índice, se eliminará.')
    expect(commitRemarks({ ...outcome, aside: [{ path: 'g.txt', committed: false, deleted: true }, { path: 'h.txt', committed: true }] })!.split('\n')).toEqual([expect.stringMatching(/otra versión.*h\.txt/), expect.stringMatching(/eliminación.*g\.txt.*sigue preparada/)])
  })
  it('si el mensaje acaba siendo otro, se dice cuál es', () => { expect(commitRemarks({ ...outcome, subject: 'ajeno 3', messageChanged: true })).toMatch(/lleva otro mensaje: «ajeno 3».*El tuyo sigue en el editor/) })
})

const open = (): RepoTab => new RepoTab({ ...snap([]), repoId: 'r', generation: 1, files: [], stashes: [], tags: [], counts: { paths: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0 } } as unknown as RepoSnapshot)
it('un lote a medias nombra lo que no se ha tocado y por qué', () => {
  const tab = open(); const last = () => tab.state.notices.at(-1)!
  tellFiles(tab, { done: 1, failed: [{ path: 'b.log', reason: 'Ha cambiado en el disco mientras tanto.' }] }, 'Archivo movido a la papelera', '% archivos movidos a la papelera')
  expect(last()).toMatchObject({ tone: 'warn', sticky: true, title: 'Archivo movido a la papelera. Uno no se ha tocado', text: 'b.log: Ha cambiado en el disco mientras tanto.' })
  tellFiles(tab, { done: 3, failed: [{ path: 'b.log', reason: 'Motivo.' }, { path: 'c.log', reason: 'Otro.' }] }, 'uno', '% archivos movidos a la papelera')
  expect(last()).toMatchObject({ title: '3 archivos movidos a la papelera. 2 no se han tocado', text: 'b.log: Motivo. Y 1 más.' }); expect(last().detail).toContain('c.log\n  Otro.')
})
it('lo que se pide con otra operación en marcha no se hace en silencio ni se deja para luego', async () => {
  const tab = open(); let finish = (): void => undefined; let ran = 0
  const slow = act(tab, 'Actualizando', () => new Promise<void>((r) => { finish = r }))
  await act(tab, 'Descartando', () => { ran++; return Promise.resolve() })
  expect(tab.state.notices.map((n) => [n.tone, n.title])).toEqual([['warn', 'No se ha hecho: «Actualizando» sigue en marcha. Repite cuando termine.']])
  finish(); await slow; expect(ran).toBe(0)
  // Un doble clic no merece aviso.
  const again = act(tab, 'Descartando', () => new Promise<void>((r) => { finish = r })); await act(tab, 'Descartando', () => { ran++; return Promise.resolve() })
  finish(); await again; expect([ran, tab.state.notices.length]).toEqual([0, 1])
  await act(tab, 'Descartando', () => { ran++; return Promise.resolve() }); expect(ran).toBe(1)
})
it('actualizar con algo en marcha no se pierde: se hace una vez, al terminar', async () => {
  const tab = open(); const read = vi.fn().mockResolvedValue({ ok: true, data: tab.state.snapshot }); window.trama = { ...window.trama, refresh: read } as unknown as Window['trama']
  let finish = (): void => undefined; const writing = act(tab, 'Descartando', () => new Promise<void>((r) => { finish = r }))
  await refresh(tab); await refresh(tab); expect(read).not.toHaveBeenCalled(); expect(tab.state.notices).toEqual([])
  finish(); await writing; await vi.waitFor(() => expect(tab.state.busy).toBeNull()); expect(read).toHaveBeenCalledTimes(1)
  // También si lo que está en marcha es otra lectura: pudo empezar antes del cambio que se quiere ver.
  await Promise.all([refresh(tab), refresh(tab)]); await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3)); await vi.waitFor(() => expect(tab.state.busy).toBeNull())
})
