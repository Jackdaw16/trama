import { GitBranchPlus, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/features/changes/StatusBadge'
import { Warn } from '@/features/compare/MergeDialog'
import { cn, formatNumber, plural, shortOid, visibleName } from '@/lib/utils'
import { activeTab, openDialog, useRepoTab } from '@/state/store'
import { WORTH } from '@/lib/diagnosis'
import type { ErrorInfo } from '../../../../shared/errors'
import type { CompareFiles, RewriteStop, TipCommit } from '../../../../shared/types'

/** Una de varias opciones excluyentes, con su consecuencia escrita debajo. */
export function Choice<V>({ value, checked, disabled = false, title, note, onChange }: { value: V; checked: boolean; disabled?: boolean; title: string; note: string; onChange: (v: V) => void }) {
  return (
    <button type="button" role="radio" aria-checked={checked} disabled={disabled} onClick={() => onChange(value)} className="flex w-full items-start gap-2.5 rounded-md border px-2.5 py-1.5 text-left enabled:hover:bg-hover aria-checked:border-accent aria-checked:bg-accent/8 disabled:cursor-not-allowed">
      <span aria-hidden className={cn('mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border', checked ? 'border-accent' : 'border-line-strong')}>{checked && <span className="size-1.5 rounded-full bg-accent" />}</span>
      <span className="min-w-0"><span className={cn('block font-medium', disabled && 'text-fg-3')}>{title}</span><span className="block text-[12px] text-pretty break-words text-fg-2">{note}</span></span>
    </button>
  )
}

/** Un fallo dentro de un diálogo. Si merece explicación, se abre y se vuelve aquí con todo como estaba. */
export function Failure({ error }: { error: ErrorInfo }) {
  const tab = activeTab()
  const here = tab?.state.dialog
  return <div role="alert" className="mt-2.5 rounded-md border border-danger/40 bg-del-bg px-3 py-2"><p className="text-pretty">{error.message}</p>{error.detail && <pre className="code selectable mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}{tab && here && here.kind !== 'explain' && WORTH.has(error.code) && <Button size="sm" variant="ghost" className="mt-1 -ml-2 text-accent hover:text-accent" onClick={() => openDialog(tab, { kind: 'explain', error, back: here })}>Entenderlo…</Button>}</div>
}

/** Los archivos de un commit, sin abrirlos: qué les pasa y cuánto. */
export function Files({ name, files }: { name: string; files: CompareFiles }) {
  return (
    <section aria-label={name} className="mt-3.5"><h3 className="mb-1 font-medium">{plural(files.files.length, 'archivo', 'archivos')}</h3>
      <ul tabIndex={0} aria-label={name} className="max-h-40 overflow-y-auto rounded-md border bg-base py-1 short:max-h-24">
        {files.files.length === 0 && <li className="px-2.5 py-0.5 text-fg-3">Este commit no cambia archivos.</li>}
        {files.files.slice(0, 500).map((f) => <li key={f.path} title={f.path} className="flex items-center gap-2 px-2.5 py-0.5"><StatusBadge code={f.status} /><span className="min-w-0 flex-1 truncate text-left" dir="rtl"><bdi>{visibleName(f.path)}</bdi></span><span className="shrink-0 text-[12px]">{f.additions === null ? <span className="text-fg-3">binario</span> : <><span className="text-add">+{formatNumber(f.additions ?? 0)}</span> <span className="text-del">−{formatNumber(f.deletions ?? 0)}</span></>}</span></li>)}
        {(files.truncated || files.files.length > 500) && <li className="px-2.5 py-0.5 text-fg-3">y más</li>}
      </ul>
    </section>
  )
}

const subjectOf = (message: string): string => message.split('\n', 1)[0] || 'Sin asunto'
/** Impedimentos ante los que un commit nuevo sí sirve: lo que ya no es solo de aquí no se reescribe, se revierte. */
const REVERTIBLE = new Set<RewriteStop['code']>(['protected', 'published', 'tagged', 'unsure', 'merge'])
/** Por qué el último commit no se corrige ni se deshace, y qué se puede hacer en su lugar. */
export function Refused({ commit, stops }: { commit: TipCommit | null; stops: RewriteStop[] }) {
  const tab = useRepoTab()
  return (
    <>
      {commit && <p className="truncate text-fg-2"><span className="code text-fg-3">{shortOid(commit.oid)}</span> {subjectOf(commit.message)}</p>}
      {stops.map((s) => <Warn key={s.code}>{s.text}</Warn>)}
      {commit && !stops.some((s) => s.code === 'operation' || s.code === 'nothing') && <div className="mt-3 flex flex-wrap gap-2">
        {stops.some((s) => REVERTIBLE.has(s.code)) && <Button size="sm" onClick={() => openDialog(tab, { kind: 'revert', oid: commit.oid })}><Undo2 size={14} /> Revertir este commit…</Button>}
        <Button size="sm" onClick={() => openDialog(tab, { kind: 'branch', start: commit.oid, label: shortOid(commit.oid) })}><GitBranchPlus size={14} /> Crear rama desde aquí…</Button>
      </div>}
    </>
  )
}
