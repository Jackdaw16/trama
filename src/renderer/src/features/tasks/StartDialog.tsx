import { Check, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, operationId, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { cn, plural, shortOid } from '@/lib/utils'
import { act } from '@/state/app'
import { applyChange, findTask, loadDetail, providerName } from '@/state/tasks'
import { closeDialog, findTab, useRepoTab, useShell, useTab } from '@/state/store'
import type { AiState, RepoSnapshot, StartPlan, StartTarget, TaskDetail, TaskLink } from '../../../../shared/types'
import { Warn } from '../compare/MergeDialog'

interface Choice { on: boolean; mode: 'create' | 'link'; base: string; name: string; edited: boolean; switchTo: boolean }
type Outcome = { done: TaskLink } | { error: string; detail?: string | undefined }
const MAIN = ['main', 'master', 'develop', 'desarrollo', 'trunk']

/** La base es de cada repositorio: la última que se usó en él con una tarea, y si no, su rama principal. */
function baseFor(s: RepoSnapshot, last: string | null | undefined): string {
  const found = s.branches.find((b) => b.name === last) ?? MAIN.map((m) => s.branches.find((b) => b.name === m)).find(Boolean)
  return found?.ref ?? (s.head.kind === 'branch' ? s.head.ref : (s.branches[0]?.ref ?? s.remoteBranches[0]?.ref ?? ''))
}

/**
 * Empezar una tarea en uno o varios repositorios. Cada rama se revisa y se crea por separado: lo que falla en uno no
 * deshace lo hecho en otro. Asignar y cambiar el estado son otras dos decisiones, con su propio botón.
 */
export function StartDialog({ task }: { task: string }) {
  const tab = useRepoTab()
  const setup = useTab((s) => s.tasks.setup)
  useTab((s) => s.snapshot.generation)
  const tabs = useShell((s) => s.tabs)
  const [row] = useState(() => findTask(tab, task))
  const repos = (setup?.space.repos ?? []).filter((r) => r.member || r.current)
  const open = [tab, ...tabs.filter((t) => t !== tab && repos.some((r) => r.path === t.path))]
  const closed = repos.filter((r) => !open.some((t) => t.path === r.path))
  const [last] = useState(() => new Map((tab.state.tasks.list?.rows ?? []).flatMap((r) => r.links).filter((l) => l.base && l.repoId).sort((a, b) => a.createdAt - b.createdAt).map((l) => [l.repoId!, l.base])))
  const [choices, setChoices] = useKept<Record<string, Choice>>(`dialog:start:${task}`, {})
  const [idea, setIdea] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [thinking, setThinking] = useState<string | null>(null)
  const [ai, setAi] = useState<AiState | null>(null)
  const [plan, setPlan] = useState<{ of: string; data: StartPlan } | null>(null)
  const [results, setResults] = useState<Record<string, Outcome>>({})
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const turn = useRef(0)

  useEffect(() => {
    let live = true
    call('suggestBranch', task, false, operationId('nombre')).then((i) => { if (live) setIdea(i.name) }, (e: unknown) => { if (live) { setIdea(''); setFailure(toInfo(e).message) } })
    call('aiState', tab.id).then((s) => { if (live) setAi(s) }, () => undefined)
    return () => { live = false }
  }, [task, tab])
  const thinkingRef = useRef<string | null>(null)
  useEffect(() => () => { if (thinkingRef.current) void call('cancelOperation', thinkingRef.current).catch(() => undefined) }, [])

  const choiceOf = (id: string): Choice => {
    const snapshot = findTab(id)!.state.snapshot
    return choices[id] ?? { on: id === tab.id, mode: 'create', base: baseFor(snapshot, last.get(id)), name: idea ?? '', edited: false, switchTo: snapshot.files.length === 0 && id === tab.id }
  }
  const set = (id: string, patch: Partial<Choice>): void => setChoices((all) => ({ ...all, [id]: { ...choiceOf(id), ...patch } }))
  const nameOf = (c: Choice): string => (c.edited || c.mode === 'link' ? c.name : (idea ?? ''))
  const done = (id: string): boolean => { const r = results[id]; return r !== undefined && 'done' in r }
  const targets: StartTarget[] = open.map((t) => ({ t, c: choiceOf(t.id) })).filter(({ t, c }) => c.on && !done(t.id)).map(({ t, c }) => ({ repoId: t.id, mode: c.mode, base: c.mode === 'create' ? c.base || null : null, name: nameOf(c), switchTo: c.mode === 'create' && c.switchTo }))
  const key = JSON.stringify(targets)
  const ready = idea !== null && targets.length > 0 && targets.every((t) => t.name !== '')
  // La revisión acompaña a lo que se escribe. Mientras se crea no se mueve: cada paso usa la suya.
  useEffect(() => {
    if (!ready || running || plan?.of === key) return
    const mine = ++turn.current
    const timer = setTimeout(() => { call('planStart', task, JSON.parse(key) as StartTarget[]).then((data) => { if (turn.current === mine) { setPlan({ of: key, data }); setFailure(null) } }, (e: unknown) => { if (turn.current === mine) setFailure(toInfo(e).message) }) }, 200)
    return () => clearTimeout(timer)
  }, [key, ready, running, task, plan])
  const current = plan?.of === key ? plan.data : null
  const steps = useMemo(() => new Map(current?.steps.map((s) => [s.repoId, s])), [current])
  const can = current !== null && current.steps.every((s) => s.problem === null)

  const suggest = async (): Promise<void> => {
    const op = operationId('nombre-ia'); thinkingRef.current = op; setThinking(op); setNote(null)
    try { const i = await call('suggestBranch', task, true, op); setIdea(i.name); setNote(i.note) } catch (e) { const info = toInfo(e); if (info.code !== 'CANCELLED') setNote(info.message) } finally { thinkingRef.current = null; setThinking(null) }
  }
  const run = async (): Promise<void> => {
    if (!current || running) return
    setRunning(true)
    for (const step of current.steps) {
      const owner = findTab(step.repoId)
      let outcome: Outcome
      try {
        if (!owner) throw new Error()
        // `act` cuenta los fallos en su pestaña. Aquí se enseñan junto al repositorio, y los demás siguen.
        let failed: unknown = null
        const link = await act(owner, 'Creando rama', () => call('confirmStart', current.planId, step.repoId).catch((e: unknown) => { failed = e; return null }))
        if (link) outcome = { done: link }
        else { const info = failed ? toInfo(failed) : null; outcome = { error: info?.message ?? 'Hay otra escritura en marcha en ese repositorio.', detail: info?.detail } }
      } catch { outcome = { error: 'Ese repositorio ya no está abierto.' } }
      setResults((r) => ({ ...r, [step.repoId]: outcome }))
      if ('done' in outcome) attach(outcome.done)
    }
    setRunning(false)
  }
  const attach = (link: TaskLink): void => {
    const change = <R extends { key: string; links: TaskLink[] }>(r: R): R => (r.key === task ? { ...r, links: [...r.links.filter((l) => l.id !== link.id), link] } : r)
    tab.set((s) => ({ tasks: { ...s.tasks, list: s.tasks.list && { ...s.tasks.list, rows: s.tasks.list.rows.map(change) }, detail: s.tasks.detail && { ...s.tasks.detail, row: change(s.tasks.detail.row) } } }))
  }
  const made = Object.values(results).filter((r) => 'done' in r).length
  const failed = Object.values(results).some((r) => 'error' in r)
  const verb = targets.every((t) => t.mode === 'link') ? 'Vincular' : targets.some((t) => t.mode === 'link') ? 'Crear y vincular' : 'Crear'
  if (!row) return null
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) closeDialog(tab) }} className="w-[min(720px,calc(100vw-48px))]" title={`Empezar ${row.ref}`} description={row.title}
      footer={<><Button disabled={running} onClick={() => closeDialog(tab)}>{made > 0 ? 'Cerrar' : 'Cancelar'}</Button>{(targets.length > 0 || made === 0) && <Button variant="primary" loading={running} disabled={!can || running} onClick={() => void run()}>{failed ? `Reintentar ${plural(targets.length, 'pendiente', 'pendientes')}` : `${verb} ${targets.length === 1 ? 'la rama' : `${targets.length} ramas`}`}</Button>}</>}>
      <div className="flex items-center gap-2">
        <h3 className="font-medium">Ramas</h3><span className="min-w-0 flex-1 truncate text-[12px] text-fg-3">Se crean en este equipo. No se publica nada.</span>
        {ai?.local && <Button size="sm" loading={thinking !== null} disabled={running || idea === null} title="Lee solo el título, en este equipo" onClick={() => (thinking ? void call('cancelOperation', thinking).catch(() => undefined) : void suggest())}>{thinking ? 'Cancelar' : <><Sparkles size={13} /> Acortar con el modelo local</>}</Button>}
      </div>
      {note && <p role="status" className="mt-1 text-[12px] text-pretty text-fg-2">{note}</p>}
      <ul className="mt-2 space-y-2" data-busy={running || (ready && !current && !failure) ? 'plan' : undefined}>
        {open.map((t) => {
          const { snapshot } = t.state
          const c = choiceOf(t.id)
          const step = steps.get(t.id)
          const result = results[t.id]
          const finished = result && 'done' in result ? result.done : null
          const off = running || finished !== null
          return (
            <li key={t.id} className={cn('rounded-md border px-3 py-2.5', c.on && !finished && 'border-line-strong bg-base')}>
              <div className="flex items-center gap-2.5">
                {finished ? <Check size={16} className="shrink-0 text-add" aria-hidden /> : <Checkbox label={`Rama en ${snapshot.name}`} checked={c.on} disabled={off} onChange={(on) => set(t.id, { on })} />}
                <span className="min-w-0 truncate font-semibold">{snapshot.name}</span>
                {finished ? <span className="min-w-0 truncate text-fg-2">{finished.branch}{c.mode === 'create' ? ', creada' : ', vinculada'}</span> : c.on && <Select aria-label={`Qué hacer en ${snapshot.name}`} className="ml-auto h-6.5 text-[12px]" value={c.mode} disabled={off} onChange={(e) => { const mode = e.target.value as Choice['mode']; set(t.id, mode === 'link' ? { mode, name: (snapshot.head.kind === 'branch' ? snapshot.head.branch : snapshot.branches[0]?.name) ?? '' } : { mode, edited: false }) }}><option value="create">Crear una rama</option><option value="link">Vincular una que ya existe</option></Select>}
              </div>
              {c.on && !finished && (c.mode === 'create' ? (
                <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 pl-6.5">
                  <label htmlFor={`base-${t.id}`} className="text-fg-3">Desde</label>
                  <Select id={`base-${t.id}`} value={c.base} disabled={off} onChange={(e) => set(t.id, { base: e.target.value })}>{!c.base && <option value="">Sin ramas</option>}<optgroup label="Ramas">{snapshot.branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}</option>)}</optgroup>{snapshot.remoteBranches.length > 0 && <optgroup label="Remotas, según el último Fetch">{snapshot.remoteBranches.map((b) => <option key={b.ref} value={b.ref}>{b.remote}/{b.name}</option>)}</optgroup>}</Select>
                  <label htmlFor={`name-${t.id}`} className="text-fg-3">Nombre</label>
                  <Input id={`name-${t.id}`} value={nameOf(c)} disabled={off} maxLength={250} aria-invalid={step?.problem ? true : undefined} aria-describedby={`plan-${t.id}`} onChange={(e) => set(t.id, { name: e.target.value.replace(/ /g, '-'), edited: true })} />
                  <span /><label className="flex w-fit items-center gap-2"><Checkbox label={`Cambiar a ella en ${snapshot.name}`} checked={c.switchTo} disabled={off} onChange={(switchTo) => set(t.id, { switchTo })} /> Cambiar a ella</label>
                </div>
              ) : <div className="mt-2 pl-6.5"><Select aria-label={`Rama de ${snapshot.name}`} value={c.name} disabled={off} onChange={(e) => set(t.id, { name: e.target.value })}>{snapshot.branches.map((b) => <option key={b.ref} value={b.name}>{b.name}</option>)}</Select></div>)}
              {c.on && !finished && step && (
                <div id={`plan-${t.id}`} className="mt-1.5 pl-6.5 text-[12px]">
                  {step.problem ? <Warn>{step.problem}</Warn> : <p className="text-pretty text-fg-2">{step.mode === 'link' ? `Se vinculará ${step.branch}, tal como está.` : <>Nacerá en <span className="code">{shortOid(step.baseOid ?? '')}</span>, la punta de {step.base}{step.switchTo ? ', y cambiarás a ella.' : '. Seguirás en la rama en la que estás.'}</>}</p>}
                  {step.notes.map((n) => <p key={n} className="mt-0.5 text-pretty text-fg-3">{n}</p>)}
                </div>
              )}
              {result && 'error' in result && <div role="alert" className="pl-6.5"><Warn><p>{result.error}</p>{result.detail && <pre className="code selectable mt-1 max-h-20 overflow-auto whitespace-pre-wrap text-fg-2">{result.detail}</pre>}</Warn></div>}
            </li>
          )
        })}
      </ul>
      {closed.length > 0 && <p className="mt-2 text-[12px] text-pretty text-fg-3">{closed.map((r) => r.name).join(', ')}: {closed.length === 1 ? 'no está abierto. Ábrelo' : 'no están abiertos. Ábrelos'} para crear ahí su rama.</p>}
      {failure && <div role="alert"><Warn>{failure}</Warn></div>}
      <Remote task={task} disabled={running} />
    </Dialog>
  )
}

