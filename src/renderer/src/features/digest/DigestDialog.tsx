import { Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Segmented, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { LanguagePick } from '@/features/commit/Proposal'
import { Failure } from '@/features/commit/parts'
import { Warn } from '@/features/compare/MergeDialog'
import { call, operationId, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { formatWhen, plural, shortOid } from '@/lib/utils'
import { copyCommand } from '@/state/refs'
import { goToCommit } from '@/state/trace'
import { closeDialog, useRepoTab, useSnapshot } from '@/state/store'
import { useLocalAi, useTold } from '@/state/told'
import type { ErrorInfo } from '../../../../shared/errors'
import { digestText, type DigestMode } from '../../../../shared/digest'
import type { Digest, DigestQuery, Told } from '../../../../shared/types'
import { ToldBox } from './ToldBox'

const INTRO: Record<DigestMode, string> = {
  changelog: 'Los commits entre dos versiones, por tipo. El texto es tuyo: cámbialo antes de copiarlo.', compare: 'Qué aporta una rama a otra, qué le falta y dónde cambia.', activity: 'En qué se ha trabajado estos días, en todas las ramas que conoce este clon.'
}
/** Contar lo hecho: notas de una versión, diferencia entre ramas o unos días de trabajo. Cada línea sale de un commit. */
export function DigestDialog({ mode, from, to }: { mode: DigestMode; from?: string | undefined; to?: string | undefined }) {
  const [at, setAt] = useKept<DigestMode>('dialog:digest:mode', mode)
  // Cada modo recuerda sus extremos. Los que traía el diálogo solo valen para el suyo.
  return <Body key={at} at={at} onAt={setAt} first={at === mode ? from : undefined} last={at === mode ? to : undefined} />
}
function Body({ at, onAt: setAt, first, last }: { at: DigestMode; onAt: (m: DigestMode) => void; first: string | undefined; last: string | undefined }) {
  const tab = useRepoTab()
  const { branches, remoteBranches, tags, head, generation } = useSnapshot()
  const tip = head.kind === 'branch' ? head.ref : head.kind === 'detached' ? head.oid : ''
  const [from, setFrom] = useKept(`dialog:digest:from:${at}`, first ?? (at === 'compare' ? (branches.find((b) => ['main', 'master', 'trunk'].includes(b.name) && b.ref !== tip)?.ref ?? branches.find((b) => b.ref !== tip)?.ref ?? '') : ''))
  const [to, setTo] = useKept(`dialog:digest:to:${at}`, last ?? tip)
  const [days, setDays] = useKept('dialog:digest:days', 7)
  const [mine, setMine] = useKept('dialog:digest:mine', true)
  const { ai, language, setLanguage } = useLocalAi()
  const query: DigestQuery = at === 'activity' ? { kind: 'activity', days, mine } : { kind: 'range', from: from || null, to }
  const key = `${at}:${JSON.stringify(query)}:${generation}`
  const [answer, setAnswer] = useState<{ key: string; digest: Digest | null; error: ErrorInfo | null } | null>(null)
  const ready = at === 'activity' || (to !== '' && (at === 'changelog' || from !== ''))
  useEffect(() => {
    if (!ready) return
    let live = true
    call('digest', tab.context, query).then((digest) => { if (live) setAnswer({ key, digest, error: null }) }, (e: unknown) => { const error = toInfo(e); if (live && error.code !== 'STALE_STATE') setAnswer({ key, digest: null, error }) })
    return () => { live = false }
    // `key` lleva dentro todo lo que se pregunta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, key, ready])
  const { digest, error } = answer?.key === key ? answer : { digest: null, error: null }
  const slow = useDelayed(ready && !digest && !error, 250)
  const [edited, setEdited] = useKept<{ key: string; text: string } | null>('dialog:digest:text', null)
  const own = `${key}:${language}`
  const text = edited?.key === own ? edited.text : digest && !digest.stop ? digestText(digest, at, language) : ''
  const told = useTold(key)
  const drafted = useDraft(key)
  const local = at === 'activity' ? told : drafted
  const use = (t: string): void => { const cut = text.indexOf('\n\n'); setEdited({ key: own, text: at === 'changelog' && cut > 0 ? `${text.slice(0, cut)}\n\n${t.trim()}${text.slice(cut)}` : `${t.trim()}\n\n${text}` }) }
  const refs = (none: string | null) => <>{none !== null && <option value="">{none}</option>}{head.kind === 'detached' && <option value={head.oid}>HEAD, {shortOid(head.oid)}</option>}{tags.length > 0 && <optgroup label="Tags">{tags.map((t) => <option key={t.ref} value={t.ref}>{t.name}</option>)}</optgroup>}<optgroup label="Ramas">{branches.map((b) => <option key={b.ref} value={b.ref}>{b.name}</option>)}</optgroup>{remoteBranches.length > 0 && <optgroup label="Remotas">{remoteBranches.map((b) => <option key={b.ref} value={b.ref}>{b.remote}/{b.name}</option>)}</optgroup>}</>
  const textarea = useRef<HTMLTextAreaElement>(null)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="h-[min(88vh,760px)] w-[min(980px,calc(100vw-48px))]" title="Contar lo hecho" description={INTRO[at]}
      footer={<><Button onClick={() => closeDialog(tab)}>Cerrar</Button><Button variant="primary" disabled={text === ''} onClick={() => void copyCommand(tab, textarea.current?.value ?? text)}><Copy size={14} /> Copiar el texto</Button></>}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><Segmented label="Qué se cuenta" value={at} onChange={setAt} options={[{ value: 'changelog', label: 'Una versión' }, { value: 'compare', label: 'Dos ramas' }, { value: 'activity', label: 'Unos días' }]} /><span className="flex-1" /><LanguagePick value={language} onChange={setLanguage} /></div>
      <div className="mt-3 grid grid-cols-2 gap-3">{at === 'activity' ? <>
        <Field label="Cuándo">{(p) => <Select {...p} className="w-full" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>Último día</option><option value={7}>Últimos 7 días</option><option value={14}>Últimos 14 días</option><option value={30}>Últimos 30 días</option><option value={90}>Últimos 90 días</option></Select>}</Field>
        <label className="flex items-center gap-2.5 self-center pt-2"><Checkbox label="Solo lo mío" checked={mine} onChange={setMine} />Solo lo mío</label>
      </> : <>
        <Field label={at === 'compare' ? 'Comparada con' : 'Desde'}>{(p) => <Select {...p} className="w-full" value={from} onChange={(e) => setFrom(e.target.value)}>{refs(at === 'changelog' ? 'El tag anterior' : null)}</Select>}</Field>
        <Field label={at === 'compare' ? 'Qué aporta' : 'Hasta'}>{(p) => <Select {...p} className="w-full" value={to} onChange={(e) => setTo(e.target.value)}>{refs(null)}</Select>}</Field>
      </>}</div>
      {slow && <p role="status" className="text-fg-3">Leyendo los commits…</p>}
      {error && <Failure error={error} />}
      {digest?.stop && <Warn>{digest.stop}{digest.missing > 0 && ` Al revés sí: ${plural(digest.missing, 'commit', 'commits')}.`}</Warn>}
      {digest && !digest.stop && <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4">
        <div className="min-w-0">
          <textarea ref={textarea} aria-label="Texto" value={text} onChange={(e) => setEdited({ key: own, text: e.target.value })} spellCheck={false} rows={15} className="code block w-full resize-y rounded-md border border-line-strong bg-base px-2.5 py-1.5 outline-none focus-visible:border-accent" />
          {digest.total > digest.commits.length && <p className="mt-1 text-[12px] text-warn">Son {digest.total} commits: el texto cuenta los {digest.commits.length} más recientes.</p>}
          <ToldBox model={ai?.local ?? null} label="Resumirlo con la IA local" told={local.told} error={local.error} asking={local.asking} onCancel={local.cancel}
            onAsk={() => { if (at === 'activity') told.ask({ kind: 'activity', days, mine }, language); else drafted.ask(digest.from?.ref ?? digest.from?.oid ?? null, digest.to!.ref ?? digest.to!.oid, language) }}>
            {local.told?.text && <Button size="sm" className="mt-2" onClick={() => use(local.told!.text!)}>Ponerlo al principio del texto</Button>}
          </ToldBox>
        </div>
        <section aria-label="De dónde sale" className="flex min-h-0 min-w-0 flex-col"><h3 className="mb-1 font-medium">{plural(digest.total, 'commit', 'commits')}{digest.merges > 0 && <span className="font-normal text-fg-3">, sin contar {plural(digest.merges, 'fusión', 'fusiones')}</span>}</h3>
          <ul tabIndex={0} aria-label="Commits" className="max-h-92 overflow-y-auto rounded-md border bg-base py-1">{digest.commits.slice(0, 300).map((c) => <li key={c.oid}><button type="button" onClick={() => goToCommit(tab, c.oid)} title={`${c.subject}\n${c.author}, ${formatWhen(c.time)}`} className="row-item h-7 w-full gap-2 px-2.5 text-left"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="truncate">{c.subject}</span></button></li>)}</ul></section>
      </div>}
    </Dialog>
  )
}

/** Entre dos puntos hay un diff que leer: se pide lo mismo que para el texto de una PR. */
function useDraft(key: string): { told: Told | null; error: ErrorInfo | null; asking: boolean; ask: (from: string | null, to: string, language: 'es' | 'en') => void; cancel: () => void } {
  const tab = useRepoTab()
  const [state, setState] = useState<{ key: string; told: Told | null; error: ErrorInfo | null; asking: boolean }>({ key, told: null, error: null, asking: false })
  const op = useRef<string | null>(null)
  const cancel = (): void => { if (op.current) void call('cancelOperation', op.current).catch(() => undefined); op.current = null }
  useEffect(() => cancel, [key])
  const ask = (from: string | null, to: string, language: 'es' | 'en'): void => {
    if (from === null) { setState({ key, told: null, asking: false, error: { code: 'NOT_FOUND', message: 'Es la primera versión: no hay otra con la que compararla.', recoverable: true } }); return }
    cancel()
    const mine = operationId('ia-cuenta')
    op.current = mine
    setState({ key, told: null, error: null, asking: true })
    call('draftPr', tab.context, from, to, language, mine).then((d) => { if (op.current !== mine) return; op.current = null; setState({ key, error: null, asking: false, told: { text: d.source === 'model' ? `${d.subject}.\n\n${d.body.replace(/^##[^\n]*\n+/, '')}` : null, seen: d.seen ?? '', notes: d.source === 'model' ? d.notes : [] } }) }, (e: unknown) => {
      const error = toInfo(e)
      if (op.current !== mine && error.code !== 'CANCELLED') return
      op.current = null
      setState({ key, told: null, error: error.code === 'CANCELLED' ? null : error, asking: false })
    })
  }
  const now = state.key === key ? state : { told: null, error: null, asking: false }
  return { ...now, ask, cancel }
}
