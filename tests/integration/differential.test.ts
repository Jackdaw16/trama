import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppError } from '../../src/main/git/app-error'
import { createSandbox, ctx, windows, type Sandbox } from '../fixtures/harness'

/**
 * Prueba diferencial: la misma secuencia aleatoria en dos repositorios gemelos. En uno las operaciones las hace Trama; en
 * el otro, Git a secas. Entre medias, otro «cliente» escribe en los dos. Después de cada paso, índice, árbol de HEAD
 * y disco deben coincidir byte a byte, y una operación rechazada no puede haber cambiado nada.
 * Con TRAMA_SEMILLAS=desde-hasta se amplía el recorrido.
 */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const PATHS = ['a.txt', 'b c.txt', 'ñandú/ó.txt', 'dir/x.txt', 'dir/y.txt', 'dir/sub/z.txt', '-raya.txt', 'dir2/k.txt', 'df', 'df/dentro.txt', ...(windows ? [] : ['[z]*.txt', ':(top)raro.txt', 'salto\nde línea.txt'])]
const EXPECTED = new Set(['STALE_STATE', 'NOTHING_SELECTED', 'NOTHING_STAGED', 'OVERWRITES_STAGED', 'UNSUPPORTED_FILE', 'INDEX_LOCKED', 'PATCH_REJECTED'])
function random(seed: number): () => number {
  let a = seed
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const disk = (dir: string, at = ''): string[] => readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => {
  const path = at ? `${at}/${e.name}` : e.name
  return path === '.git' ? [] : e.isDirectory() ? disk(dir, path) : [`${JSON.stringify(path)} ${readFileSync(join(dir, path)).toString('base64')}`]
}).sort()
const index = (dir: string): string => box.git(dir, 'ls-files', '-s', '-z').split('\0').join('\n')

