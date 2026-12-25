import type { FileRow, PreflightFinding, PreflightReport } from '../../shared/types'
import { findSecret, sensitivePath } from '../safety/secrets'
import { classifyFailure } from './classify'
import { PATCH_OPTIONS } from './diff'
import type { GitRunner } from './exec'
import type { Repo } from './repo'

const MAX = 60
const LEFTOVERS: [RegExp, RegExp, string][] = [
  [/\.(m?[jt]sx?|vue|svelte)$/, /^\s*debugger\s*;?\s*$/, 'conserva una instrucción debugger'],
  [/\.(test|spec)\.m?[jt]sx?$|(^|\/)(tests?|__tests__|e2e)\//, /\b(?:describe|it|test|context)\.only\s*\(/, 'tiene un .only que oculta el resto de pruebas'],
  [/\.(java|kt|cs|ts|js|py)$/, /^\s*(?:\/\/|#)\s*(?:NO COMMIT|NOCOMMIT|DO NOT COMMIT|DO NOT SUBMIT)\b/i, 'tiene un comentario que pide no confirmarlo']
]

/** Revisión local de lo que va a entrar en el commit. No envía nada ni ejecuta herramientas del repositorio. */
export async function preflight(runner: GitRunner, repo: Repo, rows: FileRow[], signal?: AbortSignal): Promise<PreflightReport> {
  const findings: PreflightFinding[] = []
  const add = (f: PreflightFinding): void => { if (findings.length < MAX) findings.push(f) }
  const staged = rows.filter((r) => r.index !== '.' && r.kind !== 'untracked' && r.kind !== 'unmerged')
  const report: PreflightReport = { findings, additions: 0, deletions: 0, files: staged.length, partial: false }
  if (staged.length === 0) return report

  for (const row of staged) {
    const what = row.index === 'D' ? null : sensitivePath(row.path)
    if (what) add({ level: 'block', code: 'sensitive-file', message: `parece ${/^(clave|carpeta|cuenta|configuración)/.test(what) ? 'una' : 'un'} ${what}`, path: row.path })
    if (row.submodule) add({ level: 'block', code: 'submodule', message: 'es un submódulo y Trama no puede confirmarlo', path: row.path })
  }
  // También cuenta un archivo recreado sobre su propia baja: lo que hay en disco no entra.
  const mixed = staged.filter((r) => r.worktree !== '.' || r.twin)
  if (mixed.length > 0)
    add({
      level: 'info', code: 'partial', message: mixed.length === 1
        ? 'tiene cambios en disco que no entrarán'
        : `${mixed.length} archivos tienen cambios en disco que no entrarán`,
      ...(mixed.length === 1 ? { path: mixed[0]!.path } : {})
    })

  const options = PATCH_OPTIONS.map((o) => (o.startsWith('--unified') ? '--unified=0' : o))
  const result = await runner.run({
    cwd: repo.root, quiet: true, args: ['diff', '--cached', ...options, '--'], limits: { maxBytes: 16 * 1024 * 1024 }, ...(signal ? { signal } : {})
  })
  if (result.limit) {
    report.partial = true
    add({ level: 'info', code: 'too-large', message: 'El cambio es demasiado grande para revisarlo entero' })
    return report
  }
  if (result.code !== 0) throw classifyFailure(result, 'Git no ha podido leer los cambios preparados.')

  let path = ''
  let line = 0
  let left = { old: 0, new: 0 }
  const seen = new Set<string>()
  const once = (f: PreflightFinding): void => {
    const key = `${f.code}:${f.path ?? ''}`
    if (!seen.has(key)) {
      seen.add(key)
      add(f)
    }
  }
  for (const text of result.stdout.toString('utf8').split('\n')) {
    if (left.old === 0 && left.new === 0) {
      if (text.startsWith('+++ ')) path = unquote(text.slice(4)).replace(/^b\//, '')
      else if (text.startsWith('@@ ')) {
        const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
        if (m) {
          left = { old: m[1] === undefined ? 1 : Number(m[1]), new: m[3] === undefined ? 1 : Number(m[3]) }
          line = Number(m[2])
        }
      }
      continue
    }
    if (text.startsWith('-')) {
      left.old--
      report.deletions++
      continue
    }
    if (!text.startsWith('+')) continue
    left.new--
    report.additions++
    const content = text.slice(1)
    const at = { path, line }
    line++
    if (/^(<{7}|>{7}|\|{7})( |$)/.test(content)) once({ level: 'block', code: 'conflict-marker', message: 'conserva marcas de conflicto', ...at })
    const secret = content.length < 4000 ? findSecret(content) : null
    if (secret) once({ level: 'block', code: `secret-${secret.rule}`, message: `contiene ${/^(token|posible)/.test(secret.label) ? 'un' : 'una'} ${secret.label}`, ...at })
    for (const [file, re, message] of LEFTOVERS) if (file.test(path) && re.test(content)) once({ level: 'warn', code: 'leftover', message, ...at })
  }
  const order = { block: 0, warn: 1, info: 2 }
  findings.sort((a, b) => order[a.level] - order[b.level])
  return report
}

/** Deshace el entrecomillado de estilo C con el que Git escribe rutas especiales en los parches. */
export function unquote(name: string): string {
  const trimmed = name.replace(/\t$/, '')
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed
  const bytes: number[] = []
  const src = Buffer.from(trimmed.slice(1, -1), 'utf8')
  const map: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 }
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== 92) { bytes.push(src[i]!); continue }
    const next = String.fromCharCode(src[++i]!)
    if (/[0-3]/.test(next)) {
      bytes.push(parseInt(src.toString('latin1', i, i + 3), 8))
      i += 2
    } else bytes.push(map[next] ?? next.charCodeAt(0))
  }
  return Buffer.from(bytes).toString('utf8')
}
