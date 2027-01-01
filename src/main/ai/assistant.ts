import { randomUUID } from 'node:crypto'
import type { AiDraft, AiLanguage, AiPreview, AiState, AiSuggestion, Context, Telling, Told } from '../../shared/types'
import { AppError } from '../git/app-error'
import type { Repo } from '../git/repo'
import { compareEnds, resolveEnd } from '../git/compare'
import type { RepoSession } from '../git/session'
import { findSecret } from '../safety/secrets'
import { collect, type Collected, type Scope } from './collect'
import { draftLocally, type DraftRequest, type LocalModel } from './local/draft'
import type { Phase } from './local/engine'
import { isOrder } from './local/context'
import { mergeLocally, tellLocally } from './local/tell'
import { contentFor, nameGrammar, namePrefix } from './local/prompt'
import { ENDPOINT, REQUEST_TIMEOUT, SYSTEM_PROMPT, buildContent, collectStagedPatch, requestBody, sendRequest, type AiTransport } from './request'

interface PreviewRecord {
  preview: AiPreview
  session: RepoSession
  headKey: string
  indexKey: string
  createdAt: number
}

export interface AssistantSettings {
  /** El usuario ha elegido Anthropic en este repositorio. */
  usesAnthropic(repo: Repo): boolean
  model(): string
  language(): AiLanguage
}

interface DraftRecord { session: RepoSession; createdAt: number; current: () => Promise<boolean> }
/** Qué se pide al modelo local: lo preparado, o lo que aporta una rama a otra. */
export type DraftTarget = { kind: 'commit'; ctx: Context } | { kind: 'pr'; ctx: Context; target: string; source: string }

const PREVIEW_TTL = 15 * 60_000
/** De un diff mayor solo se usa la lista de archivos: el modelo no iba a leerlo. */
const LOCAL_PATCH_BYTES = 4 * 1024 * 1024

/**
 * Propone textos, nunca los usa. El modelo local lee lo que haga falta sin que nada salga del equipo. Anthropic es otra
 * vía, que se elige a propósito: su clave vive solo en memoria de este proceso y nunca vuelve a la interfaz, y cada envío
 * exige una vista previa ligada a HEAD, rama e índice. Un fallo de una nunca lleva a la otra.
 */
export class Assistant {
  #key: string | null = null
  readonly #previews = new Map<string, PreviewRecord>()
  readonly #running = new Map<string, AbortController>()

  readonly #drafts = new Map<string, DraftRecord>()
  readonly #drafting = new Map<AbortController, RepoSession>()

  constructor(private readonly settings: AssistantSettings, private readonly transport: AiTransport, private readonly local: LocalModel | null = null) {}

  state(session: RepoSession | null): AiState {
    return {
      engine: session !== null && this.settings.usesAnthropic(session.repo) ? 'anthropic' : 'local',
      language: this.settings.language(), local: this.local?.name ?? null, hasKey: this.#key !== null, model: this.settings.model()
    }
  }

  setKey(raw: string): void {
    const key = raw.trim()
    if (!/^[\x21-\x7e]{20,300}$/.test(key)) throw new AppError('AI_AUTH', 'Eso no parece una clave de API.')
    this.#key = key
  }

