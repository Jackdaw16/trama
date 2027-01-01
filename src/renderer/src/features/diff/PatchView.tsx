import { getFiletypeFromFileName, getSingularPatch, type DiffLineAnnotation, type FileDiffMetadata } from '@pierre/diffs'
import { FileDiff, Virtualizer, WorkerPoolContextProvider } from '@pierre/diffs/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HunkInfo } from '../../../../shared/types'
import { useRepoTab, useShell } from '@/state/store'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/form'
import { splitPath } from '@/lib/utils'
import { registerThemes } from './themes'

export interface HunkAction { label: string; disabled: string | null; picked: number[]; run: (hunks: number[]) => void; /** Abre la elección de líneas de un bloque. */ lines: (hunk: number) => void; toggle: (hunk: number) => void }
interface Props { patch: string; path: string; hunks: HunkInfo[]; action: HunkAction | null; scroll: string }

const THEMES = { dark: 'trama-dark', light: 'trama-light' } as const
registerThemes()
const workerFactory = (): Worker => new Worker(new URL('@pierre/diffs/worker/worker.js', import.meta.url), { type: 'module' })
const POOL = { workerFactory, poolSize: 2 }

/** Última línea de cada bloque: ahí se ancla su acción. */
function annotations(file: FileDiffMetadata, hunks: HunkInfo[]): DiffLineAnnotation<number>[] {
  return file.hunks.map((h, i) => {
    const info = hunks[i]
    const useNew = h.additionCount > 0
    return { side: useNew ? 'additions' : 'deletions', lineNumber: useNew ? h.additionStart + h.additionCount - 1 : h.deletionStart + h.deletionCount - 1, metadata: info?.index ?? i } as DiffLineAnnotation<number>
  })
}

/** Devuelve el desplazamiento a donde estaba. El contenido se mide mientras se pinta, así que se insiste unos fotogramas. */
function useDiffScroll(key: string): React.RefObject<HTMLDivElement | null> {
  const tab = useRepoTab()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current?.firstElementChild
    if (!(element instanceof HTMLElement)) return
    const saved = tab.memory.get('scroll:diff') as { key: string; top: number; left: number } | undefined
    let frame = 0
    let tries = 0
    const wanted = saved?.key === key ? saved : null
    const restore = (): void => {
      if (!wanted || tries++ > 60) return
      element.scrollTop = wanted.top
      if (Math.abs(element.scrollTop - wanted.top) > 1) frame = requestAnimationFrame(restore)
    }
    restore()
    const track = (): void => { if (!wanted || tries > 60 || Math.abs(element.scrollTop - wanted.top) > 1) tab.memory.set('scroll:diff', { key, top: element.scrollTop, left: element.scrollLeft }) }
    const stop = (): void => { tries = 99; cancelAnimationFrame(frame) }
    element.addEventListener('scroll', track, { passive: true })
    element.addEventListener('wheel', stop, { passive: true, once: true })
    return () => { cancelAnimationFrame(frame); element.removeEventListener('scroll', track); element.removeEventListener('wheel', stop) }
  }, [tab, key])
  return ref
}

export default function PatchView({ patch, path, hunks, action, scroll }: Props) {
  const { theme, diffStyle, wrapLines } = useShell((s) => s.boot!.preferences)
  const frame = useDiffScroll(scroll)
  const [initial] = useState(() => ({ theme: THEMES, preferredHighlighter: 'shiki-js' as const }))
  const file = useMemo<FileDiffMetadata>(() => {
    const parsed = getSingularPatch(patch)
    const name = splitPath(path).name
    return { ...parsed, name: path, lang: parsed.lang ?? getFiletypeFromFileName(name) }
  }, [patch, path])
  const marks = useMemo(() => (action && file.hunks.length === hunks.length ? annotations(file, hunks) : []), [action, file, hunks])
  const options = useMemo(() => ({
    theme: THEMES, themeType: theme, diffStyle, overflow: wrapLines ? ('wrap' as const) : ('scroll' as const), disableFileHeader: true, hunkSeparators: 'metadata' as const,
    diffIndicators: 'classic' as const, lineDiffType: 'word' as const, preferredHighlighter: 'shiki-js' as const
  }), [theme, diffStyle, wrapLines])
  return (
    <WorkerPoolContextProvider poolOptions={POOL} highlighterOptions={initial}>
      <div ref={frame} className="h-full">
      <Virtualizer className="h-full overflow-auto bg-panel" contentClassName="min-h-full">
        <FileDiff<number> fileDiff={file} options={options} lineAnnotations={marks} disableWorkerPool={false}
          renderAnnotation={(note) => (action ? (
            <div className="flex h-8 items-center gap-3 border-y bg-base px-3 font-sans text-[12px] text-fg-3">
              {hunks.length > 1 && <label className="flex items-center gap-2 hover:text-fg"><Checkbox label={`Elegir el bloque ${note.metadata + 1}`} checked={action.picked.includes(note.metadata)} onChange={() => action.toggle(note.metadata)} /> Bloque {note.metadata + 1} de {hunks.length}</label>}
              <Button size="sm" variant="ghost" className="ml-auto h-6" title={action.disabled ?? undefined} aria-disabled={action.disabled !== null} onClick={() => { if (!action.disabled) action.lines(note.metadata) }}>Elegir líneas…</Button>
              {hunks.length > 1 && <Button size="sm" variant="secondary" className="h-6" title={action.disabled ?? undefined} aria-disabled={action.disabled !== null} onClick={() => { if (!action.disabled) action.run([note.metadata]) }}>{action.label}</Button>}
            </div>
          ) : null)} />
      </Virtualizer>
      </div>
    </WorkerPoolContextProvider>
  )
}
