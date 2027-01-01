import { randomUUID } from 'node:crypto'
import type { Blame, FileLog, FileVersion, LineLog, LineRange, LineStep } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import { PATCH_LIMITS, decodeText, describePatch } from './diff'
import type { GitResult, GitRunner } from './exec'
import { splitNul } from './nul-split'
import { parsePatch } from './parse-patch'
import type { Repo } from './repo'

/** De dónde viene un archivo y cada una de sus líneas. Solo lee. */
const FIELDS = '%H%x00%P%x00%an%x00%at%x00%s'
const META = ['--no-show-signature', '--no-notes', '--no-color', '--no-decorate']
const BLAME_LIMITS = { maxBytes: 24 * 1024 * 1024, maxLines: 400_000 }
export const BLAME_LINES = 30_000
const utf = (b: Buffer | undefined): string => (b ?? Buffer.alloc(0)).toString('utf8')

/**
 * Commits que han tocado un archivo, del más reciente al más antiguo, siguiéndolo por sus nombres anteriores. Git busca los
 * renombrados mirando el parecido: si al mover el archivo se reescribió casi entero, para él es uno nuevo y ahí se acaba.
 */
export async function fileLog(runner: GitRunner, repo: Repo, rev: string, path: string, limit: number, signal: AbortSignal): Promise<FileLog> {
  // `--skip` cuenta también los commits que no tocan el archivo: con `--follow` no sirve para paginar, así que se pide de más.
  const r = await runner.run({ cwd: repo.root, signal, args: ['log', '--follow', '-M', '--name-status', '-z', ...META, `--format=%x01${FIELDS}`, `--max-count=${limit + 1}`, rev, '--', path] })
  if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido leer el historial de este archivo.')
  const rows: FileVersion[] = []
  const f = splitNul(r.stdout)
  let name = path
  for (let i = 0; i < f.length;) {
    if (f[i]![0] !== 1) { i++; continue }
    const [oid, parents, author, time, subject] = [utf(f[i]!.subarray(1)), utf(f[i + 1]), utf(f[i + 2]), utf(f[i + 3]), utf(f[i + 4])]
    i += 5
    const status = utf(f[i]).trim()
    const row: FileVersion = { oid, parent: parents.split(' ')[0] || null, author, time: Number(time) || 0, subject, path: name, status: 'M' }
    if (/^[RC]\d*$/.test(status)) { row.status = status[0] as 'R' | 'C'; row.origPath = utf(f[i + 1]); row.path = utf(f[i + 2]); name = row.origPath; i += 3 }
    // Una fusión se enseña sin su lista de archivos.
    else if (/^[A-Z]$/.test(status)) { row.status = status as FileVersion['status']; row.path = utf(f[i + 1]); name = row.path; i += 2 }
    rows.push(row)
  }
  return { rows: rows.slice(0, limit), done: rows.length <= limit }
}

/** Todos los archivos de la versión en la que se está, para elegir uno por su nombre. */
export async function trackedFiles(runner: GitRunner, repo: Repo, rev: string): Promise<string[]> {
  const r = await runner.run({ cwd: repo.root, quiet: true, limits: { maxBytes: 64 * 1024 * 1024 }, args: ['ls-tree', '-r', '-z', '--full-tree', '--name-only', rev] })
  if (r.code !== 0 && !r.limit) throw classifyFailure(r, 'Git no ha podido listar los archivos.')
  return splitNul(r.stdout).map(utf)
}

/** Quién escribió cada línea de una versión. */
export async function blameFile(runner: GitRunner, repo: Repo, rev: string, path: string, signal: AbortSignal): Promise<Blame> {
  const r = await runner.run({ cwd: repo.root, signal, args: ['blame', '--porcelain', rev, '--', path], limits: BLAME_LIMITS })
  const empty = (stop: string): Blame => ({ rev, path, commits: [], lines: [], encoding: 'utf-8', stop })
  if (r.limit) return empty('Es demasiado grande para ver quién escribió cada línea.')
  if (r.code !== 0) {
    if (/no such path|no such file/i.test(r.stderr)) return empty('El archivo no existe en esta versión.')
    throw classifyFailure(r, 'Git no ha podido leer quién escribió cada línea.')
  }
  const commits: Blame['commits'] = []
  const known = new Map<string, number>()
  const owner: number[] = []
  const content: Buffer[] = []
  const NEWLINE = Buffer.from('\n')
  let at = -1
  for (let from = 0; from < r.stdout.length;) {
    let to = r.stdout.indexOf(10, from)
    if (to < 0) to = r.stdout.length
    const row = r.stdout.subarray(from, to)
    from = to + 1
    if (row[0] === 9) { owner.push(at); content.push(row.subarray(1), NEWLINE); continue }
    const line = utf(row)
    const head = /^([0-9a-f]{40,64}) \d+ \d+(?: \d+)?$/.exec(line)
    if (head) {
      const oid = head[1]!
      at = known.get(oid) ?? -1
      if (at < 0) { at = commits.length; known.set(oid, at); commits.push({ oid, author: '', time: 0, subject: '', path, boundary: false }) }
      continue
    }
    const commit = commits[at]
    if (!commit) continue
    const space = line.indexOf(' ')
    const [key, value] = space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)]
    if (key === 'author') commit.author = value
    else if (key === 'author-time') commit.time = Number(value) || 0
    else if (key === 'summary') commit.subject = value
    else if (key === 'filename') commit.path = value
    else if (key === 'boundary') commit.boundary = true
  }
  const bytes = Buffer.concat(content)
  if (bytes.subarray(0, 8000).includes(0)) return empty('Es un archivo binario: no tiene líneas.')
  if (owner.length > BLAME_LINES) return empty(`Tiene ${owner.length.toLocaleString('es')} líneas. Trama enseña esta vista hasta ${BLAME_LINES.toLocaleString('es')}.`)
  const { text, encoding } = decodeText(bytes)
  const rows = text.split('\n')
  return { rev, path, commits, lines: owner.map((commit, i) => ({ commit, text: rows[i] ?? '' })), encoding, stop: null }
}

