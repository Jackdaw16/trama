import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, operationId, toInfo } from '@/lib/api'
import { applyChange, blankText, loadTasks, providerName, setTaskDraft, writeTask } from '@/state/tasks'
import { closeDialog, notify, useRepoTab, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { TaskTypes } from '../../../../shared/types'
import { Warn } from '../compare/MergeDialog'

const area = 'code block h-52 w-full resize-y rounded-md border border-line-strong bg-base px-3 py-2 leading-relaxed outline-none focus-visible:border-accent disabled:text-fg-3 short:h-32'

export const TaskDialog = ({ task }: { task: string | null }) => (task === null ? <NewTask /> : <EditTask task={task} />)

/** Lo escrito se conserva hasta que se guarda o se descarta, también si alguien ha cambiado la tarea mientras tanto. */
function EditTask({ task }: { task: string }) {
  const tab = useRepoTab()
  const key = `edit:${task}`
  const detail = useTab((s) => (s.tasks.detail?.row.key === task ? s.tasks.detail : null))
  const draft = useTab((s) => s.tasks.drafts[key])
  const writing = useTab((s) => s.tasks.writing !== null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  if (!detail) return <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} title="Editar tarea" footer={<Button onClick={() => closeDialog(tab)}>Cerrar</Button>}><p role="status" className="text-fg-2">Leyendo la tarea…</p></Dialog>
  const { row, richBody } = detail
  const [title, body] = [draft?.title ?? row.title, draft?.body ?? detail.body]
  const write = (patch: { title?: string; body?: string }): void => setTaskDraft(tab, key, { ...(draft ?? blankText({ title, body })), ...patch })
  const changed = title.trim() !== row.title || (!richBody && body !== detail.body)
  const save = async (): Promise<void> => {
    if (!changed || title.trim() === '' || writing) return
    setError(null)
    const failed = await applyChange(tab, detail, { kind: 'edit', title, body: richBody || body === detail.body ? null : body })
    if (failed) { setError(failed); return }
    setTaskDraft(tab, key, null); closeDialog(tab)
  }
  const drop = (): void => { setTaskDraft(tab, key, null); closeDialog(tab) }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !writing) closeDialog(tab) }} className="w-[min(680px,calc(100vw-48px))]" title={`Editar ${row.ref}`} description={`Cambia el título y la descripción en ${providerName(row)}${detail.account ? `, con la cuenta ${detail.account}` : ''}. Nada más.`}
      footer={<>{draft && <Button className="mr-auto" disabled={writing} onClick={drop}>Descartar lo escrito</Button>}<Button disabled={writing} onClick={() => closeDialog(tab)}>Cerrar</Button><Button variant="primary" loading={writing} disabled={!changed || writing || title.trim() === ''} onClick={() => void save()}>Guardar en {providerName(row)}</Button></>}>
      {error && <div role="alert" className="mb-3"><Warn><p>{error.message}</p>{error.code === 'TASK_CHANGED' && <p className="mt-1 text-fg-2">Ahora se llama «{row.title}» y está en «{row.state}». Lo que has escrito sigue abajo: compáralo antes de volver a guardar.</p>}{error.detail && <pre className="code selectable mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</Warn></div>}
      <Field label="Título">{(p) => <Input {...p} value={title} maxLength={255} disabled={writing} onChange={(e) => write({ title: e.target.value })} />}</Field>
      <Field label="Descripción" hint={richBody ? `Tiene formato que aquí se perdería. Edítala en ${providerName(row)}.` : undefined}>{(p) => <textarea {...p} value={body} maxLength={60_000} disabled={writing || richBody} onChange={(e) => write({ body: e.target.value })} spellCheck={false} className={area} />}</Field>
    </Dialog>
  )
}

