import { ArrowRight, ArrowRightLeft, Check, Cloud, CornerDownRight, GitBranch, GitCommitHorizontal, GitMerge, NotebookText, RefreshCw, Tag, TriangleAlert, X } from 'lucide-react'
import { useMemo, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/overlays'
import { useDelayed, useKeptScroll, useWidth } from '@/lib/hooks'
import { cn, formatNumber, formatWhen, plural, shortOid, visibleName } from '@/lib/utils'
import { closeCompare, headEnd, movedEnds, openCompareFile, refEnd, refreshCompare, startCompare, swapCompare } from '@/state/compare'
import { revealCommit } from '@/state/history'
import { openDialog, useRepoTab, useSnapshot, useTab, type CompareState, type End } from '@/state/store'
import type { CompareCommits, ConflictRegion, ForecastConflict, MergeForecast } from '../../../../shared/types'
import { CompareDiff } from '../diff/DiffPane'
import { ThreadProgress } from '../workspace/ThreadProgress'

const KIND_ICON = { branch: GitBranch, remote: Cloud, tag: Tag, commit: GitCommitHorizontal }

/**
 * Comparar antes de actuar. Esta vista solo lee: responde qué aporta una rama a otra y dónde chocaría, con los dos
 * extremos fijados por OID. Aquí no hay ningún botón que fusione, cambie de rama o publique.
 */
export function CompareView() {
  const compare = useTab((s) => s.compare)
  if (!compare) return <Start />
  if (compare.file) return <CompareDiff path={compare.file} />
  return <Summary compare={compare} />
}

function Start() {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const head = headEnd(snapshot)
  const recent = useMemo(() => [...snapshot.branches].filter((b) => b.ref !== head?.end).sort((a, b) => b.time - a.time).slice(0, 6), [snapshot.branches, head?.end])
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto px-8 py-6">
      <div className="w-full max-w-130">
        <h2 className="text-[16px] font-semibold">¿Qué aporta una rama a otra, y dónde chocaría?</h2>
        <p className="mt-1.5 text-pretty text-fg-2">Elige dos ramas, tags o commits. También puedes arrastrar una rama sobre otra en la barra lateral. Comparar solo lee: no cambia de rama, no fusiona y no publica.</p>
        {head && recent.length > 0 && (
          <>
            <h3 className="mt-5 mb-1 text-[12px] text-fg-3">Frente a {head.label}, tu rama activa</h3>
            <ul className="-mx-2">
              {recent.map((b) => (
                <li key={b.ref}><button type="button" onClick={() => void startCompare(tab, head, refEnd(b.ref))} className="row-item h-8 w-full gap-2 px-2 text-left"><GitBranch size={14} className="shrink-0 text-fg-3" aria-hidden /><span className="min-w-0 flex-1 truncate">Qué aporta <b className="font-semibold">{b.name}</b></span><span className="shrink-0 text-[12px] text-fg-3">{formatWhen(b.time)}</span></button></li>
              ))}
            </ul>
          </>
        )}
        <Button className="mt-4" variant={recent.length > 0 ? 'secondary' : 'primary'} disabled={snapshot.head.kind === 'unborn'} onClick={() => openDialog(tab, { kind: 'pick', other: head })}>Elegir otros extremos…</Button>
      </div>
    </div>
  )
}

