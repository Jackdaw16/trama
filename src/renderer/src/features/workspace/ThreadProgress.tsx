/** Un hilo que se tiende: el mismo trazo del grafo como indicador de progreso. */
export function ThreadProgress({ percent, width = 56 }: { percent: number | null; width?: number }) {
  const end = 4 + (width - 8) * ((percent ?? 100) / 100)
  return (
    <svg width={width} height={12} aria-hidden className="shrink-0">
      <path d={`M4 6H${width - 4}`} stroke="var(--line-strong)" strokeWidth={2} strokeLinecap="round" />
      <path d={`M4 6H${end}`} stroke="var(--accent)" strokeWidth={2} strokeLinecap="round" className={percent === null ? 'weave' : undefined} />
      <circle cx={end} cy={6} r={3.5} fill="var(--accent)" />
    </svg>
  )
}
