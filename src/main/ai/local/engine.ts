import { spawn, type ChildProcess } from 'node:child_process'
import { constants, freemem, setPriority } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { AppError } from '../../git/app-error'
import type { Segment } from './prompt'

/** Cómo se arranca el auxiliar. Lo decide el proceso principal con rutas propias: nada de esto llega de la interfaz. */
export interface Launch { file: string; args: string[]; env?: NodeJS.ProcessEnv; cwd?: string }
export interface Plan {
  /** Memoria que ocupa el modelo cargado del todo, en bytes. */
  weight: number
  launch: (options: { threads: number; repack: boolean }) => Promise<Launch>
}
export interface EngineOptions {
  threads: number
  freeMemory?: () => number
  idleMs?: number
  loadMs?: number
  answerMs?: number
  /** Margen para que el auxiliar obedezca antes de cerrarlo a la fuerza. */
  graceMs?: number
  watchMs?: number
}
export interface Generation { prefix: Segment[]; content: Segment[]; grammar: string; maxTokens: number }
export interface Generated { text: string; stop: string; promptTokens: number; cachedTokens: number; outputTokens: number; promptMs: number; outputMs: number; memory: { peak: number; anon: number } }
export type Phase = 'loading' | 'generating'
export interface Loaded { level: string; context: number; threads: number; loadMs: number; memory: { peak: number; anon: number } }

const MiB = 1024 * 1024
/** Con menos memoria libre que esto no se carga nada, y lo cargado se suelta. */
export const MIN_FREE = 300 * MiB
const MAX_LINE = 4 * MiB

const gone = (): AppError => new AppError('AI_UNAVAILABLE', 'El modelo local se ha cerrado de forma inesperada. Tu mensaje no ha cambiado; puedes volver a pedirlo.')
export const stopped = (signal: AbortSignal): AppError => signal.reason === 'timeout'
  ? new AppError('TIMEOUT', 'El modelo local ha tardado demasiado y se ha detenido. Tu mensaje no ha cambiado.')
  : new AppError('CANCELLED', 'Propuesta cancelada.')

interface Waiting { resolve: (value: Record<string, unknown>) => void; reject: (error: unknown) => void }
interface Running { child: ChildProcess; ready: Promise<Loaded>; waiting: Map<string, Waiting>; closed: Promise<void> }

/**
 * El auxiliar que ejecuta el modelo. Se carga cuando hace falta, atiende una petición a la vez en toda la aplicación y se
 * suelta tras un minuto sin uso, o antes si el equipo se queda sin memoria. Habla por su entrada y su salida: no hay
 * puertos, y el contenido no pasa por argumentos, archivos ni registros.
 */
export class LocalEngine {
  readonly #options: Required<EngineOptions>
  #running: Running | null = null
  #busy = false
  #idle: NodeJS.Timeout | undefined
  #watch: NodeJS.Timeout | undefined
  #next = 0

  constructor(private readonly plan: Plan, options: EngineOptions) {
    this.#options = { freeMemory: freemem, idleMs: 60_000, loadMs: 60_000, answerMs: 90_000, graceMs: 1_500, watchMs: 5_000, ...options }
  }

