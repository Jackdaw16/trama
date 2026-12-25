import { AppError } from '../git/app-error'
import { classifyFailure } from '../git/classify'
import { PATCH_OPTIONS, decodeText } from '../git/diff'
import type { GitRunner } from '../git/exec'
import { parseNameStatus, parseNumstat } from '../git/parse-names'
import type { Repo } from '../git/repo'
import { findSecret, sensitivePath } from '../safety/secrets'

export interface CollectedFile { path: string; origPath?: string; status: string; additions: number | null; deletions: number | null }
/** `patch` es null si no cabe en el límite: entonces solo se conocen los archivos. */
export interface Collected { patch: string | null; files: CollectedFile[]; converted: boolean }

/** De dónde sale el diff: HEAD frente al índice, o entre dos commits. Nunca del directorio de trabajo. */
export type Scope = { kind: 'index' } | { kind: 'range'; from: string; to: string }

export interface CollectOptions {
  maxBytes: number
  /** Fuera del equipo no sale nada a medias: un binario o un parche demasiado grande lo detienen todo. */
  whole: boolean
  /** Coletilla de los avisos: qué ocurre con el contenido cuando algo lo impide. */
  nothing: string
}

const blocked = (message: string, detail?: string[]): AppError =>
  new AppError('AI_BLOCKED', message, detail?.length ? { detail: [...new Set(detail)].slice(0, 40).join('\n') } : {})

/** Lee un diff completo y lo rechaza entero si contiene algo sensible. Los mismos filtros para todos los modelos. */
export async function collect(runner: GitRunner, repo: Repo, scope: Scope, options: CollectOptions, signal?: AbortSignal): Promise<Collected> {
  const what = scope.kind === 'index' ? ['--cached'] : [scope.from, scope.to]
  const list = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative']
  const opts = { cwd: repo.root, quiet: true, ...(signal ? { signal } : {}) }
  const [patchOut, namesOut, statsOut] = await Promise.all([
    runner.run({ ...opts, args: ['-c', 'core.quotePath=false', 'diff', ...PATCH_OPTIONS, ...what, '--'], limits: { maxBytes: options.maxBytes } }),
    runner.run({ ...opts, args: ['diff', ...list, '--name-status', '-z', '-M', ...what, '--'] }),
    runner.run({ ...opts, args: ['diff', ...list, '--numstat', '-z', '-M', ...what, '--'] })
  ])
  if (namesOut.code !== 0) throw classifyFailure(namesOut, 'Git no ha podido leer los cambios.')
  const stats = parseNumstat(statsOut.stdout)
  const files = parseNameStatus(namesOut.stdout).map((f): CollectedFile => ({
    path: f.path, ...(f.origPath ? { origPath: f.origPath } : {}), status: f.status, additions: stats.get(f.path)?.additions ?? null, deletions: stats.get(f.path)?.deletions ?? null
  }))
  if (files.length === 0) throw new AppError('NOTHING_STAGED', scope.kind === 'index' ? 'No hay cambios preparados que describir.' : 'No hay cambios entre esas dos ramas que describir.')

  const sensitive = files.flatMap((f) => [f.path, f.origPath ?? '']).filter(Boolean).flatMap((p) => {
    const found = sensitivePath(p)
    return found ? [`${p} (${found})`] : []
  })
  if (sensitive.length > 0) throw blocked(`Hay archivos sensibles entre los cambios${scope.kind === 'index' ? ' preparados' : ''}. ${options.nothing}, ni siquiera el resto.`, sensitive)
  const size = `${options.maxBytes / 1024} KiB`
  if (patchOut.limit) {
    if (options.whole) throw blocked(`Los cambios preparados superan ${size}. Trama no envía una parte en silencio: prepara menos archivos.`)
    return { patch: null, files, converted: false }
  }
  if (patchOut.code !== 0) throw classifyFailure(patchOut, 'Git no ha podido leer los cambios.')
  if (options.whole) {
    const binaries = [...stats].filter(([, s]) => s.additions === null).map(([path]) => path)
    if (binaries.length > 0) throw blocked(`Hay archivos binarios preparados. ${options.nothing}.`, binaries)
    if (/^(?:new file mode|deleted file mode|old mode|new mode) 160000$|^index \S+ 160000$/m.test(patchOut.stdout.toString('latin1')))
      throw blocked(`Hay un submódulo preparado. ${options.nothing}.`)
  }

  const { text, encoding } = decodeText(patchOut.stdout)
  if (options.whole && Buffer.byteLength(text, 'utf8') > options.maxBytes) throw blocked(`Los cambios preparados superan ${size}.`)
  // Se revisan líneas añadidas, eliminadas y de contexto: borrar un secreto también lo enseñaría.
  const hits: string[] = []
  let path = ''
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) path = line.slice(11)
    const hit = findSecret(/^[ +-]/.test(line) ? line.slice(1) : line)
    if (hit) hits.push(`${path}: ${hit.label}`)
  }
  if (hits.length > 0) throw blocked(`Los cambios parecen contener credenciales. ${options.nothing}.`, hits)
  return { patch: text, files, converted: encoding === 'windows-1252' }
}
