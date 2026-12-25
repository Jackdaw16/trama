import { randomUUID } from 'node:crypto'
import type { AiLanguage, AiPreview, AiState, AiSuggestion, Context } from '../../shared/types'
import { AppError } from '../git/app-error'
import type { Repo } from '../git/repo'
import type { RepoSession } from '../git/session'
import { ENDPOINT, REQUEST_TIMEOUT, SYSTEM_PROMPT, buildContent, collectStagedPatch, requestBody, sendRequest, type AiTransport } from './request'

interface PreviewRecord {
  preview: AiPreview
  session: RepoSession
  headKey: string
  indexKey: string
  createdAt: number
}

export interface AssistantSettings {
  isEnabled(repo: Repo): boolean
  model(): string
  language(): AiLanguage
}

const PREVIEW_TTL = 15 * 60_000

/**
 * Asistente opcional. La clave vive solo en memoria de este proceso y nunca vuelve a la interfaz.
 * Cada envío exige una vista previa cuyo identificador queda ligado a HEAD, rama e índice.
 */
export class Assistant {
  #key: string | null = null
  readonly #previews = new Map<string, PreviewRecord>()
  readonly #running = new Map<string, AbortController>()

  constructor(private readonly settings: AssistantSettings, private readonly transport: AiTransport) {}

  state(session: RepoSession | null): AiState {
    return {
      enabled: session !== null && this.settings.isEnabled(session.repo),
      hasKey: this.#key !== null, model: this.settings.model(), language: this.settings.language(), provider: 'Anthropic'
    }
  }

  setKey(raw: string): void {
    const key = raw.trim()
    if (!/^[\x21-\x7e]{20,300}$/.test(key)) throw new AppError('AI_AUTH', 'Eso no parece una clave de API.')
    this.#key = key
  }

  clearKey(): void {
    this.#key = null
    this.cancelAll()
  }

  async preview(session: RepoSession, ctx: Context, language: AiLanguage): Promise<AiPreview> {
    if (!this.settings.isEnabled(session.repo)) throw new AppError('AI_DISABLED', 'El asistente está desactivado en este repositorio.')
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
    if (!this.settings.isEnabled(record.session.repo)) throw new AppError('AI_DISABLED', 'El asistente está desactivado en este repositorio.')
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
    for (const id of this.#forget(session)) this.cancel(id)
  }

  cancelAll(): void {
    for (const c of this.#running.values()) c.abort('cancelled')
    this.#previews.clear()
  }
}
