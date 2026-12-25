import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { call } from '@/lib/api'
import { copyText } from '@/state/app'
import { report, useRepoTab } from '@/state/store'
import type { TaskHint, TaskProblem } from '../../../../shared/types'

/** Qué falta para que un proveedor conteste, y la orden que lo arregla. Trama no la ejecuta: es tu sesión y tu equipo. */
const GUIDE: Record<TaskHint, { title: string; text: string; command?: string; link: string }> = {
  'gh-missing': { title: 'Falta GitHub CLI', text: 'Trama lee y escribe los Issues con su sesión, sin pedir ni guardar tokens.', link: 'Instalar GitHub CLI' },
  'gh-login': { title: 'Inicia sesión en GitHub CLI', text: 'Ejecuta la orden en una terminal. La sesión se queda en GitHub CLI.', command: 'gh auth login --hostname github.com --web', link: 'Ver la guía' },
  'az-missing': { title: 'Falta Azure CLI', text: 'Trama lee y escribe en Azure Boards con su sesión, sin pedir ni guardar tokens.', link: 'Instalar Azure CLI' },
  'az-unsafe': { title: 'Azure CLI no se puede lanzar', text: 'En Windows, az es un guion, y Trama no ejecuta guiones: usa el Python que lo acompaña y aquí no está a su lado. Con el instalador de Microsoft sí lo está.', link: 'Instalar Azure CLI' },
  'az-extension': { title: 'Falta la extensión azure-devops', text: 'Azure CLI la necesita para hablar con Azure Boards. Ejecuta la orden en una terminal: Trama no instala nada por su cuenta.', command: 'az extension add --name azure-devops', link: 'Ver la guía' },
  'az-login': { title: 'Inicia sesión en Azure CLI', text: 'Hace falta una cuenta con acceso a esta organización. Ejecuta la orden en una terminal.', command: 'az login', link: 'Ver la guía' }
}

export function TaskGuide({ problem, onRetry }: { problem: TaskProblem; onRetry: () => void }) {
  const tab = useRepoTab()
  const guide = problem.hint && GUIDE[problem.hint]
  return (
    <div role="alert" className="mx-3 my-2 rounded-md border bg-base px-3 py-2.5">
      <p className="font-medium">{guide ? guide.title : problem.message}</p>
      {guide && <p className="mt-0.5 text-pretty text-fg-2">{guide.text}</p>}
      {guide?.command && <code className="code selectable mt-1.5 block rounded-sm border bg-panel px-2 py-1">{guide.command}</code>}
      {problem.detail && <pre className="code selectable mt-1.5 max-h-24 overflow-auto whitespace-pre-wrap text-fg-2">{problem.detail}</pre>}
      <div className="mt-2 flex flex-wrap gap-2">
        {guide?.command && <Button size="sm" onClick={() => void copyText(tab, guide.command!, 'Orden')}>Copiar orden</Button>}
        {guide && <Button size="sm" onClick={() => void call('openTaskGuide', problem.hint!).catch((e: unknown) => report(tab, e))}>{guide.link} <ExternalLink size={12} /></Button>}
        <Button size="sm" onClick={onRetry}>Comprobar de nuevo</Button>
      </div>
    </div>
  )
}
