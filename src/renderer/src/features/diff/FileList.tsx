import { useVirtualizer } from '@tanstack/react-virtual'
import { GitMerge } from 'lucide-react'
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { FileIcon } from '@/components/FileIcon'
import { ContextContent, ContextItem, ContextLabel, ContextMenu, ContextTrigger } from '@/components/ui/overlays'
import { STATUS_LABEL, StatusBadge } from '@/features/changes/StatusBadge'
import { useKept, useKeptScroll } from '@/lib/hooks'
import { cn, formatNumber, openRowMenu, plural, splitPath, visibleName } from '@/lib/utils'
import { copyText } from '@/state/app'
import { useRepoTab } from '@/state/store'
import { traceFile } from '@/state/trace'
import type { CommitFile } from '../../../../shared/types'

const HEIGHT = 28

/** Lista de archivos de un commit o de una comparación. Virtual, con teclado y con la posición conservada. */
export function FileList({ name, kept, files, open, truncated, empty, onOpen, clashes, tagged, header, rev }: {
  name: string; kept: string; files: CommitFile[]; open: string | null; truncated: boolean; empty: string; onOpen: (path: string | null) => void; clashes?: ReadonlySet<string>; /** Archivos que llevan una etiqueta, y cuál. */ tagged?: { paths: ReadonlySet<string>; label: string }; header?: ReactNode; /** Versión a la que pertenecen. Con ella, cada archivo ofrece su historial. */ rev?: string
}) {
  const [cursor, setCursor] = useKept(`${kept}:cursor`, 0)
  const scroller = useRef<HTMLDivElement>(null)
  const initialOffset = useKeptScroll(kept, scroller)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({ count: files.length, getScrollElement: () => scroller.current, estimateSize: () => HEIGHT, getItemKey: (i) => files[i]!.path, overscan: 10, initialOffset })
  const add = files.reduce((n, f) => n + (f.additions ?? 0), 0)
  const del = files.reduce((n, f) => n + (f.deletions ?? 0), 0)
  const at = open ? files.findIndex((f) => f.path === open) : Math.min(cursor, files.length - 1)
  const id = (i: number): string => `file-${kept.replace(/\W/g, '')}-${i}`
  const onKeyDown = (event: KeyboardEvent): void => {
    const delta = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (delta !== undefined && files.length > 0) {
      event.preventDefault()
      const next = Math.max(0, Math.min(files.length - 1, at + delta))
      setCursor(next); virtual.scrollToIndex(next)
      if (open) onOpen(files[next]!.path)
    } else if (event.key === 'Enter' && files[at]) { event.preventDefault(); onOpen(files[at].path) }
    else if (event.key === 'Escape' && open) { event.preventDefault(); onOpen(null) }
    else if (rev) openRowMenu(event, files[at] ? id(at) : undefined)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div className="flex h-9 shrink-0 items-center gap-2 px-4"><h3 className="font-semibold">{plural(files.length, 'archivo', 'archivos')}</h3><span className="flex-1" /><span className="text-[12px]"><span className="text-add">+{formatNumber(add)}</span> <span className="text-del">−{formatNumber(del)}</span></span></div>
      {truncated && <p className="px-4 pb-1 text-[12px] text-warn">Se muestran los primeros {formatNumber(files.length)}. Hay más.</p>}
      <div ref={scroller} role="listbox" aria-label={name} tabIndex={0} onKeyDown={onKeyDown} aria-activedescendant={files[at] ? id(at) : undefined} className="group min-h-0 flex-1 overflow-y-auto px-2 pb-2 outline-none">
        {files.length === 0 && <p className="px-2 text-pretty text-fg-3">{empty}</p>}
        <div style={{ height: virtual.getTotalSize() }} className="relative">
          {virtual.getVirtualItems().map((v) => {
            const file = files[v.index]!
            return <FileItem key={v.key} id={id(v.index)} file={file} top={v.start} open={file.path === open} active={v.index === at && open === null} clash={clashes?.has(file.path) ?? false} tag={tagged?.paths.has(file.path) ? tagged.label : null} onOpen={() => { setCursor(v.index); onOpen(file.path) }} rev={rev} />
          })}
        </div>
      </div>
    </div>
  )
}
function FileItem({ id, file, top, open, active, clash, tag, onOpen, rev }: { id: string; file: CommitFile; top: number; open: boolean; active: boolean; clash: boolean; tag: string | null; onOpen: () => void; rev: string | undefined }) {
  const tab = useRepoTab()
  const { dir, name } = splitPath(file.path)
  const item = (
    <div id={id} role="option" aria-selected={open} title={file.origPath ? `${file.origPath} → ${file.path}` : file.path} onClick={onOpen}
      style={{ height: HEIGHT, transform: `translateY(${top}px)` }} className={cn('row-item absolute inset-x-0 top-0 gap-2 px-2', active && 'group-focus:bg-hover')}>
      <StatusBadge code={file.status} /><FileIcon path={file.path} />
      <span className="flex min-w-0 flex-1 items-baseline"><span className="max-w-full shrink-0 truncate">{visibleName(name)}</span>{(dir || file.origPath) && <span className="ml-2 min-w-0 truncate text-[12px] text-fg-3">{file.origPath ? `antes ${visibleName(file.origPath)}` : visibleName(dir.replace(/\/$/, ''))}</span>}</span>
      <span className="sr-only">, {STATUS_LABEL[file.status]}{clash ? ', chocaría' : ''}</span>
      {clash && <span title="Chocaría" className="flex shrink-0 items-center text-warn"><GitMerge size={13} aria-hidden /></span>}
      {tag && <span className="shrink-0 rounded-sm border border-accent/60 px-1 text-[11px] leading-4 text-accent">{tag}</span>}
      <span className="shrink-0 text-[12px]">{file.additions === null ? <span className="text-fg-3">binario</span> : <><span className={file.additions ? 'text-add' : 'text-fg-3'}>+{file.additions}</span> <span className={file.deletions ? 'text-del' : 'text-fg-3'}>−{file.deletions}</span></>}</span>
    </div>
  )
  if (!rev) return item
  return (
    <ContextMenu>
      <ContextTrigger asChild>{item}</ContextTrigger>
      <ContextContent>
        <ContextLabel>{visibleName(name)}</ContextLabel>
        <ContextItem onSelect={() => traceFile(tab, file.path, rev)}>Historial de este archivo…</ContextItem>
        <ContextItem onSelect={() => void copyText(tab, file.path, 'Ruta')}>Copiar ruta relativa</ContextItem>
      </ContextContent>
    </ContextMenu>
  )
}
