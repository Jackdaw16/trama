import { ArrowLeft, Copy, Ellipsis, FileClock } from 'lucide-react'
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { FileIcon } from '@/components/FileIcon'
import { Menu, MenuCheckbox, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/overlays'
import { ConflictView } from '@/features/changes/ConflictView'
import { StateRail } from '@/features/changes/StateRail'
import { Empty } from '@/features/history/HistoryView'
import { call, toInfo } from '@/lib/api'
import { useDelayed } from '@/lib/hooks'
import { hunkRows } from '@/lib/patch'
import { cn, formatNumber, plural, splitPath, visibleName } from '@/lib/utils'
import { copyText, moveHunks, setPreferences, show, writeBlock } from '@/state/app'
import { openCompareFile, readCompareDiff } from '@/state/compare'
import { openCommitFile, readCommitDiff } from '@/state/history'
import { openDialog, useHistory, useRepoTab, useShell, useSnapshot, useTab } from '@/state/store'
import { traceFile } from '@/state/trace'
import type { DiffDoc, FileRow, ImageVersion } from '../../../../shared/types'
import type { ErrorInfo } from '../../../../shared/errors'
import { PatchBoundary } from './PatchBoundary'
import type { HunkAction } from './PatchView'

const PatchView = lazy(() => import('./PatchView'))

interface Loaded { key: string; doc: DiffDoc | null; error: ErrorInfo | null }
/**
 * Carga una diferencia y descarta las respuestas que ya no corresponden a lo que se mira. La última de cada proyecto
 * se queda en memoria: al volver a la pestaña se ve al instante y solo se pide otra si su contenido ha cambiado.
 */
function useDiff(key: string | null, load: () => Promise<DiffDoc>): { doc: DiffDoc | null; error: ErrorInfo | null; stale: boolean; loading: boolean } {
  const tab = useRepoTab()
  const [state, setState] = useState<Loaded | null>(() => (tab.memory.get('diff') as Loaded | undefined) ?? null)
  const loader = useRef(load)
  const have = useRef(state?.error ? null : state?.key)
  useEffect(() => { loader.current = load })
  useEffect(() => {
    if (key === null) return
    if (have.current === key) { have.current = null; return }
    have.current = null
    let live = true
    const done = (next: Loaded): void => { if (live) { setState(next); if (next.doc) tab.memory.set('diff', next) } }
    // Al recorrer la lista deprisa solo se pide el archivo en el que uno se detiene.
    const timer = setTimeout(() => {
      loader.current().then((doc) => done({ key, doc, error: null }), (e: unknown) => {
        const error = toInfo(e)
        if (error.code !== 'CANCELLED') done({ key, doc: null, error })
      })
    }, 25)
    return () => { live = false; clearTimeout(timer) }
  }, [key, tab])
  const loading = key !== null && state?.key !== key
  return { doc: state?.doc ?? null, error: loading ? null : (state?.error ?? null), stale: loading && state !== null && state.doc !== null, loading }
}

export function WorktreeDiff() {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const file = useTab((s) => s.file)
  const busy = useTab((s) => s.busy !== null)
  const chosen = useTab((s) => s.picked)
  const row = file ? snapshot.files.find((f) => f.id === file.fileId) : undefined
  const side = file?.side ?? 'worktree'
  const content = row ? (side === 'index' ? row.indexKey : row.worktreeKey) : ''
  const { doc, error, stale, loading } = useDiff(row ? `w:${row.id}:${side}:${content}` : null, () => call('readDiff', tab.context, { fileId: row!.id, side }))
  // La misma ruta con otro contenido es una comparación obsoleta; otra ruta es solo navegación.
  const outdated = useDelayed(stale && doc?.path === row?.path, 120)
  if (!row) return snapshot.files.length === 0 ? <AllDone /> : <Empty title="Elige un archivo" body="Verás la comparación exacta que hace Git, preparada o sin preparar." />
  const direction = side === 'worktree' ? 'stage' : 'unstage'
  const visible = doc && doc.path === row.path && doc.key === (stale ? doc.key : content) && (!stale || doc.from === (side === 'index' ? doc.from : 'índice')) ? doc : null
  const patchId = visible?.kind === 'patch' && !stale ? visible.patchId : null
  // La elección de bloques vale solo para este contenido exacto: si el archivo cambia, deja de existir.
  const picked = visible && chosen?.key === visible.key ? chosen.hunks : []
  const disabled = writeBlock(snapshot) ?? (busy ? 'Hay otra operación en curso' : null)
  const verb = side === 'worktree' ? 'Preparar' : 'Retirar'
  // Con otra operación en curso nada de esto se puede hacer, y el aviso de arriba ya lo explica: no se ofrece.
  const action: HunkAction | null = patchId && !snapshot.blocked ? {
    label: `${verb} bloque`, disabled, picked, run: (hunks) => void moveHunks(tab, direction, patchId, hunks),
    lines: (hunk) => { if (visible?.kind === 'patch') openDialog(tab, { kind: 'lines', path: row.path, side, patchId, hunk, rows: hunkRows(visible.patch, visible.hunks[hunk]!) }) },
    toggle: (hunk) => tab.set({ picked: { key: visible!.key, hunks: picked.includes(hunk) ? picked.filter((h) => h !== hunk) : [...picked, hunk].sort((a, b) => a - b) } })
  } : null
  const pane = (
    <Pane path={row.path} origPath={side === 'index' ? row.origPath : undefined} trace={row.kind === 'untracked' || row.index === 'A' ? null : { path: row.origPath ?? row.path, now: row.path }} doc={visible} rail={<StateRail row={row} side={side} />} note={outdated ? 'El archivo ha cambiado. Actualizando la comparación…' : null}
      bar={picked.length > 0 && action && (
        <div className="fade flex h-9 shrink-0 items-center gap-2 border-b bg-accent/8 px-3">
          <span role="status">{plural(picked.length, 'bloque elegido', 'bloques elegidos')}</span>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => tab.set({ picked: null })}>Quitar selección</Button>
          {side === 'worktree' && <Button size="sm" variant="ghost" aria-disabled={disabled !== null} onClick={() => { if (!disabled) openDialog(tab, { kind: 'stash-part', path: row.path, patchId: patchId!, hunks: picked, lines: null }) }}>Guardar en un stash…</Button>}
          <Button size="sm" variant="primary" aria-disabled={disabled !== null} title={disabled ?? undefined} onClick={() => { if (!disabled) action.run(picked) }}>{verb} {plural(picked.length, 'bloque', 'bloques')}</Button>
        </div>
      )}>
      <DiffBody doc={visible} error={error} loading={loading} action={action} row={row} scroll={`w:${row.id}:${side}`} />
    </Pane>
  )
  return row.kind === 'unmerged' ? <ConflictView key={row.path} row={row} fallback={pane} /> : pane
}

