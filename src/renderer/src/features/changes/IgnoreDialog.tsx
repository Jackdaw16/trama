import { EyeOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, toInfo } from '@/lib/api'
import { plural, visibleName } from '@/lib/utils'
import { act } from '@/state/app'
import { closeDialog, notify, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { Context, IgnorePlan, IgnoreScope } from '../../../../shared/types'
import { Warn } from '../compare/MergeDialog'

const LABEL: Record<IgnoreScope, (n: number) => string> = { file: (n) => (n === 1 ? 'Solo este archivo' : 'Solo estos archivos'), folder: () => 'Su carpeta', extension: () => 'Su extensión' }

/** Regla para `.gitignore` con lo que oculta de verdad, dicho por Git antes de escribirla. */
export function IgnoreDialog({ files, context }: { files: { id: string; path: string }[]; context: Context }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [scope, setScope] = useState<IgnoreScope | null>('file')
  const [rules, setRules] = useState<string | null>(null)
  const [plan, setPlan] = useState<IgnorePlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [attempt, setAttempt] = useState(0)
  const token = useRef(0)
  const [of, setOf] = useState<IgnoreScope | null>(null)
  // Las reglas que se están viendo, y el alcance elegido, tienen que ser los del plan que se confirma.
  const current = plan !== null && (rules === null ? of === scope : plan.rules.join('\n') === rules.split(/\r?\n/).filter((l) => l.trim() !== '').join('\n'))
  useEffect(() => {
    const mine = ++token.current
    const timer = setTimeout(() => {
      call('planIgnore', { ...context, generation: tab.state.snapshot.generation }, files.map((f) => f.id), rules === null ? { scope: scope ?? 'file' } : { rules })
        .then((p) => { if (token.current === mine) { setPlan(p); setOf(rules === null ? scope : null); setError(null) } }, (e: unknown) => { if (token.current === mine) setError(toInfo(e)) })
    }, rules === null ? 0 : 220)
    return () => clearTimeout(timer)
  }, [tab, files, context, scope, rules, attempt])
  const nothing = plan !== null && plan.rules.length === plan.duplicated.length
  const save = (): Promise<unknown> => act(tab, 'Añadiendo la regla', async () => {
    try {
      const { hidden, visible, created } = await call('confirmIgnore', tab.id, plan!.planId)
      closeDialog(tab)
      const title = `${plan!.rules.length === 1 ? 'Regla añadida' : 'Reglas añadidas'} a .gitignore${created ? ', que es nuevo' : ''}`
      if (visible.length > 0) notify(tab, { tone: 'warn', sticky: true, title: `${title}, pero Git sigue mostrando ${plural(visible.length, 'archivo', 'archivos')}`, detail: visible.map((v) => `${v.path}\n  ${v.reason}`).join('\n') })
      else notify(tab, { tone: 'ok', title, text: `${plural(hidden, 'archivo oculto', 'archivos ocultos')}. .gitignore está sin preparar.` })
    } catch (e) {
      const info = toInfo(e)
      setError(info)
      if (info.code === 'STALE_STATE') setAttempt((n) => n + 1)
    }
  })
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Añadir a .gitignore" className="w-[min(560px,calc(100vw-48px))]"
      description={files.length === 1 ? visibleName(files[0]!.path) : `${plural(files.length, 'archivo', 'archivos')}: ${files.slice(0, 3).map((f) => visibleName(f.path)).join(', ')}${files.length > 3 ? '…' : ''}`}
      footer={<><Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" disabled={!current || nothing || busy || error?.code === 'BAD_REQUEST'} loading={busy} onClick={() => void save()}>Añadir {plan && plan.rules.length > 1 ? 'reglas' : 'regla'}</Button></>}>
      {plan && plan.scopes.length > 1 && (
        <div className="mb-3"><Segmented label="Alcance de la regla" value={(rules === null ? scope : 'custom') as string} onChange={(v) => { setRules(null); setScope(v as IgnoreScope) }} options={plan.scopes.map((s) => ({ value: s as string, label: LABEL[s](files.length) }))} /></div>
      )}
      <Field label="Regla" hint="Va al final del .gitignore de la raíz, una por línea." error={error?.message}>
        {(p) => <textarea {...p} value={rules ?? plan?.rules.join('\n') ?? ''} onChange={(e) => setRules(e.target.value)} rows={Math.min(5, Math.max(1, (rules ?? plan?.rules.join('\n') ?? '').split('\n').length))} spellCheck={false} className="code block w-full resize-none rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none focus-visible:border-accent" />}
      </Field>
      {plan && (
        <div aria-live="polite" className={current ? undefined : 'opacity-50'}>
          <p className="flex gap-2 text-pretty"><EyeOff size={15} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />{plan.hidden.length === 0 ? 'No oculta ninguno de los archivos elegidos.' : `Oculta ${plan.hidden.length === files.length ? (files.length === 1 ? 'el archivo elegido' : `los ${files.length} elegidos`) : `${plan.hidden.length} de los ${files.length} elegidos`}${plan.alsoTotal === 0 ? ' y ninguno más.' : ` y ${plural(plan.alsoTotal, 'archivo nuevo más', 'archivos nuevos más')}:`}`}</p>
          {plan.alsoTotal > 0 && <ul tabIndex={0} aria-label="También se ocultan" className="code selectable mt-1.5 max-h-32 overflow-y-auto rounded-md border bg-base px-3 py-1.5">{plan.also.map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}{plan.alsoTotal > plan.also.length && <li className="text-fg-3">y {plan.alsoTotal - plan.also.length} más</li>}</ul>}
          {plan.visible.map((v) => <Warn key={v.path}><b className="font-semibold break-all">{visibleName(v.path)}</b> seguirá a la vista. {v.reason}</Warn>)}
          {plan.trackedTotal > 0 && <p className="mt-2 text-pretty text-fg-2">Coincide con {plural(plan.trackedTotal, 'archivo que Git ya sigue', 'archivos que Git ya sigue')} ({plan.tracked.slice(0, 2).map(visibleName).join(', ')}{plan.trackedTotal > 2 ? '…' : ''}). A {plan.trackedTotal === 1 ? 'ese' : 'esos'} no le{plan.trackedTotal === 1 ? '' : 's'} afecta.</p>}
          {plan.duplicated.length > 0 && <p className="mt-2 text-fg-2">{nothing ? 'Ya está en .gitignore.' : 'Alguna ya está en .gitignore y no se repite.'}</p>}
        </div>
      )}
    </Dialog>
  )
}
