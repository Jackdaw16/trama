import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/overlays'
import { StateRail } from '@/features/changes/StateRail'
import { Composer } from '@/features/commit/Composer'
import { setDraft, stagedRows } from '@/state/app'
import { RepoTab, TabContext, useShell } from '@/state/store'
import type { FileRow, RepoSnapshot } from '../../../src/shared/types'

const row = (over: Partial<FileRow>): FileRow => ({ id: 'f1', path: 'price.ts', kind: 'tracked', index: 'M', worktree: 'M', submodule: false, intentToAdd: false, indexKey: 'a', worktreeKey: 'b', ...over })
const snapshot = (over: Partial<RepoSnapshot> = {}): RepoSnapshot => ({
  repoId: 'r', generation: 3, name: 'demo', path: '/demo', head: { kind: 'branch', branch: 'main', ref: 'refs/heads/main', oid: 'a'.repeat(40) }, upstream: null, operation: null, files: [row({})],
  counts: { paths: 1, staged: 1, unstaged: 1, untracked: 0, conflicts: 0 }, branches: [], remoteBranches: [], tags: [], stashes: [], remotes: [], protect: [], broken: [], refsKey: 'k', shallow: false, partialClone: false, linkedWorktree: false, lastFetch: null, blocked: null, ...over
})
const commit = vi.fn()
let tab: RepoTab
function mount(s = snapshot(), hidden = 0): void {
  tab = new RepoTab(s)
  useShell.setState({ tabs: [tab], active: tab.id })
  render(<TooltipProvider><TabContext value={tab}><Composer staged={stagedRows(s)} hiddenStaged={hidden} /></TabContext></TooltipProvider>)
}
beforeEach(() => {
  commit.mockReset()
  window.trama = { commit, preflight: vi.fn().mockResolvedValue({ ok: true, data: { findings: [{ level: 'block', code: 'conflict-marker', message: 'conserva marcas de conflicto', path: 'price.ts', line: 4 }], additions: 1, deletions: 1, files: 1, partial: false } }) } as unknown as Window['trama']
})
afterEach(cleanup)

describe('compositor', () => {
  it('envía el mensaje exacto con Ctrl+Intro y limpia el borrador solo si Git confirma', async () => {
    mount()
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Asunto del commit'), '  feat: precio  ')
    await user.type(screen.getByLabelText('Descripción del commit'), 'Primera línea{enter}# no es un comentario')
    commit.mockResolvedValueOnce({ ok: false, code: 'HOOK_REJECTED', message: 'Un hook lo ha rechazado.', recoverable: true })
    fireEvent.keyDown(screen.getByLabelText('Descripción del commit'), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(commit).toHaveBeenCalledWith({ repoId: 'r', generation: 3 }, 'feat: precio\n\nPrimera línea\n# no es un comentario\n'))
    await waitFor(() => expect(tab.state.notices.at(-1)?.title).toBe('Un hook lo ha rechazado.'))
    expect(screen.getByLabelText('Asunto del commit')).toHaveValue('  feat: precio  ')
    commit.mockResolvedValueOnce({ ok: true, data: { oid: 'b'.repeat(40), subject: 'feat: precio', branch: 'main', contentChanged: false, aside: [] } })
    await user.click(screen.getByRole('button', { name: /Confirmar 1 archivo en main/ }))
    await waitFor(() => expect(screen.getByLabelText('Asunto del commit')).toHaveValue(''))
  })
  it('un doble clic envía una sola vez', async () => {
    mount()
    await userEvent.type(screen.getByLabelText('Asunto del commit'), 'x')
    let finish: (v: unknown) => void = () => undefined
    commit.mockReturnValue(new Promise((r) => { finish = r }))
    const button = screen.getByRole('button', { name: /Confirmar/ })
    fireEvent.click(button); fireEvent.click(button); fireEvent.click(button)
    expect(commit).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ok: true, data: { oid: 'b'.repeat(40), subject: 'x', branch: 'main', contentChanged: false, aside: [] } }) })
  })
  it('sin asunto, sin preparados o bloqueado no confirma', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /Confirmar/ }))
    cleanup(); mount(snapshot({ files: [row({ index: '.' })] })); await userEvent.type(screen.getByLabelText('Asunto del commit'), 'x'); fireEvent.click(screen.getByRole('button', { name: /Confirmar/ }))
    cleanup(); mount(snapshot({ blocked: 'Hay una fusión en curso.' })); await userEvent.type(screen.getByLabelText('Asunto del commit'), 'x'); fireEvent.click(screen.getByRole('button', { name: /Confirmar/ }))
    expect(commit).not.toHaveBeenCalled()
  })
  it('avisa de los preparados que oculta el filtro y lleva al hallazgo de la revisión previa', async () => {
    mount(snapshot(), 2)
    expect(screen.getByText(/El filtro oculta 2 archivos preparados que también se confirmarán/)).toBeInTheDocument()
    const finding = await screen.findByRole('button', { name: /price\.ts:4 conserva marcas de conflicto/ })
    await userEvent.click(finding)
    expect(tab.state.file).toEqual({ fileId: 'f1', side: 'index', path: 'price.ts' })
  })
  it('un mensaje empezado en otra rama no aparece en esta: se avisa y se trae a propósito', async () => {
    mount()
    act(() => setDraft(tab, { subject: 'a medias en otra' }, 'refs/heads/feat/x'))
    expect(screen.getByLabelText('Asunto del commit')).toHaveValue('')
    expect(screen.getByText(/mensaje a medias de/)).toHaveTextContent('feat/x: «a medias en otra»')
    await userEvent.click(screen.getByRole('button', { name: 'Traerlo a esta rama' }))
    expect(screen.getByLabelText('Asunto del commit')).toHaveValue('a medias en otra')
    expect(screen.queryByText(/mensaje a medias de/)).toBeNull()
  })
  it('un archivo parcial no se anuncia como «sin avisos»', async () => {
    window.trama = { ...window.trama, preflight: vi.fn().mockResolvedValue({ ok: true, data: { findings: [{ level: 'info', code: 'partial', message: 'tiene cambios en disco que no entrarán', path: 'price.ts' }], additions: 1, deletions: 1, files: 1, partial: false } }) } as unknown as Window['trama']
    mount()
    expect(await screen.findByRole('button', { name: 'price.ts · Solo se incluirá lo preparado' })).toBeInTheDocument()
    expect(screen.queryByText(/[Ss]in avisos/)).toBeNull()
  })
  it('si son varios los cuenta, deja las rutas a un clic y no esconde los avisos de riesgo', async () => {
    window.trama = { ...window.trama, preflight: vi.fn().mockResolvedValue({ ok: true, data: { findings: [{ level: 'info', code: 'partial', message: '2 archivos tienen cambios en disco que no entrarán' }, { level: 'block', code: 'sensitive-file', message: 'parece una clave privada', path: 'id_rsa' }], additions: 1, deletions: 1, files: 3, partial: false } }) } as unknown as Window['trama']
    mount(snapshot({ files: [row({ path: 'src/uno/price.ts' }), row({ id: 'f2', path: 'src/dos/price.ts', index: 'D', worktree: '.', twin: true }), row({ id: 'f3', path: 'id_rsa', index: 'A', worktree: '.' }), row({ id: 'f4', path: 'solo-disco.ts', index: '.' })] }))
    const summary = await screen.findByRole('button', { name: '2 archivos · Solo se incluirá lo preparado' })
    expect(screen.getByRole('button', { name: /id_rsa parece una clave privada/ })).toBeInTheDocument(); expect(screen.queryByRole('list')).toBeNull()
    await userEvent.click(summary); expect(summary).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('listitem').map((e) => e.textContent)).toEqual(['src/uno/price.ts', 'src/dos/price.ts'])
    await userEvent.click(screen.getByRole('button', { name: 'src/uno/price.ts' })); expect(tab.state.file).toMatchObject({ fileId: 'f1', side: 'worktree' })
  })
})

