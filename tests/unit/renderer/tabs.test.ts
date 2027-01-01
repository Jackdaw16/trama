import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fitColumns, DEFAULT_COLUMNS } from '@/features/history/HistoryView'
import { GraphModel, reaches } from '@/features/history/layout'
import { prDraft } from '@/features/compare/pr'
import { monogram, tabTitles } from '@/lib/utils'
import { activate, draftOf, keepSelection, moveFiles, receiveSnapshot, setDraft } from '@/state/app'
import { askMessage, previewMessage } from '@/state/assistant'
import { startCompare } from '@/state/compare'
import { RepoTab, useShell, type CompareState } from '@/state/store'
import type { FileRow, RepoSnapshot } from '../../../src/shared/types'

const file = (over: Partial<FileRow>): FileRow => ({ id: 'f1', path: 'f.txt', kind: 'tracked', index: '.', worktree: 'M', submodule: false, intentToAdd: false, indexKey: 'a', worktreeKey: 'b', ...over })
const snap = (repoId: string, over: Partial<RepoSnapshot> = {}): RepoSnapshot => ({
  repoId, generation: 1, name: 'tienda', path: `/${repoId}/tienda`, head: { kind: 'branch', branch: 'main', ref: 'refs/heads/main', oid: 'a'.repeat(40) }, upstream: null, operation: null, files: [file({})],
  counts: { paths: 1, staged: 0, unstaged: 1, untracked: 0, conflicts: 0 }, branches: [], remoteBranches: [], tags: [], stashes: [], remotes: [], protect: [], broken: [], refsKey: 'k', shallow: false, partialClone: false, linkedWorktree: false, lastFetch: null, blocked: null, ...over
})
const ok = <T>(data: T): { ok: true; data: T } => ({ ok: true, data })
/** Una respuesta que se entrega cuando la prueba quiere. */
function later<T>(): { promise: Promise<T>; give: (v: T) => void } { let give!: (v: T) => void; const promise = new Promise<T>((r) => { give = r }); return { promise, give } }

let a: RepoTab; let b: RepoTab
let api: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  a = new RepoTab(snap('a')); b = new RepoTab(snap('b'))
  api = {
    activateRepository: vi.fn().mockResolvedValue(ok(null)), refresh: vi.fn((id: string) => Promise.resolve(ok((id === 'a' ? a : b).state.snapshot))), historyStart: vi.fn().mockResolvedValue(ok({ cursor: 'c', rows: [], done: true, refsKey: 'k', shallow: [] })),
    inspectCommit: vi.fn().mockResolvedValue(ok(null))
  }
  window.trama = api as unknown as Window['trama']
  useShell.setState({ tabs: [a, b], active: 'a', dialog: null })
})

