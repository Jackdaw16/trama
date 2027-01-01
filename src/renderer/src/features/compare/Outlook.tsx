import { Check } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { useKept } from '@/lib/hooks'
import type { Line, Outlook as Shape, OutlookRow, Tone } from '@/lib/outlook'
import { cn } from '@/lib/utils'

const TITLE: Record<OutlookRow['what'], string> = { commits: 'Commits', files: 'Archivos', conflicts: 'Conflictos', public: 'Publicado', risk: 'En riesgo', back: 'Cómo volver' }
const STEP = 72
const ROW = 50
const LEFT = 12
const INK: Record<Tone, string> = { old: 'var(--color-accent)', new: 'var(--color-add)', gone: 'var(--color-fg-3)' }

/** Cómo quedan las ramas, en pequeño: lo que ya está, lo que llega y, a trazos, lo que se deja atrás. */
function Sketch({ graph, text }: { graph: Line[]; text: string }) {
  const id = useId()
  const start = (i: number): number => { const f = graph[i]!.from; return f ? start(f[0]) + f[1] + 1 : 0 }
  const at = (i: number, dot: number): { x: number; y: number } => ({ x: LEFT + (start(i) + dot) * STEP, y: 30 + i * ROW })
  const width = Math.max(...graph.map((l, i) => at(i, l.dots.length - 1).x)) + 52
  return (
    <svg role="img" aria-labelledby={id} width={width} height={18 + graph.length * ROW} className="max-w-full shrink-0"><title id={id}>{text}</title>
      {graph.map((l, i) => l.dots.slice(1).map((d, k) => { const a = at(i, k); const b = at(i, k + 1); return <line key={`${i}:${k}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={INK[d.tone]} strokeWidth={2} strokeDasharray={d.tone === 'gone' ? '3 3' : undefined} /> }))}
      {graph.map((l, i) => { const bend = (a: { x: number; y: number }, b: { x: number; y: number }, tone: Tone, key: string): ReactNode => <path key={key} d={`M${a.x} ${a.y} C${(a.x + b.x) / 2} ${a.y} ${(a.x + b.x) / 2} ${b.y} ${b.x} ${b.y}`} fill="none" stroke={INK[tone]} strokeWidth={2} strokeDasharray={tone === 'gone' ? '3 3' : undefined} />; return [l.from && bend(at(...l.from), at(i, 0), l.dots[0]!.tone, `f${i}`), l.into && bend(at(i, l.dots.length - 1), at(...l.into), 'new', `t${i}`)] })}
      {graph.map((l, i) => l.dots.map((d, k) => { const { x, y } = at(i, k); return <g key={`${i}:${k}`}><circle cx={x} cy={y} r={5} fill={d.tone === 'gone' ? 'var(--color-panel)' : INK[d.tone]} stroke={INK[d.tone]} strokeWidth={2} />{d.label && <text x={x} y={y + 18} textAnchor={start(i) + k === 0 ? 'start' : 'middle'} dx={start(i) + k === 0 ? -6 : 0} className="code" fontSize={10} fill="var(--color-fg-3)">{d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}</text>}</g> }))}
      {graph.map((l, i) => <text key={i} x={at(i, 0).x - 6} y={at(i, 0).y - 11} fontSize={11} fill="var(--color-fg-2)">{l.name.length > 30 ? `${l.name.slice(0, 29)}…` : l.name}</text>)}
    </svg>
  )
}

/**
 * La misma simulación en todas las operaciones. Cerrada, una línea; abierta, punto por punto, con lo que se ha calculado y lo que
 * solo se supone. `children`: la orden de Git y sus matices. Abrirla una vez la deja abierta en las demás.
 */
export function Outlook({ of, children }: { of: Shape | null; children?: ReactNode }) {
  const [open, setOpen] = useKept('outlook:open', false)
  if (!of) return null
  return (
    <details className="mt-3 rounded-md border px-3 py-2" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-pretty"><span className="font-medium">Simulación</span> <span className="text-fg-2">{of.line}</span></summary>
      <div className="mt-2 overflow-x-auto"><Sketch graph={of.graph} text={`Cómo queda: ${of.line}`} /></div>
      <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1">
        {of.rows.map((r) => <div key={r.what} className="contents"><dt className="text-[12px] text-fg-3">{TITLE[r.what]}</dt><dd className="text-pretty">{r.text}{r.why && <span className="block text-[12px] text-fg-3">{r.why}</span>}</dd><dd className={cn('flex items-center gap-1 text-[12px]', r.sure ? 'text-add' : 'text-warn')}>{r.sure && <Check size={12} aria-hidden />}{r.sure ? 'Comprobado' : 'Estimado'}</dd></div>)}
      </dl>
      {children && <div className="mt-2 border-t pt-2 text-[12px] text-fg-2"><p className="text-fg-3">Qué hará Git</p>{children}</div>}
    </details>
  )
}
