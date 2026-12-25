import { Check, Copy, ExternalLink, GitPullRequestArrow, GitPullRequestDraft } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, operationId, toInfo } from '@/lib/api'
import { useDelayed, useKept } from '@/lib/hooks'
import { plural, shortOid } from '@/lib/utils'
import { cancelTransport, copyText, runTransport } from '@/state/app'
import { openPr } from '@/state/integrate'
import { closeDialog, openDialog, report, useRepoTab, useTab, type CompareState, type Route } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { PrChoice, PrCreated, PrPlan } from '../../../../shared/types'
import { ThreadProgress } from '../workspace/ThreadProgress'
import { RouteBar, Warn } from './MergeDialog'
import { PrProposal } from './PrProposal'
import { PrTasks } from './PrTasks'
import { prDraft, readForDraft } from './pr'

const area = 'code block w-full resize-y rounded-md border border-line-strong bg-base px-3 py-2 leading-relaxed outline-none focus-visible:border-accent'
const LOGIN = 'gh auth login --hostname github.com --web'

/** Texto suelto hecho con una comparación. No es una PR ni un borrador de GitHub: solo se copia. */
export function DraftDialog() {
  const tab = useRepoTab()
  const [draft, setDraft] = useKept('dialog:draft', () => (tab.state.compare ? prDraft(tab.state.compare) : { title: '', body: '' }))
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(720px,calc(100vw-48px))]" title="Texto de la comparación" description="Hecho con sus commits y archivos. Solo se copia: para crear una PR, compara dos ramas."
      footer={<><Button className="mr-auto" onClick={() => void copyText(tab, draft.title, 'Título')}>Copiar título</Button><Button onClick={() => closeDialog(tab)}>Cerrar</Button><Button variant="primary" onClick={() => void copyText(tab, `${draft.title}\n\n${draft.body}`, 'Texto')}><Copy size={14} /> Copiar todo</Button></>}>
      <Field label="Título">{(p) => <Input {...p} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />}</Field>
      <Field label="Descripción">{(p) => <textarea {...p} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} spellCheck={false} className={`${area} h-72`} />}</Field>
    </Dialog>
  )
}

interface Text { title: string; body: string; draft: boolean; edited: boolean }
type Chosen = { base: string | null; head: string | null }

/**
 * Crear una PR en GitHub.com con la sesión de GitHub CLI. Todo lo que se ve sale de lo publicado allí. El texto se
 * conserva en memoria al ir a publicar la rama y volver, y mientras no se cree.
 */
