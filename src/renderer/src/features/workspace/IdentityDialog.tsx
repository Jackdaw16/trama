import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { applyIdentity } from '@/state/space'
import { closeDialog, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { IdentityProfile, IdentityReport, IdentityValue, SigningFormat } from '../../../../shared/types'

const FROM: Record<IdentityValue['scope'], string> = { local: 'puesto en este clon', worktree: 'puesto en esta carpeta', global: 'de tu configuración global', system: 'de la configuración del equipo', command: 'de la línea de órdenes' }
const FORMAT: Record<string, string> = { openpgp: 'GPG', ssh: 'SSH', x509: 'X.509' }
const BLANK: IdentityProfile = { id: '', label: '', name: '', email: '', sign: null, format: 'openpgp', key: null }

/** Un dato, y de qué configuración sale. */
const Value = ({ label, value, none }: { label: string; value: IdentityValue | null; none: string }) => <><dt className="text-fg-3">{label}</dt><dd className="min-w-0">{value ? <><span className="selectable font-medium break-all">{value.value}</span> <span className="text-[12px] text-fg-3" title={value.origin}>{FROM[value.scope]}</span></> : <span className="text-warn">{none}</span>}</dd></>
/** A nombre de quién van los commits de este repositorio, de dónde sale cada dato y cómo cambiarlo solo aquí. */
export function IdentityDialog() {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [now, setNow] = useState<IdentityReport | null>(null)
  const [profiles, setProfiles] = useState<IdentityProfile[] | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [draft, setDraft] = useKept<IdentityProfile | null>('dialog:identity:draft', null)
  useEffect(() => { Promise.all([call('identity', tab.context), call('identityProfiles')]).then(([i, p]) => { setNow(i); setProfiles(p) }, (e: unknown) => setError(toInfo(e))) }, [tab])
  const apply = async (p: IdentityProfile | null): Promise<void> => {
    setError(null)
    const r = await applyIdentity(tab, p && { name: p.name, email: p.email, sign: p.sign, format: p.format, key: p.key })
    if (r && 'error' in r) setError(r.error); else if (r) setNow(r)
  }
  const keep = (task: Promise<IdentityProfile[]>): void => { task.then((p) => { setProfiles(p); setDraft(null); setError(null) }, (e: unknown) => setError(toInfo(e))) }
  const active = (p: IdentityProfile): boolean => now !== null && now.own.includes('user.email') && now.email?.value === p.email && now.name?.value === p.name
  const set = (patch: Partial<IdentityProfile>): void => setDraft((d) => d && { ...d, ...patch })
  if (draft) return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title={draft.id ? 'Editar perfil' : 'Nuevo perfil'} description="Se guarda en Trama, en este equipo. No cambia ningún repositorio hasta que lo apliques."
      footer={<>{draft.id && <Button variant="ghost" className="mr-auto text-danger" onClick={() => keep(call('removeIdentityProfile', draft.id))}>Eliminar perfil</Button>}<Button onClick={() => setDraft(null)}>Volver</Button><Button variant="primary" disabled={!draft.label.trim() || !draft.name.trim() || !draft.email.includes('@')} onClick={() => keep(call('saveIdentityProfile', draft))}>Guardar perfil</Button></>}>
      <Field label="Cómo lo llamas">{(p) => <Input {...p} autoFocus value={draft.label} onChange={(e) => set({ label: e.target.value })} maxLength={80} placeholder="Trabajo" />}</Field>
      <div className="grid grid-cols-2 gap-3"><Field label="Nombre">{(p) => <Input {...p} value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={200} />}</Field><Field label="Correo">{(p) => <Input {...p} type="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} maxLength={320} />}</Field></div>
      <Field label="Firma de los commits">{(p) => <Select {...p} className="w-full" value={draft.sign === null ? '' : draft.sign ? draft.format : 'no'} onChange={(e) => set(e.target.value === '' ? { sign: null } : e.target.value === 'no' ? { sign: false } : { sign: true, format: e.target.value as SigningFormat })}><option value="">Lo que diga la configuración global</option><option value="no">No firmar</option><option value="ssh">Firmar con SSH</option><option value="openpgp">Firmar con GPG</option><option value="x509">Firmar con X.509</option></Select>}</Field>
      {draft.sign && <Field label="Clave" hint={draft.format === 'ssh' ? 'La ruta de la clave pública, como ~/.ssh/id_ed25519.pub. Nunca la privada.' : 'Su identificador. La clave la guarda tu programa de firma.'}>{(p) => <Input {...p} value={draft.key ?? ''} onChange={(e) => set({ key: e.target.value || null })} maxLength={1000} className="code" placeholder="Vacío: la que elija Git" />}</Field>}
      {error && <Failure error={error} />}
    </Dialog>
  )
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(640px,calc(100vw-48px))]" title="Identidad y firma" description={`Con qué nombre y correo se harán los commits en ${tab.state.snapshot.name}.`}
      footer={<>{now && now.own.length > 0 && <Button disabled={busy} onClick={() => void apply(null)}>Volver a la global</Button>}<span className="flex-1" /><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      {now && <dl aria-label="Identidad en uso" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        <Value label="Nombre" value={now.name} none="Sin configurar: Git no dejará confirmar" /><Value label="Correo" value={now.email} none="Sin configurar: Git no dejará confirmar" />
        <dt className="text-fg-3">Firma</dt><dd>{now.signing.on ? <>Sí, con {FORMAT[now.signing.format] ?? now.signing.format}{now.signing.key && <> y la clave <span className="code break-all">{now.signing.key.value}</span></>}</> : 'No se firman'} {now.signing.from && <span className="text-[12px] text-fg-3">{FROM[now.signing.from.scope]}</span>}</dd>
      </dl>}
      {now?.own.includes('user.email') && profiles && !profiles.some(active) && <p className="mt-2 text-[12px] text-fg-3">Este clon tiene la suya propia, puesta fuera de Trama.</p>}
      <h3 className="mt-5 mb-1 font-medium">Perfiles</h3>
      {profiles?.length === 0 && <p className="text-pretty text-fg-3">Guarda uno personal y otro del trabajo, y cámbialos por repositorio sin tocar tu configuración global.</p>}
      <ul aria-label="Perfiles" className="divide-y border-y empty:border-0">{profiles?.map((p) => <li key={p.id} className="flex items-center gap-3 py-2"><div className="min-w-0 flex-1"><p className="truncate font-medium">{p.label}{active(p) && <span className="ml-2 text-[12px] font-normal text-accent">en uso aquí</span>}</p><p className="truncate text-[12px] text-fg-3">{p.name}, {p.email}{p.sign && `. Firma con ${FORMAT[p.format]!}`}</p></div><Button size="sm" variant="ghost" onClick={() => setDraft(p)}>Editar</Button><Button size="sm" disabled={busy || active(p)} onClick={() => void apply(p)}>Usar aquí</Button></li>)}</ul>
      <Button size="sm" className="mt-3" onClick={() => setDraft({ ...BLANK, ...(profiles?.length === 0 && now ? { name: now.name?.value ?? '', email: now.email?.value ?? '' } : {}) })}>Nuevo perfil…</Button>
      {error && <Failure error={error} />}
    </Dialog>
  )
}
