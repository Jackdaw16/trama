import { existsSync } from 'node:fs'
import { chmod, mkdtemp, open, readFile, realpath, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import type { Repo } from './repo'

/** Versión del índice de una ruta. `mode` vacío significa que la ruta no está en el índice. */
export interface IndexEntry { pathBytes: Buffer; mode: string; oid: string }

/** El índice real cambió mientras se preparaba el borrador. No se ha escrito nada. */
export class IndexMoved extends Error {
  constructor() {
    super('El índice ha cambiado')
    this.name = 'IndexMoved'
  }
}

const CONFLICT = 'conflicto'
interface Base { path: string; bytes: Buffer | null; mode: number; mtime: Date }

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Redondeo hacia abajo: con una marca anterior Git comprueba el contenido de más, nunca de menos. */
const floorMs = (ms: number): Date => new Date(Math.floor(ms))

/** Fotografía del índice. Se toma antes de leer el estado con el que se va a decidir. */
export async function readBase(repo: Repo): Promise<Base> {
  // Git sigue los enlaces al bloquear el índice; aquí se hace lo mismo.
  const path = await realpath(repo.indexFile).catch(() => repo.indexFile)
  try {
    const info = await stat(path)
    return { path, bytes: await readFile(path), mode: info.mode & 0o777, mtime: floorMs(info.mtimeMs) }
  } catch (error) {
    if (missing(error)) return { path, bytes: null, mode: 0o644, mtime: new Date(0) }
    throw new AppError('ACCESS_LOST', 'No se puede leer el índice del repositorio.', { cause: error })
  }
}

/**
 * Borrador del índice. Git trabaja sobre una copia privada (`GIT_INDEX_FILE`), Trama comprueba el
 * resultado y solo entonces lo instala con el mismo protocolo que usa Git: crea `index.lock`, verifica
 * **con el bloqueo en la mano** que el índice real sigue siendo la fotografía de partida y renombra.
 * Si otro cliente ha escrito entre medias, su versión se queda y el borrador se tira.
 */
export class IndexDraft {
  readonly env: Record<string, string>
  /** No parte del índice, sino de un commit. Lo preparado de verdad no está aquí, así que nunca se instala entero. */
  apart = false
  #installed: Buffer | null = null
  #start: Map<string, IndexEntry> | null = null

  private constructor(
    private readonly runner: GitRunner, private readonly repo: Repo, private readonly base: Base,
    private readonly dir: string, private readonly file: string
  ) {
    // Con barras normales: los hooks son scripts de shell y en Windows la contraria se come la letra siguiente.
    this.env = { GIT_INDEX_FILE: process.platform === 'win32' ? file.replaceAll('\\', '/') : file }
  }

  static async open(runner: GitRunner, repo: Repo, base: Base): Promise<IndexDraft> {
    const dir = await mkdtemp(join(tmpdir(), 'trama-index-'))
    const file = join(dir, 'index')
    if (base.bytes) {
      await writeFile(file, base.bytes, { mode: 0o600 })
      await utimes(file, base.mtime, base.mtime)
    }
    return new IndexDraft(runner, repo, base, dir, file)
  }

  /**
   * Borrador con lo que lleva un commit, sin nada de lo preparado. `-m` aprovecha lo que el índice sabe de los archivos sin
   * cambios, para no volver a leerlos todos, y `-i` evita que mire el disco. Con `apart` es solo para trabajar: lo preparado
   * sigue en el índice real. Sin él, se hace para ponerlo en su sitio.
   */
  static async ofCommit(runner: GitRunner, repo: Repo, base: Base, oid: string, apart = true): Promise<IndexDraft> {
    const draft = await IndexDraft.open(runner, repo, base)
    draft.apart = apart
    const r = await runner.run({ cwd: repo.root, kind: 'write', args: ['read-tree', '-i', '-m', oid], env: draft.env })
    if (r.code === 0) return draft
    await draft.dispose()
    throw classifyFailure(r, 'Git no ha podido leer el commit.')
  }

  /** Entradas de las rutas pedidas, tal como están en el borrador o en el índice real. */
  async entries(paths: Buffer[], where: 'draft' | 'real' = 'draft'): Promise<IndexEntry[]> {
    const all = parseStage(await this.#listing(where))
    if (where === 'draft') this.#start ??= all
    return paths.map((pathBytes) => all.get(pathBytes.toString('latin1')) ?? { pathBytes, mode: '', oid: '' })
  }

  async #listing(where: 'draft' | 'real'): Promise<Buffer> {
    const r = await this.runner.run({ cwd: this.repo.root, quiet: true, args: ['ls-files', '--stage', '-z'], ...(where === 'draft' ? { env: this.env } : {}) })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer el índice.')
    return r.stdout
  }

  async install(): Promise<void> {
    const next = await readFile(this.file)
    const written = floorMs((await stat(this.file)).mtimeMs)
    const lock = `${this.base.path}.lock`
    const handle = await acquire(lock)
    let own = true
    try {
      const now = await readFile(this.base.path).catch((error: unknown) => {
        if (missing(error)) return null
        throw error
      })
      const same = now === null || this.base.bytes === null ? now === this.base.bytes : now.equals(this.base.bytes)
      if (!same) throw new IndexMoved()
      await handle.writeFile(next)
      // La marca del borrador, no la de ahora: de ella depende que Git detecte un archivo cambiado en el mismo instante.
      await handle.utimes(written, written)
      await handle.close()
      if (this.base.bytes) await chmod(lock, this.base.mode)
      await replace(lock, this.base.path)
      own = false
      this.#installed = next
    } finally {
      await handle.close().catch(() => undefined)
      // Solo se retira el bloqueo que ha creado esta función.
      if (own) await unlink(lock).catch(() => undefined)
    }
  }

  /** Rutas cuyo índice ya no es el que se instaló. Vacío si nadie más ha escrito. */
  async drifted(): Promise<string[]> {
    const now = await readFile(this.base.path).catch(() => null)
    if (now && this.#installed?.equals(now)) return []
    const [mine, theirs] = await Promise.all([this.#listing('draft'), this.#listing('real')])
    if (mine.equals(theirs)) return []
    const out = different(parseStage(mine), parseStage(theirs)).map((e) => e.pathBytes.toString('utf8'))
    return out.length > 0 ? out : ['índice']
  }

  /**
   * Rutas que el borrador cambia sin que nadie las haya elegido, comparado con la primera lectura de `entries`. Git
   * puede expulsar del índice todo lo que cuelga de una carpeta si un archivo recupera su nombre, y no lo dice.
   */
  async strays(chosen: Buffer[]): Promise<string[]> {
    if (!this.#start) throw new Error('Falta la lectura de partida')
    const own = new Set(chosen.map((p) => p.toString('latin1')))
    return different(this.#start, parseStage(await this.#listing('draft'))).filter((e) => !own.has(e.pathBytes.toString('latin1'))).map((e) => e.pathBytes.toString('utf8'))
  }

  /** Sitio para archivos de trabajo que desaparecen con el borrador. */
  scratch(name: string): string {
    return join(this.dir, name)
  }

  /**
   * Última mirada al índice real sin tocarlo: nadie lo está escribiendo y su contenido sigue siendo el de partida.
   * Otro cliente puede haber refrescado las fechas que guarda; eso cambia los bytes, pero no lo que se confirma.
   */
  async untouched(): Promise<boolean> {
    if (!this.#start) throw new Error('Falta la lectura de partida')
    if (this.apart) return true
    for (let attempt = 0; existsSync(`${this.base.path}.lock`); attempt++) {
      if (attempt >= 6) throw locked()
      await wait(40)
    }
    const now = await readFile(this.base.path).catch(() => null)
    if (now && this.base.bytes?.equals(now)) return true
    return different(this.#start, parseStage(await this.#listing('real'))).length === 0
  }

  /**
   * Lleva al índice real lo que haya cambiado en el borrador un programa que no es Trama, como un hook. Si nadie ha
   * escrito entretanto se instala entero, igual que haría Git. Si alguien ha escrito, solo se llevan las rutas que
   * siguen como estaban: lo ajeno se queda. Devuelve las rutas en las que el índice real y el borrador difieren.
   * Con `except` va siempre ruta a ruta y deja fuera esas, en latin1.
   */
  async settle(except?: Set<string>): Promise<string[]> {
    const start = this.#start
    if (!start) throw new Error('Falta la lectura de partida')
    const mine = parseStage(await this.#listing('draft'))
    const changed = different(start, mine).map((e) => e.pathBytes.toString('latin1')).filter((key) => !except?.has(key))
    let whole = !except && !this.apart
    for (const limit = Date.now() + 3000; Date.now() < limit; await wait(20)) {
      if (!whole && changed.length === 0) break
      try {
        if (whole) await this.install()
        else await this.#carry(start, mine, changed)
        break
      } catch (error) {
        if (error instanceof IndexMoved) whole = false
        else if (!(error instanceof AppError)) throw error
        else if (error.code !== 'INDEX_LOCKED') break
        // Sin nada que llevar, un índice ajeno o retenido ya está como tiene que estar.
        if (changed.length === 0) break
      }
    }
    const rest = different(mine, parseStage(await this.#listing('real')))
    // Aparte, lo preparado difiere siempre. Solo importa lo que un hook ha cambiado y no se ha podido llevar.
    return (this.apart ? rest.filter((e) => changed.includes(e.pathBytes.toString('latin1'))) : rest).map((e) => e.pathBytes.toString('utf8'))
  }

  async #carry(start: Map<string, IndexEntry>, mine: Map<string, IndexEntry>, changed: string[]): Promise<void> {
    const draft = await IndexDraft.open(this.runner, this.repo, await readBase(this.repo))
    try {
      const paths = changed.map((key) => Buffer.from(key, 'latin1'))
      const real = await draft.entries(paths)
      const same = (a: IndexEntry | undefined, b: IndexEntry | undefined): boolean => (a?.oid ?? '') === (b?.oid ?? '') && (a?.mode ?? '') === (b?.mode ?? '')
      const own = real.filter((e, i) => same(e, start.get(changed[i]!)) && mine.get(changed[i]!)?.mode !== CONFLICT)
        .map((e) => mine.get(e.pathBytes.toString('latin1')) ?? { pathBytes: e.pathBytes, mode: '', oid: '' })
      if (own.length === 0) return
      await writeIndexEntries(this.runner, this.repo, draft, own)
      // Escribir una ruta no puede haber arrastrado otra.
      if ((await draft.strays(own.map((e) => e.pathBytes))).length === 0) await draft.install()
    } finally {
      await draft.dispose()
    }
  }

  async dispose(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** De estas rutas, las que están preparadas para eliminarse: siguen en HEAD y ya no en el índice. */
export async function stagedDeletions(runner: GitRunner, repo: Repo, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['diff', '--cached', '--name-only', '--diff-filter=D', '--no-renames', '--no-relative', '-z', '--'] })
  const gone = new Set(r.code === 0 ? splitNul(r.stdout).map((p) => p.toString('utf8')) : [])
  return new Set(paths.filter((p) => gone.has(p)))
}

function different(a: Map<string, IndexEntry>, b: Map<string, IndexEntry>): IndexEntry[] {
  const out: IndexEntry[] = []
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key)
    const y = b.get(key)
    if (x?.oid !== y?.oid || x?.mode !== y?.mode) out.push((x ?? y)!)
  }
  return out
}

function parseStage(listing: Buffer): Map<string, IndexEntry> {
  const out = new Map<string, IndexEntry>()
  for (const record of splitNul(listing)) {
    const tab = record.indexOf(9)
    const [mode, oid, stage] = record.toString('latin1', 0, tab).split(' ')
    const pathBytes = Buffer.from(record.subarray(tab + 1))
    // Las tres versiones de un conflicto cuentan como una sola entrada distinta de cualquier otra.
    const key = pathBytes.toString('latin1')
    const previous = out.get(key)
    out.set(key, stage === '0' ? { pathBytes, mode: mode!, oid: oid! } : { pathBytes, mode: CONFLICT, oid: `${previous?.oid ?? ''}${stage}${oid}` })
  }
  return out
}

const locked = (cause?: unknown): AppError =>
  new AppError('INDEX_LOCKED', 'Otro proceso de Git está usando el índice. Espera a que termine y repite; si ningún Git está en marcha, revisa el archivo index.lock.', { cause })

/** Igual que Git: el archivo de bloqueo se crea en exclusiva. Se concede un momento a lecturas ajenas breves. */
async function acquire(lock: string): Promise<Awaited<ReturnType<typeof open>>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await open(lock, 'wx')
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code !== 'EEXIST') throw new AppError('PERMISSION_DENIED', 'No se puede escribir en el índice del repositorio.', { cause: error })
      if (attempt >= 6) throw locked(error)
      await wait(40)
    }
  }
}

/** En Windows un antivirus o un indexador pueden retener el destino unos milisegundos. */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (attempt >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw new AppError('PERMISSION_DENIED', 'El sistema no ha dejado sustituir el índice. No se ha cambiado nada.', { cause: error })
      await wait(20 + attempt * 10)
    }
  }
}

const NUL = Buffer.from([0])
const absent = (mode: string): boolean => mode === '' || /^0+$/.test(mode)
export async function writeIndexEntries(runner: GitRunner, repo: Repo, draft: IndexDraft, entries: IndexEntry[]): Promise<void> {
  const zero = '0'.repeat(repo.objectFormat === 'sha256' ? 64 : 40)
  const stdin = Buffer.concat(entries.flatMap((e) => [
    Buffer.from(absent(e.mode) ? `0 ${zero} 0\t` : `${e.mode} ${e.oid} 0\t`, 'latin1'), e.pathBytes, NUL
  ]))
  const result = await runner.run({ cwd: repo.root, kind: 'write', args: ['update-index', '-z', '--index-info'], stdin, env: draft.env })
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido restaurar el índice.')
}
