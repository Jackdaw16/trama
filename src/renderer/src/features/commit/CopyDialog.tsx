import { ArrowDown, ArrowUp, Check, GitMerge } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Choice, Failure } from '@/features/commit/parts'
import { Stop, Warn } from '@/features/compare/MergeDialog'
import { FilesPane } from '@/features/diff/FilesPane'
import { useReview } from '@/features/workspace/BranchDialogs'
import { Outlook } from '@/features/compare/Outlook'
import { call, toInfo } from '@/lib/api'
import { copyOutlook } from '@/lib/outlook'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, plural, shortOid, visibleName } from '@/lib/utils'
import { COPYING, confirmCopy } from '@/state/parts'
import { closeDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import type { CopyCommit, CopyPlan, CopyTarget } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'

const NEW = 'new'
const STATUS: Record<CopyCommit['status'], [text: string, tone: string]> = { clean: ['encaja', 'text-add'], conflict: ['choca', 'text-warn'], empty: ['ya está, se salta', 'text-fg-3'], unknown: ['depende del anterior', 'text-fg-3'] }

/** Copiar commits a otra rama, o moverlos si son los últimos de esta y nadie más los tiene. */
export function CopyDialog({ oids }: { oids: string[] }) {
  const tab = useRepoTab()
  const { branches, remoteBranches, head, counts } = useSnapshot()
  const busy = useTab((s) => s.busy)
  const running = busy === COPYING
  const here = head.kind === 'branch' ? head.ref : null
  const key = [...oids].sort().join()
  const [order, setOrder] = useKept<string[]>(`dialog:copy:order:${key}`, oids)
  const [move, setMove] = useKept<boolean>(`dialog:copy:move:${key}`, false)
  // Copiar lo que ya está en la rama activa a ella misma no tiene sentido: se propone otra, o una nueva.
  const [target, setTarget] = useKept<string>(`dialog:copy:target:${key}`, NEW)
  const [name, setName] = useKept(`dialog:copy:name:${key}`, '')
  const [start, setStart] = useKept<string>(`dialog:copy:start:${key}`, '')
  const [note, setNote] = useKept(`dialog:copy:note:${key}`, false)
  const last = order.at(-1)!
  const fresh = target === NEW || !branches.some((b) => b.ref === target)
  const to = useMemo<CopyTarget>(() => (fresh ? { kind: 'new', name: name.trim(), start: move || start === '' ? last : start } : { kind: 'branch', ref: target }), [fresh, name, start, last, target, move])
  // El nombre no cambia nada de lo que se calcula: no se vuelve a mirar en cada tecla, solo al confirmar.
  const { plan: ready, shown: plan, error, stale, finish } = useReview<CopyPlan>(() => call('planCopy', tab.context, order, to, move), [order.join(), fresh ? `n:${to.kind === 'new' ? to.start : ''}` : target, move], COPYING)
  const slow = useDelayed(!plan && !error, 250)
  const conflicts = plan?.commits.filter((c) => c.status === 'conflict') ?? []
  const where = fresh ? name.trim() || 'la rama nueva' : target.slice(11)
  const allowed = plan?.move.reason === null
  const nameless = fresh && name.trim() === ''
  const wrong = error && fresh && (error.code === 'INVALID_REF_NAME' || error.code === 'REF_EXISTS') ? error.message : null
  const shift = (at: number, by: 1 | -1): void => setOrder((list) => { const next = [...list]; const [c] = next.splice(at, 1); next.splice(at + by, 0, c!); return next })
  const submit = async (): Promise<void> => {
    if (!ready || nameless || busy) return
    // El plan se hizo sin el nombre definitivo: se pide otra vez con él justo antes de confirmar.
    try {
      const final = fresh ? await call('planCopy', tab.context, order, to, move) : ready
      if (final.planId) finish(await confirmCopy(tab, final, note))
      else finish({ stale: 'Algo ha cambiado. Revísalo otra vez.' })
    } catch (e) { finish({ error: toInfo(e) }) }
  }
  const commits = order.map((oid) => plan?.commits.find((c) => c.oid === oid) ?? { oid, subject: '', author: '', time: 0, status: 'unknown' as const, paths: [] })
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) closeDialog(tab) }} onEscape={(e) => { if (running) e.preventDefault() }} className="h-[min(86vh,680px)] w-[min(1040px,calc(100vw-48px))]" title={`Llevar ${plural(oids.length, 'commit', 'commits')} a otra rama`}
      footer={<>
        <p className="mr-auto min-w-0 truncate text-[12px] text-fg-3">{nameless ? 'Escribe el nombre de la rama nueva.' : plan && plan.stops.length > 0 ? 'Arregla antes lo que se indica.' : `Al acabar estarás en ${where}. No se publica nada.`}</p>
        <Button disabled={running} onClick={() => closeDialog(tab)}>Cancelar</Button>
        <Button variant="primary" disabled={!ready || ready.stops.length > 0 || nameless || busy !== null} loading={running} onClick={() => void submit()}><span className="max-w-80 truncate">{move ? 'Mover' : plan?.same ? 'Crear' : conflicts.length > 0 ? 'Empezar a copiar' : 'Copiar'}{plan?.same && !move ? ` ${where}` : ` a ${where}`}</span></Button>
      </>}>
      <div className="grid h-full min-h-0 grid-cols-[minmax(310px,2fr)_minmax(0,3fr)] gap-5">
        <div className="min-h-0 overflow-y-auto pr-1 pb-1">
          <div role="radiogroup" aria-label="Qué se hace" className="space-y-1.5">
            <Choice value={false} checked={!move} disabled={running} onChange={setMove} title="Copiar" note="Los originales se quedan donde están." />
            <Choice value checked={move} disabled={running || (!allowed && !move)} onChange={setMove} title={plan?.move.from ? `Mover desde ${plan.move.from}` : 'Mover'} note={plan?.move.reason ?? 'Llegan primero al destino y, comprobado eso, se retiran de aquí. La punta anterior se conserva.'} />
          </div>
          {plan?.move.guarded && <p className="mt-1.5 text-[12px] text-pretty text-fg-3">Puedes crear la rama con ellos dejando la original como está.</p>}
          <div className="mt-3.5"><Field label="Destino">{(p) => <Select {...p} className="w-full" value={fresh ? NEW : target} disabled={running} onChange={(e) => setTarget(e.target.value)}><option value={NEW}>Una rama nueva</option>{branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}{b.ref === here ? ' (activa)' : ''}</option>)}</Select>}</Field></div>
          {fresh && <>
            <Field label="Nombre" error={wrong ?? undefined}>{(p) => <Input {...p} autoFocus value={name} disabled={running} onChange={(e) => setName(e.target.value.replace(/ /g, '-'))} placeholder="feat/nombre-corto" />}</Field>
            {!move && <Field label="Nace en">{(p) => <Select {...p} className="w-full" value={start} disabled={running} onChange={(e) => setStart(e.target.value)}><option value="">El último de estos commits, con todo lo anterior</option>{[...branches.map((b) => [b.ref, b.name] as const), ...remoteBranches.map((b) => [b.ref, `${b.remote}/${b.name}`] as const)].map(([ref, label]) => <option key={ref} value={ref}>{label}</option>)}</Select>}</Field>}
          </>}
          <h3 className="mb-1 font-medium">{order.length > 1 && !plan?.same ? 'Se aplican en este orden' : 'Commits'}</h3>
          <ol aria-label="Commits que se llevan" className="divide-y border-y">{commits.map((c, i) => (
            <li key={c.oid} className="flex items-center gap-2 py-1">
              <div className="min-w-0 flex-1"><p className="truncate" title={c.subject}><span className="code text-fg-3">{shortOid(c.oid)}</span> {c.subject || 'Sin asunto'}</p>{plan && !plan.same && <p className={cn('text-[12px]', STATUS[c.status][1])}>{STATUS[c.status][0]}{c.paths.length > 0 && <span className="text-fg-2"> en {c.paths.slice(0, 3).map(visibleName).join(', ')}{c.paths.length > 3 ? ` y ${c.paths.length - 3} más` : ''}</span>}</p>}</div>
              {order.length > 1 && !move && <span className="flex shrink-0"><Button variant="ghost" size="icon-sm" aria-label={`Subir ${shortOid(c.oid)}`} disabled={i === 0 || running} onClick={() => shift(i, -1)}><ArrowUp size={13} /></Button><Button variant="ghost" size="icon-sm" aria-label={`Bajar ${shortOid(c.oid)}`} disabled={i === order.length - 1 || running} onClick={() => shift(i, 1)}><ArrowDown size={13} /></Button></span>}
            </li>
          ))}</ol>
          {slow && <p role="status" className="mt-3 flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Revisando…</p>}
          {plan && plan.stops.length === 0 && <div role="status" className="mt-3 flex gap-2.5">{conflicts.length > 0 ? <GitMerge size={17} className="mt-0.5 shrink-0 text-warn" aria-hidden /> : <Check size={17} className="mt-0.5 shrink-0 text-add" aria-hidden />}<p className="min-w-0 text-pretty text-fg-2">{plan.same ? `Son los mismos commits: ${where} nace en el último, con todo lo anterior. No se copia nada${move ? ', y lo que tengas sin confirmar viene contigo' : ''}.` : conflicts.length > 0 ? 'Se detendrá en el que choca. Lo resuelves en Cambios, y ahí mismo continúas, lo omites o abortas.' : 'Encajan sin conflictos.'}</p></div>}
          {plan && <Outlook of={copyOutlook(plan, move, where, counts)}><p className="code selectable mt-1 break-all">{plan.same ? `git branch ${fresh ? where : target.slice(11)} ${shortOid(last)}` : `git cherry-pick${note ? ' -x' : ''} ${order.slice(0, 4).map(shortOid).join(' ')}${order.length > 4 ? ' …' : ''}`}</p></Outlook>}
          {plan?.stops.filter((s) => s.code !== 'move').map((s) => <Stop key={s.code} stop={s} back={{ kind: 'copy', oids }} />)}
          {plan?.notes.map((n) => <Warn key={n}>{n}</Warn>)}
          {stale && <div role="alert"><Warn>{stale}</Warn></div>}
          {error && !wrong && <Failure error={error} />}
          {plan && !plan.same && <label className="mt-3 flex items-start gap-2.5"><Checkbox label="Anotar de dónde vienen" className="mt-0.5" checked={note} disabled={running} onChange={setNote} /><span>Anotar de dónde vienen<span className="block text-[12px] text-pretty text-fg-3">Añade al mensaje el identificador del original. Solo sirve si quien lo lea puede verlo.</span></span></label>}
        </div>
        <FilesPane label="Cómo quedará el destino" name="Archivos que cambian" kept={`dialog:copy:${key}`} files={plan?.files?.files ?? null} truncated={plan?.files?.truncated ?? false} token={`${plan?.target.oid}:${order.join()}`} load={(path) => call('readCopyDiff', tab.context, path)}>
          {plan?.same ? 'La rama nueva tendrá exactamente estos commits, así que no hay nada nuevo que enseñar.' : conflicts.length > 0 ? 'Con un conflicto de por medio, el resultado depende de cómo lo resuelvas.' : 'Calculando cómo quedaría…'}
        </FilesPane>
      </div>
    </Dialog>
  )
}
