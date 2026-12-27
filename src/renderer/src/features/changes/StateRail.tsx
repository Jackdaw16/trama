import type { ReactNode } from 'react'
import { Tip } from '@/components/ui/overlays'
import { PENDING, pendingOf } from '@/lib/pending'
import { cn, plural } from '@/lib/utils'
import { openFile } from '@/state/app'
import { useRepoTab, useSnapshot } from '@/state/store'
import type { FileRow } from '../../../../shared/types'

/**
 * En qué estado está el archivo abierto. Cuando hay algo que comparar, el riel HEAD, índice y disco: tramo continuo si
 * hay diferencia, punteado si no. Cuando no lo hay, el estado con sus palabras y la explicación detrás.
 */
export function StateRail({ row, side }: { row: FileRow; side: 'index' | 'worktree' }) {
  const tab = useRepoTab()
  const { operation, counts } = useSnapshot()
  const pending = pendingOf(operation)
  const open = (next: 'index' | 'worktree'): void => openFile(tab, row, next)
  if (row.kind === 'unmerged')
    return <State tone="text-warn" help="El índice guarda las versiones de ambos lados y el disco, la mezcla con marcas.">{pending ? `${PENDING[pending].name} en curso · ${plural(counts.conflicts, 'conflicto', 'conflictos')}` : 'En conflicto'}</State>
  if (row.twin)
    return <State help={side === 'worktree' ? 'Si lo preparas, la eliminación pasa a ser una modificación.' : 'El próximo commit elimina el archivo. El que hay en disco no entra.'}>Eliminación preparada · Archivo en disco</State>
  if (row.kind === 'untracked') return <State help="Solo existe en disco. No entrará en el próximo commit">Archivo nuevo · Sin seguimiento</State>
  if (row.intentToAdd) return <State help="Git ya lo tiene en cuenta, pero su contenido no entrará en el próximo commit hasta que lo prepares.">Alta pendiente · Sin preparar</State>
  const staged = row.index !== '.'
  const unstaged = row.worktree !== '.'
  const both = staged && unstaged
  if (row.index === 'A' && !both) return <State help="Todavía no existe en HEAD. Entra en el próximo commit.">Nuevo · Preparado</State>
  return (
    <div role="group" aria-label="Comparación" className="flex h-7.5 items-center">
      <Node label="HEAD" on={row.index !== 'A'} tone="text-fg-2" note={row.index === 'A' ? 'el archivo es nuevo' : undefined} />
      <Link active={side === 'index'} on={staged} tone="accent" label="Preparado" idle="Sin cambios entre HEAD y el índice" onClick={() => open('index')} />
      <Node label="Índice" on={row.index !== 'D'} tone="text-accent" note={row.index === 'D' ? 'eliminación preparada' : undefined} />
      <Link active={side === 'worktree'} on={unstaged} tone="disk" label="Sin preparar" idle="Sin cambios entre el índice y el disco" onClick={() => open('worktree')} />
      <Node label="Disco" on={row.worktree !== 'D' && !(row.index === 'D' && !unstaged)} tone="text-disk" note={row.worktree === 'D' ? 'eliminado' : undefined} />
    </div>
  )
}

/** Se lee con el ratón y con el teclado: la ayuda sale también al recibir el foco. */
function State({ children, help, tone = 'text-fg' }: { children: ReactNode; help: string; tone?: string }) {
  return (
    <div className="flex h-7.5 items-center px-1">
      <Tip content={help}><span tabIndex={0} className={cn('rounded-sm px-1 text-[12px] font-semibold', tone)}>{children}<span className="sr-only">. {help}</span></span></Tip>
    </div>
  )
}
function Node({ label, on, tone, note }: { label: string; on: boolean; tone: string; note?: string | undefined }) {
  return (
    <span className={cn('flex items-center gap-1.5 px-1 text-[12px]', on ? 'text-fg-2' : 'text-fg-3')} title={note ? `${label}: ${note}` : label}>
      <svg width={11} height={11} aria-hidden className={on ? tone : 'text-line-strong'}><circle cx={5.5} cy={5.5} r={4} fill={on ? 'currentColor' : 'var(--panel)'} stroke="currentColor" strokeWidth={1.6} /></svg>
      {label}{note && <span className="sr-only">, {note}</span>}
    </span>
  )
}
function Link({ active, on, tone, label, idle, onClick }: { active: boolean; on: boolean; tone: 'accent' | 'disk'; label: string; idle: string; onClick: () => void }) {
  const color = tone === 'accent' ? 'var(--accent)' : 'var(--disk)'
  const line = <svg aria-hidden className="h-[2px] min-w-2 flex-1"><line x1="0" y1="1" x2="100%" y2="1" stroke={on ? color : 'var(--line-strong)'} strokeWidth={2} strokeDasharray={on ? undefined : '2 3'} /></svg>
  if (!on) return <span title={idle} className="flex w-12 items-center">{line}<span className="sr-only">{idle}</span></span>
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className="group flex h-7 w-34 items-center gap-1">
      {line}
      <span className={cn('rounded-sm border px-2 py-0.5 text-[12px] leading-tight transition-colors', active ? 'font-semibold' : 'border-line-strong text-fg-2 group-hover:text-fg')}
        style={active ? { background: color, borderColor: color, color: 'var(--on-ink)' } : undefined}>{label}</span>
      {line}
    </button>
  )
}
