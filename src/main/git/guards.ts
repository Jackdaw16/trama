import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Ramas que Trama no reescribe, no renombra y no borra. Unas lo están siempre; las demás las elige quien usa el repositorio, con
 * patrones que viven en la configuración de este clon (`trama.protect`) y valen para todos sus worktrees.
 */
export const PROTECTED = ['main', 'master', 'trunk']
const KEY = 'trama.protect'

export interface Guards {
  has: (branch: string) => boolean
  /** Por qué, para decirlo detrás del nombre de la rama. null si no lo está. */
  why: (branch: string) => string | null
}
/** `*` vale por cualquier tramo, también con barras. Sin distinguir mayúsculas: en Windows y macOS serían el mismo archivo. */
export const matches = (pattern: string, branch: string): boolean =>
  new RegExp(`^${pattern.split('*').map((s) => s.replace(/[\\^$.|?+()[\]{}]/g, '\\$&')).join('.*')}$`, 'i').test(branch)

export function guardsOf(state: Pick<RepoState, 'refs' | 'remotes' | 'protect'>): Guards {
  const fixed = new Map<string, string>(PROTECTED.map((n) => [n, 'está protegida']))
  for (const { name } of state.remotes) {
    const target = state.refs.find((r) => r.ref === `refs/remotes/${name}/HEAD`)?.symref
    const branch = target?.startsWith(`refs/remotes/${name}/`) ? target.slice(`refs/remotes/${name}/`.length).toLowerCase() : null
    if (branch !== null && !fixed.has(branch)) fixed.set(branch, `está protegida porque es la principal de ${name}`)
  }
  const why = (branch: string): string | null => {
    const own = fixed.get(branch.toLowerCase())
    if (own) return own
    const pattern = state.protect.find((p) => matches(p, branch))
    return pattern === undefined ? null : pattern.includes('*') ? `está protegida por el patrón ${pattern}` : 'está protegida en este clon'
  }
  return { why, has: (branch) => why(branch) !== null }
}

const seen = new Map<string, { stamp: string; list: string[] }>()
/** Se lee en cada refresco, así que solo pregunta a Git si el archivo de configuración ha cambiado. */
export async function readProtect(runner: GitRunner, repo: Repo): Promise<string[]> {
  const stamp = await stat(join(repo.commonDir, 'config'), { bigint: true }).then((s) => `${s.mtimeNs}:${s.size}:${s.ino}`, () => '')
  const known = seen.get(repo.commonDir)
  if (stamp !== '' && known?.stamp === stamp) return known.list
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['config', '-z', '--get-all', KEY] })
  const list = r.code === 0 ? splitNul(r.stdout).map((b) => b.toString('utf8')).filter(Boolean) : []
  seen.set(repo.commonDir, { stamp, list })
  return list
}

export async function setProtect(runner: GitRunner, repo: Repo, state: RepoState, pattern: string, on: boolean): Promise<void> {
  const text = pattern.trim()
  if (on) {
    // Un patrón es un nombre de rama con asteriscos: con ellos cambiados por una letra, tiene que ser válido.
    const check = await runner.run({ cwd: repo.root, quiet: true, args: ['check-ref-format', '--branch', text.replaceAll('*', 'x')] })
    if (text === '' || text.replaceAll('*', '') === '' || check.code !== 0) throw new AppError('INVALID_REF_NAME', text.replaceAll('*', '') === '' ? 'Así protegería todas las ramas, y no se podría trabajar. Escribe algo más que asteriscos.' : 'No es un nombre de rama válido. Usa * para lo que varía, como release/*.')
    if (state.protect.includes(text)) throw new AppError('REF_EXISTS', 'Ya está en la lista.')
  }
  const r = await runner.run({ cwd: repo.root, kind: 'write', args: on ? ['config', '--local', '--add', KEY, text] : ['config', '--local', '--fixed-value', '--unset-all', KEY, text] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido guardarlo en la configuración de este clon.')
  seen.delete(repo.commonDir)
}