/** Lo que se escribe en el proveedor. Cada cosa dice de qué a qué, y se confirma con su botón. */
function Remote({ task, disabled }: { task: string; disabled: boolean }) {
  const tab = useRepoTab()
  const detail = useTab((s): TaskDetail | null => (s.tasks.detail?.row.key === task ? s.tasks.detail : null))
  const error = useTab((s) => s.tasks.detailError)
  const writing = useTab((s) => s.tasks.writing !== null)
  const [to, setTo] = useState('')
  useEffect(() => { if (!detail) void loadDetail(tab) }, [tab, detail])
  if (!detail) return <p role="status" className="mt-4 border-t pt-3 text-fg-3">{error ? 'No se ha podido leer la tarea: asígnatela o cambia su estado más tarde.' : 'Leyendo la tarea…'}</p>
  const { row, can, moves } = detail
  const next = moves.includes(to) ? to : (moves[0] ?? '')
  const off = disabled || writing
  return (
    <section aria-label={`En ${providerName(row)}`} className="mt-4 border-t pt-3">
      <h3 className="font-medium">En {providerName(row)}</h3><p className="text-[12px] text-fg-3">Aparte de las ramas, y solo si quieres.</p>
      <div className="mt-2 flex items-center gap-3"><p className="min-w-0 flex-1 text-pretty">{row.mine === true ? 'La tienes asignada.' : <>La tiene <b className="font-semibold">{row.people.join(', ') || 'nadie'}</b>. Pasaría a tu nombre.</>}</p>{row.mine !== true && <Button size="sm" disabled={off || !can.assign} onClick={() => void applyChange(tab, detail, { kind: 'assign', me: true })}>Asignármela</Button>}</div>
      {can.move && moves.length > 0 && <div className="mt-2 flex items-center gap-3"><p className="flex min-w-0 flex-1 flex-wrap items-center gap-2">Está en <b className="font-semibold">{row.state}</b> y pasaría a <Select aria-label="Estado nuevo" className="h-6.5 text-[12px]" value={next} disabled={off} onChange={(e) => setTo(e.target.value)}>{moves.map((m) => <option key={m} value={m}>{m}</option>)}</Select></p><Button size="sm" disabled={off} onClick={() => void applyChange(tab, detail, { kind: 'move', state: next })}>Cambiar estado</Button></div>}
    </section>
  )
}