/** Sin cambios pendientes, lo útil es lo siguiente: publicar lo confirmado o ver qué se hizo. */
function AllDone() {
  const tab = useRepoTab()
  const { head, upstream, remotes, blocked } = useSnapshot()
  const ahead = upstream?.ahead ?? 0
  const branch = head.kind === 'branch' ? head.branch : null
  return (
    <Empty title="No hay nada que confirmar" body={ahead > 0 ? `El disco, el índice y HEAD coinciden. ${branch} tiene ${plural(ahead, 'commit', 'commits')} que ${upstream?.name} todavía no conoce.` : 'El disco, el índice y HEAD coinciden. Cuando cambies un archivo, aparecerá aquí al volver a esta ventana.'}>
      {branch && !blocked && ahead > 0 && <Button variant="primary" onClick={() => openDialog(tab, { kind: 'push' })}>Revisar y publicar {plural(ahead, 'commit', 'commits')}</Button>}
      {branch && !blocked && !upstream && remotes.length > 0 && <Button variant="primary" onClick={() => openDialog(tab, { kind: 'push' })}>Publicar {branch}…</Button>}
      {head.kind !== 'unborn' && <Button onClick={() => show(tab, 'history')}>Ver el historial</Button>}
    </Empty>
  )
}

export function CommitDiff({ path }: { path: string }) {
  const tab = useRepoTab()
  const selected = useHistory((s) => s.selected)
  const parentIndex = useHistory((s) => s.parentIndex)
  const { doc, error, loading } = useDiff(`c:${selected}:${parentIndex}:${path}`, () => readCommitDiff(tab, path))
  return <ReadOnlyDiff path={path} doc={doc?.path === path && !loading ? doc : null} error={error} loading={loading} scroll={`c:${selected}:${path}`} rev={selected!} back="Volver al historial" onBack={() => openCommitFile(tab, null)} />
}

