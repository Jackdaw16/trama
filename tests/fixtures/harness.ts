import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FileRow, RepoSnapshot } from '../../src/shared/types'
import type { AppError } from '../../src/main/git/app-error'
import { buildGitEnv } from '../../src/main/git/env'
import { GitRunner } from '../../src/main/git/exec'
import { locateGit } from '../../src/main/git/locate'
import { KeyedMutex } from '../../src/main/git/mutex'
import { MemoryJournal, type RecoveryJournal } from '../../src/main/git/recovery'
import { openRepo } from '../../src/main/git/repo'
import { RepoSession } from '../../src/main/git/session'

export const windows = process.platform === 'win32'
/** Solo Linux deja crear nombres que no son UTF-8. APFS los rechaza con EILSEQ y Windows trabaja en UTF-16. */
export const onlyUtf8 = process.platform !== 'linux'

/** Espacio aislado: HOME, configuración global y de sistema propias, e identidad ficticia. */
export class Sandbox {
  readonly base = realpathSync.native(mkdtempSync(join(tmpdir(), 'trama-test-')))
  readonly home = join(this.base, 'home')
  readonly env: NodeJS.ProcessEnv
  readonly sessions: RepoSession[] = []
  readonly snapshots: RepoSnapshot[] = []
  executable = 'git'

  constructor() {
    mkdirSync(this.home)
    const env: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v
    this.env = {
      ...env, HOME: this.home, USERPROFILE: this.home, XDG_CONFIG_HOME: this.home,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(this.home, 'gitconfig')
    }
    writeFileSync(join(this.home, 'gitconfig'), '[user]\n\tname = Prueba\n\temail = prueba@example.invalid\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n')
  }

  /** Oráculo: Git ejecutado directamente, sin pasar por el código que se prueba. */
  git(cwd: string, ...args: string[]): string {
    return execFileSync(this.executable, args, { cwd, env: { ...this.env, LC_ALL: 'C.UTF-8' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })
  }
  gitRaw(cwd: string, ...args: string[]): Buffer {
    return execFileSync(this.executable, args, { cwd, env: this.env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })
  }
  /** Con entrada estándar, para `fast-import`. */
  gitInput(cwd: string, input: string, ...args: string[]): void {
    execFileSync(this.executable, args, { cwd, env: this.env, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 28 })
  }
  tryGit(cwd: string, ...args: string[]): { code: number; stdout: string; stderr: string } {
    const r = spawnSync(this.executable, args, { cwd, env: { ...this.env, LC_ALL: 'C.UTF-8' }, encoding: 'utf8' })
    return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
  }

  init(name = 'repo', ...flags: string[]): string {
    const dir = join(this.base, name)
    mkdirSync(dir, { recursive: true })
    this.git(dir, 'init', '-q', '-b', 'main', ...flags)
    return dir
  }
  put(dir: string, file: string, content: string | Buffer): void {
    const target = join(dir, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  read(dir: string, file: string): string {
    return readFileSync(join(dir, file), 'utf8')
  }
  exists(dir: string, file: string): boolean {
    return existsSync(join(dir, file))
  }
  commitAll(dir: string, message: string): string {
    this.git(dir, 'add', '-A')
    this.git(dir, 'commit', '-q', '-m', message)
    return this.head(dir)
  }
  head(dir: string, ref = 'HEAD'): string {
    return this.git(dir, 'rev-parse', ref).trim()
  }
  /** Huella completa de HEAD, índice y estado, para comprobar que algo no ha cambiado nada. */
  fingerprint(dir: string): string {
    return [this.tryGit(dir, 'rev-parse', 'HEAD').stdout, this.git(dir, 'ls-files', '--stage'), this.git(dir, 'status', '--porcelain=v2', '-uall'), this.tryGit(dir, 'stash', 'list').stdout].join('\n--\n')
  }

  runner(allowProtocol = 'file'): GitRunner {
    return new GitRunner({ executable: this.executable, env: buildGitEnv(this.env, { allowProtocol }) })
  }
  async open(dir: string, runner = this.runner(), journal: RecoveryJournal = new MemoryJournal()): Promise<RepoSession> {
    const repo = await openRepo(runner, dir)
    const session = new RepoSession(runner, repo, new KeyedMutex(), { allowLocal: true }, { snapshot: (s) => this.snapshots.push(s), lost: () => undefined }, journal)
    this.sessions.push(session)
    await session.refresh()
    return session
  }

  dispose(): void {
    for (const s of this.sessions) s.close()
    rmSync(this.base, { recursive: true, force: true, maxRetries: 5 })
  }
}

export async function createSandbox(): Promise<Sandbox> {
  const box = new Sandbox()
  const status = await locateGit({ env: process.env, neutralDir: box.home })
  if (!status.available || !status.info.supported) throw new Error('Las pruebas de integración necesitan Git 2.50 o posterior en el PATH')
  box.executable = status.info.path
  return box
}

/** Ejecuta el generador de §13 tal cual y devuelve la carpeta de la demo. */
export function createDemo(box: Sandbox): { dir: string; base: string; status: string } {
  const script = fileURLToPath(new URL('../../scripts/demo.mjs', import.meta.url))
  const env = { ...box.env, PATH: `${dirname(box.executable)}${windows ? ';' : ':'}${process.env['PATH'] ?? ''}`, TMPDIR: box.base, TEMP: box.base, TMP: box.base }
  const output = execFileSync(process.execPath, [script], { env, encoding: 'utf8' })
  const at = output.indexOf(' ##')
  const dir = output.slice(0, at)
  return { dir, base: dirname(dir), status: output.slice(at + 1) }
}

export const ctx = (s: RepoSession): { repoId: string; generation: number } => ({ repoId: s.id, generation: s.snapshot.generation })
export function row(s: RepoSession, path: string): FileRow {
  const found = s.snapshot.files.find((f) => f.path === path)
  if (!found) throw new Error(`Sin fila para ${JSON.stringify(path)}: ${s.snapshot.files.map((f) => f.path).join(', ')}`)
  return found
}
export const ids = (s: RepoSession, ...paths: string[]): string[] => paths.map((p) => row(s, p).id)
export async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    return error as AppError
  }
  throw new Error('Se esperaba un fallo')
}
