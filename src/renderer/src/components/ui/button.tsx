import { cva, type VariantProps } from 'class-variance-authority'
import { LoaderCircle } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const styles = cva(
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-100 disabled:cursor-not-allowed aria-disabled:cursor-not-allowed [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-on-accent hover:bg-accent-hover disabled:bg-hover disabled:text-fg-3 aria-disabled:bg-hover aria-disabled:text-fg-3',
        secondary: 'border bg-raised text-fg hover:bg-hover disabled:text-fg-3 aria-disabled:text-fg-3 aria-disabled:hover:bg-raised',
        ghost: 'text-fg-2 hover:bg-hover hover:text-fg disabled:text-fg-3 disabled:hover:bg-transparent aria-disabled:text-fg-3 aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-3',
        danger: 'border border-danger/50 text-danger hover:bg-del-bg'
      },
      size: { sm: 'h-6.5 px-2 text-[12px]', md: 'h-7.5 px-3', lg: 'h-9 px-4 text-[14px]', icon: 'size-7.5', 'icon-sm': 'size-6' }
    },
    defaultVariants: { variant: 'secondary', size: 'md' }
  }
)

export function Button({ className, variant, size, loading = false, children, type = 'button', ...props }: ComponentProps<'button'> & VariantProps<typeof styles> & { loading?: boolean }) {
  return (
    <button type={type} className={cn(styles({ variant, size }), className)} aria-busy={loading || undefined} {...props}>
      {loading && <LoaderCircle size={14} className="spin" aria-hidden />}
      {children}
    </button>
  )
}