  get loaded(): boolean { return this.#running !== null }
  get pid(): number | null { return this.#running?.child.pid ?? null }

  /** Un turno completo: cargar si hace falta, contar y generar. Quien llega mientras hay otro en marcha lo sabe al momento. */
  async use<T>(signal: AbortSignal, onPhase: (phase: Phase) => void, task: (turn: Turn) => Promise<T>): Promise<T> {
    if (this.#busy) throw new AppError('BUSY', 'Ya se está preparando otra propuesta. Espera a que termine o cancélala.')
    this.#busy = true
    clearTimeout(this.#idle)
    try {
      if (signal.aborted) throw stopped(signal)
      if (!this.#running) onPhase('loading')
      const running = this.#running ?? this.#start()
      const info = await this.#limited(running, running.ready, signal, this.#options.loadMs)
      onPhase('generating')
      return await task({
        info,
        count: async (texts) => (await this.#ask(running, { op: 'count', texts }, signal))['tokens'] as number[],
        generate: async (request) => (await this.#ask(running, { op: 'generate', ...request }, signal)) as unknown as Generated
      })
    } finally {
      this.#busy = false
      this.#rest()
    }
  }

  #start(): Running {
    const { freeMemory, threads } = this.#options
    const free = freeMemory()
    if (free < MIN_FREE) throw new AppError('AI_UNAVAILABLE', 'Queda muy poca memoria libre para cargar el modelo local. Cierra algún programa y vuelve a pedirlo, o escribe el mensaje.')
    // Con holgura los pesos se reordenan y va más rápido. Sin ella se mapean del disco: más lento, pero el sistema puede soltarlos.
    const repack = free > this.plan.weight * 2 + 512 * MiB
    const waiting = new Map<string, Waiting>()
    const child = new Promise<ChildProcess>((resolve, reject) => {
      this.plan.launch({ threads, repack }).then(({ file, args, env, cwd }) => {
        const made = spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false, ...(cwd ? { cwd } : {}), env: { GGML_NO_BACKTRACE: '1', ...env } })
        made.once('spawn', () => resolve(made)); made.once('error', reject)
      }, reject)
    })
    const running = { waiting } as Running
    let opened: (info: Loaded) => void
    let failed: (error: unknown) => void
    running.ready = new Promise<Loaded>((resolve, reject) => { opened = resolve; failed = reject })
    running.ready.catch(() => undefined)
    running.closed = child.then((made) => new Promise<void>((done) => {
      running.child = made
      // Lo primero es que Git y el editor sigan yendo bien.
      try { setPriority(made.pid!, constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* no siempre se permite */ }
      made.stdin!.on('error', () => undefined)
      const decoder = new StringDecoder('utf8')
      let pending = ''
      made.stdout!.on('data', (chunk: Buffer) => {
        const lines = (pending + decoder.write(chunk)).split('\n')
        pending = lines.pop()!
        if (pending.length > MAX_LINE) made.kill('SIGKILL')
        for (const line of lines) {
          let message: Record<string, unknown>
          try { message = JSON.parse(line) as Record<string, unknown> } catch { made.kill('SIGKILL'); return }
          if (message['event'] === 'ready') opened(message as unknown as Loaded)
          else if (typeof message['id'] === 'string' && !('event' in message)) {
            const who = waiting.get(message['id'])
            waiting.delete(message['id'])
            who?.resolve(message)
          }
        }
      })
      made.once('close', () => {
        if (this.#running === running) { this.#running = null; this.#quiet() }
        failed(gone())
        for (const { reject } of waiting.values()) reject(gone())
        waiting.clear()
        done()
      })
    }), (error: unknown) => {
      if (this.#running === running) { this.#running = null; this.#quiet() }
      failed(error instanceof AppError ? error : new AppError('AI_NO_MODEL', 'No se ha podido arrancar el modelo local. Reinstala Trama o escribe el mensaje.', { cause: error }))
    })
    this.#running = running
    this.#watch = setInterval(() => { if (!this.#busy && freeMemory() < MIN_FREE) void this.release() }, this.#options.watchMs)
    this.#watch.unref()
    return running
  }

  /** Espera algo del auxiliar con límite de tiempo y cancelación. */
  async #limited<T>(running: Running, work: Promise<T>, signal: AbortSignal, ms: number, onStop?: () => void): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    let abort = (): void => undefined
    try {
      return await Promise.race([work, new Promise<never>((_resolve, reject) => {
        // Si no contesta, no se puede saber qué hace: se cierra entero.
        timer = setTimeout(() => { this.#kill(running); reject(stopped(AbortSignal.abort('timeout'))) }, ms)
        abort = () => { if (onStop) onStop(); else this.#kill(running); reject(stopped(signal)) }
        if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true })
      })])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }

  async #ask(running: Running, message: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const id = String(++this.#next)
    const reply = new Promise<Record<string, unknown>>((resolve, reject) => running.waiting.set(id, { resolve, reject }))
    reply.catch(() => undefined)
    if (this.#running !== running) throw gone()
    running.child.stdin!.write(`${JSON.stringify({ id, ...message })}\n`)
    const answer = await this.#limited(running, reply, signal, this.#options.answerMs, () => {
      running.child.stdin?.write(`${JSON.stringify({ id, op: 'cancel' })}\n`)
      // Suele parar en milisegundos y queda cargado para la siguiente. Si no obedece, se cierra.
      const timer = setTimeout(() => this.#kill(running), this.#options.graceMs)
      void reply.catch(() => undefined).then(() => clearTimeout(timer))
    })
    if (typeof answer['error'] === 'string') throw new AppError('AI_BAD_RESPONSE', answer['error'] === 'context' ? 'Los cambios no caben en el modelo local. Prepara menos archivos o escribe el mensaje.' : 'El modelo local no ha podido procesar los cambios. Tu mensaje no ha cambiado.')
    return answer
  }

  #kill(running: Running): void { running.child?.kill('SIGKILL') }
  #quiet(): void { clearTimeout(this.#idle); clearInterval(this.#watch) }
  #rest(): void {
    clearTimeout(this.#idle)
    if (!this.#running) return
    this.#idle = setTimeout(() => void this.release(), this.#options.idleMs)
    this.#idle.unref()
  }

  /** Devuelve la memoria. Cierra la entrada, que basta para que termine, y si no lo hace lo cierra a la fuerza. */
  async release(): Promise<void> {
    const running = this.#running
    if (!running || this.#busy) return
    this.#quiet()
    this.#running = null
    running.child?.stdin?.end()
    const timer = setTimeout(() => this.#kill(running), this.#options.graceMs)
    await running.closed
    clearTimeout(timer)
  }

  /** Al cerrar la aplicación no se espera a nadie. */
  dispose(): void {
    const running = this.#running
    this.#quiet()
    this.#running = null
    if (running) this.#kill(running)
  }
}

export interface Turn {
  info: Loaded
  count: (texts: string[]) => Promise<number[]>
  generate: (request: Generation) => Promise<Generated>
}

/** Deja sitio al resto del equipo: la mitad de los núcleos lógicos, y nunca más de seis. */
export const threadsFor = (cores: number): number => (cores <= 2 ? Math.max(1, cores) : Math.min(6, Math.max(2, Math.floor(cores / 2))))
