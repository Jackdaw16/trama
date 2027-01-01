import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/form'
import { StatusBadge } from '@/features/changes/StatusBadge'
import { call } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { hunkRows } from '@/lib/patch'
import { cn, plural, visibleName } from '@/lib/utils'
import { notify, report, useRepoTab } from '@/state/store'
import type { CommitDetails, CommitFile, DiffDoc, RebasePart, RebaseStep, SeriesCommit } from '../../../../shared/types'

/** En qué parte va cada archivo, o cada bloque suyo. Lo que no se dice va en la última. */
type Where = Record<string, number | Record<number, number>>
const MAX = 6

/** Repartir un commit en varios. El resultado es el mismo: solo cambia en cuántos pasos se cuenta. */
export function SplitPane({ commit, step, disabled, onChange, onCancel }: { commit: SeriesCommit; step: RebaseStep; disabled: boolean; onChange: (change: Pick<RebaseStep, 'message' | 'parts'>) => void; onCancel: () => void }) {
  const tab = useRepoTab()
  const [details, setDetails] = useState<CommitDetails | null>(null)
  const kept = `dialog:rebase:split:${commit.oid}`
  const [titles, setTitles] = useKept<string[]>(`${kept}:titles`, () => [...step.parts.map((p) => p.message), step.message ?? commit.message].length > 1 ? [...step.parts.map((p) => p.message), step.message ?? commit.message] : ['', commit.message])
  const [where, setWhere] = useKept<Where>(`${kept}:where`, {})
  useEffect(() => { call('inspectCommit', tab.context, commit.oid, 0).then(setDetails, () => undefined) }, [tab, commit.oid])
  const files = details?.files ?? []
  const last = titles.length - 1
  const publish = (nextTitles: string[], nextWhere: Where): void => {
    setTitles(nextTitles); setWhere(nextWhere)
    const end = nextTitles.length - 1
    const parts = nextTitles.slice(0, end).map((message, i): RebasePart => ({ message, files: files.flatMap((f): RebasePart['files'] => {
      const w = nextWhere[f.path]
      if (w === undefined) return []
      if (typeof w === 'number') return w === i ? [{ path: f.path, hunks: null }, ...(f.status === 'R' && f.origPath ? [{ path: f.origPath, hunks: null }] : [])] : []
      const hunks = Object.entries(w).filter(([, p]) => p === i).map(([h]) => Number(h)).sort((a, b) => a - b)
      return hunks.length > 0 ? [{ path: f.path, hunks }] : []
    }) }))
    onChange({ parts, message: nextTitles[end]! })
  }
  /** Por lo que comparten los archivos, sin modelo. Lo más grande se queda en la última parte, con el mensaje que ya había. */
  const propose = async (): Promise<void> => {
    const groups = await call('groups', tab.context, commit.oid, 'es').catch((e: unknown) => { report(tab, e); return [] })
    if (groups.length < 2) { if (groups.length === 1) notify(tab, { tone: 'ok', title: 'Parece un solo cambio: no se ve cómo dividirlo.' }); return }
    const small = groups.slice(1, MAX)
    publish([...small.map((g) => g.title), titles[last]!], Object.fromEntries(small.flatMap((g, i) => g.paths.map((path) => [path, i]))))
  }
  const ends = (w: Where[string] | undefined): number | 'mixed' => (w === undefined ? last : typeof w === 'number' ? w : 'mixed')
  const name = (i: number): string => (i === last ? `${i + 1}. El resto` : `${i + 1}. ${titles[i]!.trim().split('\n')[0] || 'Sin mensaje'}`)
  const options = titles.map((_, i) => <option key={i} value={i}>{name(i)}</option>)
  return (
    <section aria-label="Dividir el commit" className="flex min-h-0 flex-1 flex-col gap-3">
      <p className="shrink-0 text-pretty text-fg-2">Se convierte en {titles.length} commits seguidos, del 1 al {titles.length}. Juntos hacen lo mismo que ahora.</p>
      <ol aria-label="Partes" className="shrink-0 space-y-1.5">{titles.map((t, i) => <li key={i} className="flex items-center gap-2"><span className="w-4 shrink-0 text-right text-fg-3">{i + 1}</span><Input aria-label={`Mensaje del commit ${i + 1}`} value={t} disabled={disabled} onChange={(e) => publish(titles.map((x, j) => (j === i ? e.target.value : x)), where)} placeholder={i === last ? 'Lo que quede' : 'Qué hace esta parte'} />{i !== last && titles.length > 2 && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => publish(titles.filter((_, j) => j !== i), shift(where, i))}>Quitar</Button>}</li>)}</ol>
      <div className="flex shrink-0 gap-2"><Button size="sm" disabled={disabled || titles.length >= MAX} onClick={() => publish([...titles.slice(0, last), '', titles[last]!], grow(where, last))}>Añadir otra parte</Button><Button size="sm" disabled={disabled || files.length < 2} onClick={() => void propose()}>Proponer un reparto</Button><Button size="sm" variant="ghost" disabled={disabled} onClick={onCancel}>No dividirlo</Button></div>
      <h3 className="-mb-1.5 shrink-0 font-medium">Qué lleva cada una</h3>
      <ul aria-label="Archivos que se reparten" className="min-h-0 flex-1 divide-y overflow-y-auto rounded-md border bg-base">{files.map((f) => <FileRow key={f.path} file={f} oid={commit.oid} value={ends(where[f.path])} where={where[f.path]} options={options} last={last} disabled={disabled} onPick={(to) => { const next = { ...where }; if (to === undefined) delete next[f.path]; else next[f.path] = to; publish(titles, next) }} />)}</ul>
    </section>
  )
}
const remap = (w: Where, f: (p: number) => number | null): Where => Object.fromEntries(Object.entries(w).flatMap(([path, v]): [string, Where[string]][] => {
  if (typeof v === 'number') { const n = f(v); return n === null ? [] : [[path, n]] }
  const inner = Object.fromEntries(Object.entries(v).flatMap(([h, p]): [string, number][] => { const n = f(p); return n === null ? [] : [[h, n]] }))
  return Object.keys(inner).length > 0 ? [[path, inner]] : []
}))
/** Al quitar una parte, lo suyo pasa a la última. Al añadir otra, la última se corre un puesto. */
const shift = (w: Where, gone: number): Where => remap(w, (p) => (p === gone ? null : p > gone ? p - 1 : p))
const grow = (w: Where, last: number): Where => remap(w, (p) => (p >= last ? null : p))