const [from, to] = (process.env['TRAMA_SEMILLAS'] ?? '1-6').split('-').map(Number) as [number, number]
describe('Trama y Git a secas dejan lo mismo', () => {
  it.each(Array.from({ length: to - from + 1 }, (_, i) => from + i))('secuencia aleatoria %i', async (seed) => {
    const rnd = random(seed); const int = (n: number): number => Math.floor(rnd() * n); const one = <T,>(xs: readonly T[]): T => xs[int(xs.length)]!
    const a = box.init('trama'); const b = box.init('git')
    const both = (f: (d: string) => void): void => { f(a); f(b) }
    const literal = (d: string, ...args: string[]): { code: number; stderr: string } => box.tryGit(d, '--literal-pathspecs', ...args)
    let serial = 0
    const body = (): string => Array.from({ length: 14 }, (_, i) => `línea ${i}${rnd() < 0.25 ? ` cambio ${++serial}` : ''}`).join('\n') + (rnd() < 0.2 ? '' : '\n')
    const write = (path: string, text: string): void => both((d) => {
      const parts = path.split('/')
      for (let i = 1; i < parts.length; i++) { const up = join(d, parts.slice(0, i).join('/')); if (existsSync(up) && statSync(up).isFile()) rmSync(up) }
      if (existsSync(join(d, path)) && statSync(join(d, path)).isDirectory()) rmSync(join(d, path), { recursive: true })
      box.put(d, path, text)
    })
    for (const p of PATHS.filter((p) => p !== 'df/dentro.txt' && rnd() < 0.8)) write(p, `${p}\n${body()}`)
    both((d) => box.commitAll(d, 'base'))
    const s = await box.open(a)
    const log: string[] = []

    const edit = (): void => {
      const path = one(PATHS); const kind = rnd()
      if (kind < 0.6) { log.push(`escribe ${path}`); write(path, `${path}\n${body()}`) } else if (kind < 0.8) { log.push(`borra ${path}`); both((d) => rmSync(join(d, path), { recursive: true, force: true })) } else {
        const target = `movido-${++serial}.txt`
        if (existsSync(join(a, path)) && statSync(join(a, path)).isFile()) { log.push(`mueve ${path} → ${target}`); both((d) => renameSync(join(d, path), join(d, target))) }
      }
    }
    const foreign = (): string[] => { const path = one(PATHS); return rnd() < 0.6 ? ['add', '-A', '--', path] : rnd() < 0.5 ? ['reset', '-q', '--', path] : ['rm', '-q', '--cached', '-f', '-r', '--', path] }

    for (let step = 0; step < 24; step++) {
      for (let n = int(3); n > 0; n--) edit()
      if (rnd() < 0.8) await s.refresh()
      const files = s.snapshot.files.filter((f) => !f.locked)
      const act = rnd(); let twin: (() => void) | null = null; let run: (() => Promise<unknown>) | null = null
      if (act < 0.4) {
        const rows = files.filter((f) => f.worktree !== '.' && rnd() < 0.5)
        run = () => s.stage(ctx(s), rows.map((r) => r.id), rnd() < 0.8)
        twin = () => { const r = literal(b, 'add', '-A', '--', ...rows.map((x) => x.path)); expect(r.code, r.stderr).toBe(0) }
        log.push(`prepara ${rows.map((r) => r.path).join(' | ')}`)
      } else if (act < 0.65) {
        const rows = files.filter((f) => f.kind !== 'untracked' && f.index !== '.' && rnd() < 0.5)
        run = () => s.unstage(ctx(s), rows.map((r) => r.id), rnd() < 0.8)
        twin = () => { literal(b, 'reset', '-q', '--', ...rows.flatMap((x) => (x.origPath && x.kind === 'renamed' ? [x.origPath, x.path] : [x.path]))) }
        log.push(`retira ${rows.map((r) => r.path).join(' | ')}`)
      } else if (act < 0.85) {
        const row = files.find((f) => f.kind === 'tracked' && f.worktree === 'M' && !f.twin)
        const doc = row && await s.readDiff(ctx(s), { fileId: row.id, side: 'worktree' }).catch(() => null)
        if (row && doc?.kind === 'patch' && doc.patchId) {
          const total = (doc.patch.match(/^@@ /gm) ?? []).length; const chosen = Array.from({ length: total }, (_, i) => i).filter(() => rnd() < 0.6)
          if (chosen.length > 0) {
            log.push(`prepara bloques ${chosen.join(',')}/${total} de ${row.path}`)
            const { patchId } = doc
            run = () => s.hunks(ctx(s), patchId, chosen, 'worktree')
            // Oráculo aparte: el mismo parche, recortado aquí y aplicado por Git sin pasar por Trama.
            twin = () => {
              const [head, ...hunks] = doc.patch.split(/^(?=@@ )/m)
              box.gitInput(b, head! + chosen.map((i) => hunks[i]!).join(''), 'apply', '--cached', '--recount', '--unidiff-zero', '--whitespace=nowarn', '-')
            }
          }
        }
      } else { log.push('confirma'); run = () => s.commit(ctx(s), `paso ${step}`); twin = () => { box.git(b, 'commit', '-q', '-m', `paso ${step}`) } }

      // A veces, otro cliente escribe justo antes o a la vez.
      const meddle = rnd()
      if (meddle < 0.25) { const args = foreign(); log.push(`ajeno antes: ${args.join(' ')}`); both((d) => literal(d, ...args)) } else if (meddle < 0.4) edit()
      const prior = index(a); expect(prior, `gemelos antes del paso ${step}\n${log.join('\n')}`).toBe(index(b))
      const alongside = run && meddle > 0.75 && act < 0.85 ? `ajeno-${step}.txt` : null
      let intruder: Promise<void> | null = null
      if (alongside) {
        both((d) => box.put(d, alongside, `${step}\n`)); log.push(`ajeno a la vez: add ${alongside}`)
        const attempt = (): Promise<void> => new Promise((done, fail) => { const p = spawn(box.executable, ['add', '--', alongside], { cwd: a, env: box.env, stdio: 'ignore' }); p.on('error', fail); p.on('exit', (code) => { if (code === 0) done(); else setTimeout(() => { attempt().then(done, fail) }, 5) }) })
        intruder = attempt()
      }
      let error: AppError | null = null
      if (run) await run().catch((e: unknown) => { error = e as AppError })
      await intruder
      if (error) { log.push(`  → ${(error as AppError).code}`); expect(EXPECTED, `${(error as AppError).stack}\n${log.join('\n')}`).toContain((error as AppError).code) } else if (run) twin!()
      if (alongside) box.git(b, 'add', '--', alongside)
      expect(index(a), `índice tras el paso ${step}\n${log.join('\n')}`).toBe(index(b))
      expect(box.git(a, 'rev-parse', 'HEAD^{tree}'), `árbol tras el paso ${step}\n${log.join('\n')}`).toBe(box.git(b, 'rev-parse', 'HEAD^{tree}'))
      expect(disk(a), `disco tras el paso ${step}\n${log.join('\n')}`).toEqual(disk(b))
      expect(existsSync(join(a, '.git/index.lock'))).toBe(false)
    }
    box.git(a, 'fsck', '--strict', '--no-dangling')
  }, 60_000)
})
