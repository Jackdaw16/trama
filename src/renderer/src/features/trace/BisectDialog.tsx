import { Check, CircleCheck, CircleHelp, CircleX, Crosshair, FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { ThreadProgress } from '@/features/workspace/ThreadProgress'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatFull, plural, shortOid, visibleName } from '@/lib/utils'
import { act } from '@/state/app'
import { openWorktree } from '@/state/space'
import { goToCommit } from '@/state/trace'
import { closeDialog, notify, openDialog, report, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { BisectCommand, BisectCommit, BisectPlan, BisectRun, BisectState, BisectTest } from '../../../../shared/types'

type Verdict = 'good' | 'bad' | 'skip'
const WORD: Record<BisectRun['verdict'], { text: string; icon: ReactNode }> = {
  good: { text: 'funciona', icon: <CircleCheck size={14} className="shrink-0 text-add" aria-hidden /> }, bad: { text: 'falla', icon: <CircleX size={14} className="shrink-0 text-danger" aria-hidden /> },
  skip: { text: 'no se puede probar', icon: <CircleHelp size={14} className="shrink-0 text-fg-3" aria-hidden /> }, stop: { text: 'sin decidir', icon: <CircleHelp size={14} className="shrink-0 text-warn" aria-hidden /> }
}
/** Encontrar el commit que rompió algo, probando a mitad de camino en una carpeta aparte. */
export function BisectDialog({ good }: { good?: string | undefined }) {
  const tab = useRepoTab()
  const [state, setState] = useState<BisectState | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  useEffect(() => { call('bisect', tab.context).then(setState, (e: unknown) => setError(toInfo(e))) }, [tab])
  const slow = useDelayed(!state && !error, 250)
  if (state?.path) return <Searching state={state} onState={setState} />
  return (
    <Start good={good} ready={state !== null} onStart={setState}>{slow && <p role="status" className="text-fg-3">Mirando si hay una búsqueda a medias…</p>}{error && <Failure error={error} />}</Start>
  )
}

function Start({ good, ready, onStart, children }: { good: string | undefined; ready: boolean; onStart: (s: BisectState) => void; children: ReactNode }) {
  const tab = useRepoTab()
  const { branches, tags, head, generation } = useSnapshot()
  const busy = useTab((s) => s.busy !== null)
  const tip = head.kind === 'branch' ? head.ref : head.kind === 'detached' ? head.oid : ''
  const [from, setFrom] = useKept('dialog:bisect:from', good ?? '')
  const [to, setTo] = useKept('dialog:bisect:to', tip)
  const [answer, setAnswer] = useState<{ key: string; plan: BisectPlan | null; error: ErrorInfo | null } | null>(null)
  const key = `${from}:${to}:${generation}`
  useEffect(() => {
    if (!from || !to || !ready) return
    let live = true
    call('planBisect', tab.context, from, to).then((plan) => { if (live) setAnswer({ key, plan, error: null }) }, (e: unknown) => { if (live) setAnswer({ key, plan: null, error: toInfo(e) }) })
    return () => { live = false }
  }, [tab, from, to, ready, key])
  const { plan, error } = answer?.key === key ? answer : { plan: null, error: null }
  const start = (): Promise<unknown> => act(tab, 'Preparando la búsqueda', async () => { try { onStart(await call('startBisect', tab.id, plan!.planId!)) } catch (e) { setAnswer({ key, plan: null, error: toInfo(e) }) } })
  const options = (value: string): ReactNode => <>{value && !/^refs\//.test(value) && <option value={value}>El commit {shortOid(value)}</option>}{branches.length > 0 && <optgroup label="Ramas">{branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}</option>)}</optgroup>}{tags.length > 0 && <optgroup label="Tags">{tags.map((t) => <option key={t.ref} value={t.ref}>{t.name}</option>)}</optgroup>}</>
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Buscar dónde se rompió" description="Dime una versión en la que funcionaba y otra en la que falla. Pruebas las de en medio, siempre la mitad de las que quedan, hasta dar con el commit culpable."
      footer={<><Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" disabled={!plan?.planId || busy} loading={busy} onClick={() => void start()}>Empezar</Button></>}>
      {children}
      <Field label="Aquí funcionaba" hint={from ? undefined : 'También puedes elegirlo en el historial: botón derecho sobre el commit, Más, Aquí funcionaba.'}>{(p) => <Select {...p} className="w-full" value={from} onChange={(e) => setFrom(e.target.value)}><option value="">Elige una versión</option>{options(from)}</Select>}</Field>
      <Field label="Aquí falla">{(p) => <Select {...p} className="w-full" value={to} onChange={(e) => setTo(e.target.value)}>{options(to)}</Select>}</Field>
      {plan && !plan.stop && <p role="status" className="text-pretty">Hay {plural(plan.commits, 'commit sospechoso', 'commits sospechosos')}: {plan.steps <= 1 ? 'una prueba basta' : `unas ${plan.steps} pruebas bastan`}. Se hacen en una carpeta aparte, y lo que tienes abierto no se mueve.</p>}
      {plan?.stop && <Warn>{plan.stop}</Warn>}
      {error && <Failure error={error} />}
    </Dialog>
  )
}

function Searching({ state, onState }: { state: BisectState; onState: (s: BisectState | null) => void }) {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [runs, setRuns] = useKept<BisectRun[]>('bisect:runs', [])
  const [running, setRunning] = useState(false)
  const done = state.culprit !== null || state.suspects.length > 0
  const change = (label: string, task: () => Promise<BisectState>): void => { setError(null); void act(tab, label, async () => { try { onState(await task()) } catch (e) { setError(toInfo(e)) } }) }
  const mark = (verdict: Verdict): void => change('Pasando al siguiente', () => call('markBisect', tab.context, verdict, state.current!.oid))
  const end = (force: boolean): void => { setError(null); void act(tab, 'Borrando la carpeta', async () => { try { await call('endBisect', tab.context, force); setRuns([]); closeDialog(tab); notify(tab, { tone: 'ok', title: 'Búsqueda terminada', text: 'Su carpeta se ha borrado. Tu rama y tus archivos no se han movido.' }) } catch (e) { setError(toInfo(e)) } }) }
  const finish = (): void => { if (!done) openDialog(tab, { kind: 'confirm', title: '¿Dejar la búsqueda?', body: 'Se borra su carpeta y las marcas que llevas. Tu rama y tus archivos no se tocan.', confirm: 'Dejarla', back: { kind: 'bisect' }, run: () => end(true) }); else if (state.edited > 0) openDialog(tab, { kind: 'confirm', danger: true, title: '¿Borrar la carpeta de la búsqueda?', body: `Has cambiado a mano ${plural(state.edited, 'archivo', 'archivos')} en ella, y se perderían.`, confirm: 'Borrarla', back: { kind: 'bisect' }, run: () => end(true) }); else end(false) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) closeDialog(tab) }} onEscape={(e) => { if (running) e.preventDefault() }} className="w-[min(760px,calc(100vw-48px))]" title="Buscar dónde se rompió" description={state.good && state.bad ? `Funcionaba en «${state.good.subject}» y falla en «${state.bad.subject}».` : undefined}
      footer={<><Button disabled={running || busy} onClick={finish}>{done ? 'Terminar y borrar su carpeta' : 'Dejar la búsqueda…'}</Button><span className="flex-1" />{state.log.length > 0 && !done && <Button variant="ghost" disabled={running || busy} onClick={() => change('Deshaciendo', () => call('unmarkBisect', tab.context))}>Quitar la última marca</Button>}<Button variant={done ? 'primary' : 'secondary'} disabled={running} onClick={() => closeDialog(tab)}>{done ? 'Cerrar' : 'Seguir luego'}</Button></>}>
      {state.missing ? <Warn>La carpeta de la búsqueda ya no está en el disco. Termínala para que Git la olvide.</Warn> : state.culprit ? <Culprit commit={state.culprit} /> : state.suspects.length > 0 ? <>
        <p className="mb-2 text-pretty">No se puede afinar más: los que quedan no se han podido probar. Es uno de estos.</p><ul aria-label="Commits sospechosos" className="rounded-md border bg-base py-1">{state.suspects.map((c) => <li key={c.oid}><button type="button" onClick={() => goToCommit(tab, c.oid)} className="row-item h-7 w-full gap-2 px-2.5 text-left"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="truncate">{c.subject}</span></button></li>)}</ul>
      </> : state.current && <>
        <section aria-label="Lo que toca probar" className="rounded-md border border-accent/60 bg-accent/8 px-3.5 py-3">
          <p className="text-[12px] text-fg-2" role="status">Prueba esta versión. {state.steps > 1 ? `Quedan ${plural(state.left, 'commit sospechoso', 'commits sospechosos')}: unas ${state.steps} pruebas más.` : 'Con esta se sabe.'}</p>
          <p className="mt-0.5 font-semibold">{state.current.subject || 'Sin asunto'}</p>
          <p className="text-[12px] text-fg-3"><span className="code">{shortOid(state.current.oid)}</span> {state.current.author}, {formatFull(state.current.time)}</p>
          <p className="code mt-2 truncate text-left text-[11.5px] text-fg-3" dir="rtl" title={state.path!}><bdi>{state.path}</bdi></p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Button disabled={running || busy} onClick={() => mark('good')}><CircleCheck size={14} className="text-add" /> Funciona</Button><Button disabled={running || busy} onClick={() => mark('bad')}><CircleX size={14} className="text-danger" /> Falla</Button><Button variant="ghost" disabled={running || busy} onClick={() => mark('skip')}>No se puede probar</Button>
            <span className="flex-1" /><Button size="sm" variant="ghost" disabled={running} onClick={() => void call('revealBisect', tab.context).catch((e: unknown) => report(tab, e))}><FolderOpen size={14} /> Mostrar</Button><Button size="sm" variant="ghost" disabled={running} onClick={() => void openWorktree(tab, state.path!)}>Abrir en una pestaña</Button>
          </div>
        </section>
        <Automatic state={state} running={running} onRunning={setRunning} onRun={(run, next) => { setRuns((r) => [...r, run]); onState(next) }} onError={setError} />
      </>}
      {error && <Failure error={error} />}
      {(state.log.length > 0 || runs.at(-1)?.verdict === 'stop') && <section aria-label="Lo probado" className="mt-4"><h3 className="mb-1 font-medium">Lo probado</h3><ul className="divide-y border-y">{state.log.map((l) => { const run = runs.find((r) => r.oid === l.oid && r.verdict === l.verdict); return <Tried key={l.oid} commit={l} verdict={l.verdict} run={run} /> })}{runs.at(-1)?.verdict === 'stop' && <Tried commit={{ ...runs.at(-1)!, author: '', time: 0 }} verdict="stop" run={runs.at(-1)} />}</ul></section>}
    </Dialog>
  )
}
function Tried({ commit, verdict, run }: { commit: BisectCommit; verdict: BisectRun['verdict']; run: BisectRun | undefined }) {
  return (
    <li className="py-1.5"><p className="flex items-center gap-2">{WORD[verdict].icon}<span className="code shrink-0 text-fg-3">{shortOid(commit.oid)}</span><span className="min-w-0 flex-1 truncate">{commit.subject}</span><span className="shrink-0 text-[12px] text-fg-2">{WORD[verdict].text}</span></p>
      {run && <details className="mt-0.5 pl-5.5 text-[12px]" open={verdict === 'stop'}><summary className="cursor-pointer text-pretty text-fg-3 hover:text-fg">{run.reason} En {Math.max(1, Math.round(run.ms / 1000))} s.</summary><pre tabIndex={0} className="code selectable mt-1 max-h-44 overflow-auto rounded-sm border bg-base p-2 whitespace-pre-wrap text-fg-2">{run.tail || 'Sin salida.'}</pre></details>}
    </li>
  )
}
function Culprit({ commit }: { commit: BisectCommit }) {
  const tab = useRepoTab()
  const { blocked, head } = useSnapshot()
  return (
    <section aria-label="Commit culpable" className="rounded-md border border-danger/45 bg-del-bg px-3.5 py-3">
      <p role="status" className="flex items-center gap-2 text-fg-2"><Crosshair size={15} className="text-danger" aria-hidden /> Aquí dejó de funcionar</p><p className="mt-1 text-[15px] font-semibold text-pretty">{commit.subject || 'Sin asunto'}</p><p className="text-[12px] text-fg-3"><span className="code">{shortOid(commit.oid)}</span> {commit.author}, {formatFull(commit.time)}</p>
      <div className="mt-3 flex gap-2"><Button size="sm" variant="primary" onClick={() => goToCommit(tab, commit.oid)}>Ver qué cambió</Button><Button size="sm" disabled={blocked !== null || head.kind !== 'branch'} onClick={() => openDialog(tab, { kind: 'revert', oid: commit.oid })}>Revertirlo…</Button></div>
    </section>
  )
}