describe('una respuesta tardía se queda en su proyecto', () => {
  it('una preparación lenta de A no toca B, ni su pregunta aparece encima', async () => {
    const slow = later<unknown>(); api['stage'] = vi.fn().mockReturnValue(slow.promise)
    const moving = moveFiles(a, 'stage', ['f1'])
    activate(b); setDraft(b, { subject: 'de B' })
    slow.give({ ok: false, code: 'OVERWRITES_STAGED', message: 'Pisa.', recoverable: true, detail: 'f.txt' }); await moving
    expect(api['stage']).toHaveBeenCalledWith({ repoId: 'a', generation: 1 }, ['f1'], false)
    expect(b.state).toMatchObject({ dialog: null, busy: null, notices: [], undo: null })
    expect(a.state.dialog).toMatchObject({ kind: 'confirm' })
    expect(draftOf(a.state).subject).toBe('')
  })
  it('un error lento de A se avisa en A y su pestaña lo señala', async () => {
    const slow = later<unknown>(); api['stage'] = vi.fn().mockReturnValue(slow.promise)
    const moving = moveFiles(a, 'stage', ['f1']); activate(b)
    slow.give({ ok: false, code: 'INDEX_LOCKED', message: 'Bloqueado.', recoverable: true }); await moving
    expect(b.state.notices).toEqual([]); expect(b.state.unseen).toBeNull()
    expect(a.state.notices).toMatchObject([{ tone: 'error', title: 'Bloqueado.' }]); expect(a.state.unseen).toBe('error')
    activate(a); expect(a.state.unseen).toBeNull()
  })
  it('una sugerencia de IA pedida en A no se escribe en ningún mensaje al llegar', async () => {
    const slow = later<unknown>()
    api['previewMessage'] = vi.fn().mockResolvedValue(ok({ previewId: 'p' })); api['generateMessage'] = vi.fn().mockReturnValue(slow.promise)
    setDraft(a, { subject: 'mío en A' }); await previewMessage(a, 'es')
    const asking = askMessage(a); activate(b); setDraft(b, { subject: 'mío en B' })
    slow.give(ok({ subject: 'propuesta', body: '' })); await asking
    expect(draftOf(a.state).subject).toBe('mío en A'); expect(draftOf(b.state).subject).toBe('mío en B')
    expect(a.state.assistant?.suggestion?.subject).toBe('propuesta'); expect(b.state.assistant).toBeNull()
  })
  it('una comparación nueva descarta la anterior aunque termine después', async () => {
    const one = later<unknown>(); const end = (label: string) => ({ end: `refs/heads/${label}`, label, kind: 'branch' as const })
    api['compareFiles'] = vi.fn().mockResolvedValue(ok({ from: 'x', to: 'y', files: [], truncated: false })); api['forecastMerge'] = vi.fn().mockResolvedValue(ok({ status: 'clean', conflicts: [], details: [], incoming: 1, outgoing: 1, source: '', target: '' }))
    const result = (label: string) => ok({ target: { oid: 'x', label: 'main' }, source: { oid: label, label }, bases: ['z'], relation: 'diverged', sourceOnly: { total: 1, rows: [] }, targetOnly: { total: 1, rows: [] }, notes: [] })
    api['compare'] = vi.fn().mockReturnValueOnce(one.promise).mockResolvedValueOnce(result('dos'))
    const first = startCompare(a, end('main'), end('uno')); await startCompare(a, end('main'), end('dos'))
    one.give(result('uno')); await first
    expect(a.state.compare).toMatchObject({ source: { label: 'dos' }, data: { source: { label: 'dos' } } }); expect(b.state.compare).toBeNull()
  })
})

describe('al volver a una pestaña', () => {
  it('cuenta lo que cambió otro programa, y no lo que hizo Trama', async () => {
    const quiet = vi.fn().mockResolvedValue(ok({ count: 1, undo: null, replaced: [], review: [] })); api['stage'] = quiet
    activate(b); await vi.waitFor(() => expect(api['refresh']).toHaveBeenCalledWith('b'))
    api['refresh'] = vi.fn(() => Promise.resolve(ok(snap('a', { generation: 2, refsKey: 'k2', head: { kind: 'branch', branch: 'main', ref: 'refs/heads/main', oid: 'b'.repeat(40) }, files: [file({}), file({ id: 'f2', path: 'nuevo' })] }))))
    activate(a)
    await vi.waitFor(() => expect(a.state.notices).toHaveLength(1))
    expect(a.state.notices[0]).toMatchObject({ title: 'Mientras estabas en tienda, main se ha movido y un archivo es distinto.', action: { label: 'Ver qué ha entrado' } })
    a.set({ notices: [] }); activate(b); api['refresh'] = vi.fn(() => Promise.resolve(ok(a.state.snapshot))); activate(a)
    await new Promise((r) => setTimeout(r, 20)); expect(a.state.notices).toEqual([])
  })
  it('un snapshot antiguo que llega tarde no sustituye al nuevo', () => {
    receiveSnapshot(a, snap('a', { generation: 5 })); receiveSnapshot(a, snap('a', { generation: 3, files: [] }))
    expect(a.state.snapshot.generation).toBe(5)
  })
})

