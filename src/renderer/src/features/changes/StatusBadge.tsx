import type { FileRow, StatusCode } from '../../../../shared/types'
import { cn } from '@/lib/utils'

export const STATUS_LABEL: Record<StatusCode, string> = {
  '.': 'sin cambios', M: 'modificado', T: 'cambia de tipo', A: 'nuevo', D: 'eliminado', R: 'renombrado', C: 'copiado', U: 'en conflicto', '?': 'sin seguimiento', '!': 'ignorado'
}
const TONE: Partial<Record<StatusCode, string>> = { A: 'text-add', '?': 'text-add', D: 'text-del', U: 'text-warn', R: 'text-accent', C: 'text-accent' }

export function StatusBadge({ code, className }: { code: StatusCode; className?: string }) {
  const letter = code === '?' ? 'N' : code === 'U' ? '!' : code
  return <span title={STATUS_LABEL[code]} aria-hidden className={cn('code w-3.5 shrink-0 text-center text-[12px] font-bold text-fg-2', TONE[code], className)}>{letter}</span>
}
export const rowCode = (row: FileRow, side: 'index' | 'worktree'): StatusCode => (row.kind === 'untracked' ? '?' : row.kind === 'unmerged' ? 'U' : side === 'index' ? row.index : row.worktree)