/** Dejar que lo prueben las pruebas del proyecto. Es código del repositorio: se enseña la orden exacta y se pide permiso. */
function Automatic({ state, running, onRunning, onRun, onError }: { state: BisectState; running: boolean; onRunning: (on: boolean) => void; onRun: (run: BisectRun, next: BisectState) => void; onError: (e: ErrorInfo | null) => void }) {
  const tab = useRepoTab()
  const [open, setOpen] = useKept('bisect:auto', false)
  const [test, setTest] = useKept<BisectTest>('bisect:test', () => ({ tool: state.tools[0] ?? 'maven', filter: '', folder: '' }))
  const [answer, setAnswer] = useState<{ key: string; command: BisectCommand | null; error: ErrorInfo | null } | null>(null)
  const [agreed, setAgreed] = useState<string | null>(null)
  const alive = useRef(true)
  const op = useRef<string | null>(null)
  const key = JSON.stringify(test)
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (op.current) void call('cancelOperation', op.current).catch(() => undefined) } }, [])
  useEffect(() => {
    if (!open || running) return
    const timer = setTimeout(() => { call('bisectCommand', tab.context, test).then((command) => setAnswer({ key, command, error: null }), (e: unknown) => setAnswer({ key, command: null, error: toInfo(e) })) }, 200)
    return () => clearTimeout(timer)
    // La orden solo depende de lo elegido: no hay que volver a pedirla en cada paso.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, open, key])
  const { command, error } = answer?.key === key ? answer : { command: null, error: null }
  const allowed = command !== null && agreed === key
  const set = (patch: Partial<BisectTest>): void => { setTest((t) => ({ ...t, ...patch })); setAgreed(null) }
  const go = async (): Promise<void> => {
    onError(null); onRunning(true)
    try {
      for (;;) {
        op.current = crypto.randomUUID()
        const { run, state: next } = await call('testBisect', tab.context, command!.approval!, op.current)
        if (!alive.current) return
        onRun(run, next)
        if (run.verdict === 'stop' || next.culprit || next.suspects.length > 0) return
      }
    } catch (e) { const info = toInfo(e); if (alive.current && info.code !== 'CANCELLED') onError(info) } finally { op.current = null; if (alive.current) onRunning(false) }
  }
  return (
    <details className="mt-4" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Que lo prueben las pruebas del proyecto</summary>
      <div className="mt-2.5">
        {state.tools.length === 0 && <p className="mb-2 text-pretty text-fg-3">No se ve un proyecto de Maven ni de .NET en la raíz. Si está en una subcarpeta, indícala.</p>}
        <div className="grid grid-cols-3 gap-3"><Field label="Con">{(p) => <Select {...p} className="w-full" value={test.tool} disabled={running} onChange={(e) => set({ tool: e.target.value as BisectTest['tool'] })}><option value="maven">Maven</option><option value="dotnet">.NET</option></Select>}</Field><Field label="Solo estas pruebas">{(p) => <Input {...p} value={test.filter} disabled={running} onChange={(e) => set({ filter: e.target.value })} maxLength={500} className="code" placeholder={test.tool === 'maven' ? 'PrecioTest#conIva' : 'PrecioTests'} />}</Field><Field label="Subcarpeta">{(p) => <Input {...p} value={test.folder} disabled={running} onChange={(e) => set({ folder: e.target.value })} maxLength={4096} className="code" placeholder="La raíz" />}</Field></div>
        {command && <><p className="text-[12px] text-fg-3">Se ejecutará en cada versión, dentro de la carpeta de la búsqueda:</p><pre tabIndex={0} aria-label="Orden que se ejecutará" className="code selectable mt-1 overflow-x-auto rounded-md border bg-base px-2.5 py-1.5"><span className="text-fg-3">{visibleName(command.folder)}</span>{'\n'}{command.shown}</pre></>}
        {command?.missing && <Warn>{command.missing}</Warn>}
        {error && <Failure error={error} />}
        {command && !command.missing && <label className={cn('mt-2.5 flex items-start gap-2.5', running && 'opacity-60')}><Checkbox label="Permitir ejecutar esta orden" className="mt-0.5" checked={allowed} disabled={running} onChange={(on) => setAgreed(on ? key : null)} /><span>Permitir ejecutar esta orden<span className="block text-[12px] text-pretty text-fg-3">Compila y ejecuta código de este repositorio con tus permisos, igual que si la escribieras tú. Hazlo solo si te fías de él.</span></span></label>}
        <div className="mt-3 flex items-center gap-3">{running ? <><Button onClick={() => { if (op.current) void call('cancelOperation', op.current) }}>Parar</Button><p role="status" className="flex min-w-0 items-center gap-2 text-fg-2"><ThreadProgress percent={null} /><span className="truncate">Probando «{state.current?.subject}»…</span></p></> : <Button variant="primary" disabled={!allowed || !command?.approval} onClick={() => void go()}><Check size={14} /> Probar hasta encontrarlo</Button>}</div>
      </div>
    </details>
  )
}
