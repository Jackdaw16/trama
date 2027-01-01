import type { LfsReport } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { readRegularFile } from './diff'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import { transportRequest, type TransportOptions } from './remotes'
import type { Repo } from './repo'

/**
 * Archivos grandes con Git LFS. Qué archivos lo usan y cuáles siguen siendo un puntero se sabe leyendo los atributos y el disco, así que
 * funciona también sin tener Git LFS instalado. Lo único que necesita el programa es descargarlos.
 */
const text = (b: Buffer): string => b.toString('utf8')
const POINTER = 'version https://git-lfs.github.com/spec/v1'
const LIST = 2000

export async function readLfs(runner: GitRunner, repo: Repo): Promise<LfsReport> {
  const quiet = { cwd: repo.root, quiet: true }
  const [version, listing, filter] = await Promise.all([
    runner.run({ ...quiet, args: ['lfs', 'version'] }).catch(() => null),
    runner.run({ ...quiet, limits: { maxBytes: 256 * 1024 * 1024 }, args: ['ls-files', '-z', '-t', '--cached'] }),
    runner.run({ ...quiet, args: ['config', '--get-regexp', '^filter\\.lfs\\.(process|smudge)$'] })
  ])
  if (listing.code !== 0) throw classifyFailure(listing, 'Git no ha podido listar los archivos.')
  const out: LfsReport = { version: version?.code === 0 ? (/git-lfs\/(\S+)/.exec(text(version.stdout))?.[1] ?? 'instalado') : null, configured: /git-lfs/.test(text(filter.stdout)), patterns: [], total: 0, pending: [], more: 0 }
  // Las que sparse-checkout deja fuera (`S`) no están en el disco: no les falta nada.
  const paths = splitNul(listing.stdout).map(text).filter((l) => !l.startsWith('S ')).map((l) => l.slice(2))
  for (const file of paths.filter((p) => p === '.gitattributes' || p.endsWith('/.gitattributes')).slice(0, 500)) {
    const read = await readRegularFile(repo, file, 1024 * 1024)
    if (!('data' in read)) continue
    const dir = file.slice(0, -'.gitattributes'.length)
    for (const line of text(read.data).split(/\r?\n/)) if (!line.startsWith('#') && /\bfilter=lfs\b/.test(line)) out.patterns.push(`${dir}${line.trim().split(/\s+/)[0]!}`)
  }
  if (out.patterns.length === 0) return out
  const attrs = await runner.run({ ...quiet, args: ['check-attr', '-z', '--stdin', 'filter'], limits: { maxBytes: 512 * 1024 * 1024 }, stdin: paths.map((p) => `${p}\0`).join('') })
  const f = splitNul(attrs.stdout)
  const mine: string[] = []
  for (let i = 0; i + 2 < f.length; i += 3) if (text(f[i + 2]!) === 'lfs') mine.push(text(f[i]!))
  out.total = mine.length
  for (const path of mine) {
    const read = await readRegularFile(repo, path, 1024)
    if (!('data' in read) || !text(read.data).startsWith(POINTER)) continue
    if (out.pending.length >= LIST) { out.more++; continue }
    out.pending.push({ path, size: Number(/^size (\d+)$/m.exec(text(read.data))?.[1] ?? 0) })
  }
  return out
}

/** `paths` vacío: todos los que faltan. */
export async function pullLfs(runner: GitRunner, repo: Repo, paths: string[], options: TransportOptions): Promise<LfsReport> {
  const before = await readLfs(runner, repo)
  if (!before.version) throw new AppError('TOOL_MISSING', 'Git LFS no está instalado en este equipo.')
  // Sin sus filtros configurados, `git lfs pull` termina bien y no hace nada.
  if (!before.configured) throw new AppError('TOOL_MISSING', 'Git LFS está en este equipo, pero Git no lo está usando. Actívalo una vez con git lfs install y repite.')
  // `--include` lleva patrones separados por comas: un nombre con esos signos se descargaría mal.
  if (paths.some((p) => /[,*?[\]\\!]/.test(p))) throw new AppError('UNSUPPORTED_FILE', 'Alguno de esos nombres lleva signos que Git LFS interpreta. Descarga todos de una vez.')
  // Con rutas literales, Git LFS no encuentra ninguna y termina bien sin descargar nada. Aquí no se le pasa ninguna como tal.
  const r = await runner.run({ cwd: repo.root, prefixedPaths: true, ...transportRequest(options), args: ['lfs', 'pull', ...(paths.length > 0 ? [`--include=${paths.join(',')}`, '--exclude='] : [])] })
  if (r.code !== 0) throw classifyFailure(r, 'Git LFS no ha podido descargar los archivos.')
  const after = await readLfs(runner, repo)
  const wanted = new Set(paths.length > 0 ? paths : before.pending.map((p) => p.path))
  const left = after.pending.filter((p) => wanted.has(p.path))
  if (left.length > 0) throw new AppError('NETWORK', left.length === 1 ? `${left[0]!.path} no se ha descargado: el servidor no lo tiene o no deja leerlo.` : `${left.length} archivos no se han descargado: el servidor no los tiene o no deja leerlos.`, { detail: r.stderr.trim().slice(0, 2000) })
  return after
}
