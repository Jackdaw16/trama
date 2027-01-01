import { CircleCheck, Copy, FolderSearch, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlays'
import { Failure } from '@/features/commit/parts'
import { call, toInfo } from '@/lib/api'
import { useKept } from '@/lib/hooks'
import { formatFull, formatNumber, formatWhen, plural, shortOid } from '@/lib/utils'
import { cancelTransport, copyText, runTransport, show } from '@/state/app'
import { copyCommand } from '@/state/refs'
import { closeDialog, openDialog, report, useRepoTab, useShell, useSnapshot, useTab } from '@/state/store'
import type { ErrorInfo } from '../../../../shared/errors'
import type { ConnectionCause, ConnectionCheck, HealthReport, Integrity, OperationKind, RefIssue } from '../../../../shared/types'
import { ThreadProgress } from './ThreadProgress'

const OPERATION: Record<OperationKind, string> = { merge: 'una fusión', rebase: 'un rebase', 'cherry-pick': 'un cherry-pick', revert: 'una reversión', bisect: 'un bisect', sequencer: 'una serie de reversiones', am: 'una aplicación de parches' }

/** Qué le pasa al repositorio. Abre aunque el historial no se pueda leer, y mirar no cambia nada. */
export function HealthDialog() {
  const tab = useRepoTab()
  const { remotes, generation } = useSnapshot()
  const [health, setHealth] = useState<HealthReport | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const read = useCallback((): Promise<void> => call('health', tab.context).then((h) => { setHealth(h); setError(null) }, (e: unknown) => setError(toInfo(e))), [tab])
  useEffect(() => { void read() }, [read, generation])
  return (
    <Dialog open onOpenChange={(o) => { if (!o) closeDialog(tab) }} className="w-[min(700px,calc(100vw-48px))]" title="Diagnóstico" description="Solo mira: no arregla ni borra nada. Donde hay arreglo, tienes la orden para lanzarla tú."
      footer={<><Button variant="ghost" onClick={() => openDialog(tab, { kind: 'moves' })}>Movimientos…</Button><span className="flex-1" /><Button onClick={() => void read()}>Volver a mirar</Button><Button variant="primary" onClick={() => closeDialog(tab)}>Cerrar</Button></>}>
      {error && <Failure error={error} />}
      {health && <>
        <Section title="Referencias">{health.refs.length === 0 ? <Fine>Todas las ramas, tags y copias remotas llevan a un commit que está.</Fine> : health.refs.map((r) => <Issue key={r.ref} issue={r} />)}</Section>
        <Section title="Bloqueos">{health.locks.length === 0 ? <Fine>Ningún programa tiene nada bloqueado.</Fine> : <Locks health={health} />}</Section>
        {health.operations.length > 0 && <Section title="A medias"><ul className="space-y-1">{health.operations.map((o) => <li key={o.worktree} className="flex items-center gap-2"><span className="min-w-0 flex-1 text-pretty">Hay {OPERATION[o.operation]} sin terminar {o.here ? 'en esta carpeta' : <>en <span className="break-all">{o.worktree}</span></>}.</span>{o.here && <Button size="sm" onClick={() => { closeDialog(tab); show(tab, 'changes') }}>Ir a Cambios</Button>}</li>)}</ul></Section>}
      </>}
      <Section title="Conexión" hint={remotes.length === 0 ? 'Este repositorio no tiene remotos.' : 'Pregunta al servidor. Comprobar si puedes publicar ensaya un envío y se detiene antes de enviar nada.'}>{remotes.map((r) => <Connection key={r.name} remote={r.name} url={r.url} />)}</Section>
      <Section title="Integridad" hint="Lee todos los objetos del repositorio y comprueba que están enteros y que no falta ninguno. En uno grande tarda minutos."><Objects /></Section>
    </Dialog>
  )
}

const Section = ({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) => <section aria-label={title} className="border-t py-3 first:border-0 first:pt-0"><h3 className="font-semibold">{title}</h3>{hint && <p className="mt-0.5 text-[12px] text-pretty text-fg-3">{hint}</p>}<div className="mt-1.5">{children}</div></section>
const Fine = ({ children }: { children: ReactNode }) => <p className="flex gap-2 text-fg-2"><CircleCheck size={15} className="mt-0.5 shrink-0 text-add" aria-hidden />{children}</p>

function Issue({ issue: r }: { issue: RefIssue }) {
  const tab = useRepoTab()
  return (
    <article className="mb-2 rounded-md border border-line-strong bg-base px-3 py-2.5 last:mb-0">
      <h4 className="flex gap-2 font-medium"><TriangleAlert size={15} className={r.serious ? 'mt-0.5 shrink-0 text-danger' : 'mt-0.5 shrink-0 text-warn'} aria-hidden /><span className="min-w-0 break-words">{r.title}</span></h4>
      <p className="mt-1 text-pretty text-fg-2">{r.text}</p>
      <p className="code selectable mt-1.5 break-all text-fg-3">{r.ref}{r.target ? ` → ${r.target}` : r.oid ? ` → ${r.oid}` : ''}</p>
      {r.commands.map((c) => <Command key={c} command={c} onCopy={() => void copyCommand(tab, c)} />)}
    </article>
  )
}
const Command = ({ command, onCopy }: { command: string; onCopy: () => void }) => <p className="mt-1.5 flex items-center gap-2 rounded-md border bg-panel py-1 pr-1 pl-2.5"><code className="code selectable min-w-0 flex-1 break-all">{command}</code><Button variant="ghost" size="icon-sm" aria-label={`Copiar ${command}`} title="Copiar la orden" onClick={onCopy}><Copy size={13} /></Button></p>

const LOOK: Record<string, string> = { win32: 'el Administrador de tareas (git.exe)', darwin: 'el Monitor de Actividad (git)', linux: 'un terminal, con «ps aux | grep git»,' }
function Locks({ health }: { health: HealthReport }) {
  const tab = useRepoTab()
  const platform = useShell((s) => s.boot?.platform ?? 'linux')
  return (
    <>
      <p className="text-pretty text-fg-2">Git crea estos archivos mientras escribe y los quita al acabar. {health.busy ? 'Trama está escribiendo ahora mismo: espera un momento y vuelve a mirar.' : 'No es Trama quien los tiene.'} Que uno sea antiguo no demuestra que esté abandonado: antes de borrarlo, cierra editores y terminales que usen el repositorio y comprueba en {LOOK[platform] ?? LOOK['linux']} que no queda ningún Git en marcha.</p>
      <ul aria-label="Bloqueos" className="mt-2 divide-y border-y">{health.locks.map((l) => (
        <li key={l.path} className="flex items-center gap-2 py-1.5">
          <div className="min-w-0 flex-1"><p>Bloquea {l.what}{l.worktree ? <span className="text-fg-3"> de <span className="break-all">{l.worktree}</span></span> : ''}, <time title={formatFull(l.at / 1000)}>{formatWhen(l.at / 1000)}</time></p><p className="code selectable break-all text-fg-3">{l.path}</p></div>
          <Button variant="ghost" size="icon-sm" aria-label="Copiar la ruta" title="Copiar la ruta" onClick={() => void copyText(tab, l.path, 'Ruta')}><Copy size={13} /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Mostrar en su carpeta" title="Mostrar en su carpeta" onClick={() => void call('revealLock', tab.context, l.path).catch((e: unknown) => report(tab, e))}><FolderSearch size={13} /></Button>
        </li>
      ))}</ul>
    </>
  )
}

const CAUSE: Record<ConnectionCause, [title: string, steps: string]> = {
  dns: ['No se encuentra el servidor', 'Comprueba que tienes conexión, que la VPN está puesta si es un servidor de empresa, y que la dirección del remoto está bien escrita.'],
  proxy: ['El proxy no deja pasar', 'Mira http.proxy y https.proxy en la configuración de Git, o pregunta a quien lleva la red qué proxy corresponde.'],
  refused: ['Nadie contesta en ese puerto', 'El servidor existe, pero no acepta la conexión. Puede estar caído, o la red puede cerrar el puerto 22: con SSH, GitHub y GitLab también atienden por el 443.'],
  timeout: ['No contesta a tiempo', 'Suele ser la VPN o un cortafuegos que descarta la conexión sin avisar.'],
  tls: ['No se puede verificar su certificado', 'Algunos antivirus y proxys de empresa cambian el certificado. Pide el de tu empresa y añádelo con http.sslCAInfo. No desactives la comprobación.'],
  cut: ['Se ha cortado a mitad', 'Repite la comprobación. Si pasa siempre, es la red o un servidor saturado.'],
  'host-key': ['SSH no reconoce al servidor', 'Conéctate una vez desde un terminal y compara la huella con la que publica tu proveedor antes de aceptarla. Si antes funcionaba y ha cambiado, pregunta: puede ser otro servidor haciéndose pasar por él.'],
  'auth-ssh': ['No acepta tu clave SSH', 'Comprueba con «ssh-add -l» que la clave está en el agente, y que la parte pública está dada de alta en tu cuenta. Si tu organización usa inicio de sesión único, autoriza la clave también allí.'],
  'auth-https': ['No acepta las credenciales', 'Borra las guardadas en el gestor de credenciales y vuelve a iniciar sesión. Los tokens caducan, y casi ningún servidor admite ya la contraseña de la cuenta.'],
  forbidden: ['Te reconoce, pero no tienes permiso', 'Tu cuenta no puede hacer esto en ese repositorio. Comprueba que no estás entrando con otra cuenta, o pide acceso a quien lo administra.'],
  'not-found': ['No existe o no lo puedes ver', 'Los servidores contestan lo mismo en los dos casos. Revisa la dirección y con qué cuenta entras.'],
  protected: ['La rama está protegida', 'No se puede publicar directamente en ella. Publica en otra rama y abre una PR.'],
  hook: ['Una regla del servidor lo rechaza', 'Mira qué ha contestado: suele decir qué condición no se cumple.'],
  'no-tool': ['A Git le falta un componente', 'Este Git no puede hablar con ese tipo de servidor. Reinstálalo desde su página oficial.'],
  protocol: ['Ese tipo de dirección no se admite', 'Trama solo usa HTTPS y SSH.']
}
function Connection({ remote, url }: { remote: string; url: string }) {
  const tab = useRepoTab()
  const transport = useTab((s) => s.transport)
  const [asking, setAsking] = useState<'read' | 'write' | null>(null)
  const [result, setResult] = useKept<ConnectionCheck | null>(`dialog:health:${remote}`, null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const check = async (what: 'read' | 'write'): Promise<void> => {
    setAsking(what); setError(null); setResult(null)
    try { const r = await runTransport(tab, 'check', `Consultando ${remote}`, (id) => call('checkConnection', tab.context, remote, what, id)); if (r) setResult(r) } catch (e) { const info = toInfo(e); if (info.code !== 'CANCELLED') setError(info) } finally { setAsking(null) }
  }
  const [title, steps] = result?.cause ? CAUSE[result.cause] : ['No se ha podido', 'El servidor ha contestado algo que Trama no reconoce. Debajo está tal cual.']
  const command = `git remote set-head ${remote} --auto`
  return (
    <div className="mb-2.5 last:mb-0">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-40 flex-1 truncate" title={url}><b className="font-semibold">{remote}</b> <span className="text-fg-3">{url}</span></p>
        {asking ? <><span role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={null} /> Preguntando…</span><Button size="sm" onClick={() => cancelTransport(transport)}>Cancelar</Button></>
          : <><Button size="sm" disabled={transport !== null} onClick={() => void check('read')}>Comprobar acceso</Button><Button size="sm" disabled={transport !== null} onClick={() => void check('write')}>Comprobar si puedo publicar</Button></>}
      </div>
      {error && <Failure error={error} />}
      {result?.ok && <div role="status" className="mt-1.5"><Fine><span className="min-w-0 text-pretty">{result.what === 'read' ? 'Contesta y puedes leerlo.' : 'Tu cuenta puede publicar. Que una rama concreta esté protegida solo se sabe al enviar a ella.'} {result.principal && !result.principal.same && <>Su rama principal es <b className="font-semibold text-fg">{result.principal.there}</b>, y este clon {result.principal.here ? <>cree que es {result.principal.here}</> : 'no lo sabe'}.</>}</span></Fine>{result.principal && !result.principal.same && <Command command={command} onCopy={() => void copyCommand(tab, command)} />}</div>}
      {result && !result.ok && <div role="status" className="mt-1.5 rounded-md border border-line-strong bg-base px-3 py-2"><p className="font-medium">{title}</p><p className="mt-0.5 text-pretty text-fg-2">{steps}</p>
        {result.report && <details className="mt-1.5"><summary className="cursor-pointer text-fg-3 hover:text-fg">Qué ha contestado</summary><pre className="code selectable mt-1 max-h-32 overflow-auto whitespace-pre-wrap text-fg-2">{result.report}</pre><Button size="sm" className="mt-1.5" onClick={() => void copyText(tab, `${result.transport} ${result.what}\n${result.report}`, 'Informe')}><Copy size={13} /> Copiar sin datos tuyos</Button></details>}</div>}
    </div>
  )
}

function Objects() {
  const tab = useRepoTab()
  const transport = useTab((s) => s.transport)
  const [result, setResult] = useKept<Integrity | null>('dialog:health:objects', null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const running = transport?.kind === 'integrity'
  const check = async (): Promise<void> => {
    setError(null); setResult(null)
    try { const r = await runTransport(tab, 'integrity', 'Comprobando objetos', (id) => call('checkIntegrity', tab.context, id)); if (r) setResult(r) } catch (e) { const info = toInfo(e); if (info.code !== 'CANCELLED') setError(info) }
  }
  if (running) return <p role="status" className="flex items-center gap-2 text-fg-2"><ThreadProgress percent={transport.percent} /> {transport.phase}{transport.percent === null ? '' : `, ${transport.percent} %`}<Button size="sm" onClick={() => cancelTransport(transport)}>Cancelar</Button></p>
  const bad = result ? result.damaged.length + result.missing.length + result.refs.length : 0
  return (
    <>
      <Button size="sm" disabled={transport !== null} onClick={() => void check()}>{result ? 'Volver a comprobar' : 'Comprobar todos los objetos'}</Button>
      {error && <Failure error={error} />}
      {result && <div role="status" className="mt-2 space-y-2">
        {bad === 0 && <Fine>No falta nada y todo se puede leer.</Fine>}
        {result.damaged.length > 0 && <Lines title={`${plural(result.damaged.length, 'daño', 'daños')} en los archivos de Git`} text="Hay objetos que no se pueden leer. Haz una copia de la carpeta antes de tocar nada, y recupera lo que falte de otro clon o del servidor." lines={result.damaged} />}
        {result.missing.length > 0 && <Lines title={plural(result.missing.length, 'objeto que falta', 'objetos que faltan')} text="Algo los necesita y no están. Si el servidor los tiene, suele bastar con clonar de nuevo y traer a ese clon tus ramas sin publicar." lines={result.missing.map((m) => `${m.type === 'unknown' ? 'objeto' : m.type} ${m.oid}${m.from ? ` (lo necesita ${m.from})` : ''}`)} />}
        {result.refs.length > 0 && <Lines title={plural(result.refs.length, 'referencia con problemas', 'referencias con problemas')} text="Están explicadas arriba, en Referencias." lines={result.refs} />}
        {result.warnings.length > 0 && <Lines title={plural(result.warnings.length, 'aviso de formato', 'avisos de formato')} text="Objetos escritos de una forma poco habitual, casi siempre por herramientas antiguas. Se leen bien y no hay que hacer nada." lines={result.warnings} />}
        {result.limits.map((l) => <p key={l} className="text-pretty text-warn">{l}</p>)}
        {result.loose.commits.length + result.loose.others > 0 && <details><summary className="cursor-pointer text-fg-2 hover:text-fg">{result.loose.commits.length > 0 ? `${plural(result.loose.commits.length, 'commit suelto', 'commits sueltos')}${result.loose.more ? ' o más' : ''}` : 'Restos sueltos'}: no es un daño</summary>
          <p className="mt-1 text-[12px] text-pretty text-fg-3">Es lo que queda al corregir un commit, borrar una rama o descartar un stash. Ninguna rama ni registro lo nombra, y Git lo borrará con el tiempo.{result.loose.others > 0 && ` Hay además ${formatNumber(result.loose.others)} archivos y carpetas sueltos.`}</p>
          <ul aria-label="Commits sueltos" className="mt-1.5 max-h-52 divide-y overflow-y-auto border-y">{result.loose.commits.map((c) => <li key={c.oid} className="flex items-center gap-2 py-1"><span className="code shrink-0 text-fg-3">{shortOid(c.oid)}</span><span className="min-w-0 flex-1 truncate" title={c.subject}>{c.stash && <span className="text-fg-3">stash: </span>}{c.subject || 'Sin asunto'}</span><time className="shrink-0 text-[12px] text-fg-3">{formatWhen(c.time)}</time><Button size="sm" onClick={() => openDialog(tab, { kind: 'branch', start: c.oid, label: `el commit suelto ${shortOid(c.oid)}`, name: `rescate/${shortOid(c.oid)}` })}>Abrir en una rama…</Button></li>)}</ul></details>}
      </div>}
    </>
  )
}
const Lines = ({ title, text, lines }: { title: string; text: string; lines: string[] }) => <div><p className="font-medium">{title}</p><p className="text-pretty text-fg-2">{text}</p><pre className="code selectable mt-1 max-h-32 overflow-auto rounded-md border bg-base px-2.5 py-1.5 whitespace-pre-wrap text-fg-2">{lines.join('\n')}</pre></div>
