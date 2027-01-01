import { ChevronRight, Copy } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { useReview } from '@/features/workspace/BranchDialogs'
import { call, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { cn, formatNumber, plural, shortOid, visibleName } from '@/lib/utils'
import { act, runTransport } from '@/state/app'
import { copyCommand } from '@/state/refs'
import { closeDialog, notify, useRepoTab, useSnapshot, useTab, type InsideView } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { LfsReport, SparsePlan, SparseState, SubmoduleInfo } from '../../../../shared/types'

/** Lo que no viene con un Pull normal: otros repositorios dentro de este, archivos grandes y qué carpetas están en el disco. */
export function InsideDialog({ view }: { view: InsideView }) {
  const tab = useRepoTab()
  const [at, setAt] = useKept<InsideView>('dialog:inside:view', view)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(80vh,640px)] w-[min(760px,calc(100vw-48px))]" title="Contenido del repositorio" footer={<Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button>}>
      <Segmented label="Qué se ve" value={at} onChange={setAt} options={[{ value: 'submodules', label: 'Submódulos' }, { value: 'lfs', label: 'Archivos grandes' }, { value: 'folders', label: 'Carpetas en el disco' }]} />
      <div className="mt-4">{at === 'submodules' ? <Submodules /> : at === 'lfs' ? <Lfs /> : <Folders />}</div>
    </Dialog>
  )
}
function useRead<T>(load: () => Promise<T>): { data: T | null; error: ErrorInfo | null; put: (data: T) => void; fail: (e: ErrorInfo | null) => void; slow: boolean } {
  const { generation } = useSnapshot()
  const busy = useTab((s) => s.busy !== null || s.transport !== null)
  const [data, put] = useState<T | null>(null)
  const [error, fail] = useState<ErrorInfo | null>(null)
  useEffect(() => {
    if (busy) return
    let live = true
    load().then((d) => { if (live) put(d) }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'STALE_STATE') fail(info) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generation, busy])
  return { data, error, put, fail, slow: useDelayed(!data && !error, 250) }
}
const size = (n: number): string => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${formatNumber(Math.round(n / 102.4) / 10)} KiB` : n < 1073741824 ? `${formatNumber(Math.round(n / 104857.6) / 10)} MiB` : `${formatNumber(Math.round(n / 107374182.4) / 10)} GiB`)
const Quiet = ({ children }: { children: ReactNode }) => <p className="text-pretty text-fg-3">{children}</p>

function where(s: SubmoduleInfo): { text: string; tone: string } {
  if (s.trouble) return { text: s.trouble, tone: 'text-warn' }
  if (s.actual === null) return { text: 'Sin traer: su carpeta está vacía.', tone: 'text-fg-2' }
  if (s.actual === s.expected) return { text: `En el commit que se espera${s.branch ? `, en ${s.branch}` : ''}.`, tone: 'text-fg-2' }
  if (s.ahead === null) return { text: `Está en ${shortOid(s.actual)}, y el que se espera todavía no se ha traído.`, tone: 'text-warn' }
  return { text: `Está en ${shortOid(s.actual)}: ${[s.ahead > 0 && `${plural(s.ahead, 'commit', 'commits')} por delante`, s.behind! > 0 && `${s.behind} por detrás`].filter(Boolean).join(' y ')} del que se espera.`, tone: 'text-warn' }
}
function Submodules() {
  const tab = useRepoTab()
  const { blocked } = useSnapshot()
  const transport = useTab((s) => s.transport)
  const { data: list, error, fail, slow } = useRead<SubmoduleInfo[]>(() => call('submodules', tab.context))
  const bring = async (s: SubmoduleInfo): Promise<void> => { fail(null); try { const now = await runTransport(tab, 'fetch', `Trayendo ${s.path}`, (id) => call('updateSubmodule', tab.context, s.path, id)); if (now) notify(tab, { tone: 'ok', title: `${s.path} está en el commit que se espera` }) } catch (e) { fail(toInfo(e)) } }
  return (
    <>
      <Quiet>Son otros repositorios dentro de este. Cada uno tiene que estar en un commit concreto, y Trama solo lo mueve si se lo pides y no se pierde nada.</Quiet>
      {slow && <p role="status" className="mt-3 text-fg-3">Mirando los submódulos…</p>}
      {list?.length === 0 && <p className="mt-3">Este repositorio no tiene ninguno.</p>}
      <ul aria-label="Submódulos" className="mt-3 divide-y border-y empty:border-0">{list?.map((s) => { const w = where(s); const stuck = s.changes > 0 ? `Tiene ${plural(s.changes, 'archivo', 'archivos')} sin confirmar: no se mueve.` : s.alone ? 'Tiene commits que no están en ninguna rama: no se mueve.' : null; return (
        <li key={s.path} className="flex items-start gap-3 py-2"><div className="min-w-0 flex-1"><p className="truncate font-medium" title={s.path}>{visibleName(s.path)}</p><p className="truncate text-[12px] text-fg-3" title={s.url ?? undefined}><span className="code">{shortOid(s.expected)}</span> {s.url}</p><p className={cn('text-[12px] text-pretty', w.tone)}>{w.text}</p>{stuck && <p className="text-[12px] text-pretty text-warn">{stuck} Ábrelo como repositorio y decide.</p>}</div>
          {!s.trouble && (s.actual !== s.expected) && <Button size="sm" disabled={blocked !== null || transport !== null || stuck !== null} loading={transport?.phase.startsWith(`Trayendo ${s.path}`) ?? false} onClick={() => void bring(s)}>{s.actual === null ? 'Traer' : 'Llevarlo al esperado'}</Button>}</li>
      ) })}</ul>
      {error && <Failure error={error} />}
    </>
  )
}

function Lfs() {
  const tab = useRepoTab()
  const transport = useTab((s) => s.transport)
  const { data, error, put, fail, slow } = useRead<LfsReport>(() => call('lfs', tab.context))
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const pull = async (paths: string[]): Promise<void> => { fail(null); try { const now = await runTransport(tab, 'fetch', 'Descargando archivos grandes', (id) => call('pullLfs', tab.context, paths, id)); if (now) { put(now); setPicked(new Set()); notify(tab, { tone: 'ok', title: 'Archivos grandes descargados' }) } } catch (e) { fail(toInfo(e)) } }
  const chosen = data?.pending.filter((p) => picked.has(p.path)) ?? []
  const command = data?.version ? (data.configured ? null : 'git lfs install') : null
  return (
    <>
      <Quiet>Con Git LFS, el repositorio guarda un puntero pequeño y el contenido se descarga aparte. Un archivo que sigue siendo un puntero no se puede abrir con su programa.</Quiet>
      {slow && <p role="status" className="mt-3 text-fg-3">Mirando los archivos…</p>}
      {data && data.patterns.length === 0 && <p className="mt-3">Este repositorio no usa Git LFS.</p>}
      {data && data.patterns.length > 0 && <>
        <p className="mt-3">{data.total === 0 ? 'Ningún archivo encaja todavía' : plural(data.total, 'archivo lo usa', 'archivos lo usan')}. <span className="text-fg-3">Encajan con {data.patterns.slice(0, 6).map((p, i) => <span key={p + String(i)}>{i > 0 && ', '}<span className="code">{p}</span></span>)}{data.patterns.length > 6 && ` y ${data.patterns.length - 6} más`}.</span></p>
        {!data.version && <Warn>Git LFS no está instalado en este equipo. Puedes seguir trabajando; lo único que no se puede es descargar ni publicar el contenido de estos archivos.</Warn>}
        {command && <><Warn>Git LFS está instalado, pero Git no lo está usando. Actívalo una vez en una terminal:</Warn><p className="mt-1.5 flex items-center gap-2"><code className="code rounded-sm border bg-base px-2 py-0.5">{command}</code><Button size="sm" variant="ghost" onClick={() => void copyCommand(tab, command)}><Copy size={13} /> Copiar</Button></p></>}
        {data.pending.length === 0 ? data.total > 0 && <p className="mt-3 text-fg-2">Todos están descargados.</p> : <>
          <div className="mt-4 mb-1 flex items-center gap-2"><h3 className="min-w-0 flex-1 font-medium">{plural(data.pending.length + data.more, 'sigue siendo un puntero', 'siguen siendo punteros')}</h3><Button size="sm" disabled={!data.version || !data.configured || transport !== null} loading={transport !== null} onClick={() => void pull(chosen.map((p) => p.path))}>{chosen.length > 0 ? `Descargar ${plural(chosen.length, 'archivo', 'archivos')}, ${size(chosen.reduce((n, p) => n + p.size, 0))}` : `Descargar todos, ${size(data.pending.reduce((n, p) => n + p.size, 0))}${data.more > 0 ? ' o más' : ''}`}</Button></div>
          <ul aria-label="Archivos sin descargar" className="max-h-64 overflow-y-auto rounded-md border bg-base py-1">{data.pending.slice(0, 500).map((p) => <li key={p.path} className="flex items-center gap-2.5 px-2.5 py-0.5"><Checkbox label={p.path} checked={picked.has(p.path)} disabled={transport !== null} onChange={() => setPicked((s) => { const next = new Set(s); if (!next.delete(p.path)) next.add(p.path); return next })} /><span className="code min-w-0 flex-1 truncate" title={p.path}>{visibleName(p.path)}</span><span className="shrink-0 text-[12px] text-fg-3">{size(p.size)}</span></li>)}{data.pending.length > 500 && <li className="px-2.5 text-fg-3">y más</li>}</ul>
        </>}
      </>}
      {error && <Failure error={error} />}
    </>
  )
}

const SETTING = 'Cambiando las carpetas'
function Folders() {
  const tab = useRepoTab()
  const busy = useTab((s) => s.busy !== null)
  const { data, error, put, fail } = useRead<SparseState>(() => call('sparse', tab.context))
  const [picked, setPicked] = useKept<readonly string[] | null>('dialog:inside:folders', null)
  const [lose, setLose] = useState<string | null>(null)
  const dirs = picked ?? (data?.on ? data.dirs : null)
  const { plan: ready, shown: plan, error: trouble, stale, finish } = useReview<SparsePlan | null>(() => (dirs === null || picked === null ? Promise.resolve(null) : call('planSparse', tab.context, [...dirs])), [picked === null ? null : picked.join('\n')], SETTING)
  const apply = (p: SparsePlan): Promise<void> => act(tab, SETTING, async () => { try { const now = await call('confirmSparse', tab.id, p.planId!, p.lost.total > 0); put(now); setPicked(null); notify(tab, { tone: 'ok', title: now.on ? `En el disco quedan ${formatNumber(now.present)} de ${formatNumber(now.total)} archivos` : 'El árbol vuelve a estar completo' }); return 'done' as const } catch (e) { const info = toInfo(e); return info.code === 'STALE_STATE' ? { stale: info.message } : { error: info } } }).then(finish)
  const all = async (): Promise<void> => { fail(null); try { const p = await call('planSparse', tab.context, null); if (p.stop) fail({ code: 'BAD_REQUEST', message: p.stop, recoverable: true }); else if (p.planId) await apply(p) } catch (e) { fail(toInfo(e)) } }
  const toggle = (path: string): void => { const now = new Set(dirs ?? []); if (!now.delete(path)) { for (const d of now) if (d.startsWith(`${path}/`)) now.delete(d); now.add(path) } setPicked([...now].sort()) }
  return (
    <>
      <Quiet>En un repositorio grande puedes tener en el disco solo las carpetas en las que trabajas. Lo demás no se borra: sigue en Git y vuelve cuando quieras.</Quiet>
      {data && <p className="mt-3">{data.on ? <>Ahora hay {formatNumber(data.present)} de {formatNumber(data.total)} archivos{data.cone ? `, de ${plural(data.dirs.length, 'carpeta', 'carpetas')}` : ', elegidos con patrones propios que no puso Trama'}.</> : <>Ahora está todo: {plural(data.total, 'archivo', 'archivos')}.</>}</p>}
      {data?.on && <Button size="sm" className="mt-2" disabled={busy} onClick={() => void all()}>Volver al árbol completo</Button>}
      {data?.cone && <>
        <h3 className="mt-4 mb-1 font-medium">{data.on ? 'Carpetas que están' : 'Dejar solo estas carpetas'}</h3>
        <div role="group" aria-label="Carpetas del repositorio" className="max-h-60 overflow-y-auto rounded-md border bg-base p-1"><Branch under="" depth={0} picked={new Set(dirs ?? [])} disabled={busy} onToggle={toggle} /></div>
        <p className="mt-1 text-[12px] text-pretty text-fg-3">Los archivos sueltos de la raíz, y los de las carpetas que llevan hasta una elegida, se quedan siempre.</p>
        {plan?.stop && <Warn>{plan.stop}</Warn>}
        {plan && !plan.stop && plan.planId && <div role="status" className="mt-3"><p className="text-pretty">{plan.leaving.total === 0 ? 'No desaparece ningún archivo.' : `${plural(plan.leaving.total, 'archivo deja', 'archivos dejan')} de estar en el disco.`}{plan.arriving > 0 && ` ${plural(plan.arriving, 'vuelve', 'vuelven')}.`} Quedan {formatNumber(plan.present)}.</p>
          {plan.leaving.total > 0 && <details className="mt-1 text-[12px]"><summary className="cursor-pointer text-fg-3 hover:text-fg">Cuáles desaparecen</summary><ul tabIndex={0} aria-label="Archivos que dejan de estar en el disco" className="code mt-1 max-h-32 overflow-y-auto rounded-md border bg-base px-2.5 py-1">{plan.leaving.paths.map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}{plan.leaving.total > plan.leaving.paths.length && <li className="text-fg-3">y {formatNumber(plan.leaving.total - plan.leaving.paths.length)} más</li>}</ul></details>}</div>}
        {plan?.planId && plan.lost.total > 0 && <div className="mt-2"><Warn>Git borrará también lo que ignora en esas carpetas. No está guardado en ningún sitio y no se puede recuperar.</Warn><ul tabIndex={0} aria-label="Archivos ignorados que se borrarían" className="code mt-1.5 max-h-28 overflow-y-auto rounded-md border bg-base px-2.5 py-1 text-[12px]">{plan.lost.paths.map((p) => <li key={p} className="break-all">{visibleName(p)}</li>)}{plan.lost.total > plan.lost.paths.length && <li className="text-fg-3">y {formatNumber(plan.lost.total - plan.lost.paths.length)} más</li>}</ul><label className="mt-2 flex items-center gap-2.5"><Checkbox label="No los necesito: bórralos" checked={lose === plan.planId} disabled={busy} onChange={(on) => setLose(on ? plan.planId : null)} /><span>No los necesito: bórralos</span></label></div>}
        {picked !== null && <div className="mt-3 flex gap-2"><Button disabled={busy} onClick={() => setPicked(null)}>Dejarlo como está</Button><Button variant="primary" disabled={!ready?.planId || busy || (ready.lost.total > 0 && lose !== ready.planId)} loading={busy} onClick={() => void apply(ready!)}>Dejar solo {plural(dirs?.length ?? 0, 'carpeta', 'carpetas')}</Button></div>}
      </>}
      {stale && <div role="alert"><Warn>{stale}</Warn></div>}
      {(error ?? trouble) && <Failure error={(error ?? trouble)!} />}
    </>
  )
}
/** Un nivel del árbol de carpetas. Cada uno se pide al desplegarlo. */
function Branch({ under, depth, picked, disabled, onToggle }: { under: string; depth: number; picked: ReadonlySet<string>; disabled: boolean; onToggle: (path: string) => void }) {
  const tab = useRepoTab()
  const [list, setList] = useState<string[] | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => { call('sparseFolders', tab.context, under).then(setList, () => setList([])) }, [tab, under])
  if (list?.length === 0) return <p className="px-2 py-0.5 text-[12px] text-fg-3" style={{ paddingLeft: 8 + depth * 18 }}>{depth === 0 ? 'No hay carpetas.' : 'Sin subcarpetas.'}</p>
  return <>{list?.map((path) => { const name = path.split('/').at(-1)!; const on = picked.has(path); const inside = [...picked].some((p) => p.startsWith(`${path}/`)); return (
    <div key={path}><div className="flex h-7 items-center gap-2 rounded-sm hover:bg-hover" style={{ paddingLeft: 4 + depth * 18 }}>
      <button type="button" aria-label={`${open.has(path) ? 'Plegar' : 'Desplegar'} ${path}`} aria-expanded={open.has(path)} disabled={on} onClick={() => setOpen((s) => { const next = new Set(s); if (!next.delete(path)) next.add(path); return next })} className="flex size-5 items-center justify-center text-fg-3 disabled:opacity-30"><ChevronRight size={13} className={cn('transition-transform', open.has(path) && !on && 'rotate-90')} /></button>
      <Checkbox label={path} checked={on ? true : inside ? 'indeterminate' : false} disabled={disabled} onChange={() => onToggle(path)} /><span className="truncate">{visibleName(name)}</span></div>
      {open.has(path) && !on && <Branch under={path} depth={depth + 1} picked={picked} disabled={disabled} onToggle={onToggle} />}</div>
  ) })}</>
}