export function CompareDiff({ path }: { path: string }) {
  const tab = useRepoTab()
  const list = useTab((s) => s.compare?.files[s.compare.mode])
  const { doc, error, loading } = useDiff(list ? `x:${list.from}:${list.to}:${path}` : null, () => readCompareDiff(tab, path))
  return <ReadOnlyDiff path={path} doc={doc?.path === path && !loading ? doc : null} error={error} loading={loading} scroll={`x:${path}`} rev={list?.to} back="Volver al resumen" onBack={() => openCompareFile(tab, null)} />
}

function ReadOnlyDiff({ path, doc, error, loading, scroll, back, rev, onBack }: { path: string; doc: DiffDoc | null; error: ErrorInfo | null; loading: boolean; scroll: string; back: string; rev: string | undefined; onBack: () => void }) {
  return (
    <Pane path={path} origPath={doc?.origPath} trace={rev ? { path, rev } : null} doc={doc} lead={<Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={14} /> {back}</Button>}
      rail={doc && <span className="text-[12px] text-fg-3">De <span className="code text-fg-2">{doc.from}</span> a <span className="code text-fg-2">{doc.to}</span></span>}>
      <DiffBody doc={doc} error={error} loading={loading} action={null} scroll={scroll} />
    </Pane>
  )
}

