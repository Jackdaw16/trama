import { useEffect, useState } from 'react'
import { Checkbox } from '@/components/ui/form'
import { call } from '@/lib/api'
import { useRepoTab } from '@/state/store'
import { textRelation, withLine, withoutLine } from '../../../../shared/task-text'
import type { PrPlan, TaskReference } from '../../../../shared/types'

/**
 * Tareas vinculadas a la rama que sale. Nombrarla y cerrarla son cosas distintas, y las dos son texto que se ve en la
 * descripción antes de enviarla. Cerrar solo se ofrece cuando GitHub va a hacer caso: hacia la rama predeterminada.
 */
export function PrTasks({ branch, plan, body, disabled, onBody }: { branch: string; plan: PrPlan | null; body: string; disabled: boolean; onBody: (body: string) => void }) {
  const tab = useRepoTab()
  const [tasks, setTasks] = useState<TaskReference[]>([])
  useEffect(() => { let live = true; call('taskReferences', tab.id, branch).then((t) => { if (live) setTasks(t) }, () => undefined); return () => { live = false } }, [tab, branch])
  if (tasks.length === 0) return null
  const base = plan?.base ?? null
  const main = plan?.defaultBranch ?? null
  return (
    <section aria-label="Tareas de esta rama" className="mt-3.5 rounded-md border px-3 py-2.5">
      <h3 className="font-medium">{tasks.length === 1 ? 'Tarea de esta rama' : 'Tareas de esta rama'}</h3>
      {tasks.map((t) => {
        const says = textRelation(body, t.ref, base?.repo ?? null)
        const closing = t.closes !== null && says === 'closes'
        const allowed = main !== null && base?.branch === main
        return (
          <div key={t.key} className="mt-1.5">
            <p className="truncate" title={t.title}><span className="code text-fg-3">{t.ref}</span> {t.title}</p>
            <label className="mt-1 flex w-fit items-center gap-2"><Checkbox label={`Nombrar ${t.ref} en la descripción`} checked={says !== 'none'} disabled={disabled} onChange={(on) => onBody(on ? withLine(body, t.mention) : withoutLine(t.closes ? withoutLine(body, t.closes) : body, t.mention))} /> Nombrarla en la descripción</label>
            {t.closes && <label className="mt-1 flex w-fit items-start gap-2"><Checkbox label={`Cerrar ${t.ref} al fusionar`} className="mt-0.5" checked={closing} disabled={disabled || (!allowed && !closing)} onChange={(on) => onBody(on ? withLine(withoutLine(body, t.mention), t.closes!) : withLine(withoutLine(body, t.closes!), t.mention))} /><span>Cerrarla al fusionar<span className="block text-[12px] text-pretty text-fg-3">{allowed ? `GitHub la cerrará solo cuando esta PR se fusione en ${main}.` : main ? `Esta PR va a ${base?.branch}, y GitHub solo cierra tareas al fusionar en ${main}, la rama predeterminada.` : 'GitHub solo lo hace hacia la rama predeterminada, y todavía no se sabe cuál es.'}</span></span></label>}
            {!t.closes && <p className="mt-0.5 text-[12px] text-pretty text-fg-3">Azure vincula la PR al leer {t.ref} en su descripción, si el proyecto está conectado con este repositorio. Después puedes comprobarlo en Tareas.</p>}
          </div>
        )
      })}
    </section>
  )
}
