import { Search } from 'lucide-react'
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { ThreadProgress } from '@/features/workspace/ThreadProgress'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { formatFull, formatWhen, plural, shortOid } from '@/lib/utils'
import { closeDialog, useRepoTab, useSnapshot } from '@/state/store'
import { BLANK, goToCommit } from '@/state/trace'
import type { ErrorInfo } from '../../../../shared/errors'
import type { CommitRow, SearchQuery } from '../../../../shared/types'

interface Found { rows: CommitRow[]; cursor: string | null; done: boolean; running: boolean; error: ErrorInfo | null }

/**
 * Buscar en todo el historial, no solo en lo que enseña el grafo. Lo escrito y lo encontrado se conservan al ir a ver un commit:
 * al volver, la lista sigue donde estaba.
 */
export function SearchDialog() {
  const tab = useRepoTab()
  const { branches, head } = useSnapshot()
  const [q, setQ] = useKept<SearchQuery>('search:query', BLANK)
  const [found, setFound] = useKept<Found | null>('search:found', null)
  const [cursor, setCursor] = useKept('search:at', 0)
  const turn = useRef(0)
  const set = (patch: Partial<SearchQuery>): void => setQ((s) => ({ ...s, ...patch }))
  const empty = [q.message, q.author, q.since, q.until, q.path, q.content].every((v) => v.trim() === '')
  // Al cerrar no sigue trabajando por detrás: lo encontrado se queda, y se puede pedir el resto.
  useEffect(() => () => { turn.current = -1; void call('searchCancel', tab.id).catch(() => undefined); setFound((f) => (f?.running ? { ...f, running: false, cursor: null } : f && { ...f, cursor: null })) }, [tab, setFound])
  async function run(more: boolean): Promise<void> {
    const mine = ++turn.current
    const live = (): boolean => turn.current === mine
    const before = more && found ? found.rows : []
    setFound({ rows: before, cursor: null, done: false, running: true, error: null })
    if (!more) setCursor(0)
    try {
      let page = more && found?.cursor ? await call('searchNext', tab.id, found.cursor) : await call('searchStart', tab.context, q)
      let rows = before
      // Mirar el contenido tarda: cada página trae lo que haya dado tiempo a encontrar, y se sigue hasta reunir unas cuantas.
      for (;;) {
        if (!live()) return
        rows = rows.concat(page.rows)
        const running = !page.done && rows.length - before.length < 100
        setFound({ rows, cursor: page.cursor, done: page.done, running, error: null })
        if (!running) return
        page = await call('searchNext', tab.id, page.cursor)
      }
    } catch (e) { const error = toInfo(e); if (live()) setFound((f) => ({ rows: f?.rows ?? [], cursor: null, done: true, running: false, error: error.code === 'CANCELLED' || error.code === 'CURSOR_EXPIRED' ? null : error })) }
  }
  const stop = (): void => { turn.current++; void call('searchCancel', tab.id); setFound((f) => f && { ...f, running: false, cursor: null, done: false }) }
  const rows = found?.rows ?? []
  const at = Math.min(cursor, rows.length - 1)
  const onKeyDown = (e: KeyboardEvent): void => { const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key]; if (delta && rows.length > 0) { e.preventDefault(); setCursor(Math.max(0, Math.min(rows.length - 1, at + delta))) } else if (e.key === 'Enter' && rows[at]) { e.preventDefault(); goToCommit(tab, rows[at].oid) } }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(86vh,700px)] w-[min(1040px,calc(100vw-48px))]" title="Buscar en todo el historial" description="Cumplen todo lo que rellenes. Busca también en lo que el grafo todavía no ha cargado."
      footer={<><Button variant="ghost" disabled={empty} onClick={() => { stop(); setQ(BLANK); setFound(null) }}>Vaciar</Button><span className="flex-1" /><Button onClick={() => closeDialog(tab)}>Cerrar</Button>{rows[at] && <Button onClick={() => goToCommit(tab, rows[at]!.oid)}>Ver en el historial</Button>}{found?.running ? <Button onClick={stop}>Parar</Button> : <Button type="submit" form="buscar" variant="primary" disabled={empty}><Search size={14} /> Buscar</Button>}</>}>
      <div className="grid h-full min-h-0 grid-cols-[minmax(260px,320px)_minmax(0,1fr)] gap-5">
        <form id="buscar" className="min-h-0 overflow-y-auto pr-1 pl-0.5" onSubmit={(e) => { e.preventDefault(); if (!empty) void run(false) }}>
          <Field label="Mensaje">{(p) => <Input {...p} autoFocus value={q.message} onChange={(e) => set({ message: e.target.value })} maxLength={500} placeholder="Palabras seguidas" />}</Field>
          <Field label="Autor">{(p) => <Input {...p} value={q.author} onChange={(e) => set({ author: e.target.value })} maxLength={200} placeholder="Nombre o correo" />}</Field>
          <div className="grid grid-cols-2 gap-3"><Field label="Desde">{(p) => <Input {...p} type="date" value={q.since} onChange={(e) => set({ since: e.target.value })} />}</Field><Field label="Hasta">{(p) => <Input {...p} type="date" value={q.until} onChange={(e) => set({ until: e.target.value })} />}</Field></div>
          <Field label="Archivo o carpeta">{(p) => <Input {...p} value={q.path} onChange={(e) => set({ path: e.target.value })} maxLength={4096} placeholder="src/catalogo" />}</Field>
          <Field label="Contenido" hint={q.by === 'text' ? 'Commits en los que aparece o desaparece este texto.' : 'Commits con una línea añadida o quitada que encaja, aunque solo se mueva.'}>{(p) => <Input {...p} value={q.content} onChange={(e) => set({ content: e.target.value })} maxLength={1000} className="code" />}</Field>
          <div className="mb-3.5"><Select aria-label="Cómo se busca el contenido" className="w-full" value={q.by} onChange={(e) => set({ by: e.target.value as SearchQuery['by'] })}><option value="text">Cambia cuántas veces aparece un texto</option><option value="pattern">Cambia una línea que encaja con una expresión</option></Select></div>
          <Field label="Dónde">{(p) => <Select {...p} className="w-full" value={q.from ?? ''} onChange={(e) => set({ from: e.target.value || null })}><option value="">En todas las ramas y tags</option>{branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}{head.kind === 'branch' && head.ref === b.ref ? ' (activa)' : ''}</option>)}</Select>}</Field>
          <label className="mb-3.5 flex items-center gap-2.5"><Checkbox label="Distinguir mayúsculas" checked={q.exact} onChange={(exact) => set({ exact })} />Distinguir mayúsculas</label>
        </form>
        <section aria-label="Resultados" className="flex min-h-0 min-w-0 flex-col rounded-md border">
          <div role="status" className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-[12px] text-fg-2">{!found ? 'Rellena algo y busca.' : <>{found.running && <ThreadProgress percent={null} />}<span>{plural(rows.length, 'commit encontrado', 'commits encontrados')}{found.running ? '. Buscando…' : found.done || found.error ? '' : '. Puede haber más.'}</span></>}{found && !found.running && !found.done && found.cursor && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void run(true)}>Seguir buscando</Button>}</div>
          {found?.error && <div className="px-3"><Failure error={found.error} /></div>}
          <div role="listbox" aria-label="Commits encontrados" tabIndex={0} onKeyDown={onKeyDown} aria-activedescendant={rows[at] ? `s-${at}` : undefined} className="min-h-0 flex-1 overflow-y-auto p-1 outline-none">
            {found?.done && rows.length === 0 && !found.error && <p className="px-2 py-1 text-pretty text-fg-3">Ningún commit cumple todo eso.{q.content && ' El contenido de las fusiones no se mira: el cambio está en el commit que fusionaron.'}</p>}
            {rows.map((r, i) => (
              <div key={r.oid} id={`s-${i}`} role="option" aria-selected={i === at} ref={(el) => { if (i === at) el?.scrollIntoView({ block: 'nearest' }) }} onClick={() => setCursor(i)} onDoubleClick={() => goToCommit(tab, r.oid)} title={`${r.subject}\n${r.author}, ${formatFull(r.time)}`} className="flex h-7.5 cursor-default items-center gap-3 rounded-sm px-2 hover:bg-hover aria-selected:bg-selected">
                <span className="min-w-0 flex-1 truncate">{r.subject || 'Sin asunto'}</span><span className="max-w-32 shrink-0 truncate text-fg-2">{r.author}</span><span className="shrink-0 text-[12px] text-fg-3">{formatWhen(r.time)}</span><span className="code shrink-0 text-fg-3">{shortOid(r.oid)}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </Dialog>
  )
}
