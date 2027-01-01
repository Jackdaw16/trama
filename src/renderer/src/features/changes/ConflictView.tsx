import { Check, CircleAlert, GitMerge, UnfoldVertical } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { FileIcon } from '@/components/FileIcon'
import { useKeptScroll } from '@/lib/hooks'
import { call, toInfo } from '@/lib/api'
import { carry, decidedIn, identity, stepOf, type Clash } from '@/lib/resolution'
import { suggest } from '@/lib/suggest'
import { ToldBox } from '@/features/digest/ToldBox'
import { useLocalAi, useTold } from '@/state/told'
import { ongoing } from '@/lib/pending'
import { cn, formatNumber, plural, splitPath, visibleName } from '@/lib/utils'
import { act } from '@/state/app'
import { notify, useRepoTab, useSnapshot, useTab, type Pick, type PickSource, type RepoTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { ConflictDoc, ConflictSegment, FileRow } from '../../../../shared/types'
import { Empty } from '../history/HistoryView'

type TextDoc = Extract<ConflictDoc, { kind: 'text' }>
const clashes = (doc: TextDoc): Clash[] => doc.segments.filter((s): s is Clash => s.kind === 'conflict')
/** Un cuadro vacío son cero líneas; una línea en blanco se escribe con un salto. */
const toLines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'))
const toText = (lines: string[]): string => (lines.length === 1 && lines[0] === '' ? '\n' : lines.join('\n'))

/** Dónde empieza cada parte, contando la versión actual, y qué número de tramo le toca. */
function place(segments: ConflictSegment[]): { segment: ConflictSegment; line: number; index: number }[] {
  let line = 1
  let index = 0
  return segments.map((segment) => {
    const placed = { segment, line, index }
    if (segment.kind === 'same') line += segment.lines.length
    else { line += segment.ours.length; index++ }
    return placed
  })
}

/**
 * Resolver tramo a tramo, venga el conflicto de una fusión, una reversión o una serie de commits. Decidir aquí no toca nada; guardar escribe el archivo; marcar lo lleva al
 * índice. El commit se crea aparte, con su propio botón.
 */
export function ConflictView({ row, fallback }: { row: FileRow; fallback: ReactNode }) {
  const tab = useRepoTab()
  const [doc, setDoc] = useState<ConflictDoc | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const { operation } = useSnapshot()
  const now = ongoing(operation)
  const busy = useTab((s) => s.busy !== null)
  const resolution = useTab((s) => s.resolutions[row.path])
  const scroller = useRef<HTMLDivElement>(null)
  useKeptScroll(`conflict:${row.path}`, scroller)
  useEffect(() => {
    let live = true
    call('readConflict', tab.context, row.id).then((d) => {
      if (!live) return
      setDoc(d); setError(null)
      if (d.kind === 'text') carryOver(tab, d)
      tab.set((s) => ({ marks: { ...s.marks, [row.path]: d.kind === 'text' ? { worktreeKey: row.worktreeKey, total: clashes(d).length } : undefined } }))
    }, (e: unknown) => { if (live) setError(toInfo(e)) })
    return () => { live = false }
  }, [tab, row.id, row.path, row.worktreeKey, row.indexKey])

  if (error) return <Empty title="No se puede leer el conflicto" body={error.message} />
  if (!doc) return null
  if (doc.kind === 'unsupported')
    return (
      <div className="flex h-full min-h-0 flex-col">
        <p className="flex shrink-0 gap-2 border-b border-warn/35 bg-warn/10 px-3 py-2 text-pretty"><CircleAlert size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden />{doc.reason}</p>
        <div className="min-h-0 flex-1">{fallback}</div>
      </div>
    )
  const all = clashes(doc)
  const picks = resolution?.key === doc.key ? resolution.picks : all.map(() => null)
  const decided = resolution?.key === doc.key ? decidedIn(resolution) : 0
  const step = stepOf(all.length, decided)
  const { dir, name } = splitPath(doc.path)
  const pick = (at: number, value: Pick | null): void => tab.set((s) => ({ resolutions: { ...s.resolutions, [doc.path]: { key: doc.key, ids: all.map(identity), picks: picks.map((p, i) => (i === at ? value : p)) } } }))

  const save = (): Promise<unknown> => act(tab, 'Guardando', async () => {
    await call('saveConflict', tab.context, row.id, doc.key, picks.map((p) => (p?.from ? toLines(p.text) : null)))
    // Lo decidido ya está en el archivo. Los demás tramos van todos, tengan algo a medias o no: así cada uno se reconoce por su orden.
    const rest = picks.flatMap((p, i) => (p?.from ? [] : [{ id: identity(all[i]!), p }]))
    tab.set((s) => ({ resolutions: { ...s.resolutions, [doc.path]: rest.some((r) => r.p) ? { key: '', ids: rest.map((r) => r.id), picks: rest.map((r) => r.p) } : undefined } }))
    notify(tab, { tone: 'ok', title: decided === all.length ? 'Guardado en el disco. Revísalo y márcalo como resuelto.' : `Guardado en el disco. ${all.length - decided === 1 ? 'Queda un tramo' : `Quedan ${all.length - decided} tramos`} por decidir.` })
  })
  const resolve = (): Promise<unknown> => act(tab, 'Marcando', async () => {
    const { review } = await call('resolveConflict', tab.context, row.id, doc.key)
    notify(tab, review.length > 0 ? { tone: 'warn', title: 'Marcado, pero otro programa ha cambiado el índice a la vez. Revísalo.', detail: review.join('\n') } : { tone: 'ok', title: `${name} marcado como resuelto.${now ? ` Falta terminar ${now.the}.` : ''}` })
  })
  const next = (): void => {
    const waiting = [...(scroller.current?.querySelectorAll<HTMLElement>('article[data-pending]') ?? [])]
    const now = document.activeElement?.closest('article')
    const target = waiting.find((a) => now && (now.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)) ?? waiting[0]
    target?.scrollIntoView({ block: 'center' })
    target?.querySelector<HTMLElement>('[role=radio]')?.focus()
  }
  return (
    <section aria-label={`Conflicto en ${doc.path}`} className="flex h-full min-h-0 flex-col bg-panel">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <FileIcon path={doc.path} size={15} />
        <h2 className="flex min-w-0 items-baseline" title={doc.path}>{dir && <span className="truncate text-fg-3">{visibleName(dir)}</span>}<span className="shrink-0 font-semibold">{visibleName(name)}</span></h2>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[12px] text-warn" role="status"><GitMerge size={14} aria-hidden /> {step}</span>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto py-2">
        {place(doc.segments).map(({ segment: s, line, index }, i) => {
          if (s.kind === 'same') return <Same key={i} lines={s.lines} from={line} first={i === 0} last={i === doc.segments.length - 1} whole={all.length === 0} />
          return <Block key={i} clash={s} index={index} total={all.length} line={line} labels={doc.labels} ancestor={doc.ancestor} fileId={row.id} docKey={doc.key} words={doc.reverting ? SIDES.revert : operation === 'rebase' || operation === 'cherry-pick' ? SIDES.pick : SIDES.merge} pick={picks[index] ?? null} onPick={(p) => pick(index, p)} disabled={busy} />
        })}
      </div>
      <footer className="flex min-h-12 shrink-0 items-center gap-3 border-t bg-base px-3 py-2">
        <p className="min-w-0 flex-1 text-pretty text-fg-2">
          {all.length === 0 ? 'Este es el resultado que quedará. Si es lo que quieres, márcalo; el commit se crea después, aparte.'
            : decided === 0 ? 'Elige una versión en cada tramo, o escribe la tuya. Nada se guarda hasta que lo pidas.'
            : decided < all.length ? 'Puedes guardar ya: los tramos sin decidir conservan sus marcas.' : 'Guardar escribe el archivo. No lo marca como resuelto ni crea ningún commit.'}
        </p>
        {all.length > 1 && decided < all.length && <Button variant="ghost" onClick={next}>Siguiente por decidir</Button>}
        {all.length > 0
          ? <Button variant="primary" disabled={decided === 0 || busy} onClick={() => void save()}>Guardar en el disco</Button>
          : <Button variant="primary" disabled={busy} onClick={() => void resolve()}><Check size={15} /> Marcar como resuelto</Button>}
      </footer>
    </section>
  )
}

/** Si el archivo cambia por fuera, las decisiones tomadas siguen valiendo para los tramos que siguen siendo los mismos. */
function carryOver(tab: RepoTab, doc: TextDoc): void {
  const before = tab.state.resolutions[doc.path]
  if (!before || before.key === doc.key) return
  const ids = clashes(doc).map(identity)
  const { picks, lost } = carry(before, ids)
  tab.set((s) => ({ resolutions: { ...s.resolutions, [doc.path]: picks.some(Boolean) ? { key: doc.key, ids, picks } : undefined } }))
  if (before.key === '' || !before.picks.some(Boolean)) return
  notify(tab, {
    tone: 'warn', title: 'Otro programa ha cambiado este archivo. Se conservan tus decisiones en los tramos que siguen igual.',
    ...(lost > 0 ? { text: `${lost === 1 ? 'Hay una decisión que tienes' : `Hay ${lost} decisiones que tienes`} que repetir: varios tramos son iguales y ya no se sabe a cuál correspondía.` } : {})
  })
}

/** De dónde sale cada línea de una propuesta. Las que no están tal cual en ningún lado son mezcla de los dos, y se marcan. */
function Origin({ lines, clash, theirs }: { lines: string[]; clash: Clash; theirs: string }) {
  const of = (l: string): [string, string] => { const [a, b] = [clash.ours.includes(l), clash.theirs.includes(l)]; return a && b ? ['border-transparent', 'De los dos'] : a ? ['border-accent bg-accent/8', 'Actual'] : b ? ['border-compare bg-compare/10', theirs] : ['border-add bg-add/10', 'Mezcla'] }
  return <div role="group" tabIndex={0} aria-label="Cómo quedaría" className="code selectable mt-1.5 max-h-60 overflow-auto rounded-sm border bg-panel py-1 leading-[20px]">{lines.length === 0 ? <p className="px-2.5 font-sans text-[12px] text-fg-3 italic">sin estas líneas</p> : lines.map((l, i) => { const [tone, name] = of(l); return <div key={i} className={cn('flex w-max min-w-full border-l-2 pr-2.5', tone)}><pre className="flex-1 px-2.5">{l || ' '}</pre><span className="sticky right-0 pl-3 font-sans text-[11px] text-fg-3">{name}</span></div> })}</div>
}
/** Una propuesta por reglas, si alguna se sostiene, y otra del modelo local, si se pide. Usarla solo la pone en el cuadro: se guarda aparte. */
function Ideas({ clash, theirs, fileId, docKey, index, disabled, onUse }: { clash: Clash; theirs: string; fileId: string; docKey: string; index: number; disabled: boolean; onUse: (text: string) => void }) {
  const rule = useMemo(() => suggest(clash), [clash])
  const [open, setOpen] = useState(false)
  const { ai, language } = useLocalAi()
  const told = useTold(`${docKey}:${index}`)
  const model = told.told?.text ?? null
  if (!rule && !ai?.local) return null
  return (
    <details className="mt-2" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary className="cursor-pointer text-[12px] text-fg-2 hover:text-fg">{rule ? <>Propuesta: {rule.why}</> : 'Pedir una propuesta a la IA local'}</summary>
      {rule && <><Origin lines={rule.lines} clash={clash} theirs={theirs} /><Button size="sm" className="mt-1.5" disabled={disabled} onClick={() => onUse(toText(rule.lines))}>Usar esta propuesta</Button></>}
      <ToldBox model={ai?.local ?? null} label={rule ? 'Pedir otra a la IA local' : 'Pedirla'} told={told.told && { ...told.told, text: model === null ? null : 'Junta los dos lados con palabras que ya estaban en ellos. Que compile o sea lo que quieres, lo decides tú.' }} error={told.error} asking={told.asking} onCancel={told.cancel} onAsk={() => told.ask({ kind: 'conflict', fileId, key: docKey, index }, language)}>
        {model !== null && <><Origin lines={model.split('\n')} clash={clash} theirs={theirs} /><Button size="sm" className="mt-1.5" disabled={disabled} onClick={() => onUse(model)}>Usar la de la IA</Button></>}
      </ToldBox>
    </details>
  )
}

const AROUND = 3
/** Dos bloques de texto en vez de una fila por línea: un archivo largo se abre sin crear miles de elementos. */
function Lines({ lines, from }: { lines: string[]; from: number }) {
  if (lines.length === 0) return null
  return (
    <div className="flex">
      <pre aria-hidden className="w-12 shrink-0 pr-3 text-right text-fg-3 select-none">{lines.map((_, i) => from + i).join('\n')}</pre>
      <pre className="text-fg-2">{lines.map((l) => l || ' ').join('\n')}</pre>
    </div>
  )
}
function Same({ lines, from, first, last, whole }: { lines: string[]; from: number; first: boolean; last: boolean; whole: boolean }) {
  const [open, setOpen] = useState(whole)
  const shown = last && lines.at(-1) === '' ? lines.slice(0, -1) : lines
  const head = first ? 0 : AROUND
  const tail = last ? 0 : AROUND
  const hidden = shown.length - head - tail
  return (
    <div className="code selectable overflow-x-auto leading-[20px]">
      {open || hidden <= 2 ? <Lines lines={shown} from={from} /> : (
        <>
          <Lines lines={shown.slice(0, head)} from={from} />
          <button type="button" onClick={() => setOpen(true)} className="my-1 ml-12 flex items-center gap-1.5 rounded-sm px-2 py-0.5 font-sans text-[12px] text-fg-3 hover:bg-hover hover:text-fg"><UnfoldVertical size={12} aria-hidden /> Ver {plural(hidden, 'línea igual', 'líneas iguales')}</button>
          <Lines lines={shown.slice(shown.length - tail)} from={from + shown.length - tail} />
        </>
      )}
    </div>
  )
}

/** Al recolocar o copiar un commit, el otro lado es lo que ese commit hacía. Al revertir, no llega de una rama: es el archivo como estaba antes del commit. */
const SIDES = {
  merge: { theirs: 'Entrante', reversed: 'Los dos, entrante primero', base: 'antes de separarse', none: 'cada rama añadió este archivo por su cuenta' },
  pick: { theirs: 'Del commit', reversed: 'Los dos, el del commit primero', base: 'antes del commit', none: 'el archivo no existía antes del commit' },
  revert: { theirs: 'Revertido', reversed: 'Los dos, revertido primero', base: 'como lo dejó el commit que se revierte', none: 'el commit no tenía este archivo' }
}
function Block({ clash, index, total, line, labels, ancestor, fileId, docKey, words, pick, onPick, disabled }: { clash: Clash; fileId: string; docKey: string; index: number; total: number; line: number; labels: TextDoc['labels']; ancestor: boolean; words: (typeof SIDES)['merge']; pick: Pick | null; onPick: (p: Pick | null) => void; disabled: boolean }) {
  const written = pick?.written ?? null
  const options: { from: PickSource; label: string; text: string }[] = [
    { from: 'ours', label: 'Actual', text: toText(clash.ours) }, { from: 'theirs', label: words.theirs, text: toText(clash.theirs) },
    { from: 'both', label: 'Los dos', text: toText([...clash.ours, ...clash.theirs]) }, { from: 'reversed', label: words.reversed, text: toText([...clash.theirs, ...clash.ours]) },
    { from: 'edit', label: 'A mano', text: written ?? (pick?.from ? pick.text : toText(clash.ours)) }
  ]
  const done = pick !== null && pick.from !== null
  const choose = (o: (typeof options)[number]): void => onPick({ from: o.from, text: o.text, written: o.from === 'edit' ? o.text : written })
  const step = (e: KeyboardEvent<HTMLElement>): void => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!by || disabled) return
    e.preventDefault()
    const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')]
    const to = (radios.indexOf(document.activeElement as HTMLElement) + by + options.length) % options.length
    radios[to]?.focus()
    choose(options[to]!)
  }
  const side = (label: ReactNode, lines: string[], tone: string, bg: string): ReactNode => (
    <div className={cn('border-l-2', bg)}>
      <p className={cn('truncate px-2.5 pt-0.5 font-sans text-[12px]', tone)}>{label}</p>
      {lines.length === 0 ? <p className="px-2.5 font-sans text-[12px] text-fg-3 italic">sin estas líneas</p> : <pre className="px-2.5">{lines.map((l) => l || ' ').join('\n')}</pre>}
    </div>
  )
  return (
    <article aria-label={`Tramo ${index + 1} de ${total}`} data-pending={done ? undefined : true} className={cn('mx-3 my-2 overflow-hidden rounded-md border', done ? 'border-add/50' : 'border-warn/50')}>
      <header className={cn('flex h-8.5 items-center gap-2 px-3', done ? 'bg-add/8' : 'bg-warn/8')}>
        <h3 className="font-semibold">Tramo {index + 1} de {total}</h3><span className="text-[12px] text-fg-3">línea {formatNumber(line)}</span>
        {done && <button type="button" disabled={disabled} onClick={() => onPick(written === null ? null : { from: null, text: '', written })} className="ml-auto rounded-sm px-1.5 py-0.5 text-[12px] text-fg-2 hover:bg-hover hover:text-fg">Dejar pendiente</button>}
        <span className={cn('flex items-center gap-1 text-[12px]', done ? 'text-add' : 'ml-auto text-warn')}>{done && <Check size={13} aria-hidden />}{done ? 'Decidido' : 'Por decidir'}</span>
      </header>
      <div className="code selectable overflow-x-auto border-t py-1 leading-[20px]">
        <div className="w-max min-w-full">
          {side(<><b className="font-semibold">Actual</b>, {labels.ours}</>, clash.ours, 'text-accent', 'border-accent bg-accent/8')}
          {clash.base === null ? <p className="border-l-2 border-line-strong px-2.5 py-0.5 font-sans text-[12px] text-fg-3">{ancestor ? <><b className="font-semibold">Base no identificada</b>, no se puede saber con certeza de qué líneas parte este tramo</> : <><b className="font-semibold">Sin base</b>, {words.none}</>}</p> : side(<><b className="font-semibold">Base</b>, {words.base}</>, clash.base, 'text-fg-3', 'border-line-strong text-fg-3')}
          {side(<><b className="font-semibold">{words.theirs}</b>, {labels.theirs}</>, clash.theirs, 'text-compare', 'border-compare bg-compare/10')}
        </div>
      </div>
      <div className="border-t bg-base px-3 py-2">
        <div role="radiogroup" aria-label="Qué se queda en este tramo" onKeyDown={step} className="flex flex-wrap gap-1.5">
          {options.map((o, i) => (
            <button key={o.from} type="button" role="radio" aria-checked={pick?.from === o.from} tabIndex={pick?.from === o.from || (!done && i === 0) ? 0 : -1} disabled={disabled} onClick={() => choose(o)}
              className="h-6.5 rounded-sm border border-line-strong px-2.5 text-[12px] text-fg-2 hover:bg-hover aria-checked:border-accent aria-checked:bg-accent/14 aria-checked:font-semibold aria-checked:text-accent">{o.label}</button>
          ))}
        </div>
        {done && (
          <label className="mt-2 block"><span className="mb-1 block text-[12px] text-fg-3">Resultado de este tramo{pick.text === '' ? ': se quedará sin líneas' : '. Puedes editarlo'}</span>
            <textarea value={pick.text} disabled={disabled} onChange={(e) => onPick({ from: 'edit', text: e.target.value, written: e.target.value })} spellCheck={false} wrap="off" rows={Math.min(12, Math.max(1, toLines(pick.text).length))}
              className="code block w-full resize-y rounded-sm border border-line-strong bg-panel px-2.5 py-1.5 leading-[20px] outline-none focus-visible:border-accent" /></label>
        )}
        {!done && <Ideas clash={clash} theirs={words.theirs} fileId={fileId} docKey={docKey} index={index} disabled={disabled} onUse={(text) => onPick({ from: 'edit', text, written: text })} />}
      </div>
    </article>
  )
}