/** Solo tiene sentido literal: el nombre que se escribe no es una expresión. */
const literal = (name: string): string => name.replace(/[\\.[\]*^$:]/g, '\\$&')
/** Dónde está una función, según las reglas de Git para ese tipo de archivo. */
export async function findFunction(runner: GitRunner, repo: Repo, rev: string, path: string, name: string, signal: AbortSignal): Promise<LineRange> {
  const r = await runner.run({ cwd: repo.root, signal, args: ['blame', '--porcelain', '-L', `:${literal(name.trim())}`, rev, '--', path], limits: BLAME_LIMITS })
  const numbers = [...r.stdout.toString('latin1').matchAll(/^[0-9a-f]{40,64} \d+ (\d+)/gm)].map((m) => Number(m[1]))
  if (r.code !== 0 || numbers.length === 0) throw new AppError('NOT_FOUND', `Git no encuentra «${name.trim()}» en este archivo. Busca la línea donde empieza cada función, así que dentro de una clase puede no reconocerla: elige las líneas a mano.`)
  return { start: Math.min(...numbers), end: Math.max(...numbers) }
}

const STEPS = 100
/** Los commits que han cambiado un tramo, cada uno con lo que le hizo. Git sigue el tramo aunque se mueva dentro del archivo o cambie de nombre. */
export async function lineLog(runner: GitRunner, repo: Repo, rev: string, path: string, { start, end }: LineRange, signal: AbortSignal): Promise<LineLog> {
  // El parche puede contener cualquier cosa: los commits se separan con una marca que no puede estar en él.
  const mark = randomUUID()
  const r: GitResult = await runner.run({
    cwd: repo.root, signal, limits: { maxBytes: 8 * 1024 * 1024 },
    args: ['-c', 'core.quotePath=false', 'log', `-L${start},${end}:${path}`, ...META, '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', `--format=${mark}${FIELDS}%x00`, `--max-count=${STEPS + 1}`, rev]
  })
  if (r.code !== 0 && !r.limit) {
    if (/has only \d+ lines?/.test(r.stderr)) throw new AppError('BAD_REQUEST', 'Esas líneas no existen en esta versión.')
    throw classifyFailure(r, 'Git no ha podido seguir esas líneas.')
  }
  const chunks = splitOn(r.stdout, Buffer.from(mark))
  let last = path
  const rows = chunks.map((chunk): LineStep => {
    const f: Buffer[] = []
    let from = 0
    while (f.length < 5) { const to = chunk.indexOf(0, from); if (to < 0) break; f.push(chunk.subarray(from, to)); from = to + 1 }
    const body = chunk.subarray(from)
    const at = body.indexOf('diff --git ')
    const [oid, parent] = [utf(f[0]), utf(f[1]).split(' ')[0] || null]
    const step: LineStep = { oid, parent, author: utf(f[2]), time: Number(utf(f[3])) || 0, subject: utf(f[4]), path: last, doc: null }
    if (at < 0) return step
    let stdout = body.subarray(at)
    // Entre commits Git deja líneas en blanco que no son del parche.
    while (stdout.at(-1) === 10 && stdout.at(-2) === 10) stdout = stdout.subarray(0, -1)
    const file = parsePatch(stdout)
    step.path = last = /^\+\+\+ b\/(.*?)\t?$/m.exec(decodeText(file?.header ?? Buffer.alloc(0)).text)?.[1] ?? last
    step.doc = describePatch({ code: 0, stdout, stderr: '', limit: stdout.length > PATCH_LIMITS.maxBytes ? 'bytes' : null }, { path: step.path, from: parent?.slice(0, 8) ?? 'nada', to: oid.slice(0, 8), key: `${oid}:${start}:${end}` }).doc
    return step
  })
  // Con el límite de tamaño, el último puede haber quedado a medias.
  if (r.limit) rows.pop()
  return { start, end, rows: rows.slice(0, STEPS), done: !r.limit && rows.length <= STEPS }
}
function splitOn(data: Buffer, mark: Buffer): Buffer[] {
  const out: Buffer[] = []
  for (let at = data.indexOf(mark); at >= 0;) {
    const next = data.indexOf(mark, at + mark.length)
    out.push(data.subarray(at + mark.length, next < 0 ? data.length : next))
    at = next
  }
  return out
}