function Pane({ path, origPath, doc, rail, lead, bar, note = null, trace = null, children }: { path: string; origPath?: string | undefined; doc: DiffDoc | null; rail: ReactNode; lead?: ReactNode; bar?: ReactNode; note?: string | null; /** El archivo y la versión desde los que se ofrece su historial. */ trace?: { path: string; rev?: string; now?: string } | null; children: ReactNode }) {
  const tab = useRepoTab()
  const { diffStyle, wrapLines } = useShell((s) => s.boot!.preferences)
  const { dir, name } = splitPath(path)
  return (
    <section aria-label={`Diferencia de ${path}`} className="flex h-full min-h-0 flex-col bg-panel">
      {/* Si no caben en una fila, el estado baja a la segunda: la ruta no se recorta por él. */}
      <header className="@container shrink-0 border-b">
        <div className="flex flex-wrap items-center gap-x-2 px-3 @max-[720px]:pb-1.5">
          {lead}
          <FileIcon path={path} size={15} />
          <div className="flex h-10 min-w-0 flex-1 items-center gap-2.5">
            <h2 className="selectable flex min-w-0 items-baseline" title={path}>
              {dir && <span className="truncate text-fg-3">{visibleName(dir)}</span>}<span className="max-w-full shrink-0 truncate font-semibold">{visibleName(name)}</span>
              {origPath && <span className="ml-2 truncate text-[12px] text-fg-3">antes {visibleName(origPath)}</span>}
            </h2>
            {doc?.kind === 'patch' && doc.hunks.length > 0 && <span className="shrink-0 text-[12px]" aria-label={`${doc.additions} líneas añadidas, ${doc.deletions} eliminadas`}><span className="text-add">+{formatNumber(doc.additions)}</span> <span className="text-del">−{formatNumber(doc.deletions)}</span></span>}
          </div>
          {rail && <div className="flex min-h-7.5 shrink-0 items-center overflow-hidden @max-[720px]:order-last @max-[720px]:-mx-1 @max-[720px]:basis-full">{rail}</div>}
          <Menu>
            <MenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Opciones de la diferencia" title="Opciones de la diferencia"><Ellipsis size={15} /></Button></MenuTrigger>
            <MenuContent align="end">
              <MenuCheckbox checked={diffStyle === 'split'} onCheckedChange={(on) => setPreferences({ diffStyle: on === true ? 'split' : 'unified' })}>Lado a lado</MenuCheckbox>
              <MenuCheckbox checked={wrapLines} onCheckedChange={(on) => setPreferences({ wrapLines: on === true })}>Ajustar líneas largas</MenuCheckbox>
              <MenuSeparator />
              <MenuItem className="pl-7" onSelect={() => void copyText(tab, path, 'Ruta')}><Copy size={14} className="-ml-5" />Copiar ruta relativa</MenuItem>
              {trace && <MenuItem className="pl-7" onSelect={() => traceFile(tab, trace.path, trace.rev, trace.now)}><FileClock size={14} className="-ml-5" />Historial de este archivo…</MenuItem>}
            </MenuContent>
          </Menu>
        </div>
      </header>
      {bar}
      {note && <p role="status" className="fade shrink-0 border-b bg-disk/12 px-3 py-1 text-[12px] text-warn">{note}</p>}
      {doc?.kind === 'patch' && doc.encoding !== 'utf-8' && <p className="shrink-0 border-b bg-raised px-3 py-1 text-[12px] text-fg-2">Este archivo no está en UTF-8. Se muestra como Windows-1252; Git conserva los bytes originales.</p>}
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  )
}

const LIMITS = { bytes: 'supera los 2 MiB', lines: 'supera las 20 000 líneas', 'line-length': 'tiene líneas de más de 32 KiB' }
const size = (n: number | null): string => (n === null ? '' : n < 1024 ? `${n} bytes` : n < 1048576 ? `${formatNumber(Math.round(n / 102.4) / 10)} KiB` : `${formatNumber(Math.round(n / 104857.6) / 10)} MiB`)
const mode = (m: string | undefined): string => ({ '100644': 'normal (100644)', '100755': 'ejecutable (100755)', '120000': 'enlace simbólico (120000)' })[m ?? ''] ?? m ?? ''

export function DiffBody({ doc, error, loading, action, row, scroll }: { doc: DiffDoc | null; error: ErrorInfo | null; loading: boolean; action: HunkAction | null; row?: FileRow; scroll: string }) {
  const slow = useDelayed(loading && !doc, 300)
  if (error) return <Empty title="No se puede mostrar la diferencia" body={error.message} />
  if (!doc) return slow ? <p role="status" className="p-4 text-fg-3">Calculando la diferencia…</p> : null
  switch (doc.kind) {
    case 'patch': {
      const literal = <pre className="code selectable h-full overflow-auto p-3 leading-[20px] whitespace-pre">{doc.patch}</pre>
      if (doc.hunks.length === 0) return doc.patch.startsWith('diff --cc ') || doc.patch.startsWith('diff --combined ') ? <Combined patch={doc.patch} /> : literal
      return (
        <PatchBoundary fallback={literal} resetKey={doc.key}>
          <Suspense fallback={null}><PatchView key={scroll} patch={doc.patch} path={doc.path} hunks={doc.hunks} action={action} scroll={scroll} /></Suspense>
        </PatchBoundary>
      )
    }
    case 'binary': return <Empty title="Archivo binario" body={doc.newSize === null ? 'Git no compara su contenido línea a línea.' : `Ocupa ${size(doc.newSize)}. Git no compara su contenido línea a línea.`} />
    case 'image': return <Images before={doc.before} after={doc.after} from={doc.from} to={doc.to} />
    case 'too-large': return <Empty title="Diferencia demasiado grande para mostrarla" body={`Este cambio ${LIMITS[doc.limit]}${doc.size ? ` (${size(doc.size)})` : ''}. Puedes prepararlo entero igualmente; Trama no enseña una parte como si fuera todo.`} />
    case 'empty': return <Empty title={row?.index === 'D' || row?.worktree === 'D' ? 'Se elimina un archivo vacío' : 'Archivo nuevo y vacío'} body="No tiene contenido que comparar." />
    case 'mode-only': return <Empty title="Solo cambian los permisos" body={`De ${mode(doc.oldMode)} a ${mode(doc.newMode)}. El contenido es el mismo.`} />
    case 'rename-only': return <Empty title="Renombrado sin cambios" body={`${doc.origPath ?? ''} pasa a llamarse ${doc.path}. El contenido es idéntico.`} />
    case 'unchanged': return <Empty title="Sin diferencias" body="Git no encuentra cambios de contenido en esta comparación." />
    case 'metadata': return <Empty title="Sin vista del contenido" body={doc.reason} />
  }
}