export function PrDialog({ route }: { route: Route }) {
  const tab = useRepoTab()
  const transport = useTab((s) => s.transport)
  const id = `${route.source.end}:${route.target.end}`
  const [text, setText] = useKept<Text>(`pr:${id}`, { title: '', body: '', draft: false, edited: false })
  const [chosen, setChosen] = useKept<Chosen>(`pr:repo:${id}`, { base: null, head: null })
  const [plan, setPlan] = useState<PrPlan | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [made, setMade] = useState<PrCreated | null>(null)
  const [looking, setLooking] = useState(true)
  const token = useRef(0)
  /** Consulta en marcha. Al cerrar o cambiar de repositorio se corta: no sirve para nada. */
  const asking = useRef<string | null>(null)
  const creating = transport?.kind === 'pr'

  const review = useCallback(async (choice: Chosen): Promise<void> => {
    const mine = ++token.current
    if (asking.current) void call('cancelOperation', asking.current).catch(() => undefined)
    const op = asking.current = operationId('pr-plan')
    setLooking(true)
    try {
      const next = await call('planPr', tab.context, route.target.end, route.source.end, choice, op)
      if (token.current === mine) { setPlan(next); setError(null) }
    } catch (e) {
      const info = toInfo(e)
      if (token.current === mine && info.code !== 'CANCELLED') setError(info)
    } finally { if (token.current === mine) { asking.current = null; setLooking(false) } }
  }, [tab, route])
  // Se consulta GitHub al abrir y cuando se pide, no en cada sondeo.
  const first = useRef(chosen)
  useEffect(() => {
    const [turn, now] = [token, asking]
    void review(first.current)
    return () => { turn.current++; if (now.current) void call('cancelOperation', now.current).catch(() => undefined) }
  }, [review])

  // Propuesta de texto con los commits y archivos locales. No pisa lo que ya se haya escrito ni se mueve bajo el cursor.
  const edited = useRef(text.edited)
  useEffect(() => { edited.current = text.edited }, [text.edited])
  useEffect(() => {
    if (edited.current) return
    let live = true
    const { compare } = tab.state
    const open = compare?.data && compare.source.end === route.source.end && compare.target.end === route.target.end ? compare : null
    const from: Promise<CompareState> = open ? Promise.resolve(open) : readForDraft(tab, route)
    from.then((c) => { if (live && !edited.current) setText((t) => ({ ...t, ...prDraft(c) })) }, () => undefined)
    return () => { live = false }
  }, [tab, route, setText])

  const slow = useDelayed(looking, 250)
  const write = (patch: Partial<Text>): void => setText((t) => ({ ...t, ...patch, edited: true }))
  const ready = plan?.session.state === 'ready'
  const can = ready && !plan.problem && !plan.existing && plan.compare !== null && plan.head?.published != null && !looking
  const unknown = error?.code === 'RESULT_UNKNOWN'
  const create = async (): Promise<void> => {
    if (!can || text.title.trim() === '' || creating || unknown) return
    setError(null)
    try {
      const result = await runTransport(tab, 'pr', 'Creando la PR en GitHub', (op) => call('createPr', tab.id, plan.planId, { title: text.title, body: text.body, draft: text.draft }, op))
      if (!result) return
      setMade(result)
      setText((t) => ({ ...t, edited: false }))
    } catch (e) {
      const info = toInfo(e)
      await (info.code === 'STALE_STATE' ? review(chosen) : null)
      setError(info)
    }
  }
  const open = (what: 'pr' | 'compare' | 'cli'): void => { if (plan) void call('openGithub', tab.id, plan.planId, what).catch((e: unknown) => report(tab, e)) }
  const pick = (side: 'base' | 'head', remote: string): void => { const next = { ...chosen, [side]: remote }; setChosen(next); void review(next) }
  const publish = (): void => {
    const p = plan?.publish
    if (p) openDialog(tab, { kind: 'push', publish: { ref: route.source.end, destinationRef: `refs/heads/${p.destination}`, remote: p.remote }, back: { kind: 'pr', route } })
  }

  if (made)
    return (
      <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title={`PR #${made.number} creada`}
        footer={<><Button onClick={() => closeDialog(tab)}>Cerrar</Button><Button variant="primary" onClick={() => open('pr')}>Abrir PR #{made.number} <ExternalLink size={13} /></Button></>}>
        <div className="flex gap-2.5"><Check size={17} className="mt-0.5 shrink-0 text-add" aria-hidden /><div className="min-w-0"><p className="font-semibold text-pretty">{text.title}</p><p className="selectable break-all text-fg-2">{made.url}</p><p className="mt-1 text-pretty text-fg-2">{made.draft ? 'Está como borrador hasta que la marques como lista para revisar.' : 'Está abierta y lista para revisar.'}</p></div></div>
        {made.notes.map((n) => <Warn key={n}>{n}</Warn>)}
      </Dialog>
    )
  const base = plan?.base ?? null
  const head = plan?.head ?? null
  const existing = plan?.existing ?? null
  const contents = plan?.compare ?? null
  const missing = plan?.publish ?? null
  const session = plan?.session ?? null
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !creating) closeDialog(tab) }} onEscape={(e) => { if (creating) e.preventDefault() }} className="w-[min(720px,calc(100vw-48px))]" title="Crear PR en GitHub"
      footer={creating
        ? <><span className="mr-auto flex items-center gap-2 text-fg-2" role="status"><ThreadProgress percent={null} /> {transport.phase}</span><Button onClick={() => cancelTransport(transport)}>Interrumpir</Button>{/* En su sitio: si «Interrumpir» lo ocupara, el segundo clic de un doble clic cancelaría la creación. */}<Button variant="primary" disabled loading>Crear PR</Button></>
        : <>
          <Button className="mr-auto" onClick={() => void copyText(tab, `${text.title}\n\n${text.body}`, 'Texto')}><Copy size={14} /> Copiar texto</Button>
          <Button onClick={() => closeDialog(tab)}>Cancelar</Button>
          {existing ? <Button variant="primary" onClick={() => open('pr')}>Abrir PR #{existing.number} <ExternalLink size={13} /></Button>
            : unknown ? <Button variant="primary" loading={looking} disabled={looking} onClick={() => { setError(null); void review(chosen) }}>Comprobar en GitHub</Button>
              : session && !ready && base && head ? <Button variant="primary" disabled={plan!.problem !== null} onClick={() => open('compare')}>Continuar en GitHub <ExternalLink size={13} /></Button>
                : <Button variant="primary" disabled={!can || transport !== null || text.title.trim() === ''} onClick={() => void create()}><GitPullRequestArrow size={14} /> Crear PR</Button>}
        </>}>
      <RouteBar route={route} oids={{ source: head?.published ?? undefined, target: base?.published ?? undefined }} note={{ source: head && head.branch !== head.label.replace(`${head.remote}/`, '') && `en GitHub, ${head.branch}`, target: base && base.branch !== base.label.replace(`${base.remote}/`, '') && `en GitHub, ${base.branch}` }}
        {...(creating ? {} : { onTarget: () => openDialog(tab, { kind: 'pick', other: route.source, goal: 'pr' }), onSwap: () => openPr(tab, { source: route.target, target: route.source }) })} />
      {plan && (base || plan.choices.base.length > 0) && (
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1">
          <dt className="text-fg-3">Repositorio</dt><dd><Repo label="Repositorio que recibe la PR" value={base} choices={plan.choices.base} disabled={creating} onPick={(r) => pick('base', r)} /></dd>
          {(plan.fork || plan.choices.head.length > 1) && <><dt className="text-fg-3">Origen en</dt><dd><Repo label="Repositorio del origen" value={head} choices={plan.choices.head} disabled={creating} onPick={(r) => pick('head', r)} /></dd></>}
          {session?.state === 'ready' && session.login && <><dt className="text-fg-3">Cuenta</dt><dd className="font-medium">{session.login}<span className="ml-1.5 font-normal text-fg-3">GitHub CLI</span></dd></>}
        </dl>
      )}
      {slow && <p role="status" className="mt-3 flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Consultando GitHub…</p>}
      {error && <div role="alert"><Warn><p>{error.message}</p>{error.detail && <pre className="code selectable mt-1 max-h-28 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</Warn></div>}
      {plan?.problem && <Warn>{plan.problem}</Warn>}
      {session && !ready && base && head && !looking && <Session plan={plan!} onRetry={() => void review(chosen)} onInstall={() => open('cli')} />}
      {missing && !existing && !plan?.problem && (
        <Warn><p>{missing.status === 'absent' ? `${missing.destination} no está publicada en ${head!.repo}${ready ? '' : ', según el último Fetch'}.` : missing.commits === null ? `${missing.destination} no está publicada tal como la tienes aquí.` : `Te ${missing.commits === 1 ? 'falta un commit' : `faltan ${missing.commits} commits`} por publicar. La PR llevará solo lo que ya está en GitHub.`}</p><Button size="sm" className="mt-1.5" onClick={publish}>Publicar {missing.branch}…</Button></Warn>
      )}
      {existing && <p className="mt-3 flex gap-2 text-pretty"><GitPullRequestDraft size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden /><span>Ya hay una PR abierta para estas dos ramas: <b className="font-semibold">#{existing.number} {existing.title}</b>{existing.draft && ' (borrador)'}.</span></p>}
      {plan?.notes.map((n) => <Warn key={n}>{n}</Warn>)}
      {contents && contents.total > 0 && !existing && (
        <details className="mt-3"><summary className="font-medium">Llevará {plural(contents.total, 'commit', 'commits')}<span className="ml-1.5 font-normal text-fg-3">{ready ? 'de lo publicado' : 'según el último Fetch'}, <span className="code">{shortOid(contents.base)}…{shortOid(contents.head)}</span></span></summary>
          <ul className="mt-1 max-h-32 overflow-y-auto rounded-md border bg-base py-1">{contents.commits.map((c) => <li key={c.oid} className="flex gap-2 px-2.5 py-0.5"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="truncate">{c.subject || 'Sin asunto'}</span></li>)}{contents.total > contents.commits.length && <li className="px-2.5 text-fg-3">y {contents.total - contents.commits.length} más</li>}</ul></details>
      )}
      {!existing && <PrProposal route={route} compare={contents} text={text} disabled={creating} onApply={write} />}
      {!existing && (text.body !== '' || text.edited) && <PrTasks branch={route.source.end} plan={plan} body={text.body} disabled={creating} onBody={(body) => write({ body })} />}
      <div className="mt-3.5">
        <Field label="Título">{(p) => <Input {...p} value={text.title} disabled={creating} maxLength={256} onChange={(e) => write({ title: e.target.value })} />}</Field>
        <Field label="Descripción">{(p) => <textarea {...p} value={text.body} disabled={creating} maxLength={60_000} onChange={(e) => write({ body: e.target.value })} spellCheck={false} className={`${area} h-44 short:h-28`} />}</Field>
        {ready && !existing && <label className="flex w-fit items-center gap-2"><Checkbox label="Crear como borrador" checked={text.draft} disabled={creating} onChange={(draft) => write({ draft })} /> Crear como borrador</label>}
      </div>
    </Dialog>
  )
}

function Repo({ label, value, choices, disabled, onPick }: { label: string; value: { repo: string; remote: string } | null; choices: PrChoice[]; disabled: boolean; onPick: (remote: string) => void }): ReactNode {
  if (choices.length < 2) return value ? <span className="font-medium">{value.repo}<span className="ml-1.5 font-normal text-fg-3">{value.remote}</span></span> : <span className="text-fg-3">Sin identificar</span>
  return (
    <select aria-label={label} value={value?.remote ?? ''} disabled={disabled} onChange={(e) => onPick(e.target.value)} className="h-7 max-w-full rounded-md border border-line-strong bg-base px-2 text-fg outline-none focus-visible:border-accent">
      {!value && <option value="" disabled>Elige un repositorio</option>}
      {choices.map((c) => <option key={c.remote} value={c.remote}>{c.repo} ({c.remote})</option>)}
    </select>
  )
}

/** Sin sesión todo sigue sirviendo menos crear: comparar, editar, copiar y terminar en la web. */
function Session({ plan, onRetry, onInstall }: { plan: PrPlan; onRetry: () => void; onInstall: () => void }) {
  const tab = useRepoTab()
  const { session } = plan
  const [title, body] = session.state === 'no-cli' ? ['No se encuentra GitHub CLI', 'Trama crea la PR con su sesión, sin pedir ni guardar tokens. Instálalo e inicia sesión, o copia el texto y continúa en la web.']
    : session.state === 'no-session' ? ['Inicia sesión en GitHub CLI', 'Trama usa esa sesión, sin pedir ni guardar tokens. Ejecuta la orden en una terminal, o copia el texto y continúa en la web.']
      : ['GitHub no ha contestado', `${session.state === 'error' ? session.reason : ''} Vuelve a intentarlo, o copia el texto y continúa en la web.`]
  return (
    <section aria-label="Sesión de GitHub" className="mt-3 rounded-md border bg-base px-3 py-2.5">
      <p className="font-medium">{title}</p><p className="mt-0.5 text-pretty text-fg-2">{body}</p>
      {session.state !== 'error' && <code className="code selectable mt-1.5 block rounded-sm border bg-panel px-2 py-1">{LOGIN}</code>}
      <div className="mt-2 flex flex-wrap gap-2">
        {session.state === 'no-cli' && <Button size="sm" onClick={onInstall}>Instalar GitHub CLI <ExternalLink size={12} /></Button>}
        {session.state !== 'error' && <Button size="sm" onClick={() => void copyText(tab, LOGIN, 'Comando')}>Copiar orden</Button>}
        <Button size="sm" onClick={onRetry}>Comprobar de nuevo</Button>
      </div>
    </section>
  )
}
