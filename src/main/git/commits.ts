import type { CommitDetails, CommitFile } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { listArgs } from './diff'
import type { GitRunner } from './exec'
import { parseNameStatus, parseNumstat } from './parse-names'
import type { Repo } from './repo'

const MAX_FILES = 5000
const DETAIL_FORMAT = '--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%s%x00%B'

export interface ParentInfo {
  parents: string[]
  missing: string[]
}

/** Padres visibles y, en clones poco profundos, los que declara el objeto pero no están. */
export async function readParents(runner: GitRunner, repo: Repo, oid: string): Promise<ParentInfo> {
  const type = await runner.run({ cwd: repo.root, args: ['cat-file', '-t', oid], quiet: true })
  if (type.code !== 0 || type.stdout.toString('utf8').trim() !== 'commit') throw new AppError('NOT_FOUND', 'Ese commit no existe en este clon.')
  const visible = await runner.run({ cwd: repo.root, args: ['log', '-1', '--no-show-signature', '--no-color', '--format=%P', oid, '--'], quiet: true })
  if (visible.code !== 0) throw classifyFailure(visible, 'Git no ha podido leer el commit.')
  const parents = visible.stdout.toString('utf8').trim().split(' ').filter(Boolean)
  if (parents.length > 0) return { parents, missing: [] }
  const raw = await runner.run({ cwd: repo.root, args: ['cat-file', 'commit', oid], quiet: true })
  const header = raw.stdout.toString('utf8').split('\n\n', 1)[0] ?? ''
  return { parents, missing: [...header.matchAll(/^parent ([0-9a-f]+)$/gm)].map((m) => m[1]!) }
}

export async function inspectCommit(runner: GitRunner, repo: Repo, oid: string, parentIndex: number, signal?: AbortSignal): Promise<CommitDetails> {
  const { parents, missing } = await readParents(runner, repo, oid)
  if (parents.length > 0 && parentIndex >= parents.length) throw new AppError('BAD_REQUEST', 'El commit no tiene ese padre.')
  const opts = { cwd: repo.root, ...(signal ? { signal } : {}) }
  const parent = parents[parentIndex] ?? null
  const limits = { maxBytes: 64 * 1024 * 1024 }
  // En el límite de un clon poco profundo falta el padre: compararlo con «nada» sería mentira.
  const boundary = missing.length > 0
  const nothing = { code: 0, stdout: Buffer.alloc(0), stderr: '', limit: null }
  const [meta, names, stats] = await Promise.all([
    runner.run({ ...opts, args: ['log', '-1', '--no-show-signature', '--no-notes', '--no-color', DETAIL_FORMAT, oid, '--'] }),
    boundary ? nothing : runner.run({ ...opts, args: listArgs(oid, parent, '--name-status'), limits }),
    boundary ? nothing : runner.run({ ...opts, args: listArgs(oid, parent, '--numstat'), limits })
  ])
  if (meta.code !== 0) throw classifyFailure(meta, 'Git no ha podido leer el commit.')
  if (names.code !== 0) throw classifyFailure(names, 'Git no ha podido leer los archivos del commit.')
  const f = meta.stdout.toString('utf8').split('\0')
  const full = f.slice(9).join('\0').replace(/\n+$/, '')
  const split = full.indexOf('\n')
  const counts = stats.code === 0 ? parseNumstat(stats.stdout) : new Map()
  const all = parseNameStatus(names.stdout)
  const files: CommitFile[] = all.slice(0, MAX_FILES).map((file) => ({ ...file, ...(counts.get(file.path) ?? {}) }))
  return {
    oid: f[0]!, parents, missingParents: missing,
    author: { name: f[2]!, email: f[3]!, time: Number(f[4]) },
    committer: { name: f[5]!, email: f[6]!, time: Number(f[7]) },
    subject: f[8]!,
    body: split < 0 ? '' : full.slice(split + 1).replace(/^\n+/, ''),
    parentIndex, files, filesTruncated: all.length > MAX_FILES
  }
}
