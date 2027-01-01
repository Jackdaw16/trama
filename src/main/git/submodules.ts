import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SubmoduleInfo } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { carriesSecret, redactSecrets } from './redact'
import { transportRequest, type TransportOptions } from './remotes'
import { isInside, realPath, type Repo } from './repo'
import { blockedReason, type RepoState } from './state'

/**
 * Repositorios dentro de este: qué commit se espera en cada uno y en cuál está. Se traen uno a uno y solo cuando se pide, y nunca si lo
 * que hay dentro se perdería.
 */
const text = (b: Buffer): string => b.toString('utf8')

export async function listSubmodules(runner: GitRunner, repo: Repo): Promise<SubmoduleInfo[]> {
  const [index, config] = await Promise.all([
    runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 256 * 1024 * 1024 }, args: ['ls-files', '--stage', '-z'] }),
    runner.run({ cwd: repo.root, quiet: true, args: ['config', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.(path|url)$'] }).catch(() => null)
  ])
  if (index.code !== 0) throw classifyFailure(index, 'Git no ha podido leer los submódulos.')
  const links = splitNul(index.stdout).map(text).flatMap((l) => { const m = /^160000 ([0-9a-f]{40,64}) \d\t(.+)$/s.exec(l); return m ? [{ expected: m[1]!, path: m[2]! }] : [] })
  const named = new Map<string, { path?: string; url?: string }>()
  for (const record of config?.code === 0 ? splitNul(config.stdout).map(text) : []) {
    const nl = record.indexOf('\n')
    const key = record.slice(0, nl)
    const name = key.slice('submodule.'.length, key.lastIndexOf('.'))
    named.set(name, { ...named.get(name), [key.endsWith('.url') ? 'url' : 'path']: record.slice(nl + 1) })
  }
  return Promise.all(links.map(async ({ path, expected }): Promise<SubmoduleInfo> => {
    const own = [...named].find(([, v]) => v.path === path)
    const url = own?.[1].url ?? null
    const info: SubmoduleInfo = { path, name: own?.[0] ?? path, url: url === null ? null : carriesSecret(url) ? redactSecrets(url) : url, expected, actual: null, branch: null, ahead: null, behind: null, changes: 0, alone: false, trouble: url === null ? 'No aparece en .gitmodules, así que Git no sabe de dónde traerlo.' : null }
    const root = join(repo.root, path)
    if (!existsSync(join(root, '.git')) || !isInside(repo.root, realPath(root))) return info
    const run = (args: string[]) => runner.run({ cwd: root, quiet: true, timeoutMs: 20_000, args })
    const [head, branch, status] = await Promise.all([run(['rev-parse', '--verify', '--quiet', 'HEAD']), run(['symbolic-ref', '--quiet', '--short', 'HEAD']), run(['status', '--porcelain', '-z', '--no-renames'])])
    info.actual = text(head.stdout).trim() || null
    info.branch = text(branch.stdout).trim() || null
    info.changes = status.code === 0 ? splitNul(status.stdout).length : 0
    if (!info.actual) return info
    if (info.actual !== expected) {
      const count = await run(['rev-list', '--left-right', '--count', `${expected}...${info.actual}`, '--'])
      if (count.code === 0) [info.behind, info.ahead] = text(count.stdout).trim().split('\t').map(Number) as [number, number]
    }
    // Con HEAD separado, lo que no esté en una rama o en un remoto solo se encuentra desde aquí.
    if (!info.branch) { const r = await run(['rev-list', '--max-count=1', info.actual, '--not', expected, '--branches', '--remotes', '--tags']); info.alone = r.code === 0 ? r.stdout.length > 0 : info.actual !== expected }
    return info
  }))
}

/** Lo trae si falta y lo deja en el commit que espera este repositorio. */
export async function updateSubmodule(runner: GitRunner, repo: Repo, state: RepoState, path: string, options: TransportOptions): Promise<SubmoduleInfo> {
  const blocked = blockedReason(state)
  if (blocked) throw new AppError('OPERATION_IN_PROGRESS', blocked)
  const find = async (): Promise<SubmoduleInfo> => { const found = (await listSubmodules(runner, repo)).find((s) => s.path === path); if (!found) throw new AppError('NOT_FOUND', 'Ese submódulo ya no está.'); return found }
  const now = await find()
  if (now.trouble) throw new AppError('UNSUPPORTED_FILE', now.trouble)
  if (now.changes > 0) throw new AppError('DIRTY_TREE', `${path} tiene ${now.changes === 1 ? 'un archivo' : `${now.changes} archivos`} sin confirmar. Ábrelo y decide qué hacer con ellos antes de moverlo.`)
  if (now.alone) throw new AppError('DIRTY_TREE', `${path} tiene commits que no están en ninguna rama, y al moverlo se perderían de vista. Ábrelo y crea una rama ahí.`)
  // `--checkout` manda sobre lo que diga la configuración: nunca fusiona ni rehace commits del submódulo.
  const r = await runner.run({ cwd: repo.root, ...transportRequest(options), args: ['submodule', 'update', '--init', '--checkout', '--progress', '--', path] })
  if (r.code !== 0) throw classifyFailure(r, `No se ha podido traer ${path}.`)
  const after = await find()
  if (after.actual !== after.expected) throw new AppError('RESULT_UNKNOWN', `Git ha terminado, pero ${path} no está en el commit que se espera.`)
  return after
}