function Summary({ compare }: { compare: CompareState }) {
  const tab = useRepoTab()
  const snapshot = useSnapshot()
  const { data, error, forecast, forecastError } = compare
  const slow = useDelayed(!data && !error, 200)
  const scroller = useRef<HTMLDivElement>(null)
  useKeptScroll('compare:summary', scroller)
  const moved = movedEnds(compare, snapshot)
  const receives = snapshot.head.kind === 'branch' && snapshot.head.ref === compare.target.end
  return (
    <section aria-label={`Qué aporta ${compare.source.label} a ${compare.target.label}`} className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b">
        <div className="flex items-stretch gap-1.5 px-3 pt-2.5">
          <EndCard role="Aporta" end={compare.source} other={compare.target} oid={data?.source.oid} subject={data?.source.subject} />
          <span className="flex shrink-0 items-center text-fg-3" aria-hidden><ArrowRight size={16} /></span>
          <EndCard role="Recibe" end={compare.target} other={compare.source} oid={data?.target.oid} subject={data?.target.subject} />
          <div className="flex shrink-0 flex-col justify-center gap-0.5">
            <Tip content="Resumir lo que aporta"><Button variant="ghost" size="icon-sm" aria-label="Resumir lo que aporta" onClick={() => openDialog(tab, { kind: 'digest', mode: 'compare', from: compare.target.end, to: compare.source.end })}><NotebookText size={14} /></Button></Tip>
            <Tip content="Invertir los extremos"><Button variant="ghost" size="icon-sm" aria-label="Invertir los extremos" onClick={() => swapCompare(tab)}><ArrowRightLeft size={14} /></Button></Tip>
            <Tip content="Cerrar la comparación"><Button variant="ghost" size="icon-sm" aria-label="Cerrar la comparación" onClick={() => closeCompare(tab)}><X size={14} /></Button></Tip>
          </div>
        </div>
        <Loom compare={compare} />
      </header>
      {moved.length > 0 && (
        <div role="status" className="flex min-h-9 shrink-0 items-center gap-3 border-b border-warn/35 bg-warn/12 px-3 py-1.5">
          <p className="min-w-0 flex-1 text-pretty">{moved.join(' y ')} {moved.length === 1 ? 'se ha movido' : 'se han movido'} desde que comparaste. Lo que ves sigue siendo lo de entonces.</p>
          <Button size="sm" onClick={() => refreshCompare(tab)}><RefreshCw size={13} /> Actualizar</Button>
        </div>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        {slow && <p role="status" className="flex items-center gap-2 p-4 text-fg-2"><ThreadProgress percent={null} /> Comparando…</p>}
        {error && <p role="alert" className="p-4 text-pretty text-warn">{error.message}</p>}
        {data && (
          <div className="px-4 py-3.5">
            {data.notes.map((n) => <p key={n} className="mb-3 flex gap-2 text-pretty text-warn"><TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />{n}</p>)}
            {data.relation === 'unrelated' && <p className="mb-3 flex gap-2 text-pretty text-warn"><TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />Las dos historias no tienen ningún commit en común. No se puede decir qué aporta una a la otra; a la derecha tienes los dos estados comparados tal cual.</p>}
            {(forecastError || forecast?.status === 'unknown') && <p className="mb-3 flex gap-2 text-pretty text-warn"><TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />No se sabe si chocarían. {forecastError?.message ?? forecast?.reason}</p>}
            {forecast?.status === 'conflicts' && <Clashes forecast={forecast} />}
            <div className="grid gap-x-6 gap-y-4 @container [grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))]">
              <Commits title={<>Aporta <b>{compare.source.label}</b></>} commits={data.sourceOnly} tone="bg-compare" empty={data.relation === 'same' ? 'Los dos extremos son el mismo commit.' : `${compare.target.label} ya tiene todos sus commits.`} />
              <Commits title={<>Solo tiene <b>{compare.target.label}</b></>} commits={data.targetOnly} tone={receives ? 'bg-accent' : 'bg-fg-3'} empty={data.relation === 'same' ? 'Los dos extremos son el mismo commit.' : `Nada: ${compare.source.label} parte de su punta.`} />
            </div>
            {data.sourceOnly.total > 0 && data.targetOnly.total > 0 && data.bases.length > 0 && <p className="mt-4 text-[12px] text-pretty text-fg-3">¿Son dos versiones de la misma rama, antes y después de un rebase? <button type="button" onClick={() => openDialog(tab, { kind: 'series', before: compare.target, after: compare.source })} className="rounded-sm text-accent hover:underline">Comparar las dos series de commits…</button></p>}
          </div>
        )}
      </div>
    </section>
  )
}

/** Un extremo de la comparación. El que recibe solo va en azul si de verdad es la rama activa. */
function EndCard({ role, end, other, oid, subject }: { role: 'Aporta' | 'Recibe'; end: End; other: End; oid: string | undefined; subject: string | undefined }) {
  const tab = useRepoTab()
  const { head } = useSnapshot()
  const active = head.kind === 'branch' && head.ref === end.end
  const Icon = KIND_ICON[end.kind]
  return (
    <button type="button" title={`${end.label}\nPulsa para elegir otro extremo`} onClick={() => openDialog(tab, { kind: 'pick', other })}
      className={cn('min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-left hover:bg-hover', role === 'Aporta' ? 'border-compare/60' : active ? 'border-accent/60' : 'border-line-strong')}>
      <span className="flex items-center gap-1.5 text-[12px] text-fg-3">{role}{active && <span className="text-accent">rama activa</span>}</span>
      <span className={cn('flex items-center gap-1.5 font-semibold', role === 'Aporta' ? 'text-compare' : active ? 'text-accent' : 'text-fg')}><Icon size={14} className="shrink-0" aria-hidden /><span className="truncate">{end.label}</span>{oid && end.kind !== 'commit' && <span className="code shrink-0 font-normal text-fg-3">{shortOid(oid)}</span>}</span>
      <span className="block truncate text-[12px] text-fg-2">{subject || '\u00a0'}</span>
    </button>
  )
}

const DOTS = 6
/**
 * El telar: los dos hilos salen de la base común, cada uno con sus commits, y a la derecha se ve qué pasaría al
 * juntarlos. Es la respuesta de la vista en un golpe de vista; la frase de debajo dice lo mismo con palabras.
 */
function Loom({ compare }: { compare: CompareState }) {
  const frame = useRef<HTMLDivElement>(null)
  const width = useWidth(frame)
  const { data, forecast, files } = compare
  const { head } = useSnapshot()
  const receiver = head.kind === 'branch' && head.ref === compare.target.end ? 'var(--accent)' : 'var(--fg-2)'
  if (!data) return <div ref={frame} className="h-21" />
  const [top, bottom, mid] = [18, 54, 36]
  const end = Math.max(260, width - 230)
  const meet = end + 34
  const base = data.bases.length > 0
  const lane = (y: number, n: number, color: string, label: string): ReactNode => {
    const shown = Math.min(n, DOTS)
    const from = 70
    const gap = Math.min(34, (end - from - 90) / DOTS)
    return (
      <g>
        <path d={base ? `M26 ${mid}C44 ${mid} 40 ${y} 62 ${y}H${end}` : `M46 ${y}H${end}`} stroke={color} strokeWidth={2} />
        {Array.from({ length: shown }, (_, i) => <circle key={i} cx={from + 12 + i * gap} cy={y} r={4} fill={color} />)}
        <text x={from + 12 + Math.max(0, shown - 1) * gap + (shown > 0 ? 14 : 0)} y={y === top ? y - 7 : y + 17} fill="var(--fg-2)" fontSize={12}>{label}</text>
      </g>
    )
  }
  const clash = forecast?.status === 'conflicts'
  const quiet = forecast === null || forecast.status === 'unknown' || forecast.status === 'unrelated'
  const color = clash ? 'var(--warn)' : quiet ? 'var(--line-strong)' : 'var(--add)'
  const count = files[compare.mode]?.files.length
  return (
    <div ref={frame} className="px-0 pt-1.5 pb-2">
      {width > 0 && (
        <svg width={width} height={72} fill="none" aria-hidden className="block">
          {lane(top, data.sourceOnly.total, 'var(--compare)', plural(data.sourceOnly.total, 'commit', 'commits'))}
          {lane(bottom, data.targetOnly.total, receiver, plural(data.targetOnly.total, 'commit', 'commits'))}
          {base && <><circle cx={26} cy={mid} r={5} fill="var(--panel)" stroke="var(--fg-3)" strokeWidth={2} /></>}
          {base && <path d={`M${end} ${top}C${end + 20} ${top} ${meet - 16} ${mid} ${meet} ${mid}M${end} ${bottom}C${end + 20} ${bottom} ${meet - 16} ${mid} ${meet} ${mid}`} stroke={color} strokeWidth={2} strokeDasharray="3 4" />}
          {base && <circle cx={meet} cy={mid} r={10} fill="var(--panel)" stroke={color} strokeWidth={2} />}
          {base && !quiet && <g transform={`translate(${meet - 6.5} ${mid - 6.5})`} stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">{clash ? <path d="M3 3l7 7M10 3l-7 7" /> : forecast.status === 'clean' ? <path d="M2.5 7l3 3 5.500-6.500" /> : <path d="M2.500 6.500h8M7 3l3.500 3.500L7 10" />}</g>}
        </svg>
      )}
      <div className="-mt-13 ml-auto flex h-8 items-center pr-3 text-[12px] font-semibold" style={{ width: Math.max(0, width - meet - 16), color: quiet ? 'var(--fg-3)' : color }}><span className="line-clamp-2 text-pretty">{base && outcome(forecast, compare)}</span></div>
      <p role="status" className="mt-7 px-3 text-pretty text-fg-2">{sentence(compare, count)}</p>
    </div>
  )
}

const outcome = (f: MergeForecast | null, c: CompareState): string => {
  if (!f) return c.forecastError ? 'No se sabe si chocaría' : 'Simulando la fusión…'
  return { clean: 'Encajaría sin conflictos', conflicts: `Chocaría en ${plural(f.conflicts.length, 'archivo', 'archivos')}`, 'up-to-date': 'No hay nada que aportar', 'fast-forward': 'Bastaría con avanzar', unrelated: 'Sin base común', unknown: 'No se sabe si chocaría' }[f.status]
}
function sentence({ data, source, target, mode }: CompareState, count: number | undefined): ReactNode {
  if (!data) return null
  const [s, t] = [<b key="s" className="font-semibold text-fg">{source.label}</b>, <b key="t" className="font-semibold text-fg">{target.label}</b>]
  if (data.relation === 'same') return <>{s} y {t} apuntan al mismo commit.</>
  if (data.relation === 'unrelated') return <>{s} y {t} no comparten historia.</>
  if (data.relation === 'behind') return <>{t} ya contiene todo lo de {s}, y tiene {plural(data.targetOnly.total, 'commit', 'commits')} más.</>
  const amount = <>{plural(data.sourceOnly.total, 'commit', 'commits')}{mode === 'contributes' && count !== undefined && <> y cambios en {plural(count, 'archivo', 'archivos')}</>}</>
  // Lo que pasaría al juntarlas ya lo dice el dibujo, justo encima.
  return <>{s} aporta {amount} a {t}.</>
}

const KIND: Record<string, string> = {
  content: 'los dos cambian las mismas líneas', 'add/add': 'los dos lo crean con contenido distinto', 'modify/delete': 'uno lo modifica y el otro lo elimina', 'rename/delete': 'uno lo renombra y el otro lo elimina',
  'rename/rename': 'los dos lo renombran de forma distinta', 'rename/add': 'el nombre nuevo ya lo ocupa otro archivo', 'file/directory': 'uno tiene un archivo donde el otro tiene una carpeta', binary: 'es binario y ha cambiado en los dos', submodule: 'es un submódulo que apunta a commits distintos', mode: 'los dos cambian sus permisos'
}
function Clashes({ forecast }: { forecast: MergeForecast }) {
  return (
    <section aria-label="Dónde chocaría" className="mb-5">
      <h3 className="mb-2 flex items-center gap-1.5 font-semibold text-warn"><GitMerge size={15} aria-hidden /> Dónde chocaría</h3>
      <ul className="space-y-3">{forecast.details.map((c) => <Clash key={c.path} clash={c} forecast={forecast} />)}</ul>
      {forecast.conflicts.length > forecast.details.length && <p className="mt-2 text-fg-3">Y {plural(forecast.conflicts.length - forecast.details.length, 'archivo más', 'archivos más')}: {forecast.conflicts.slice(forecast.details.length, forecast.details.length + 8).map(visibleName).join(', ')}{forecast.conflicts.length - forecast.details.length > 8 ? '…' : ''}</p>}
    </section>
  )
}
/** Los tramos exactos en disputa, uno al lado del otro. Así se sabe si es un choque de verdad o dos líneas de formato. */
function Clash({ clash, forecast }: { clash: ForecastConflict; forecast: MergeForecast }) {
  const tab = useRepoTab()
  return (
    <li className="overflow-hidden rounded-md border border-warn/35">
      <button type="button" onClick={() => openCompareFile(tab, clash.path)} title="Ver lo que aporta en este archivo" className="flex w-full items-center gap-2 bg-warn/8 px-3 py-1.5 text-left hover:bg-warn/14">
        <span className="min-w-0 truncate font-semibold">{visibleName(clash.path)}</span><span className="min-w-0 flex-1 truncate text-[12px] text-fg-2">{KIND[clash.kind] ?? clash.kind}</span>
        {clash.regions.length > 0 && <span className="shrink-0 text-[12px] text-fg-3">{plural(clash.regions.length, 'tramo', 'tramos')}</span>}
      </button>
      {clash.regions.slice(0, 4).map((r, i) => <Region key={i} region={r} target={forecast.target} source={forecast.source} />)}
      {clash.regions.length > 4 && <p className="border-t px-3 py-1 text-[12px] text-fg-3">y {clash.regions.length - 4} tramos más</p>}
    </li>
  )
}
function Region({ region: r, target, source }: { region: ConflictRegion; target: string; source: string }) {
  const context = (lines: string[]): ReactNode => lines.map((l, i) => <span key={i} className="block px-3 text-fg-3">{l || ' '}</span>)
  const side = (label: string, lines: string[], bg: string, bar: string, tone: string): ReactNode => (
    <span className={cn('block border-l-2', bg, bar)}>
      <span className={cn('block px-2.5 pt-0.5 font-sans text-[12px]', tone)}>{label}</span>
      {lines.length === 0 ? <span className="block px-2.5 text-fg-3 italic">(sin estas líneas)</span> : lines.map((l, i) => <span key={i} className="block px-2.5">{l || ' '}</span>)}
    </span>
  )
  return (
    <div className="border-t">
      <p className="flex items-center gap-1 px-3 pt-1.5 pb-0.5 text-[12px] text-fg-3"><CornerDownRight size={12} aria-hidden /> <span className="shrink-0">Línea {formatNumber(r.line)}.</span>{r.base && r.base.length > 0 && <span className="min-w-0 truncate">Antes era: <code className="code text-fg-2">{r.base[0]!.trim()}{r.base.length > 1 ? ' …' : ''}</code></span>}{r.clipped && ' (recortado)'}</p>
      {/* Uno sobre otro y con el contexto una sola vez: la diferencia cae en la misma columna y no se corta. */}
      <pre className="code selectable overflow-x-auto pb-1.5 leading-[19px]"><span className="inline-block min-w-full">{context(r.before)}{side(target, r.target, 'bg-fg-3/12', 'border-fg-3', 'text-fg-2')}{side(source, r.source, 'bg-compare/13', 'border-compare', 'text-compare')}{context(r.after)}</span></pre>
    </div>
  )
}

function Commits({ title, commits, tone, empty }: { title: ReactNode; commits: CompareCommits; tone: string; empty: string }) {
  const tab = useRepoTab()
  return (
    <section>
      <h3 className="mb-1 flex min-w-0 items-baseline gap-2"><span className="min-w-0 truncate text-fg-2 [&_b]:font-semibold [&_b]:text-fg">{title}</span><span className="text-fg-3">{formatNumber(commits.total)}</span></h3>
      {commits.rows.length === 0 && <p className="flex items-center gap-1.5 text-pretty text-fg-3"><Check size={13} className="shrink-0" aria-hidden />{empty}</p>}
      <ul className="-mx-2">
        {commits.rows.map((c) => (
          <li key={c.oid}><button type="button" title={`${c.subject}\n${c.author}. Ver en el historial`} onClick={() => void revealCommit(tab, c.oid, shortOid(c.oid))} className="row-item h-7 w-full gap-2 px-2 text-left">
            <span className={cn('size-1.5 shrink-0 rounded-full', tone)} aria-hidden /><span className="min-w-0 flex-1 truncate">{c.subject || 'Sin asunto'}</span><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span>
          </button></li>
        ))}
      </ul>
      {commits.total > commits.rows.length && <p className="text-[12px] text-fg-3">Se muestran los {formatNumber(commits.rows.length)} más recientes.</p>}
    </section>
  )
}
