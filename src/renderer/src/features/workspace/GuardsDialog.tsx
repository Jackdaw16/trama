import { ShieldCheck, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { useKept } from '@/lib/hooks'
import { setProtect } from '@/state/space'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'

/** Qué ramas no deja reescribir, renombrar ni borrar Trama, y por qué. */
export function GuardsDialog({ name }: { name?: string | undefined }) {
  const tab = useRepoTab()
  const { protect, branches } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const [text, setText] = useKept('dialog:guards:text', name ?? '')
  const [error, setError] = useState<ErrorInfo | null>(null)
  const change = async (pattern: string, on: boolean): Promise<void> => { setError(null); const r = await setProtect(tab, pattern, on); if (r === 'done') { if (on) setText('') } else if (r && 'error' in r) setError(r.error) }
  const guarded = branches.filter((b) => b.guard)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Ramas protegidas" description="En ellas Trama no corrige, deshace, mueve ni reordena commits, y no las renombra ni las borra. Sí deja hacer commits nuevos, traer, fusionar y publicar."
      footer={<Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button>}>
      <p className="text-pretty text-fg-2">main, master, trunk y la principal de cada remoto lo están siempre. Añade las tuyas; valen solo en este clon, para todas sus carpetas.</p>
      {protect.length > 0 && <ul aria-label="Patrones propios" className="mt-3 divide-y border-y">{protect.map((p) => <li key={p} className="flex items-center gap-2 py-1"><span className="code min-w-0 flex-1 truncate">{p}</span><Button variant="ghost" size="icon-sm" aria-label={`Quitar ${p}`} disabled={busy} onClick={() => void change(p, false)}><X size={14} /></Button></li>)}</ul>}
      <form className="mt-3.5 flex items-start gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) void change(text, true) }}>
        <div className="min-w-0 flex-1"><Field label="Proteger" hint="Un nombre, o con * para lo que varía: release/*" error={error && (error.code === 'INVALID_REF_NAME' || error.code === 'REF_EXISTS') ? error.message : undefined}>{(p) => <Input {...p} autoFocus value={text} onChange={(e) => { setText(e.target.value.replace(/ /g, '-')); setError(null) }} maxLength={250} className="code" />}</Field></div>
        <Button type="submit" className="mt-6" disabled={text.trim() === '' || busy}>Añadir</Button>
      </form>
      {error && error.code !== 'INVALID_REF_NAME' && error.code !== 'REF_EXISTS' && <Failure error={error} />}
      <h3 className="mb-1 font-medium">{guarded.length === 0 ? 'Ninguna rama local está protegida ahora' : 'Ahora lo están'}</h3>
      <ul aria-label="Ramas protegidas" className="space-y-0.5">{guarded.map((b) => <li key={b.ref} className="flex items-baseline gap-2"><ShieldCheck size={13} className="shrink-0 self-center text-fg-3" aria-hidden /><span className="min-w-0 truncate">{b.name}</span><span className="text-[12px] text-fg-3">{b.guard!.replace(/^está protegida ?/, '') || 'siempre'}</span></li>)}</ul>
    </Dialog>
  )
}
