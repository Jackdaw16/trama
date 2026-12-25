import { existsSync, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, posix, win32 } from 'node:path'
import { GitRunner } from './exec'
import { buildGitEnv } from './env'
import type { GitStatus } from '../../shared/types'

/** Compatibilidad: por debajo de la mínima faltan opciones que usamos (`ls-remote --branches`, etc.). */
export const MINIMUM_GIT = [2, 50] as const
/** Versiones con las que se ha ejecutado la suite completa. */
export const TESTED_GIT = ['2.50', '2.56'] as const

export interface LocateOptions {
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Directorio neutro, nunca un repositorio. */
  neutralDir: string
  /** Ruta elegida por el usuario en un diálogo nativo. */
  preferred?: string | undefined
  exists?: (path: string) => boolean
}

export function candidatePaths(options: LocateOptions): string[] {
  const platform = options.platform ?? process.platform
  const env = options.env
  const get = (name: string): string | undefined => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())
    return key ? env[key] : undefined
  }
  const out: string[] = []
  if (options.preferred) out.push(options.preferred)
  const path = (get('PATH') ?? '').split(platform === 'win32' ? ';' : delimiter)
  if (platform === 'win32') {
    for (const entry of path) {
      const dir = entry.replace(/^"|"$/g, '')
      // Solo entradas absolutas: nunca se resuelve un ejecutable desde el árbol abierto.
      if (dir && win32.isAbsolute(dir)) out.push(win32.join(dir, 'git.exe'))
    }
    for (const base of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
      const root = get(base)
      if (root) out.push(win32.join(root, 'Git', 'cmd', 'git.exe'))
    }
    const local = get('LOCALAPPDATA')
    if (local) out.push(win32.join(local, 'Programs', 'Git', 'cmd', 'git.exe'))
  } else {
    for (const dir of path) if (dir && isAbsolute(dir)) out.push(posix.join(dir, 'git'))
    if (platform === 'darwin') {
      // Finder puede omitir Homebrew del PATH. Priorizar sus instalaciones
      // sobre el lanzador de las herramientas de desarrollo de Apple.
      const brew = ['/opt/homebrew/bin/git', '/usr/local/bin/git']
      out.splice(options.preferred ? 1 : 0, 0, ...brew)
      out.push('/usr/bin/git')
    } else out.push('/usr/local/bin/git', '/usr/bin/git', '/opt/homebrew/bin/git')
  }
  return [...new Set(out)]
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

export function parseVersion(text: string): { version: string; major: number; minor: number } | null {
  const match = /^git version (\d+)\.(\d+)(?:\.(\S+))?/m.exec(text)
  if (!match) return null
  return { version: match[0].slice('git version '.length), major: Number(match[1]), minor: Number(match[2]) }
}

export function isSupported(major: number, minor: number): boolean {
  return major > MINIMUM_GIT[0] || (major === MINIMUM_GIT[0] && minor >= MINIMUM_GIT[1])
}

/** Prueba candidatos en orden. Prefiere el primero compatible y, si no hay, informa del que encontró. */
export async function locateGit(options: LocateOptions): Promise<GitStatus> {
  const exists = options.exists ?? isFile
  const candidates = candidatePaths(options)
  const found = candidates.filter(exists)
  let outdated: GitStatus | null = null
  const seen = new Set<string>()
  for (const candidate of found) {
    let real = candidate
    try {
      real = realpathSync.native(candidate)
    } catch {
      /* se usa la ruta tal cual */
    }
    if (seen.has(real)) continue
    seen.add(real)
    const runner = new GitRunner({ executable: candidate, env: buildGitEnv(options.env) })
    try {
      const result = await runner.run({ cwd: options.neutralDir, args: ['--version'], timeoutMs: 10_000, quiet: true })
      const parsed = result.code === 0 ? parseVersion(result.stdout.toString('utf8')) : null
      if (!parsed) continue
      const info = {
        path: candidate,
        version: parsed.version,
        supported: isSupported(parsed.major, parsed.minor),
        tested: (TESTED_GIT as readonly string[]).includes(`${parsed.major}.${parsed.minor}`)
      }
      if (info.supported) return { available: true, info }
      outdated ??= { available: true, info }
    } catch {
      /* siguiente candidato */
    }
  }
  if (outdated) return outdated
  return {
    available: false,
    reason: found.length > 0 ? 'Se ha encontrado un ejecutable, pero no responde como Git.' : 'No se ha encontrado Git en el PATH ni en las carpetas habituales.',
    searched: candidates.map((c) => c).slice(0, 40)
  }
}

