import type { ReactNode } from 'react'
import { useKept } from '@/lib/hooks'
import type { CommitFile, DiffDoc } from '../../../../shared/types'
import { DocPane } from './DocPane'
import { FileList } from './FileList'

/** Archivos arriba y la diferencia del elegido abajo, para revisar dentro de un diálogo sin salir de él. */
export function FilesPane({ name, kept, files, truncated = false, empty = 'No cambia ningún archivo.', load, token, clashes, tagged, label, children }: {
  name: string; kept: string; files: CommitFile[] | null; truncated?: boolean; empty?: string; load: (path: string) => Promise<DiffDoc>
  /** Cambia cuando lo que se enseña es la respuesta a otra pregunta. */ token: string; clashes?: ReadonlySet<string>; tagged?: { paths: ReadonlySet<string>; label: string }; label: string; children?: ReactNode
}) {
  const [open, setOpen] = useKept<string | null>(`${kept}:open`, null)
  const file = files && (open !== null && files.some((f) => f.path === open) ? open : (files[0]?.path ?? null))
  return (
    <section aria-label={label} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border">
      {files ? <>
        <div className="flex h-[38%] min-h-24 shrink-0 flex-col border-b"><FileList name={name} kept={`${kept}:list`} files={files} open={file} truncated={truncated} empty={empty} {...(clashes ? { clashes } : {})} {...(tagged ? { tagged } : {})} onOpen={(path) => { if (path) setOpen(path) }} /></div>
        <div className="min-h-0 flex-1">{file && <DocPane key={`${token}:${file}`} load={() => load(file)} scroll={`${kept}:${file}`} />}</div>
      </> : <p className="m-auto max-w-80 px-6 text-center text-pretty text-fg-3">{children}</p>}
    </section>
  )
}
