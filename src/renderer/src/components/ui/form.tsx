import { Check, Minus } from 'lucide-react'
import { Checkbox as C } from 'radix-ui'
import { useId, type ComponentProps, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input spellCheck={false} autoComplete="off" className={cn('h-8 w-full rounded-md border border-line-strong bg-base px-2.5 text-fg outline-none focus-visible:border-accent focus-visible:outline-1 focus-visible:outline-offset-0 aria-invalid:border-danger', className)} {...props} />
}
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn('h-7.5 max-w-full min-w-0 rounded-md border border-line-strong bg-base px-2 text-fg outline-none focus-visible:border-accent disabled:text-fg-3', className)} {...props} />
}
export function Field({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: (props: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined }) => ReactNode }) {
  const id = useId()
  const note = error ?? hint
  return (
    <div className="mb-3.5">
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      {children({ id, 'aria-describedby': note ? `${id}-note` : undefined, 'aria-invalid': error ? true : undefined })}
      {note && <p id={`${id}-note`} role={error ? 'alert' : undefined} className={cn('mt-1 text-[12px]', error ? 'text-danger' : 'text-fg-3')}>{note}</p>}
    </div>
  )
}
export function Checkbox({ checked, onChange, label, className, ...props }: { checked: boolean | 'indeterminate'; onChange: (checked: boolean) => void; label: string } & Omit<ComponentProps<typeof C.Root>, 'checked' | 'onChange' | 'onCheckedChange'>) {
  return (
    <C.Root checked={checked} onCheckedChange={(v) => onChange(v !== false)} aria-label={label}
      className={cn('flex size-4 shrink-0 items-center justify-center rounded-sm border border-line-strong bg-base text-on-accent data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent disabled:opacity-45', className)} {...props}>
      <C.Indicator>{checked === 'indeterminate' ? <Minus size={12} strokeWidth={3} /> : <Check size={12} strokeWidth={3} />}</C.Indicator>
    </C.Root>
  )
}
/** Conmutador de dos o tres opciones excluyentes. */
export function Segmented<V extends string>({ value, onChange, options, label, size = 'md' }: { value: V; onChange: (v: V) => void; options: { value: V; label: string; icon?: ReactNode; hint?: string }[]; label: string; size?: 'sm' | 'md' }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border bg-base p-0.5">
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} aria-label={o.label} title={o.hint} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
            if (!delta) return
            e.preventDefault()
            const next = options[(i + delta + options.length) % options.length]!
            onChange(next.value)
            ;(e.currentTarget.parentElement?.children[(i + delta + options.length) % options.length] as HTMLElement | undefined)?.focus()
          }}
          className={cn('flex items-center gap-1.5 rounded-sm text-fg-2 transition-colors hover:text-fg aria-checked:bg-hover aria-checked:text-fg', size === 'sm' ? 'h-5.5 px-1.5 text-[12px]' : 'h-6.5 px-2.5')}>
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  )
}
