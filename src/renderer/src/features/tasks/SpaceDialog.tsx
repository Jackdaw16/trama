import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, operationId, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { joinSpace, takeSetup } from '@/state/tasks'
import { closeDialog, notify, openDialog, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { AzureOption, AzureSource, TaskSource } from '../../../../shared/types'
import { Warn } from '../compare/MergeDialog'
import { SourceIcon } from './TasksView'

const nameOf = (s: TaskSource): string => (s.provider === 'github' ? s.repo : `${s.org} / ${s.project}`)
const detailOf = (s: TaskSource): string => (s.provider === 'github' ? 'GitHub Issues' : s.query ? `Azure Boards, consulta ${s.query.name}` : s.team ? `Azure Boards, equipo ${s.team}` : 'Azure Boards, todo el proyecto')
const same = (a: TaskSource, b: TaskSource): boolean => nameOf(a).toLowerCase() === nameOf(b).toLowerCase() && detailOf(a) === detailOf(b)

/** Qué repositorios se miran juntos y de dónde salen sus tareas. Todo se queda en este equipo. */
export function SpaceDialog() {
  const tab = useRepoTab()
  const setup = useTab((s) => s.tasks.setup)!
  const { space, candidates, others } = setup
  const [name, setName] = useKept('dialog:space:name', space.name)
  const [repos, setRepos] = useKept('dialog:space:repos', () => space.repos.filter((r) => r.member).map((r) => r.id))
  const [sources, setSources] = useKept<TaskSource[]>('dialog:space:sources', () => space.sources.map((s) => s.source))
  const [adding, setAdding] = useKept<'github' | 'azure' | null>('dialog:space:adding', null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const close = (open: boolean): void => { if (!open) closeDialog(tab) }
  const add = (s: TaskSource): void => { setSources((all) => (all.some((o) => same(o, s)) ? all : [...all, s])); setAdding(null); setError(null) }
  const save = async (): Promise<void> => {
    setBusy(true); setError(null)
    try { const next = await call('saveTaskSpace', tab.id, { id: space.id, name, repos, sources }); closeDialog(tab); takeSetup(tab, next) } catch (e) { setError(toInfo(e)) } finally { setBusy(false) }
  }
  const remove = (): void => openDialog(tab, { kind: 'confirm', title: `¿Quitar el espacio ${space.name}?`, body: 'Se olvida qué repositorios y tableros iban juntos. Las ramas vinculadas a tareas se conservan, y en GitHub y en Azure no cambia nada.', confirm: 'Quitar espacio', danger: true, run: () => { void call('removeTaskSpace', tab.id, space.id!).then((next) => takeSetup(tab, next), (e: unknown) => notify(tab, { tone: 'error', title: toInfo(e).message })) } })
  const suggested = candidates.filter((c) => !sources.some((s) => nameOf(s).toLowerCase() === nameOf(c.source).toLowerCase()))
  return (
    <Dialog open onOpenChange={close} className="w-[min(640px,calc(100vw-48px))]" title="Espacio de tareas" description="Los repositorios de un espacio comparten tableros: cada tarea sale una vez aunque afecte a varios. Se guarda en este equipo."
      footer={<>{space.id && <Button variant="danger" className="mr-auto" onClick={remove}>Quitar espacio</Button>}<Button onClick={() => closeDialog(tab)}>Cancelar</Button><Button variant="primary" loading={busy} title={adding ? 'Añade el origen que estás eligiendo, o cierra ese apartado' : undefined} disabled={busy || adding !== null || name.trim() === '' || repos.length === 0} onClick={() => void save()}>Guardar</Button></>}>
      {others.length > 0 && !space.id && <div className="mb-3.5 rounded-md border bg-base px-3 py-2.5"><p>Este repositorio puede entrar en un espacio que ya tienes.</p><div className="mt-1.5 flex flex-wrap gap-1.5">{others.map((o) => <Button key={o.id} size="sm" onClick={() => void joinSpace(tab, o.id)}>Añadirlo a {o.name}</Button>)}</div></div>}
      <Field label="Nombre">{(p) => <Input {...p} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />}</Field>
      <fieldset className="mb-3.5"><legend className="mb-1 font-medium">Repositorios</legend>
        <ul className="max-h-40 overflow-y-auto rounded-md border bg-base py-1">
          {space.repos.map((r) => (
            <li key={r.id}><label className="flex min-w-0 items-center gap-2.5 px-2.5 py-1"><Checkbox label={r.name} checked={repos.includes(r.id)} onChange={(on) => setRepos((all) => (on ? [...all, r.id] : all.filter((x) => x !== r.id)))} /><span className="shrink-0">{r.name}</span><span className="min-w-0 flex-1 truncate text-[12px] text-fg-3" title={r.path}>{r.path}</span>{r.repoId === null && <span className="shrink-0 text-[12px] text-fg-3">sin abrir</span>}</label></li>
          ))}
        </ul>
        <p className="mt-1 text-[12px] text-fg-3">Los abiertos y los recientes. Un repositorio está en un solo espacio.</p>
      </fieldset>
      <section aria-label="Orígenes de tareas">
        <h3 className="mb-1 font-medium">Orígenes de tareas</h3>
        {sources.length === 0 ? <p className="text-fg-3">Ninguno todavía.</p> : (
          <ul className="rounded-md border bg-base py-1">
            {sources.map((s, i) => (
              <li key={`${nameOf(s)}${detailOf(s)}`} className="flex min-w-0 items-center gap-2.5 px-2.5 py-1"><SourceIcon provider={s.provider} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{nameOf(s)}</span><span className="block truncate text-[12px] text-fg-3">{detailOf(s)}</span></span>
                <Button variant="ghost" size="icon-sm" aria-label={`Quitar ${nameOf(s)}`} onClick={() => setSources((all) => all.filter((_, x) => x !== i))}><Trash2 size={13} /></Button></li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {suggested.map((c) => <Button key={`${c.remote}${c.label}`} size="sm" title={`Según el remoto ${c.remote}`} onClick={() => add(c.source)}><Plus size={13} /> {c.label}</Button>)}
          <Button size="sm" variant="ghost" aria-expanded={adding === 'github'} onClick={() => setAdding(adding === 'github' ? null : 'github')}>Otro de GitHub…</Button>
          <Button size="sm" variant="ghost" aria-expanded={adding === 'azure'} onClick={() => setAdding(adding === 'azure' ? null : 'azure')}>Azure Boards…</Button>
        </div>
        {adding === 'github' && <GithubForm onAdd={add} />}
        {adding === 'azure' && <AzureForm onAdd={add} start={candidates.find((c) => c.source.provider === 'azure')?.source as AzureSource | undefined} />}
      </section>
      {error && <div role="alert"><Warn>{error.message}</Warn></div>}
      <p className="mt-4 border-t pt-3 text-[12px] text-pretty text-fg-3">Trama guarda la última lista de cada origen, sin descripciones ni comentarios, para poder verla sin conexión. <button type="button" className="text-accent hover:underline" onClick={() => void call('clearTaskCache').then(() => notify(tab, { tone: 'ok', title: 'Listas guardadas borradas' }), () => undefined)}>Borrar lo guardado</button></p>
    </Dialog>
  )
}

function GithubForm({ onAdd }: { onAdd: (s: TaskSource) => void }) {
  const [repo, setRepo] = useKept('dialog:space:github', '')
  const ok = /^[\w-]+\/[\w.-]+$/.test(repo.trim())
  const add = (): void => { if (ok) onAdd({ provider: 'github', repo: repo.trim(), stableId: null }) }
  return <div className="mt-2.5 flex items-start gap-2 rounded-md border px-3 pt-2.5"><div className="flex-1"><Field label="Repositorio de GitHub" hint="Por ejemplo, el original del que has hecho un fork.">{(p) => <Input {...p} autoFocus value={repo} placeholder="dueño/nombre" onChange={(e) => setRepo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />}</Field></div><Button className="mt-6" disabled={!ok} onClick={add}>Añadir</Button></div>
}

/** Organización, proyecto y, si se quiere, un equipo o una consulta que acoten. Cada paso pregunta a Azure lo que hay. */
function AzureForm({ onAdd, start }: { onAdd: (s: TaskSource) => void; start: AzureSource | undefined }) {
  const [org, setOrg] = useKept('dialog:space:org', start?.org ?? '')
  const [projects, setProjects] = useState<AzureOption[] | null>(null)
  const [project, setProject] = useState('')
  const [teams, setTeams] = useState<AzureOption[]>([])
  const [queries, setQueries] = useState<AzureOption[]>([])
  const [scope, setScope] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const running = useRef<string | null>(null)
  useEffect(() => () => { if (running.current) void call('cancelOperation', running.current).catch(() => undefined) }, [])
  const ask = async (label: string, task: (op: () => string) => Promise<void>): Promise<void> => {
    if (running.current) void call('cancelOperation', running.current).catch(() => undefined)
    const turn = operationId('azure')
    running.current = turn
    let n = 0
    setBusy(label); setError(null)
    try { await task(() => (n++ === 0 ? turn : `${turn}-${n}`)) } catch (e) { const info = toInfo(e); if (running.current === turn && info.code !== 'CANCELLED') setError(info) } finally { if (running.current === turn) { running.current = null; setBusy(null) } }
  }
  const look = (): Promise<void> => ask('Buscando proyectos…', async (op) => {
    setProjects(null); setProject(''); setTeams([]); setQueries([]); setScope('')
    const found = await call('azureOptions', 'projects', org.trim(), null, op())
    setProjects(found)
    const own = found.find((p) => p.name.toLowerCase() === start?.project.toLowerCase()) ?? (found.length === 1 ? found[0] : undefined)
    if (own) await pick(own.name, op)
  })
  const pick = async (next: string, op: () => string): Promise<void> => {
    setProject(next); setScope(''); setTeams([]); setQueries([])
    const [t, q] = await Promise.all([call('azureOptions', 'teams', org.trim(), next, op()), call('azureOptions', 'queries', org.trim(), next, op()).catch(() => [])])
    setTeams(t); setQueries(q)
  }
  const add = (): Promise<void> => ask('Leyendo el equipo…', async (op) => {
    const id = projects?.find((p) => p.name === project)?.id ?? null
    const base: AzureSource = { provider: 'azure', org: org.trim(), project, stableId: id, team: null, areas: [], query: null }
    const [kind, value] = [scope.slice(0, 2), scope.slice(2)]
    if (kind === 'q:') onAdd({ ...base, query: queries.find((q) => q.id === value) ?? null })
    else if (kind === 't:') onAdd({ ...base, team: value, areas: await call('azureAreas', org.trim(), project, value, op()) })
    else onAdd(base)
  })
  return (
    <div className="mt-2.5 rounded-md border px-3 pt-2.5 pb-3">
      <div className="flex items-start gap-2"><div className="flex-1"><Field label="Organización de Azure DevOps" hint="Lo que va detrás de dev.azure.com/">{(p) => <Input {...p} autoFocus value={org} placeholder="mi-organizacion" onChange={(e) => { setOrg(e.target.value); setProjects(null) }} onKeyDown={(e) => { if (e.key === 'Enter') void look() }} />}</Field></div><Button className="mt-6" disabled={org.trim() === '' || busy !== null} onClick={() => void look()}>Ver proyectos</Button></div>
      {projects && (projects.length === 0 ? <p className="text-fg-3">Tu cuenta no ve ningún proyecto ahí.</p> : (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
          <label htmlFor="az-project">Proyecto</label><Select id="az-project" value={project} disabled={busy !== null} onChange={(e) => { const next = e.target.value; void ask('Leyendo el proyecto…', (op) => pick(next, op)) }}>{!project && <option value="" disabled>Elige un proyecto</option>}{projects.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}</Select>
          {project && <><label htmlFor="az-scope">Qué tareas</label><Select id="az-scope" value={scope} disabled={busy !== null} onChange={(e) => setScope(e.target.value)}><option value="">Todas las del proyecto</option>{teams.length > 0 && <optgroup label="Solo las de un equipo">{teams.map((t) => <option key={t.id} value={`t:${t.name}`}>{t.name}</option>)}</optgroup>}{queries.length > 0 && <optgroup label="Una consulta guardada">{queries.map((q) => <option key={q.id} value={`q:${q.id}`}>{q.name}</option>)}</optgroup>}</Select></>}
        </div>
      ))}
      <div className="mt-2.5 flex items-center justify-end gap-2">{busy && <span role="status" className="mr-auto text-fg-2">{busy}</span>}{project && <Button variant="primary" disabled={busy !== null} onClick={() => void add()}>Añadir</Button>}</div>
      {error && <div role="alert"><Warn><p>{error.message}</p>{error.detail && error.detail !== 'missing' && error.detail !== 'unsafe' && <pre className="code selectable mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}{error.code === 'AZ_EXTENSION' && <code className="code selectable">az extension add --name azure-devops</code>}{error.code === 'AZURE_AUTH' && <code className="code selectable">az login</code>}</Warn></div>}
    </div>
  )
}
