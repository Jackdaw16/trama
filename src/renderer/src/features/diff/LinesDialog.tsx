import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import type { PatchRow } from '@/lib/patch'
import { cn, plural, visibleName } from '@/lib/utils'
import { moveLines } from '@/state/parts'
import { closeDialog, openDialog, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'

/** Elegir líneas sueltas de un bloque. Las que no se marcan se quedan exactamente donde están. */
export function LinesDialog({ path, side, patchId, hunk, rows }: { path: string; side: 'index' | 'worktree'; patchId: string; hunk: number; rows: PatchRow[] }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  const [error, setError] = useState<ErrorInfo | null>(null)
  const anchor = useRef<number | null>(null)
  const changes = rows.filter((r) => r.kind !== ' ')
  const verb = side === 'worktree' ? 'Preparar' : 'Retirar'
  const toggle = (row: PatchRow, range: boolean): void => {
    setError(null)
    // `updater` corre después: el ancla se lee ahora.
    const from = anchor.current
    setPicked((s) => {
      const next = new Set(s)
      const on = !next.has(row.index)
      const [a, b] = range && from !== null ? [Math.min(from, row.index), Math.max(from, row.index)] : [row.index, row.index]
      for (const r of changes) if (r.index >= a && r.index <= b) { if (on) next.add(r.index); else next.delete(r.index) }
      return next
    })
    anchor.current = row.index
  }
  const lines = [{ hunk, lines: [...picked].sort((a, b) => a - b) }]
  const submit = async (): Promise<void> => { const e = await moveLines(tab, side, patchId, lines); if (e) setError(e) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(860px,calc(100vw-48px))]" title={`${verb} líneas de ${visibleName(path.split('/').at(-1)!)}`}
      description={`${side === 'worktree' ? 'Entran en el índice las que marques' : 'Salen del índice las que marques'}. Las demás se quedan como están, y el archivo del disco no cambia. Con Mayús se marca un tramo.`}
      footer={<>
        <Button variant="ghost" onClick={() => setPicked(picked.size === changes.length ? new Set() : new Set(changes.map((r) => r.index)))}>{picked.size === changes.length ? 'No marcar ninguna' : 'Marcar todas'}</Button>
        <span className="flex-1" />
        {side === 'worktree' && <Button disabled={picked.size === 0 || busy} onClick={() => openDialog(tab, { kind: 'stash-part', path, patchId, hunks: [hunk], lines })}>Guardar en un stash…</Button>}
        <Button onClick={() => closeDialog(tab)}>Cancelar</Button>
        <Button variant="primary" disabled={picked.size === 0 || busy} loading={busy} onClick={() => void submit()}>{picked.size > 0 ? `${verb} ${plural(picked.size, 'línea', 'líneas')}` : verb}</Button>
      </>}>
      {error && <Failure error={error} />}
      <div role="group" aria-label="Líneas del bloque" className="code max-h-[54vh] overflow-auto rounded-md border bg-base py-1 leading-[20px]">
        <div className="w-max min-w-full">{rows.map((r) => r.kind === ' '
          ? <div key={r.index} className="flex gap-2 px-2 text-fg-3"><span className="w-4 shrink-0" /><Number n={r.old} /><Number n={r.now} /><span className="whitespace-pre">{`  ${r.text || ' '}`}</span></div>
          // La fila entera es la diana. La casilla es lo que recibe el foco y lo que se lee.
          : <div key={r.index} onClick={(e) => { if (!(e.target as HTMLElement).closest('[role=checkbox]')) toggle(r, e.shiftKey) }} className={cn('flex cursor-default gap-2 px-2', r.kind === '+' ? 'bg-add-bg' : 'bg-del-bg', picked.has(r.index) && 'shadow-[inset_3px_0_0_var(--accent)]')}>
            <Checkbox label={`${r.kind === '+' ? 'Añadida' : 'Quitada'}: ${r.text.trim() || 'línea en blanco'}`} className="mt-0.5 font-sans" checked={picked.has(r.index)} onChange={() => undefined} onClick={(e) => toggle(r, e.shiftKey)} />
            <Number n={r.old} /><Number n={r.now} /><span className="whitespace-pre">{`${r.kind} ${r.text || ' '}`}{r.bare && <span className="font-sans text-[11px] text-fg-3"> sin salto final</span>}</span>
          </div>)}</div>
      </div>
    </Dialog>
  )
}
const Number = ({ n }: { n: number | null }) => <span aria-hidden className="w-9 shrink-0 text-right text-fg-3 select-none">{n ?? ''}</span>