  clearKey(): void {
    this.#key = null
    for (const c of this.#running.values()) c.abort('cancelled')
    this.#previews.clear()
  }

  // ── Modelo local ─────────────────────────────────────────────────────────

  async draft(session: RepoSession, what: DraftTarget, language: AiLanguage, outer: AbortSignal, onPhase: (phase: Phase) => void): Promise<AiDraft> {
    if (!this.local) throw new AppError('AI_NO_MODEL', 'Esta copia de Trama no lleva el modelo local. Reinstálala o escribe el texto.')
    const controller = new AbortController()
    const abort = (): void => controller.abort(outer.reason)
    if (outer.aborted) abort(); else outer.addEventListener('abort', abort, { once: true })
    this.#drafting.set(controller, session)
    const { signal } = controller
    try {
      const { request, range, current } = what.kind === 'commit' ? await this.#staged(session, what.ctx, signal) : await this.#range(session, what, signal)
      const made = await draftLocally(this.local, { ...request, language }, signal, onPhase)
      if (signal.aborted) throw new AppError('CANCELLED', 'Propuesta cancelada.')
      if (!(await current())) throw staleDraft(what.kind)
      // Una propuesta por repositorio y tipo: la nueva sustituye a la que no se usó.
      for (const [id, r] of this.#drafts) if (r.session === session && id.startsWith(what.kind)) this.#drafts.delete(id)
      const draftId = `${what.kind}:${randomUUID()}`
      this.#drafts.set(draftId, { session, createdAt: Date.now(), current })
      return { draftId, kind: what.kind, ...made, range }
    } finally {
      outer.removeEventListener('abort', abort)
      this.#drafting.delete(controller)
    }
  }

  /**
   * Palabras del título de una tarea para nombrar su rama, siempre con el modelo local. Lo que lee lo ha escrito cualquiera:
   * si parece una orden o lleva credenciales, no lo lee. Y solo valen palabras que estén en el título.
   */
  async nameWords(title: string, signal: AbortSignal): Promise<string | null> {
    const { local } = this
    if (!local) throw new AppError('AI_NO_MODEL', 'Esta copia de Trama no lleva el modelo local. Escribe el nombre o usa el que propone la regla.')
    const text = title.replace(/\s+/g, ' ').trim().slice(0, 300)
    if (isOrder(text) || findSecret(text)) return null
    const answer = await local.engine.use(signal, () => undefined, ({ generate }) => generate({ prefix: namePrefix(local.template), content: contentFor(text, local.template), grammar: nameGrammar, maxTokens: 32 }))
    if (signal.aborted) throw new AppError('CANCELLED', 'Propuesta cancelada.')
    const plain = (s: string): string[] => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    const [words, known] = [plain(answer.text), new Set(plain(text))]
    return words.length >= 2 && words.every((w) => known.has(w)) ? words.join('-') : null
  }

  /**
   * Explicar un fallo, contar en qué se ha trabajado o proponer cómo queda un conflicto. Solo con el modelo local, y solo con datos
   * de este repositorio. Nada de lo que escribe se aplica: se enseña junto a lo que ha leído.
   */
  async tell(session: RepoSession, ctx: Context, what: Telling, language: AiLanguage, outer: AbortSignal, onPhase: (phase: Phase) => void): Promise<Told> {
    const { local } = this
    if (!local) throw new AppError('AI_NO_MODEL', 'Esta copia de Trama no lleva el modelo local.')
    const controller = new AbortController()
    const abort = (): void => controller.abort(outer.reason)
    if (outer.aborted) abort(); else outer.addEventListener('abort', abort, { once: true })
    this.#drafting.set(controller, session)
    const { signal } = controller
    const safe = (text: string): string => { if (findSecret(text)) throw new AppError('AI_BLOCKED', 'Ese texto parece contener credenciales. El modelo no lee nada.'); return text }
    try {
      let told: Told
      if (what.kind === 'conflict') {
        const doc = await session.readConflict(ctx, what.fileId)
        const clash = doc.kind === 'text' && doc.key === what.key ? doc.segments.filter((s) => s.kind === 'conflict')[what.index] : undefined
        if (!clash) throw new AppError('STALE_STATE', 'El archivo ha cambiado desde que lo abriste aquí. Míralo otra vez.')
        safe([...clash.ours, ...(clash.base ?? []), ...clash.theirs].join('\n'))
        told = await mergeLocally(local, clash, signal, onPhase)
      } else if (what.kind === 'activity') {
        const digest = await session.digest(ctx, { kind: 'activity', days: what.days, mine: what.mine })
        if (digest.commits.length === 0) throw new AppError('NOT_FOUND', digest.stop ?? 'No hay nada que contar.')
        told = await tellLocally(local, 'activity', safe(`Commits:\n${digest.commits.map((c) => `- ${c.subject}`).join('\n')}`), language, signal, onPhase)
      } else {
        const now = await session.peek()
        const { head, upstream } = now
        const state = head.kind !== 'branch' ? (head.kind === 'detached' ? 'sin rama activa' : 'sin ningún commit') : upstream ? `${head.branch} sigue a ${upstream.name}${upstream.ahead === undefined ? '' : `, ${upstream.ahead} por delante y ${upstream.behind} por detrás`}` : `${head.branch} no sigue a ninguna rama remota`
        told = await tellLocally(local, 'error', safe([`Mensaje: ${what.message.replace(/\s+/g, ' ')}`, `Estado: ${state}`, ...(what.detail ? ['Salida de Git:', ...what.detail.split('\n').slice(0, 30)] : [])].join('\n')), language, signal, onPhase)
      }
      if (signal.aborted) throw new AppError('CANCELLED', 'Propuesta cancelada.')
      return told
    } finally {
      outer.removeEventListener('abort', abort)
      this.#drafting.delete(controller)
    }
  }

  /** Justo antes de aplicar: lo que describe sigue siendo lo que hay. */
  async confirmDraft(session: RepoSession, draftId: string): Promise<null> {
    const record = this.#drafts.get(draftId)
    this.#drafts.delete(draftId)
    if (record?.session !== session || Date.now() - record.createdAt > PREVIEW_TTL || !(await record.current())) throw staleDraft(draftId.startsWith('pr') ? 'pr' : 'commit')
    return null
  }

  #read(session: RepoSession, scope: Scope, signal: AbortSignal): Promise<Collected> {
    return collect(session.runner, session.repo, scope, { maxBytes: LOCAL_PATCH_BYTES, whole: false, nothing: 'El modelo no lee nada' }, signal)
  }
  async #staged(session: RepoSession, ctx: Context, signal: AbortSignal): Promise<Material> {
    const state = await session.verifyIndex(ctx)
    const collected = await this.#read(session, { kind: 'index' }, signal)
    await session.verifyIndex(ctx)
    return {
      request: { kind: 'commit', collected }, range: null,
      current: async () => { const now = await session.peek(); return now.headKey === state.headKey && now.indexKey === state.indexKey }
    }
  }
  async #range(session: RepoSession, { ctx, target, source }: { ctx: Context; target: string; source: string }, signal: AbortSignal): Promise<Material> {
    if (ctx.repoId !== session.id) throw new AppError('STALE_STATE', 'Ese repositorio ya no está abierto.')
    const state = await session.peek()
    const found = await compareEnds(session.runner, session.repo, state, target, source, signal)
    const [base] = found.bases
    if (!base) throw new AppError('NOT_FOUND', state.shallow.length > 0 ? 'A este clon le falta historia para encontrar la base común de las dos ramas. Haz un Fetch completo o escribe el texto.' : 'Las dos ramas no tienen ninguna base común: no se puede saber qué aporta una a la otra.')
    const commits = found.sourceOnly.rows.map((c) => c.subject)
    if (commits.some((c) => findSecret(c))) throw new AppError('AI_BLOCKED', 'El asunto de un commit parece contener credenciales. El modelo no lee nada.')
    const collected = await this.#read(session, { kind: 'range', from: base, to: found.source.oid }, signal)
    return {
      // Del más antiguo al más nuevo, que es como se cuenta un cambio.
      request: { kind: 'pr', collected, commits: [...commits].reverse() }, range: { base, from: found.target.oid, to: found.source.oid },
      current: async () => {
        const now = await session.peek()
        const ends = await Promise.all([target, source].map((end) => resolveEnd(session.runner, session.repo, now, end).then((r) => r.oid, () => null)))
        return ends[0] === found.target.oid && ends[1] === found.source.oid
      }
    }
  }

  // ── Anthropic ────────────────────────────────────────────────────────────

  async preview(session: RepoSession, ctx: Context, language: AiLanguage): Promise<AiPreview> {
    if (!this.settings.usesAnthropic(session.repo)) throw new AppError('AI_DISABLED', 'Anthropic no está activado en este repositorio.')
    const state = await session.verifyIndex(ctx)
    const collected = await collectStagedPatch(session.runner, session.repo)
    // El índice pudo cambiar entre ambas lecturas: se comprueba que lo recogido es lo que se está viendo.
    await session.verifyIndex(ctx)
    const content = buildContent(language, collected.patch)
    const preview: AiPreview = {
      previewId: randomUUID(), provider: 'Anthropic', endpoint: ENDPOINT, model: this.settings.model(), language,
      files: collected.files, bytes: Buffer.byteLength(JSON.stringify(requestBody(this.settings.model(), content)), 'utf8'),
      system: SYSTEM_PROMPT, content, warnings: collected.warnings
    }
    // Una vista previa por repositorio: preparar la de otro no caduca la que se está leyendo aquí.
    this.#forget(session)
    this.#previews.set(preview.previewId, { preview, session, headKey: state.headKey, indexKey: state.indexKey, createdAt: Date.now() })
    return preview
  }

  async #validate(previewId: string): Promise<PreviewRecord> {
    const record = this.#previews.get(previewId)
    if (!record || Date.now() - record.createdAt > PREVIEW_TTL) throw new AppError('AI_STALE', 'Esta vista previa ha caducado. Vuelve a prepararla.')
    if (!this.settings.usesAnthropic(record.session.repo)) throw new AppError('AI_DISABLED', 'Anthropic no está activado en este repositorio.')
    const now = await record.session.peek()
    if (now.headKey !== record.headKey || now.indexKey !== record.indexKey || this.settings.model() !== record.preview.model) {
      this.#previews.delete(previewId)
      throw new AppError('AI_STALE', 'Los cambios preparados ya no son los que revisaste. Vuelve a preparar la vista previa.')
    }
    return record
  }

  async generate(previewId: string): Promise<AiSuggestion> {
    if (this.#running.has(previewId)) throw new AppError('BUSY', 'Ya hay una sugerencia en marcha.')
    const controller = new AbortController()
    this.#running.set(previewId, controller)
    let timer: NodeJS.Timeout | undefined
    try {
      const record = await this.#validate(previewId)
      if (this.#key === null) throw new AppError('AI_NO_KEY', 'Falta la clave de API. Añádela en Ajustes o copia la solicitud.')
      if (controller.signal.aborted) throw new AppError('CANCELLED', 'Sugerencia cancelada.')
      timer = setTimeout(() => controller.abort('timeout'), REQUEST_TIMEOUT)
      const suggestion = await sendRequest(this.transport, this.#key, record.preview.model, record.preview.content, controller.signal)
      if (controller.signal.aborted) throw new AppError('CANCELLED', 'Sugerencia cancelada.')
      await this.#validate(previewId)
      return suggestion
    } finally {
      clearTimeout(timer)
      this.#running.delete(previewId)
    }
  }

  /** Texto para pegar en otro asistente. Pasa por los mismos filtros y por la misma vista previa. */
  async requestText(previewId: string): Promise<string> {
    const { preview } = await this.#validate(previewId)
    return `${preview.system}\n\n${preview.content}\n`
  }

  cancel(previewId: string): void {
    this.#running.get(previewId)?.abort('cancelled')
  }

  #forget(session: RepoSession): string[] {
    const ids = [...this.#previews].filter(([, r]) => r.session === session).map(([id]) => id)
    for (const id of ids) this.#previews.delete(id)
    return ids
  }

  /** Al cerrar una pestaña o retirar el permiso solo se cancela lo de ese repositorio. */
  cancelFor(session: RepoSession): void {
    for (const [controller, owner] of this.#drafting) if (owner === session) controller.abort('cancelled')
    for (const [id, r] of this.#drafts) if (r.session === session) this.#drafts.delete(id)
    for (const id of this.#forget(session)) this.cancel(id)
  }

  /** Al cerrar la aplicación. El auxiliar se cierra aquí mismo: no puede sobrevivir a Trama. */
  dispose(): void {
    for (const c of [...this.#running.values(), ...this.#drafting.keys()]) c.abort('cancelled')
    this.#previews.clear()
    this.#drafts.clear()
    this.local?.engine.dispose()
  }
}

interface Material { request: Omit<DraftRequest, 'language'>; range: AiDraft['range']; current: () => Promise<boolean> }
const staleDraft = (kind: AiDraft['kind']): AppError =>
  new AppError('AI_STALE', kind === 'commit' ? 'Lo preparado ha cambiado desde que se hizo la propuesta. Pídela otra vez.' : 'Las ramas se han movido desde que se hizo la propuesta. Pídela otra vez.')