/** Diferencia combinada de un conflicto: las dos primeras columnas dicen de qué lado viene cada línea. */
function Combined({ patch }: { patch: string }) {
  const at = patch.indexOf('\n@@@')
  const lines = (at < 0 ? patch : patch.slice(at + 1)).replace(/\n$/, '').split('\n')
  return (
    <pre className="code selectable h-full overflow-auto py-2 leading-[20px]">
      {lines.map((line, i) => {
        const marks = line.slice(0, 2)
        const text = line.slice(2)
        const marker = marks === '++' && /^(<{7}|={7}|>{7}|\|{7})/.test(text)
        const tone = line.startsWith('@@@') ? 'bg-accent/8 text-fg-3' : marker ? 'bg-disk/16 font-bold text-warn' : marks.includes('+') ? 'bg-add-bg' : marks.includes('-') ? 'bg-del-bg' : ''
        return <div key={i} className={cn('px-3 whitespace-pre', tone)}>{line.startsWith('@@@') ? line : <><span className="mr-3 inline-block w-5 text-fg-3">{marks}</span>{text || ' '}</>}</div>
      })}
    </pre>
  )
}

function Images({ before, after, from, to }: { before: ImageVersion | null; after: ImageVersion | null; from: string; to: string }) {
  const versions = [before && { image: before, label: from }, after && { image: after, label: to }].filter((v) => v !== null)
  return (
    <div className="grid h-full gap-px overflow-auto bg-line" style={{ gridTemplateColumns: `repeat(${versions.length}, minmax(0, 1fr))` }}>
      {versions.map(({ image, label }) => <ImageCard key={label} image={image} label={label} />)}
    </div>
  )
}
function ImageCard({ image, label }: { image: ImageVersion; label: string }) {
  const [state, setState] = useState<{ w: number; h: number } | 'error' | null>(null)
  return (
    <figure className="flex min-h-0 flex-col items-center justify-center bg-panel p-4">
      <div className="flex min-h-0 max-w-full items-center justify-center">
        {state === 'error' ? <p className="text-fg-3">La imagen está dañada o usa un formato que no se puede mostrar.</p>
          : <img src={`data:${image.mime};base64,${image.base64}`} alt={`Versión en ${label}`} draggable={false} className="checker max-h-full max-w-full rounded-sm border object-contain" onLoad={(e) => setState({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setState('error')} />}
      </div>
      <figcaption className="mt-3 text-center text-[12px] text-fg-3"><span className="font-semibold text-fg-2">{label}</span> {state !== null && state !== 'error' && `${formatNumber(state.w)} × ${formatNumber(state.h)}, `}{size(image.size)}</figcaption>
    </figure>
  )
}
