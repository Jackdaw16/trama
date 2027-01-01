import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/overlays'
import { call, toInfo } from '@/lib/api'
import { DEFAULT_COLUMNS } from '@/features/history/HistoryView'
import { setPreferences } from '@/state/app'
import { activeTab, closeShell, notify, openDialog, openShell, report, useShell } from '@/state/store'
import type { AiState } from '../../../../shared/types'

export const DEFAULT_LAYOUT = { sidebar: 220, details: 340 }

export function SettingsDialog() {
  const boot = useShell((s) => s.boot)!
  // Con un diálogo de la ventana abierto no se cambia de pestaña: el proyecto no puede ser otro al guardar.
  const [tab] = useState(activeTab)
  const { theme, diffStyle, refsView } = boot.preferences
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeShell() }} title="Ajustes" className="w-[min(600px,calc(100vw-48px))]"
      footer={<><Button variant="ghost" onClick={() => openShell({ kind: 'shortcuts' })}>Atajos de teclado</Button><Button className="mr-auto" variant="ghost" onClick={() => openShell({ kind: 'log' })}>Registro de Git</Button><Button variant="primary" onClick={closeShell}>Listo</Button></>}>
      <div className="divide-y">
        <Row label="Tema"><Segmented label="Tema" value={theme} onChange={(v) => setPreferences({ theme: v })} options={[{ value: 'dark', label: 'Oscuro' }, { value: 'light', label: 'Claro' }]} /></Row>
        <Row label="Diferencias"><Segmented label="Diferencias" value={diffStyle} onChange={(v) => setPreferences({ diffStyle: v })} options={[{ value: 'unified', label: 'Unificado' }, { value: 'split', label: 'Lado a lado' }]} /></Row>
        <Row label="Ramas"><Segmented label="Ver las ramas" value={refsView} onChange={(v) => setPreferences({ refsView: v })} options={[{ value: 'tree', label: 'Por carpetas' }, { value: 'list', label: 'En una lista' }]} /></Row>
        {tab && <Row label="Identidad"><Button size="sm" onClick={() => { closeShell(); openDialog(tab, { kind: 'identity' }) }}>Nombre, correo y firma de {tab.state.snapshot.name}…</Button></Row>}
        <Row label="Paneles"><Button size="sm" onClick={() => { setPreferences({ layout: DEFAULT_LAYOUT, columns: DEFAULT_COLUMNS }); window.dispatchEvent(new Event('trama:reset-layout')) }}>Restaurar proporciones</Button></Row>
        <Row label="Git">{boot.git.available ? <span className="min-w-0 text-right"><span className="block">{boot.git.info.version}{!boot.git.info.tested && <span className="text-warn"> · versión sin validar con Trama</span>}</span><span className="code selectable block truncate text-fg-3" title={boot.git.info.path}>{boot.git.info.path}</span></span> : <span className="text-warn">No encontrado</span>}</Row>
      </div>
      <Assistant repository={tab ? { id: tab.id, name: tab.state.snapshot.name } : null} />
      <p className="mt-4 text-[12px] text-fg-3">Trama {boot.appVersion}. Sin cuentas, sin telemetría y sin conexiones propias.</p>
    </Dialog>
  )
}
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="flex min-h-11 items-center gap-4 py-1.5"><span className="w-28 shrink-0 font-medium">{label}</span><div className="flex min-w-0 flex-1 justify-end">{children}</div></div>

function Assistant({ repository }: { repository: { id: string; name: string } | null }) {
  const id = repository?.id ?? null
  const fail = (e: unknown): void => { report(activeTab(), e) }
  const [ai, setAi] = useState<AiState | null>(null)
  const [key, setKey] = useState('')
  const [model, setModel] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { call('aiState', id).then((s) => { setAi(s); setModel(s.model) }, (e: unknown) => report(activeTab(), e)) }, [id])
  if (!ai) return null
  const remote = ai.engine === 'anthropic'
  const saveKey = async (): Promise<void> => {
    const value = key
    // El campo se limpia siempre: la clave solo vive en el proceso principal y no vuelve aquí.
    setKey('')
    try { setAi(await call('aiSetKey', id, value)); setError(null); notify(activeTab(), { tone: 'ok', title: 'Clave guardada en memoria hasta que cierres Trama' }) } catch (e) { setError(toInfo(e).message) }
  }
  return (
    <section aria-labelledby="ai-title" className="mt-4 border-t pt-3.5">
      <h3 id="ai-title" className="text-[14px] font-semibold">Asistente de mensajes</h3>
      <p className="mt-1 text-pretty text-fg-2">{ai.local ? `Propone mensajes de commit y textos de pull request en tu equipo, sin conexión, con ${ai.local}. No hay nada que configurar.` : 'Esta copia de Trama no lleva el modelo local.'} Nunca confirma ni publica.</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span className="min-w-0 flex-1 font-medium">{repository ? `En ${repository.name}` : 'En cada repositorio'}</span>
        {repository ? <Segmented label={`Quién propone los mensajes en ${repository.name}`} value={ai.engine} onChange={(engine) => { call('aiConfigure', repository.id, { engine }).then(setAi, fail) }} options={[{ value: 'local', label: 'Local' }, { value: 'anthropic', label: 'Anthropic' }]} /> : <span className="text-fg-3">Local</span>}
      </div>
      <p className="mt-1 text-pretty text-fg-2">{remote ? 'El diff preparado de este repositorio saldrá hacia Anthropic cuando lo pidas. Antes de cada envío verás el contenido exacto. La API se factura aparte de una suscripción.' : repository ? 'Nada sale de tu equipo.' : 'Abre un repositorio para poder elegir Anthropic en él. No se guarda dentro del repositorio.'}</p>
      {remote && (
        <div className="mt-1">
          <Field label="Clave de API" hint={ai.hasKey ? 'Hay una clave en memoria. Se olvida al cerrar Trama.' : 'Opcional: sin clave puedes copiar la solicitud y pegarla en otro asistente.'} error={error}>{(p) => (
            <div className="flex gap-2"><Input {...p} type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={ai.hasKey ? 'Sustituir la clave' : 'Clave de sesión'} /><Button disabled={key.trim() === ''} onClick={() => void saveKey()}>Usar</Button>{ai.hasKey && <Button variant="danger" onClick={() => void call('aiClearKey', id).then(setAi, fail)}>Olvidar</Button>}</div>
          )}</Field>
          <Field label="Modelo" hint="Identificador de un modelo disponible en tu cuenta.">{(p) => <Input {...p} className="code" value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => { if (model !== ai.model) call('aiConfigure', id, { model }).then(setAi, (e: unknown) => { setModel(ai.model); fail(e) }) }} />}</Field>
        </div>
      )}
    </section>
  )
}
