/** Dos hilos que convergen: el icono de la aplicación dibujado con la geometría del grafo. */
export function Mark({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden>
      <path d="M12 4V36" stroke="var(--ink-0)" strokeWidth={4} strokeLinecap="round" /><path d="M29 4V11C29 22 12 18 12 29" stroke="var(--ink-1)" strokeWidth={4} strokeLinecap="round" />
      <circle cx={12} cy={29} r={5.5} fill="var(--ink-0)" stroke="var(--base)" strokeWidth={2.5} />
    </svg>
  )
}