describe('riel de tres estados', () => {
  const rail = (r: FileRow, side: 'index' | 'worktree' = 'worktree'): void => { tab = new RepoTab(snapshot({ files: [r] })); render(<TooltipProvider><TabContext value={tab}><StateRail row={r} side={side} /></TabContext></TooltipProvider>) }
  it('ofrece las dos comparaciones de un MM y ninguna falsa en un archivo nuevo', async () => {
    rail(row({}))
    await userEvent.click(screen.getByRole('button', { name: 'Preparado' }))
    expect(tab.state.file).toEqual({ fileId: 'f1', side: 'index', path: 'price.ts' })
    cleanup()
    rail(row({ kind: 'untracked', index: '.', worktree: '?' }))
    expect(screen.queryByRole('button')).toBeNull(); expect(screen.queryByText('no está')).toBeNull()
    expect(screen.getByText('Archivo nuevo · Sin seguimiento')).toHaveTextContent('Solo existe en disco. No entrará en el próximo commit')
  })
  it('cada estado con sus palabras, y sin comparaciones que no existen', () => {
    const says = (over: Partial<FileRow>, text: string, side: 'index' | 'worktree' = 'worktree'): void => { rail(row(over), side); expect(screen.getByText(text)).toBeInTheDocument(); expect(screen.queryByRole('button')).toBeNull(); cleanup() }
    says({ index: 'A', worktree: '.' }, 'Nuevo · Preparado', 'index')
    says({ index: '.', worktree: 'A', intentToAdd: true }, 'Alta pendiente · Sin preparar')
    says({ index: 'D', worktree: '.', twin: true }, 'Eliminación preparada · Archivo en disco', 'index')
    says({ kind: 'untracked', index: '.', worktree: '?', twin: true }, 'Eliminación preparada · Archivo en disco')
    says({ kind: 'unmerged' }, 'En conflicto')
    for (const [over, names] of [[{ index: '.', worktree: 'M' }, ['Sin preparar']], [{ index: 'M', worktree: '.' }, ['Preparado']], [{}, ['Preparado', 'Sin preparar']], [{ index: 'A', worktree: 'M' }, ['Preparado', 'Sin preparar']], [{ index: 'D', worktree: '.' }, ['Preparado']]] as [Partial<FileRow>, string[]][]) {
      rail(row(over)); expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(names); expect(screen.queryByText(/^(igual|no está|el resto|en parte)$/)).toBeNull(); cleanup()
    }
  })
  it('durante una fusión dice cuántos conflictos quedan', () => {
    tab = new RepoTab(snapshot({ operation: 'merge', counts: { paths: 1, staged: 0, unstaged: 0, untracked: 0, conflicts: 1 } })); render(<TooltipProvider><TabContext value={tab}><StateRail row={row({ kind: 'unmerged' })} side="worktree" /></TabContext></TooltipProvider>)
    expect(screen.getByText('Fusión en curso · 1 conflicto')).toBeInTheDocument()
  })
})
