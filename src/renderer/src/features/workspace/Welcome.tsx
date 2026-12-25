import { FolderGit2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/overlays'
import { call } from '@/lib/api'
import { formatWhen } from '@/lib/utils'
import { openRecent, openRepository } from '@/state/app'
import { openShell, report, useShell } from '@/state/store'
import { Mark } from './Mark'
import type { GitStatus } from '../../../../shared/types'

export function Welcome({ git }: { git: GitStatus }) {
  const recents = useShell((s) => s.boot!.recents)
  const ready = git.available && git.info.supported
  return (
    <main className="flex h-full items-center justify-center overflow-y-auto p-8">
      <div className="w-full max-w-115">
        <div className="flex items-center gap-3"><Mark /><h1 className="text-[22px] font-semibold tracking-[-0.01em]">Trama</h1></div>
        {ready ? (
          <>
            <div className="mt-6 flex gap-2"><Button variant="primary" size="lg" onClick={() => void openRepository()}>Abrir repositorio</Button><Button size="lg" onClick={() => openShell({ kind: 'clone' })}>Clonar</Button></div>
            {recents.length > 0 ? (
              <section aria-label="Recientes" className="mt-8">
                <h2 className="mb-1 font-semibold text-fg-2">Recientes</h2>
                <ul className="-mx-2">
                  {recents.map((r) => (
                    <li key={r.id} className="row-item group pr-1">
                      <button type="button" onClick={() => void openRecent(r.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left" title={r.path}>
                        <FolderGit2 size={17} className="shrink-0 text-fg-3" /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.name}</span><span className="block truncate text-[12px] text-fg-3" dir="rtl"><bdi>{r.path}</bdi></span></span>
                        <span className="shrink-0 text-[12px] text-fg-3">{formatWhen(r.lastOpened / 1000)}</span>
                      </button>
                      <Tip content="Quitar de la lista. No borra nada del disco."><Button variant="ghost" size="icon-sm" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Quitar ${r.name} de recientes`}
                        onClick={() => void call('removeRecent', r.id).then((list) => useShell.setState((s) => ({ boot: { ...s.boot!, recents: list } })), (e: unknown) => report(null, e))}><X size={14} /></Button></Tip>
                    </li>
                  ))}
                </ul>
              </section>
            ) : <p className="mt-6 text-pretty text-fg-2">Abre una carpeta con un repositorio o clona uno. Puedes tener varios proyectos a la vez, cada uno en su pestaña. Trama usa el Git de tu equipo, con tu configuración, tus credenciales y tus hooks.</p>}
          </>
        ) : <GitMissing git={git} />}
      </div>
    </main>
  )
}

function GitMissing({ git }: { git: GitStatus }) {
  const locate = (): Promise<void> => call('locateGit').then((status) => useShell.setState((s) => ({ boot: { ...s.boot!, git: status } })), (e: unknown) => { report(null, e) })
  return (
    <section className="mt-6">
      <h2 className="text-[16px] font-semibold">{git.available ? `Git ${git.info.version} es demasiado antiguo` : 'No se encuentra Git'}</h2>
      <p className="mt-1.5 text-pretty text-fg-2">{git.available
        ? 'Trama necesita Git 2.50 o posterior. Actualízalo desde git-scm.com y vuelve a abrir Trama, o elige otra instalación.'
        : `${git.reason} Instálalo desde git-scm.com y vuelve a abrir Trama, o indica dónde está.`}</p>
      <Button variant="primary" className="mt-4" onClick={() => void locate()}>Localizar Git…</Button>
      {(git.available ? [git.info.path] : git.searched).length > 0 && (
        <details className="mt-5 text-fg-3"><summary>Dónde se ha buscado</summary><ul className="code selectable mt-2 max-h-48 space-y-0.5 overflow-y-auto">{(git.available ? [git.info.path] : git.searched).map((p) => <li key={p} className="break-all">{p}</li>)}</ul></details>
      )}
    </section>
  )
}