function FileRow({ file, oid, value, where, options, last, disabled, onPick }: { file: CommitFile; oid: string; value: number | 'mixed'; where: Where[string] | undefined; options: React.ReactNode; last: number; disabled: boolean; onPick: (to: number | Record<number, number> | undefined) => void }) {
  const tab = useRepoTab()
  const [doc, setDoc] = useState<DiffDoc | null>(null)
  const open = value === 'mixed'
  // Solo un archivo que ya existía y sigue igual de permisos se puede repartir por bloques.
  const able = file.status === 'M' && file.additions !== null
  useEffect(() => { if (open && !doc) call('readCommitDiff', tab.context, oid, 0, file.path).then(setDoc, () => undefined) }, [tab, open, doc, oid, file.path])
  const hunks = doc?.kind === 'patch' ? doc.hunks : []
  const of = (h: number): number => (typeof where === 'object' ? (where[h] ?? last) : last)
  return (
    <li className="px-2.5 py-1.5">
      <div className="flex items-center gap-2"><StatusBadge code={file.status} /><span className="min-w-0 flex-1 truncate" title={file.path}>{visibleName(file.path)}</span>
        {able && <Button size="sm" variant="ghost" className="h-6" aria-expanded={open} disabled={disabled} onClick={() => onPick(open ? undefined : {})}>{open ? 'Entero' : 'Por bloques'}</Button>}
        {!open && <Select aria-label={`Parte de ${file.path}`} className="h-6.5 w-44 text-[12px]" value={value} disabled={disabled} onChange={(e) => { const to = Number(e.target.value); onPick(to === last ? undefined : to) }}>{options}</Select>}</div>
      {open && doc?.kind === 'patch' && <>
        {hunks.length === 1 && <p className="mt-1 text-[12px] text-fg-3">Solo tiene un bloque: va entero en una parte.</p>}
        <ul aria-label={`Bloques de ${file.path}`} className="mt-1.5 space-y-1.5">{hunks.map((h) => <li key={h.index} className="rounded-sm border"><div className="flex items-center gap-2 border-b bg-panel px-2 py-0.5 text-[12px] text-fg-3"><span className="flex-1">Bloque {h.index + 1} de {hunks.length}, {plural(h.newLines, 'línea', 'líneas')} desde la {h.newStart}</span><Select aria-label={`Parte del bloque ${h.index + 1} de ${file.path}`} className="h-6 w-44 text-[12px]" value={of(h.index)} disabled={disabled} onChange={(e) => { const to = Number(e.target.value); const next = { ...(typeof where === 'object' ? where : {}) }; if (to === last) delete next[h.index]; else next[h.index] = to; onPick(next) }}>{options}</Select></div>
          <pre className="code max-h-36 overflow-auto py-0.5 leading-[18px]"><span className="inline-block min-w-full">{hunkRows(doc.patch, h).slice(0, 60).map((r) => <span key={r.index} className={cn('block px-2', r.kind === '+' ? 'bg-add-bg' : r.kind === '-' ? 'bg-del-bg' : 'text-fg-3')}>{r.kind} {r.text || ' '}</span>)}</span></pre></li>)}</ul>
      </>}
      {open && doc && doc.kind !== 'patch' && <p className="mt-1 text-[12px] text-fg-3">Este archivo no se puede repartir por bloques.</p>}
    </li>
  )
}