describe('selección', () => {
  it('sigue al archivo nuevo cuando pasa a estar preparado, aunque su registro sea otro', () => {
    const before = { fileId: 'f1', side: 'worktree' as const, path: 'nuevo' }
    expect(keepSelection(before, snap('a', { files: [file({ id: 'f9', path: 'nuevo', index: 'A', worktree: '.' })] }))).toEqual({ fileId: 'f9', side: 'index', path: 'nuevo' })
  })
  it('con dos registros de la misma ruta respeta la lista en la que se estaba', () => {
    const files = [file({ id: 'f1', index: 'D', worktree: '.', twin: true }), file({ id: 'f2', kind: 'untracked', worktree: '?', twin: true })]
    expect(keepSelection({ fileId: 'f1', side: 'index', path: 'f.txt' }, snap('a', { files }))).toMatchObject({ fileId: 'f1', side: 'index' })
    expect(keepSelection({ fileId: 'f2', side: 'worktree', path: 'f.txt' }, snap('a', { files }))).toMatchObject({ fileId: 'f2', side: 'worktree' })
  })
})

describe('nombres, columnas y borrador de PR', () => {
  it('desambigua carpetas con el mismo nombre por el primer tramo distinto', () => {
    const t = (path: string) => ({ name: path.split(/[\\/]/).at(-1)!, path })
    expect(tabTitles([t('/x/uno/tienda'), t('/x/dos/tienda'), t('/x/otra')]).map((r) => r.hint)).toEqual(['uno', 'dos', null])
    expect(tabTitles([t('C:\\a\\web\\src'), t('C:\\b\\web\\src')]).map((r) => r.hint)).toEqual(['a', 'b'])
    expect([monogram('tienda-telas'), monogram('demo con espacios'), monogram('AtlasSupply'), monogram('x'), monogram('ñandú')]).toEqual(['TT', 'DC', 'AS', 'X', 'ÑA'])
  })
  it('al faltar sitio se retiran columnas, no el asunto', () => {
    expect(fitColumns(DEFAULT_COLUMNS, 806, 60)).toEqual({ graph: 60, visible: ['author', 'date', 'oid'] })
    expect(fitColumns(DEFAULT_COLUMNS, 806, 900).graph).toBe(152)
    expect(fitColumns(DEFAULT_COLUMNS, 640, 152).visible).toEqual(['date'])
    expect(fitColumns(DEFAULT_COLUMNS, 400, 100).visible).toEqual([])
    expect(fitColumns({ ...DEFAULT_COLUMNS, hidden: ['author'] }, 1200, 60).visible).toEqual(['date', 'oid'])
  })
  it('el ancho del grafo depende de lo cargado, no de lo visible, y la pertenencia a HEAD es exacta', () => {
    const rows = [{ oid: 'm', parents: ['a', 'b'] }, { oid: 'x', parents: ['b'] }, { oid: 'b', parents: ['a'] }, { oid: 'a', parents: [] }]
    const model = new GraphModel(); model.append(rows)
    expect(model.widest).toBe(3)
    expect([0, 1, 2, 3].map((i) => reaches(rows, 0, i))).toEqual([true, false, true, true])
    expect(reaches(rows, 1, 0)).toBe(false)
  })
  it('el borrador de PR usa solo datos leídos y deja las pruebas como desconocidas', () => {
    const c = { source: { end: 'refs/heads/feat/a-b', label: 'feat/a-b', kind: 'branch' }, target: { end: 'refs/heads/main', label: 'main', kind: 'branch' }, mode: 'contributes', files: { contributes: { from: 'z', to: 'y', truncated: false, files: [{ path: 'src/x.ts', status: 'A', additions: 3, deletions: 0 }, { path: 'n.md', origPath: 'v.md', status: 'R', additions: 0, deletions: 0 }] } },
      data: { sourceOnly: { total: 2, rows: [{ oid: '2'.repeat(40), subject: 'segundo *con* marca' }, { oid: '1'.repeat(40), subject: 'primero' }] }, source: { oid: 'y'.repeat(40) }, target: { oid: 'x'.repeat(40) } }, forecast: { status: 'conflicts', conflicts: ['src/x.ts'] } } as unknown as CompareState
    const { title, body } = prDraft(c)
    expect(title).toBe('A b')
    expect(body.indexOf('primero')).toBeLessThan(body.indexOf('segundo'))
    expect(body).toContain('segundo \\*con\\* marca')
    expect(body).toContain('- [ ] Pruebas ejecutadas')
    expect(body).toContain('- [ ] Choca con `main` en: `src/x.ts`')
    expect(body).toContain('`n.md` (antes `v.md`)')
  })
})
