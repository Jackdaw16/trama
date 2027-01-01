import { Check, ChevronRight, X } from 'lucide-react'
import { ContextMenu as CM, Dialog as D, DropdownMenu as DM, Popover as P, Tooltip as T } from 'radix-ui'
import { createContext, use, type ComponentProps, type ReactNode } from 'react'
import { cn, shortcut } from '@/lib/utils'
import { useShell } from '@/state/store'

// ── Tooltip ────────────────────────────────────────────────────────────────
export const TooltipProvider = T.Provider
export function Tip({ content, children, side = 'bottom', keys }: { content: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right'; keys?: string }) {
  if (!content) return children
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={6} collisionPadding={8} className="fade z-50 max-w-80 rounded-md border border-line-strong bg-raised px-2.5 py-1.5 text-[12px] leading-snug text-fg shadow-pop">
          {content}
          {keys && <Keys className="ml-2">{keys}</Keys>}
        </T.Content>
      </T.Portal>
    </T.Root>
  )
}
export function Keys({ children, className }: { children: string; className?: string }) {
  const platform = useShell((s) => s.boot?.platform)
  return <kbd className={cn('font-sans text-[11px] whitespace-nowrap text-fg-3', className)}>{shortcut(children, platform)}</kbd>
}

/** Contenido extra detrás de un botón pequeño. Se abre con clic, Intro o Espacio; también al pasar el ratón muestra su nombre. */
export function Popover({ trigger, label, children }: { trigger: ReactNode; label: string; children: ReactNode }) {
  return (
    <P.Root>
      <P.Trigger aria-label={label} title={label} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="flex h-5 shrink-0 items-center rounded-sm border border-line-strong px-1 text-[12px] text-fg-2 hover:bg-hover hover:text-fg aria-expanded:bg-hover">{trigger}</P.Trigger>
      <P.Portal><P.Content sideOffset={5} collisionPadding={8} align="end" onMouseDown={(e) => e.stopPropagation()} className="pop z-50 max-h-80 max-w-96 overflow-y-auto rounded-md border border-line-strong bg-raised p-2.5 shadow-pop outline-none">{children}</P.Content></P.Portal>
    </P.Root>
  )
}

/** Un diálogo de proyecto no tapa la barra de pestañas: desde él se puede ir a otro y volver. */
export const DialogScope = createContext<'window' | 'tab'>('window')
export const useOverlayBox = (): string => (use(DialogScope) === 'tab' ? 'inset-x-0 top-9.5 bottom-0' : 'inset-0')

// ── Diálogo ────────────────────────────────────────────────────────────────
export function Dialog({ open, onOpenChange, title, description, children, className, footer, onEscape }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  className?: string
  onEscape?: (event: KeyboardEvent) => void
}) {
  const box = useOverlayBox()
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className={cn('fade fixed z-40 bg-[#05070ab0] light:bg-[#1a2a3a59]', box)} />
        <D.Content
          // Un diálogo es de su proyecto: ir a otra pestaña no lo cierra, se queda esperando donde estaba.
          onInteractOutside={(event) => { if ((event.target as HTMLElement | null)?.closest?.('[data-tabstrip]')) event.preventDefault() }}
          onEscapeKeyDown={onEscape} {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn('fixed inset-0 z-40 m-auto flex h-fit max-h-[min(86vh,760px)] w-[min(520px,calc(100vw-48px))] flex-col rounded-lg border border-line-strong bg-panel shadow-pop focus:outline-none', 'pop', className)}
        >
          <header className="flex items-start gap-3 px-5 pt-4.5 pb-3">
            <div className="min-w-0 flex-1">
              <D.Title className="text-[16px] leading-snug font-semibold text-balance">{title}</D.Title>
              {description && <D.Description className="mt-1.5 text-pretty text-fg-2">{description}</D.Description>}
            </div>
            <D.Close className="-mr-1.5 flex size-7 items-center justify-center rounded-md text-fg-3 hover:bg-hover hover:text-fg" aria-label="Cerrar"><X size={16} /></D.Close>
          </header>
          {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>}
          {footer && <footer className="flex items-center justify-end gap-2 border-t px-5 py-3">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

// ── Menús ──────────────────────────────────────────────────────────────────
const surface = 'pop z-50 min-w-52 max-w-96 overflow-y-auto rounded-md border border-line-strong bg-raised p-1 shadow-pop max-h-(--radix-popper-available-height)'
const item = 'flex h-7.5 items-center gap-2 rounded-sm px-2 text-fg outline-none data-highlighted:bg-hover data-disabled:text-fg-3 [&>svg]:text-fg-3'

export const Menu = DM.Root
export const MenuTrigger = DM.Trigger
export function MenuContent({ className, children, ...props }: ComponentProps<typeof DM.Content>) {
  return <DM.Portal><DM.Content sideOffset={5} collisionPadding={8} className={cn(surface, className)} {...props}>{children}</DM.Content></DM.Portal>
}
export const MenuItem = ({ className, ...props }: ComponentProps<typeof DM.Item>) => <DM.Item className={cn(item, className)} {...props} />
export const MenuCheckbox = ({ className, children, ...props }: ComponentProps<typeof DM.CheckboxItem>) => (
  <DM.CheckboxItem className={cn(item, 'pl-7 relative', className)} {...props}><DM.ItemIndicator className="absolute left-2"><Check size={14} className="text-accent" /></DM.ItemIndicator>{children}</DM.CheckboxItem>
)
export const MenuLabel = ({ className, ...props }: ComponentProps<typeof DM.Label>) => <DM.Label className={cn('px-2 pt-2 pb-1 text-[12px] text-fg-3', className)} {...props} />
export const MenuSeparator = () => <DM.Separator className="-mx-1 my-1 h-px bg-line" />

export const ContextMenu = CM.Root
export const ContextTrigger = CM.Trigger
export function ContextContent({ children }: { children: ReactNode }) {
  return <CM.Portal><CM.Content collisionPadding={8} className={surface}>{children}</CM.Content></CM.Portal>
}
export const ContextItem = ({ className, ...props }: ComponentProps<typeof CM.Item>) => <CM.Item className={cn(item, className)} {...props} />
/** Lo que se usa de vez en cuando, a un paso más: el menú enseña primero lo de cada día. */
export const ContextMore = ({ label = 'Más', children }: { label?: string; children: ReactNode }) => (
  <CM.Sub><CM.SubTrigger className={cn(item, 'data-[state=open]:bg-hover')}>{label}<ChevronRight size={14} className="ml-auto" aria-hidden /></CM.SubTrigger><CM.Portal><CM.SubContent collisionPadding={8} className={surface}>{children}</CM.SubContent></CM.Portal></CM.Sub>
)
export const ContextSeparator = () => <CM.Separator className="-mx-1 my-1 h-px bg-line" />
export const ContextLabel = ({ children }: { children: ReactNode }) => <CM.Label className="max-w-72 truncate px-2 pt-1.5 pb-1 text-[12px] text-fg-3">{children}</CM.Label>