function NewTask() {
  const tab = useRepoTab()
  const setup = useTab((s) => s.tasks.setup)
  const draft = useTab((s) => s.tasks.drafts['new'])
  const writing = useTab((s) => s.tasks.writing !== null)
  const [types, setTypes] = useState<{ source: string; data: TaskTypes } | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const sources = setup?.space.sources ?? []
  const [blank] = useState(() => blankText())
  const text = draft ?? blank
  const source = sources.find((s) => s.id === text.source) ?? sources[0]
  const write = (patch: Partial<typeof text>): void => setTaskDraft(tab, 'new', { ...text, ...patch })
  const id = source?.id
  useEffect(() => {
    if (!id) return
    const op = operationId('tipos')
    let live = true
    call('taskTypes', id, op).then((data) => { if (live) { setTypes({ source: id, data }); setError(null) } }, (e: unknown) => { const info = toInfo(e); if (live && info.code !== 'CANCELLED') setError(info) })
    return () => { live = false; void call('cancelOperation', op).catch(() => undefined) }
  }, [id])
  const known = types && types.source === id ? types.data : null
  const azure = source?.source.provider === 'azure'
  const type = known?.types.find((t) => t.name === text.type) ?? known?.types[0]
  const fields = type?.required ?? []
  const ready = source && known && text.title.trim() !== '' && (!azure || type) && fields.every((f) => (text.fields[f.id] ?? '').trim() !== '')
  const create = async (): Promise<void> => {
    if (!ready || writing) return
    setError(null)
    const sent = { type: azure ? type!.name : null, title: text.title, body: text.body, mine: text.mine, fields: Object.fromEntries(fields.map((f) => [f.id, text.fields[f.id]!])) }
    const result = await writeTask(tab, 'Creando', (op) => call('createTask', source.id, sent, text.attempt, op))
    if (!result) return
    if ('error' in result) { setTaskDraft(tab, 'new', text); setError(result.error); return }
    setTaskDraft(tab, 'new', null); closeDialog(tab)
    notify(tab, { tone: 'ok', title: `${result.done.ref} creada` })
    await loadTasks(tab, false)
  }
  const where = source ? `${source.source.provider === 'github' ? 'GitHub' : 'Azure Boards'}, en ${source.label}${known?.account ? `, con la cuenta ${known.account}` : ''}` : ''
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !writing) closeDialog(tab) }} className="w-[min(680px,calc(100vw-48px))]" title="Nueva tarea" description={where && `Se crea en ${where}.`}
      footer={<>{draft && <Button className="mr-auto" disabled={writing} onClick={() => { setTaskDraft(tab, 'new', null); closeDialog(tab) }}>Descartar</Button>}<Button disabled={writing} onClick={() => closeDialog(tab)}>Cerrar</Button><Button variant="primary" loading={writing} disabled={!ready || writing} onClick={() => void create()}>{error?.code === 'RESULT_UNKNOWN' ? 'Comprobar y crear' : 'Crear tarea'}</Button></>}>
      {error && <div role="alert" className="mb-3"><Warn><p>{error.message}</p>{error.detail && error.code !== 'AZ_MISSING' && <pre className="code selectable mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-fg-2">{error.detail}</pre>}</Warn></div>}
      {(sources.length > 1 || azure) && (
        <div className="mb-3.5 flex flex-wrap gap-x-4 gap-y-2">
          {sources.length > 1 && <label className="flex items-center gap-2">Dónde <Select value={source?.id ?? ''} disabled={writing} onChange={(e) => write({ source: e.target.value, type: null, fields: {}, attempt: crypto.randomUUID() })}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</Select></label>}
          {azure && known && <label className="flex items-center gap-2">Tipo <Select value={type?.name ?? ''} disabled={writing} onChange={(e) => write({ type: e.target.value, fields: {} })}>{known.types.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</Select></label>}
        </div>
      )}
      <Field label="Título">{(p) => <Input {...p} autoFocus value={text.title} maxLength={255} disabled={writing} onChange={(e) => write({ title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') void create() }} />}</Field>
      <Field label="Descripción" hint={azure ? 'Azure la guarda como texto, sin Markdown.' : 'GitHub la enseña como Markdown.'}>{(p) => <textarea {...p} value={text.body} maxLength={60_000} disabled={writing} onChange={(e) => write({ body: e.target.value })} spellCheck={false} className={area} />}</Field>
      {fields.map((f) => (
        <Field key={f.id} label={f.name} hint={f.help ?? 'Este tipo lo exige.'}>{(p) => f.options.length > 0
          ? <Select {...p} className="w-full" value={text.fields[f.id] ?? ''} disabled={writing} onChange={(e) => write({ fields: { ...text.fields, [f.id]: e.target.value } })}><option value="" disabled>Elige un valor</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}</Select>
          : <Input {...p} value={text.fields[f.id] ?? ''} disabled={writing} onChange={(e) => write({ fields: { ...text.fields, [f.id]: e.target.value } })} />}</Field>
      ))}
      <label className="flex w-fit items-center gap-2"><Checkbox label="Asignármela" checked={text.mine} disabled={writing} onChange={(mine) => write({ mine })} /> Asignármela</label>
      {!known && !error && <p role="status" className="mt-2 text-fg-3">Consultando qué se puede crear…</p>}
    </Dialog>
  )
}
