import { Cloud, GitBranch, GitCommitHorizontal, Search, Tag } from 'lucide-react'
import { Dialog as D } from 'radix-ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useOverlayBox } from '@/components/ui/overlays'
import { cn, fuzzyScore, shortOid } from '@/lib/utils'
import { commitEnd, headEnd, refEnd } from '@/state/compare'
import { follow } from '@/state/integrate'
import { closeDialog, useHistory, useRepoTab, useSnapshot, type End, type Goal } from '@/state/store'

const ICON = { branch: GitBranch, remote: Cloud, tag: Tag, commit: GitCommitHorizontal }
interface Option { end: End; group: string; detail?: string; search: string }

/**
 * Elegir extremos con el teclado. Al comparar, el fijado es quien recibe y el elegido quien aporta. Para fusionar o
 * abrir una PR es al revés: se parte de la rama que aporta y se elige el destino. Sin ninguno fijado se piden los dos.
 */
export function PickDialog({ other, goal }: { other: End | null; goal?: Goal | undefined }) {
  const tab = useRepoTab()
  const box = useOverlayBox()
  const snapshot = useSnapshot()
  const commits = useHistory((s) => s.rows)
  const [fixed, setFixed] = useState<End | null>(other)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // Cada pregunta empieza con el cursor en el campo, también la segunda, aunque algo se lo haya llevado entre medias.
  useEffect(() => { input.current?.focus() }, [fixed])
  const head = headEnd(snapshot)
  const options = useMemo<Option[]>(() => {
    // Para fusionar, el destino es siempre local. Una PR también puede ir a la rama de otro remoto.
    const locals = goal === 'merge' && fixed !== null
    const all: Option[] = [
      ...snapshot.branches.map((b) => ({ end: refEnd(b.ref), group: 'Ramas', search: b.name, ...(b.ref === head?.end ? { detail: 'rama activa' } : {}) })),
      ...(locals ? [] : snapshot.remoteBranches.map((b) => ({ end: refEnd(b.ref), group: 'Remotas', search: `${b.remote}/${b.name}` }))),
      ...(goal ? [] : [...snapshot.tags].reverse().map((t) => ({ end: refEnd(t.ref), group: 'Tags', search: t.name })))
    ].filter((o) => o.end.end !== fixed?.end)
    // La activa es la sugerencia: va primera.
    all.sort((a, b) => Number(b.detail !== undefined) - Number(a.detail !== undefined))
    const q = query.trim()
    if (q === '') return [...all.filter((o) => o.group === 'Ramas'), ...all.filter((o) => o.group !== 'Ramas').slice(0, 20)]
    const refs = all.map((o) => ({ o, score: fuzzyScore(o.search, q) })).filter((r): r is { o: Option; score: number } => r.score !== null).sort((a, b) => b.score - a.score).slice(0, 30).map((r) => r.o)
    const found: Option[] = []
    const lower = q.toLowerCase()
    if (!goal) for (const c of commits) {
      if (found.length >= 8) break
      if ((lower.length >= 4 && c.oid.startsWith(lower)) || (lower.length >= 3 && c.subject.toLowerCase().includes(lower))) found.push({ end: commitEnd(c.oid), group: 'Commits cargados', search: '', detail: c.subject })
    }
    const order = ['Ramas', 'Remotas', 'Tags']
    return [...refs.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group)), ...found]
  }, [snapshot, commits, query, fixed, head?.end, goal])
  const at = Math.min(cursor, options.length - 1)
  useEffect(() => { list.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [at])
  const choose = (o: Option | undefined): void => {
    if (!o) return
    if (!fixed) { setFixed(o.end); setQuery(''); setCursor(0); return }
    closeDialog(tab)
    follow(tab, goal, goal ? { source: fixed, target: o.end } : { source: o.end, target: fixed })
  }
  const title = goal
    ? (fixed ? { route: `¿A qué rama llevas ${fixed.label}?`, merge: `¿En qué rama fusionas ${fixed.label}?`, pr: `¿Hacia qué rama va la PR de ${fixed.label}?` }[goal] : '¿Qué rama aporta los cambios?')
    : fixed ? `¿Qué quieres comparar con ${fixed.label}?` : '¿Quién recibiría los cambios?'
  const note = goal ? (fixed ? 'Después lo revisas antes de confirmar.' : 'Después elegirás quién los recibe.') : fixed ? `Verás qué aporta a ${fixed.label}. Después puedes invertirlo.` : 'Después elegirás quién los aporta.'
  return (
    <D.Root open onOpenChange={(o) => { if (!o) closeDialog(tab) }}>
      <D.Portal>
        <D.Overlay className={cn('fade fixed z-40 bg-[#05070a80] light:bg-[#1a2a3a40]', box)} />
        <D.Content aria-describedby={undefined} onOpenAutoFocus={(e) => { e.preventDefault(); input.current?.focus() }} onInteractOutside={(e) => { if ((e.target as HTMLElement | null)?.closest?.('[data-tabstrip]')) e.preventDefault() }}
          className="pop fixed top-[12vh] left-1/2 z-40 flex max-h-[62vh] w-[min(560px,calc(100vw-48px))] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-line-strong bg-raised shadow-pop">
          <D.Title className="px-4 pt-3 font-semibold text-pretty break-words">{title}</D.Title>
          <p className="px-4 text-[12px] text-fg-3">{note}</p>
          <div className="mt-2 flex h-11 shrink-0 items-center gap-3 border-y px-4">
            <Search size={16} className="text-fg-3" aria-hidden />
            <input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setCursor(0) }} role="combobox" aria-expanded aria-controls="pick" aria-activedescendant={options[at] ? `pick-${at}` : undefined} aria-label={title} placeholder={goal ? 'Nombre de la rama' : 'Rama, tag, asunto u OID'} spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((at + 1) % Math.max(1, options.length)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((at - 1 + options.length) % Math.max(1, options.length)) } else if (e.key === 'Enter') { e.preventDefault(); choose(options[at]) }
              }} className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
          </div>
          <div ref={list} id="pick" role="listbox" aria-label={goal ? 'Ramas' : 'Extremos'} className="min-h-0 overflow-y-auto p-1.5">
            {options.length === 0 && <p className="px-3 py-4 text-fg-3">{query.trim() === '' ? 'No hay otra rama que elegir.' : `Nada coincide con «${query}».`}</p>}
            {options.map((o, i) => {
              const Icon = ICON[o.end.kind]
              return (
                <div key={o.end.end}>
                  {options[i - 1]?.group !== o.group && <div aria-hidden className="px-2.5 pt-2 pb-1 text-[12px] text-fg-3">{o.group}</div>}
                  <div id={`pick-${i}`} role="option" aria-selected={i === at} data-selected={i === at} onMouseMove={() => { if (cursor !== i) setCursor(i) }} onClick={() => choose(o)} className="flex h-8 items-center gap-2.5 rounded-md px-2.5 data-[selected=true]:bg-hover">
                    <Icon size={14} className="shrink-0 text-fg-3" aria-hidden /><span className={cn('truncate', o.end.kind === 'commit' && 'code shrink-0')}>{o.end.kind === 'commit' ? shortOid(o.end.end) : o.end.label}</span><span className={cn('min-w-0 truncate text-[12px]', o.detail === 'rama activa' ? 'text-accent' : 'text-fg-3')}>{o.detail}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
