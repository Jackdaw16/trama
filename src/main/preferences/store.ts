import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { open, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { ChangesLayout, HistoryColumns, Preferences, RecentRepo, RefFolds } from '../../shared/types'
import { DEFAULT_MODEL } from '../ai/request'

const recent = z.object({
  id: z.string(), name: z.string(), path: z.string(), lastOpened: z.number(),
  /** Identidad física de la carpeta cuando se confió en ella. */
  trust: z.string().nullable()
})
const place = { root: z.string(), identity: z.string() }
const source = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('github'), repo: z.string(), stableId: z.string().nullable() }),
  z.object({
    provider: z.literal('azure'), org: z.string(), project: z.string(), stableId: z.string().nullable(), team: z.string().nullable(),
    areas: z.array(z.object({ path: z.string(), children: z.boolean() })), query: z.object({ id: z.string(), name: z.string() }).nullable()
  })
])
/** Asociaciones de Tareas. Viven aquí y no en los repositorios: son de quien usa este equipo. */
const tasks = z.object({
  spaces: z.array(z.object({ id: z.string(), name: z.string(), repos: z.array(z.object({ ...place, name: z.string() })), sources: z.array(source) })),
  links: z.array(z.object({
    id: z.string(), key: z.string(), ref: z.string(), title: z.string(), sourceId: z.string(), number: z.number(), ...place, repo: z.string(), branch: z.string(), base: z.string().nullable(), createdAt: z.number()
  }))
})
const defaultColumns = (): HistoryColumns => ({ graph: null, author: 124, date: 84, oid: 78, hidden: [] })
const defaultChanges = (): ChangesLayout => ({ share: null, folded: null })
const schema = z.object({
  version: z.literal(1),
  theme: z.enum(['dark', 'light']).catch('dark'),
  diffStyle: z.enum(['unified', 'split']).catch('unified'),
  wrapLines: z.boolean().catch(false),
  layout: z.object({ sidebar: z.number(), details: z.number() }).catch({ sidebar: 220, details: 340 }),
  columns: z.object({
    graph: z.number().nullable(), author: z.number(), date: z.number(), oid: z.number(), hidden: z.array(z.enum(['author', 'date', 'oid']))
  }).catch(() => defaultColumns()),
  // No existían en RC4: si faltan o no se entienden, valen los de siempre y lo demás se conserva.
  changes: z.object({ share: z.number().min(0).max(1).nullable(), folded: z.enum(['index', 'worktree']).nullable() }).catch(() => defaultChanges()),
  refsView: z.enum(['tree', 'list']).catch('tree'),
  folds: z.record(z.string(), z.record(z.string(), z.boolean())).catch(() => ({})),
  gitPath: z.string().nullable().catch(null),
  recents: z.array(recent).catch([]),
  window: z.object({ width: z.number(), height: z.number(), maximized: z.boolean() }).nullable().catch(null),
  // Desde 1.2. Una versión anterior no las conoce y las quita al guardar.
  tasks: tasks.catch(() => ({ spaces: [], links: [] })),
  // El permiso va ligado a la identidad física. RC1 guardaba solo la ruta: esas entradas se resuelven al cargar.
  ai: z.object({ repositories: z.array(z.union([z.string(), z.object({ root: z.string(), identity: z.string() })])), model: z.string(), language: z.enum(['es', 'en']) })
    .catch({ repositories: [], model: DEFAULT_MODEL, language: 'es' })
}).transform((d) => ({
  ...d,
  ai: {
    ...d.ai,
    repositories: d.ai.repositories.flatMap((r) => {
      if (typeof r !== 'string') return [r]
      const identity = d.recents.find((x) => x.path === r)?.trust
      return identity ? [{ root: r, identity }] : []
    })
  }
}))
export type StoredPreferences = z.infer<typeof schema>
export type StoredRecent = z.infer<typeof recent>
export type StoredSpace = StoredPreferences['tasks']['spaces'][number]
export type StoredLink = StoredPreferences['tasks']['links'][number]

export const MAX_RECENTS = 8

const defaults = (): StoredPreferences => ({
  version: 1, theme: 'dark', diffStyle: 'unified', wrapLines: false, layout: { sidebar: 220, details: 340 }, columns: defaultColumns(), changes: defaultChanges(), refsView: 'tree', folds: {}, gitPath: null, recents: [],
  window: null, tasks: { spaces: [], links: [] }, ai: { repositories: [], model: DEFAULT_MODEL, language: 'es' }
})

/** JSON pequeño en userData. Se escribe en un temporal y se renombra; nunca guarda claves ni solicitudes. */
export class PreferenceStore {
  readonly #file: string
  #data: StoredPreferences
  #writing: Promise<void> = Promise.resolve()
  /** El archivo anterior era ilegible y se ha apartado. */
  readonly recovered: boolean

  constructor(directory: string) {
    this.#file = join(directory, 'preferences.json')
    let recovered = false
    let data = defaults()
    let raw: string | null = null
    try {
      raw = readFileSync(this.#file, 'utf8')
    } catch {
      /* primera ejecución */
    }
    if (raw !== null) {
      try {
        data = schema.parse(JSON.parse(raw))
      } catch {
        recovered = true
        try {
          renameSync(this.#file, `${this.#file}.dañado`)
        } catch {
          /* se sobrescribirá */
        }
      }
    }
    this.#data = data
    this.recovered = recovered
  }

  get(): Readonly<StoredPreferences> {
    return this.#data
  }

  update(change: (data: StoredPreferences) => StoredPreferences): void {
    this.#data = change(this.#data)
    const snapshot = JSON.stringify(this.#data, null, 2)
    this.#writing = this.#writing.then(() => this.#write(snapshot)).catch(() => undefined)
  }

  async #write(text: string): Promise<void> {
    mkdirSync(dirname(this.#file), { recursive: true })
    const temporary = `${this.#file}.${process.pid}.tmp`
    const handle = await open(temporary, 'w', 0o600)
    try {
      await handle.writeFile(text, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, this.#file)
  }

  /** Último guardado, síncrono, para el cierre de la aplicación. */
  flushSync(): void {
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      const temporary = `${this.#file}.${process.pid}.exit.tmp`
      writeFileSync(temporary, JSON.stringify(this.#data, null, 2), { mode: 0o600 })
      renameSync(temporary, this.#file)
    } catch {
      /* al cerrar no hay a quién informar */
    }
  }

  settled(): Promise<void> {
    return this.#writing
  }

  view(): Preferences {
    const { theme, diffStyle, wrapLines, layout, columns, changes, refsView, folds } = this.#data
    return { theme, diffStyle, wrapLines, layout, columns, changes, refsView, folds }
  }

  recents(): RecentRepo[] {
    return this.#data.recents.map(({ id, name, path, lastOpened }) => ({ id, name, path, lastOpened }))
  }

  remember(entry: StoredRecent): void {
    this.update((d) => keepKnown({ ...d, recents: [entry, ...d.recents.filter((r) => r.path !== entry.path && r.id !== entry.id)].slice(0, MAX_RECENTS) }))
  }

  forget(id: string): void {
    this.update((d) => keepKnown({ ...d, recents: d.recents.filter((r) => r.id !== id) }))
  }
}
/** Las carpetas plegadas viven lo que su repositorio en la lista de recientes. */
const keepKnown = (d: StoredPreferences): StoredPreferences => ({ ...d, folds: Object.fromEntries(d.recents.flatMap((r): [string, RefFolds][] => (d.folds[r.path] ? [[r.path, d.folds[r.path]!]] : []))) })
