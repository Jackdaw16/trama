import { randomUUID } from 'node:crypto'
import type { BrokenRef, CommitRow, HistoryPage } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner, GitStream } from './exec'
import { LOG_FORMAT, LogParser } from './parse-log'
import { tips } from './refs'
import type { Repo } from './repo'

export const PAGE_SIZE = 400
export const IDLE_MS = 60_000

export function historyArgs(hasHead: boolean, broken: BrokenRef[] = []): string[] {
  return [
    'log', '--topo-order', ...tips(broken), ...(hasHead ? ['HEAD'] : []),
    '--no-color', '--no-decorate', '--no-show-signature', '--no-notes', '-z', LOG_FORMAT, '--'
  ]
}

/**
 * Una sesión de historial es un único `git log` leído por lotes. Git se detiene solo cuando la
 * tubería se llena, así que nada se acumula si la interfaz deja de pedir páginas.
 */
class HistorySession {
  readonly id = randomUUID()
  #stream: GitStream | null = null
  #iterator: AsyncGenerator<Buffer, void, void> | null = null
  #parser = new LogParser()
  #ready: CommitRow[] = []
  #ended = false
  #delivered = 0
  #lastOid = ''
  #idle: NodeJS.Timeout | undefined
  #busy: Promise<unknown> = Promise.resolve()

  /** Lectura pedida que todavía no ha llegado. Si se acaba el tiempo, espera aquí a la página siguiente. */
  #waiting: Promise<IteratorResult<Buffer, void>> | null = null

  constructor(
    private readonly runner: GitRunner,
    private readonly repo: Repo,
    private readonly args: string[],
    private readonly hasTips: boolean,
    private readonly refsKey: string,
    private readonly shallow: string[],
    private readonly idleMs: number,
    /** Cuánto se espera a completar una página antes de entregar lo que haya. 0: lo que haga falta. */
    private readonly budgetMs: number,
    private readonly size: number
  ) {}

  next(): Promise<HistoryPage> {
    const page = this.#busy.then(() => this.#read())
    this.#busy = page.catch(() => undefined)
    return page
  }

  async #read(): Promise<HistoryPage> {
    clearTimeout(this.#idle)
    const page = (rows: CommitRow[], done: boolean): HistoryPage => ({ cursor: this.id, rows, done, refsKey: this.refsKey, shallow: this.shallow })
    if (!this.hasTips || (this.#ended && this.#ready.length === 0)) return page([], true)
    if (!this.#ended && !this.#stream) {
      this.#open()
      if (this.#delivered > 0) await this.#resume()
    }
    await this.#fill(this.size + 1, this.budgetMs > 0 ? Date.now() + this.budgetMs : Infinity)
    const rows = this.#ready.splice(0, this.size)
    this.#delivered += rows.length
    this.#lastOid = rows.at(-1)?.oid ?? this.#lastOid
    const done = this.#ended && this.#ready.length === 0
    if (!done && !this.#ended) {
      this.#idle = setTimeout(() => this.#release(), this.idleMs)
      this.#idle.unref?.()
    }
    return page(rows, done)
  }

  #open(): void {
    this.#stream = this.runner.stream({ cwd: this.repo.root, args: this.args })
    this.#iterator = this.#stream.stdout
    this.#waiting = null
    this.#parser = new LogParser()
    this.#ready = []
  }

  async #fill(count: number, until = Infinity): Promise<void> {
    while (this.#ready.length < count && !this.#ended && this.#iterator && this.#stream) {
      this.#waiting ??= this.#iterator.next()
      const step = until === Infinity ? await this.#waiting : await Promise.race([this.#waiting, new Promise<null>((resolve) => { setTimeout(() => resolve(null), Math.max(0, until - Date.now())).unref() })])
      if (step === null) return
      this.#waiting = null
      if (!step.done) {
        this.#ready.push(...this.#parser.push(step.value))
        continue
      }
      const { code, stderr } = await this.#stream.done
      if (code !== 0 && /invalid (?:log-grep )?regex/i.test(stderr)) throw new AppError('BAD_REQUEST', 'Esa expresión no es válida. Si buscas un texto tal cual, elige «un texto».')
      if (code !== 0) throw classifyFailure({ code: code ?? -1, stderr }, 'Git no ha podido leer el historial.')
      this.#ready.push(...this.#parser.end())
      this.#ended = true
      this.#stream = null
      this.#iterator = null
    }
  }

  /** Tras liberar el proceso por inactividad, avanza hasta el mismo punto y comprueba que coincide. */
  async #resume(): Promise<void> {
    let skipped = 0
    let last = ''
    while (skipped < this.#delivered) {
      await this.#fill(1)
      const take = this.#ready.splice(0, this.#delivered - skipped)
      if (take.length === 0) break
      skipped += take.length
      last = take.at(-1)!.oid
    }
    if (skipped !== this.#delivered || last !== this.#lastOid) {
      this.close()
      throw new AppError('HISTORY_CHANGED', 'El historial ha cambiado. Se vuelve a cargar desde el principio.')
    }
  }

  #release(): void {
    this.#stream?.cancel()
    this.#stream = null
    this.#iterator = null
    this.#waiting = null
    this.#ready = []
  }

  /** Termina el proceso sin perder la posición: la página siguiente lo reanuda en el mismo punto. */
  pause(): void {
    this.#busy = this.#busy.then(() => { if (!this.#ended) this.#release() })
  }

  close(): void {
    clearTimeout(this.#idle)
    this.#release()
    this.#ended = true
  }
}

export class HistoryReader {
  readonly #sessions = new Map<string, HistorySession>()

  constructor(private readonly runner: GitRunner, private readonly repo: Repo, private readonly idleMs = IDLE_MS) {}

  async start(options: { hasTips: boolean; hasHead: boolean; refsKey: string; shallow: string[]; broken?: BrokenRef[]; /** Otro recorrido, en vez de todo el historial. */ search?: { args: string[]; budgetMs: number; size: number } }): Promise<HistoryPage> {
    this.closeAll()
    const session = new HistorySession(this.runner, this.repo, options.search?.args ?? historyArgs(options.hasHead, options.broken), options.hasTips, options.refsKey, options.shallow, this.idleMs, options.search?.budgetMs ?? 0, options.search?.size ?? PAGE_SIZE)
    this.#sessions.set(session.id, session)
    return this.#track(session)
  }

  async next(cursor: string): Promise<HistoryPage> {
    const session = this.#sessions.get(cursor)
    if (!session) throw new AppError('CURSOR_EXPIRED', 'Esta lectura del historial ya no está vigente.')
    return this.#track(session)
  }

  async #track(session: HistorySession): Promise<HistoryPage> {
    try {
      const page = await session.next()
      if (!this.#sessions.has(session.id)) throw new AppError('CURSOR_EXPIRED', 'Esta lectura del historial ya no está vigente.')
      if (page.done) this.cancel(session.id)
      return page
    } catch (error) {
      this.cancel(session.id)
      throw error
    }
  }

  cancel(cursor: string): void {
    this.#sessions.get(cursor)?.close()
    this.#sessions.delete(cursor)
  }

  pauseAll(): void {
    for (const s of this.#sessions.values()) s.pause()
  }

  closeAll(): void {
    for (const id of [...this.#sessions.keys()]) this.cancel(id)
  }

  get size(): number {
    return this.#sessions.size
  }
}
