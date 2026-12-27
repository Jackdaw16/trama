import { spawn } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitRequest, GitRunner } from '../../src/main/git/exec'
import { amendedInTrace } from '../../src/main/git/landing'
import { createSandbox, ctx, failure, ids, row, windows, type Sandbox } from '../fixtures/harness'

/** Lo que se confirma es lo que se revisó: rama, HEAD, rutas, modos y contenido. Todo lo demás se queda donde estaba. */
let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

function repo(flags: string[] = []): string {
  const d = box.init('r', ...flags); box.git(d, 'config', 'core.autocrlf', 'false')
  box.put(d, 'f.txt', '1\n'); box.put(d, 'g.txt', 'g\n'); box.commitAll(d, 'base')
  box.put(d, 'f.txt', '2\n'); box.git(d, 'add', 'f.txt')
  return d
}
const hook = (d: string, name: string, body: string): void => { box.put(d, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`); if (!windows) chmodSync(join(d, '.git/hooks', name), 0o755) }
const names = (d: string, rev = 'HEAD'): string[] => box.git(d, 'show', '--format=', '--name-only', rev).trim().split('\n')
const staged = (d: string): string => box.git(d, 'diff', '--cached', '--name-only').trim()
/** Ejecuta `act` justo antes de la orden de Git elegida. */
function before(runner: GitRunner, when: (r: GitRequest) => boolean, act: () => void): () => boolean {
  const run = runner.run.bind(runner); let fired = false; let armed = false
  runner.run = (r) => { if (armed && !fired && when(r)) { fired = true; act() } return run(r) }
  queueMicrotask(() => undefined)
  return () => { if (armed) return fired; armed = true; return false }
}
const reading = (r: GitRequest): boolean => r.args[0] === 'diff' && r.args.includes('--raw')
const launching = (r: GitRequest): boolean => r.args[0] === 'commit'

describe('otro programa escribe en el índice mientras se confirma', () => {
  it('si se ve a tiempo, no hay commit y no se toca nada', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); const head = box.head(d)
    const arm = before(runner, reading, () => { box.put(d, 'g.txt', 'ajeno\n'); box.git(d, 'add', 'g.txt') }); arm()
    const error = await failure(s.commit(ctx(s), 'solo f'))
    expect(arm()).toBe(true); expect(error.code).toBe('STALE_STATE')
    expect(box.head(d)).toBe(head); expect(staged(d)).toBe('f.txt\ng.txt')
    // Lo nuevo ya se ve en la aplicación: la siguiente confirmación sí lo incluye, porque ahora se ha revisado.
    await s.commit(ctx(s), 'los dos'); expect(names(d)).toEqual(['f.txt', 'g.txt'])
  })
  it('tampoco si cambia el mismo archivo o quita lo preparado', async () => {
    for (const act of [(d: string) => { box.put(d, 'f.txt', '3\n'); box.git(d, 'add', 'f.txt') }, (d: string) => { box.git(d, 'reset', '-q', '--', 'f.txt') }, (d: string) => { box.git(d, 'update-index', '--chmod=+x', 'f.txt') }]) {
      const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); const head = box.head(d)
      before(runner, reading, () => act(d))()
      expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('STALE_STATE'); expect(box.head(d)).toBe(head)
      s.close(); rmSync(d, { recursive: true, force: true })
    }
  })
  it('refrescar el índice sin cambiar su contenido no estorba', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    before(runner, reading, () => box.git(d, 'update-index', '--force-write-index', '--refresh'))()
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ contentChanged: false, aside: [] })
  })
  it('un hook da formato mientras otro programa prepara: entra lo del hook y lo ajeno se queda', async () => {
    const d = repo(); hook(d, 'pre-commit', 'echo "2 con formato" > f.txt && git add f.txt\n(unset GIT_INDEX_FILE; echo ajeno > g.txt; git add g.txt)')
    const s = await box.open(d)
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ contentChanged: true, aside: [{ path: 'g.txt', committed: false }] })
    expect(names(d)).toEqual(['f.txt']); expect(box.git(d, 'show', 'HEAD:f.txt')).toBe('2 con formato\n')
    // El índice real queda como lo habría dejado Git: lo del hook ya confirmado y lo ajeno, preparado.
    expect(staged(d)).toBe('g.txt'); expect(box.git(d, 'show', ':g.txt')).toBe('ajeno\n')
  })
  it('si los dos tocan el mismo archivo, gana en el índice lo ajeno y se avisa', async () => {
    const d = repo(); hook(d, 'pre-commit', 'echo hook > f.txt && git add f.txt\n(unset GIT_INDEX_FILE; echo ajeno > f.txt; git add f.txt)')
    const s = await box.open(d)
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ contentChanged: true, aside: [{ path: 'f.txt', committed: true }] })
    expect(box.git(d, 'show', 'HEAD:f.txt')).toBe('hook\n'); expect(box.git(d, 'show', ':f.txt')).toBe('ajeno\n')
  })
})

describe('los hooks se comportan como con Git', () => {
  it('sin nadie más, lo que un hook prepara queda confirmado y el índice limpio', async () => {
    const d = repo(); hook(d, 'pre-commit', 'echo nuevo > generado.txt; git add generado.txt; git rm -q --cached g.txt')
    const s = await box.open(d)
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ contentChanged: true, aside: [] })
    expect(names(d)).toEqual(['f.txt', 'g.txt', 'generado.txt']); expect(staged(d)).toBe('')
  })
  it('un hook que prepara y luego rechaza deja lo preparado, igual que Git a secas', async () => {
    const [a, b] = [repo(), box.init('b')]
    box.put(b, 'f.txt', '1\n'); box.put(b, 'g.txt', 'g\n'); box.commitAll(b, 'base'); box.put(b, 'f.txt', '2\n'); box.git(b, 'add', 'f.txt')
    for (const d of [a, b]) hook(d, 'pre-commit', 'echo formato > f.txt; git add f.txt; echo "revisa y repite" >&2; exit 1')
    const s = await box.open(a); expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('HOOK_REJECTED')
    expect(box.tryGit(b, 'commit', '-qm', 'x').code).toBe(1)
    expect(box.git(a, 'ls-files', '-s')).toBe(box.git(b, 'ls-files', '-s'))
  })
  it('se ejecutan los mismos, en el mismo orden y viendo lo mismo que con Git a secas', async () => {
    const run = async (name: string, commit: (d: string) => Promise<unknown>): Promise<string[]> => {
      const d = box.init(name); box.put(d, 'f.txt', '1\n'); box.commitAll(d, 'base'); box.put(d, 'f.txt', '2\n'); box.git(d, 'add', 'f.txt')
      const log = join(box.home, name).replaceAll('\\', '/')
      hook(d, 'pre-commit', `echo "pre-commit $(git diff --cached --name-only) $(git symbolic-ref --short HEAD)" >> "${log}"`)
      hook(d, 'prepare-commit-msg', `echo "prepare-commit-msg $2" >> "${log}"`); hook(d, 'commit-msg', `echo "commit-msg $(head -1 "$1")" >> "${log}"; printf '\\nRevisado: sí\\n' >> "$1"`); hook(d, 'post-commit', `echo "post-commit $(git log -1 --format=%s)" >> "${log}"`)
      hook(d, 'reference-transaction', `echo "referencias $1" >> "${log}"`)
      await commit(d); expect(box.git(d, 'log', '-1', '--format=%b').trim()).toBe('Revisado: sí')
      return box.read(box.home, name).trim().split('\n')
    }
    const plain = await run('git', (d) => { box.gitInput(d, 'asunto\n', 'commit', '-q', '-F', '-'); return Promise.resolve() })
    expect(plain).toContain('pre-commit f.txt main'); expect(plain).toContain('post-commit asunto')
    expect(await run('trama', async (d) => { const s = await box.open(d); await s.commit(ctx(s), 'asunto\n') })).toEqual(plain)
  })
})

describe('la rama también es la que se revisó', () => {
  it.each(['files', 'reftable'])('un commit ajeno en medio no acaba revertido (%s)', async (format) => {
    const d = repo([`--ref-format=${format}`]); const runner = box.runner(); const s = await box.open(d, runner)
    before(runner, reading, () => { box.put(d, 'g.txt', 'ajeno\n'); box.git(d, 'commit', '-q', '--only', '-m', 'ajeno', '--', 'g.txt') })()
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('STALE_STATE')
    expect(box.git(d, 'log', '-1', '--format=%s').trim()).toBe('ajeno'); expect(staged(d)).toBe('f.txt')
  })
  it('cambiar de rama en el mismo commit tampoco cuela', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); const head = box.head(d)
    before(runner, reading, () => box.git(d, 'switch', '-q', '-c', 'otra'))()
    expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('STALE_STATE')
    expect([box.head(d, 'main'), box.head(d, 'otra')]).toEqual([head, head])
  })
  it('mientras Git arranca, nadie puede mover HEAD, y después no queda ningún bloqueo', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); let tried = 0
    before(runner, launching, () => { tried = box.tryGit(d, 'commit', '-q', '--allow-empty', '-m', 'ajeno').code; tried += box.tryGit(d, 'switch', '-q', '-c', 'otra').code })()
    await s.commit(ctx(s), 'mío')
    expect(tried).toBeGreaterThan(128); expect(box.git(d, 'log', '--format=%s').trim().split('\n')).toEqual(['mío', 'base'])
    expect(readdirSync(join(d, '.git')).filter((f) => f.endsWith('.lock'))).toEqual([])
    for (let i = 0; i < 200 && runner.activeCount > 0; i++) await new Promise((r) => setTimeout(r, 10))
    expect(runner.activeCount).toBe(0)
  })
  it('si otro confirma encima justo después, el mío sigue siendo un éxito y se identifica bien', async () => {
    const d = repo(); hook(d, 'post-commit', '[ -f .git/ya ] && exit 0; touch .git/ya; unset GIT_INDEX_FILE; git commit -q --allow-empty -m encima')
    const s = await box.open(d); const outcome = await s.commit(ctx(s), 'mío')
    expect(outcome).toMatchObject({ subject: 'mío', oid: box.head(d, 'HEAD~1'), contentChanged: false }); expect(box.git(d, 'log', '-1', '--format=%s').trim()).toBe('encima')
  })
  it('si un hook cambia de rama, no se da por bueno', async () => {
    const d = repo(); hook(d, 'pre-commit', 'git symbolic-ref HEAD refs/heads/otra; git update-ref refs/heads/otra refs/heads/main')
    const s = await box.open(d); expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('RESULT_UNKNOWN')
  })
  it.each([['sin commits', []], ['sha256', ['--object-format=sha256']], ['reftable', ['--ref-format=reftable']]] as [string, string[]][])('funciona en un repositorio %s', async (name, flags) => {
    const d = box.init('n', ...flags); if (name !== 'sin commits') { box.put(d, 'a', '0\n'); box.commitAll(d, 'cero') }
    box.put(d, 'a', '1\n'); box.git(d, 'add', 'a')
    const s = await box.open(d); expect(await s.commit(ctx(s), 'uno')).toMatchObject({ branch: 'main', contentChanged: false, aside: [] })
    expect(box.git(d, 'status', '--porcelain')).toBe('')
  })
  it('en un worktree enlazado confirma en su rama, con un renombre y una baja', async () => {
    const d = repo(); box.git(d, 'commit', '-qm', 'dos'); const w = join(box.base, 'árbol dos'); box.git(d, 'worktree', 'add', '-q', '-b', 'otra', w)
    box.git(w, 'mv', 'f.txt', 'renombrado.txt'); box.git(w, 'rm', '-q', 'g.txt')
    const s = await box.open(w); expect(await s.commit(ctx(s), 'en otra')).toMatchObject({ branch: 'otra', contentChanged: false, aside: [] })
    expect(box.git(w, 'status', '--porcelain')).toBe(''); expect(box.git(d, 'log', '-1', '--format=%s').trim()).toBe('dos')
  })
})

describe('terminar una fusión da las mismas garantías', () => {
  async function ready(runner = box.runner(), autostash = false) {
    const d = box.init('m'); box.git(d, 'config', 'core.autocrlf', 'false'); box.put(d, 'f', 'a\n'); box.put(d, 'g', 'g\n'); box.put(d, 'h', 'h\n'); box.commitAll(d, 'base')
    box.git(d, 'switch', '-q', '-c', 'x'); box.put(d, 'f', 'b\n'); box.commitAll(d, 'b'); box.git(d, 'switch', '-q', 'main'); box.put(d, 'f', 'c\n'); box.commitAll(d, 'c')
    if (autostash) box.put(d, 'h', 'a medias\n')
    box.tryGit(d, 'merge', ...(autostash ? ['--autostash'] : []), 'x'); box.put(d, 'f', 'resuelto\n'); box.git(d, 'add', 'f')
    return { d, runner, s: await box.open(d, runner) }
  }
  it('lo ajeno que se ve a tiempo la detiene, y la fusión sigue en curso', async () => {
    const { d, runner, s } = await ready(); const head = box.head(d)
    before(runner, reading, () => { box.put(d, 'g', 'ajeno\n'); box.git(d, 'add', 'g') })()
    expect((await failure(s.finishPending(ctx(s), 'fusión'))).code).toBe('STALE_STATE')
    expect(box.head(d)).toBe(head); expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true); expect(box.git(d, 'show', ':g')).toBe('ajeno\n')
  })
  it('lo ajeno que llega después no entra', async () => {
    const { d, runner, s } = await ready()
    before(runner, launching, () => { box.put(d, 'g', 'ajeno\n'); box.git(d, 'add', 'g') })()
    expect(await s.finishPending(ctx(s), 'fusión')).toMatchObject({ contentChanged: false, aside: [{ path: 'g', committed: false }] })
    expect(box.git(d, 'show', 'HEAD:g')).toBe('g\n'); expect(staged(d)).toBe('g')
    expect(box.git(d, 'log', '-1', '--format=%P').trim().split(' ')).toEqual([box.head(d, 'HEAD~1'), box.head(d, 'x')])
  })
  it('si otro programa la cancela, no se crea un commit con lo fusionado', async () => {
    const { d, runner, s } = await ready(); const head = box.head(d)
    before(runner, reading, () => box.git(d, 'merge', '--abort'))()
    expect((await failure(s.finishPending(ctx(s), 'fusión'))).code).toBe('STALE_STATE'); expect(box.head(d)).toBe(head)
  })
  it('un hook cambia el contenido y se avisa', async () => {
    const { d, s } = await ready(); hook(d, 'pre-commit', 'echo hook > g; git add g')
    expect(await s.finishPending(ctx(s), 'fusión')).toMatchObject({ contentChanged: true, aside: [] }); expect(staged(d)).toBe('')
  })
  it('los cambios que Git apartó con --autostash vuelven al disco', async () => {
    const { d, s } = await ready(undefined, true); expect(box.read(d, 'h')).toBe('h\n')
    await s.finishPending(ctx(s), 'fusión')
    expect(box.read(d, 'h')).toBe('a medias\n'); expect(box.git(d, 'status', '--porcelain')).toBe(' M h\n'); expect(existsSync(join(d, '.git/MERGE_AUTOSTASH'))).toBe(false)
  })
})

it('el mantenimiento automático usa el índice real: no borra lo que otro programa acaba de preparar', async () => {
  const d = repo(); for (const [k, v] of [['gc.auto', '1'], ['gc.autoDetach', 'false'], ['maintenance.autoDetach', 'false'], ['gc.pruneExpire', 'now'], ['gc.autoPackLimit', '1']] as const) box.git(d, 'config', k, v)
  for (let i = 0; i < 300; i++) box.gitInput(d, `suelto ${i}\n`, 'hash-object', '-w', '--stdin')
  const runner = box.runner(); const env: (Record<string, string> | undefined)[] = []; const s = await box.open(d, runner)
  before(runner, launching, () => { box.put(d, 'g.txt', 'solo en el índice\n'); box.git(d, 'add', 'g.txt'); box.put(d, 'g.txt', 'otra cosa\n') })()
  const run = runner.run.bind(runner); runner.run = (r) => { if (r.args[0] === 'maintenance') env.push(r.env); return run(r) }
  await s.commit(ctx(s), 'x')
  for (let i = 0; i < 200 && (env.length === 0 || runner.activeCount > 0); i++) await new Promise((r) => setTimeout(r, 25))
  expect(env).toEqual([undefined]); expect(box.git(d, 'show', ':g.txt')).toBe('solo en el índice\n'); box.git(d, 'fsck', '--no-dangling')
})

describe('el mensaje que lleva el commit', () => {
  it('si acaba siendo otro, se dice', async () => {
    const d = repo(); hook(d, 'prepare-commit-msg', 'echo "texto de otro programa" > "$1"')
    expect(await (async () => { const s = await box.open(d); return s.commit(ctx(s), 'el mío') })()).toMatchObject({ subject: 'texto de otro programa', messageChanged: true })
  })
  it('un prefijo o un añadido de un hook no es otro mensaje', async () => {
    const d = repo(); hook(d, 'commit-msg', 'printf "ABC-1: %s\\n\\nChange-Id: I1\\n" "$(cat "$1")" > "$1"'); const s = await box.open(d)
    const outcome = await s.commit(ctx(s), 'asunto\n\n  cuerpo con sangría  \n\n\nfin')
    expect(outcome.subject).toBe('ABC-1: asunto'); expect(outcome.messageChanged).toBeUndefined()
  })
})

describe('otro programa deja preparada una baja', () => {
  it('mientras se confirma ese mismo archivo: el commit lo lleva y la baja se respeta y se cuenta', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    before(runner, launching, () => box.git(d, 'rm', '-q', '--cached', 'f.txt'))()
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ contentChanged: false, aside: [{ path: 'f.txt', committed: true, deleted: true }] })
    expect(box.git(d, 'show', 'HEAD:f.txt')).toBe('2\n'); expect(box.git(d, 'diff', '--cached', '--name-status').trim()).toBe('D\tf.txt')
  })
  it('de otro archivo, o una versión nueva: cada cosa con su nombre', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    before(runner, launching, () => { box.git(d, 'rm', '-q', '--cached', 'g.txt'); box.put(d, 'f.txt', '3\n'); box.git(d, 'add', 'f.txt') })()
    expect((await s.commit(ctx(s), 'x')).aside).toEqual([{ path: 'f.txt', committed: true }, { path: 'g.txt', committed: false, deleted: true }])
  })
})

it('no deja borradores en la carpeta temporal', async () => {
  const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); let dir = ''
  const run = runner.run.bind(runner); runner.run = (r) => { if (r.args[0] === 'commit') dir = r.env!['GIT_INDEX_FILE']!; return run(r) }
  await s.commit(ctx(s), 'x'); expect(dir).toContain(tmpdir().replaceAll('\\', '/').split('/').at(-1)); expect(existsSync(dir)).toBe(false)
})

it('estrés: con otro cliente confirmando sin parar, cada commit de Trama lleva solo lo suyo y no revierte a nadie', async () => {
  const d = repo(); box.git(d, 'reset', '-q', '--hard'); box.put(d, 'ajeno.txt', '0\n'); box.commitAll(d, 'dos'); const s = await box.open(d)
  // El otro va al ritmo de este equipo. Con pausas fijas, donde crear un proceso cuesta más (Windows) no quedaba un hueco y Trama los rechazaba todos.
  const started = performance.now(); box.put(d, 'mío.txt', 'antes\n'); await s.refresh(); await s.stage(ctx(s), ids(s, 'mío.txt'), true); await s.commit(ctx(s), 'antes'); const pace = performance.now() - started
  let stop = false; let theirs = 0
  const other = (async () => {
    for (let i = 1; !stop; i++) {
      box.put(d, 'ajeno.txt', `${i}\n`)
      const code = await new Promise<number | null>((r) => spawn(box.executable, ['commit', '-q', '--only', '-m', `ajeno ${i}`, '--', 'ajeno.txt'], { cwd: d, env: box.env, stdio: 'ignore' }).on('exit', r))
      if (code === 0) theirs++
      await new Promise((r) => setTimeout(r, pace * (0.15 + ((i * 37) % 160) / 100)))
    }
  })()
  const made: { oid: string; i: number; messageChanged: boolean }[] = []; let refused = 0; let lost = 0
  for (let i = 0; i < 40; i++) {
    box.put(d, 'mío.txt', `${i}\n`)
    try {
      await s.refresh(); const change = await s.stage(ctx(s), ids(s, 'mío.txt'), true)
      // `git commit --only` lee el índice antes de bloquearlo y puede pisar lo que otro acaba de preparar. Es de Git; Trama tiene que contarlo.
      if (row(s, 'mío.txt').index === '.') { lost++; expect(change.review).toContain('mío.txt'); continue }
      const { oid, messageChanged = false } = await s.commit(ctx(s), `mío ${i}`); made.push({ oid, i, messageChanged })
    } catch (error) { refused++; expect(['STALE_STATE', 'INDEX_LOCKED', 'NOTHING_SELECTED'], JSON.stringify(error, Object.getOwnPropertyNames(error as object))).toContain((error as { code: string }).code) }
  }
  stop = true; await other
  const mine = made.length
  if (process.env['TRAMA_SEMILLAS']) console.log({ pace: Math.round(pace), mine, refused, lost, theirs, mixed: made.filter((m) => m.messageChanged).length })
  expect(mine).toBeGreaterThan(0); expect(theirs).toBeGreaterThan(0)
  // Por OID, no por mensaje: dos `git commit` a la vez comparten COMMIT_EDITMSG y pueden cruzarse el texto. Es de Git; Trama tiene que contarlo.
  for (const m of made) { expect(names(d, m.oid), `mío ${m.i}`).toEqual(['"m\\303\\255o.txt"']); expect(box.git(d, 'log', '-1', '--format=%s', m.oid).trim() !== `mío ${m.i}`).toBe(m.messageChanged) }
  // El contenido ajeno solo avanza: ningún commit lo devuelve a un valor anterior.
  const values = box.git(d, 'log', '--reverse', '--format=%H').trim().split('\n').map((c) => Number(box.tryGit(d, 'show', `${c}:ajeno.txt`).stdout || -1))
  expect(values).toEqual([...values].sort((a, b) => a - b))
  expect(refused + mine + lost).toBe(40)
}, 120_000)

it('no atribuye a main un commit que solo está en otra', async () => {
  const d = repo()
  const base = box.head(d, 'main')
  box.git(d, 'branch', 'otra')
  hook(d, 'pre-commit', 'unset GIT_INDEX_FILE && git switch -q otra')
  hook(d, 'post-commit', 'unset GIT_INDEX_FILE && git switch -q main')
  const s = await box.open(d)
  const result = await s.commit(ctx(s), 'revisado').then(
    value => ({ branch: value.branch, oid: value.oid }),
    (error: { code: string }) => ({ error: error.code })
  )
  expect(box.git(d, 'branch', '--show-current').trim()).toBe('main')
  expect(box.head(d, 'main')).toBe(base)
  expect(box.head(d, 'otra^')).toBe(base)
  expect(box.git(d, 'show', 'otra:f.txt').trim()).toBe('2')
  expect(result).toEqual({ error: 'RESULT_UNKNOWN' })
})

describe('en qué rama ha quedado', () => {
  const pair = (): { d: string; base: string } => { const d = repo(); box.git(d, 'branch', 'otra'); return { d, base: box.head(d) } }
  const away = 'unset GIT_INDEX_FILE && git switch -q'
  it('otro proceso va a otra rama durante el hook y vuelve: se dice dónde está y no se mueve nada', async () => {
    const { d, base } = pair(); const wait = (flag: string): string => `touch .git/${flag}; while [ ! -f .git/${flag}-sigue ]; do sleep 0.02; done`
    hook(d, 'pre-commit', wait('antes')); hook(d, 'post-commit', wait('después'))
    const s = await box.open(d); const doing = failure(s.commit(ctx(s), 'revisado'))
    for (const [flag, branch] of [['antes', 'otra'], ['después', 'main']] as const) {
      while (!existsSync(join(d, '.git', flag))) await new Promise((r) => setTimeout(r, 10))
      // En paralelo, como otro programa: una llamada síncrona congelaría a Trama, que vive en este proceso, sin dejarle soltar la rama.
      expect(await new Promise<number | null>((done) => spawn(box.executable, ['switch', '-q', branch], { cwd: d, env: box.env, stdio: 'ignore' }).on('exit', done))).toBe(0); box.put(d, `.git/${flag}-sigue`, '')
    }
    const error = await doing; const oid = box.head(d, 'otra')
    expect(error).toMatchObject({ code: 'RESULT_UNKNOWN', commit: oid })
    expect(error.message).toContain(`El commit ${oid.slice(0, 8)} existe, pero no está en main. Está en otra.`); expect(error.detail).toContain(oid)
    expect([box.head(d, 'main'), box.head(d, 'otra^')]).toEqual([base, base]); expect(box.git(d, 'status', '--porcelain')).toBe('')
  })
  it('lo que un hook preparó para ese commit no aparece en el índice de la otra rama', async () => {
    const { d } = pair(); hook(d, 'pre-commit', `echo g > generado.txt; git add generado.txt; ${away} otra`); hook(d, 'post-commit', `rm -f generado.txt; ${away} main`)
    const s = await box.open(d); expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('RESULT_UNKNOWN')
    expect(box.git(d, 'show', 'otra:generado.txt')).toBe('g\n'); expect(staged(d)).toBe('')
  })
  it('un commit ajeno en main con el mismo padre no se confunde con el propio', async () => {
    const { d } = pair(); hook(d, 'pre-commit', `[ -f .git/ya ] && exit 0; touch .git/ya; ${away} otra`)
    hook(d, 'post-commit', `[ "$(git log -1 --format=%s)" = ajeno ] && exit 0; ${away} main && git commit -q --allow-empty -m ajeno`)
    const s = await box.open(d); const error = await failure(s.commit(ctx(s), 'propio'))
    expect(error).toMatchObject({ code: 'RESULT_UNKNOWN', commit: box.head(d, 'otra') }); expect(box.git(d, 'log', '-1', '--format=%s', 'main').trim()).toBe('ajeno')
  })
  it('si cambia de rama después de escribir, el commit está donde tenía que estar', async () => {
    const { d } = pair(); hook(d, 'post-commit', `${away} otra`); const s = await box.open(d)
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ oid: box.head(d, 'main'), branch: 'main', contentChanged: false }); expect(staged(d)).toBe('')
  })
  it.each([['main', ''], ['main, con otro commit encima', '; git commit -q --allow-empty -m encima']])('un post-commit que rehace el commit con --amend: %s', async (_name, more) => {
    const d = repo(); hook(d, 'post-commit', `[ -f .git/ya ] && exit 0; touch .git/ya; echo v > version; git add version; git commit -q --amend --no-edit${more}`)
    const s = await box.open(d); const outcome = await s.commit(ctx(s), 'x')
    expect(outcome).toMatchObject({ oid: box.head(d, more ? 'main^' : 'main'), subject: 'x', contentChanged: true, aside: [] }); expect(staged(d)).toBe('')
  })
  it('si la rama se rebobina y ya no lo contiene, tampoco es un éxito', async () => {
    const d = repo(); hook(d, 'post-commit', 'git update-ref refs/heads/main main^'); const s = await box.open(d)
    const error = await failure(s.commit(ctx(s), 'x')); expect(error.code).toBe('RESULT_UNKNOWN'); expect(error.message).toContain('Ninguna rama lo contiene'); expect(error.commit).toHaveLength(40)
  })
  it.each([['merge-base', 'no se ha podido comprobar que esté en main'], ['diff-tree', 'no ha podido comprobar cómo ha quedado main']])('si %s no se puede ejecutar, no se afirma ni que sí ni que no', async (name, text) => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner); const run = runner.run.bind(runner)
    runner.run = (r) => (r.args[0] === name ? Promise.reject(new Error('sin respuesta')) : run(r))
    const error = await failure(s.commit(ctx(s), 'x')); expect(error.code).toBe('RESULT_UNKNOWN'); expect(error.message).toContain(text)
    if (name === 'merge-base') expect(error.commit).toBe(box.head(d))
  })
  it('del mismo archivo entra la versión revisada y queda preparada la ajena', async () => {
    const d = repo(); const runner = box.runner(); const s = await box.open(d, runner)
    before(runner, launching, () => { box.put(d, 'f.txt', '3\n'); box.git(d, 'add', 'f.txt') })()
    expect(await s.commit(ctx(s), 'x')).toMatchObject({ contentChanged: false, aside: [{ path: 'f.txt', committed: true }] })
    expect([box.git(d, 'show', 'HEAD:f.txt'), box.git(d, 'show', ':f.txt')]).toEqual(['2\n', '3\n'])
  })
  it('terminar una fusión en otra rama también se detecta', async () => {
    const d = box.init('m'); box.put(d, 'f', 'a\n'); box.commitAll(d, 'base'); box.git(d, 'switch', '-q', '-c', 'x'); box.put(d, 'g', 'g\n'); box.commitAll(d, 'g'); box.git(d, 'switch', '-q', 'main'); box.put(d, 'h', 'h\n'); box.commitAll(d, 'h'); box.git(d, 'branch', 'otra')
    box.git(d, 'merge', '-q', '--no-ff', '--no-commit', 'x'); hook(d, 'pre-commit', 'git symbolic-ref HEAD refs/heads/otra'); hook(d, 'post-commit', 'git symbolic-ref HEAD refs/heads/main')
    const s = await box.open(d); const head = box.head(d, 'main'); const error = await failure(s.finishPending(ctx(s), 'fusión'))
    expect(error).toMatchObject({ code: 'RESULT_UNKNOWN', commit: box.head(d, 'otra') }); expect(box.head(d, 'main')).toBe(head)
  })
  it.each([['va a otra rama antes', 'otra'], ['confirma encima después', null]])('Pull FF cuando otro programa %s', async (_name, branch) => {
    const { d } = pair(); box.git(d, 'reset', '-q', '--hard'); const bare = join(box.base, 'r.git'); box.git(box.base, 'init', '-q', '--bare', '-b', 'main', bare); box.git(d, 'remote', 'add', 'origin', bare); box.git(d, 'push', '-q', '-u', 'origin', 'main')
    const o = join(box.base, 'o'); box.git(box.base, 'clone', '-q', bare, o); box.put(o, 'n', 'n\n'); const tip = box.commitAll(o, 'nuevo'); box.git(o, 'push', '-q'); const from = box.head(d)
    const runner = box.runner(); const run = runner.run.bind(runner)
    runner.run = async (r) => { if (branch && r.args[0] === 'merge') box.git(d, 'switch', '-q', branch); const out = await run(r); if (!branch && r.args[0] === 'merge') box.git(d, 'commit', '-q', '--allow-empty', '-m', 'encima'); return out }
    const s = await box.open(d, runner)
    if (!branch) { expect(await s.pullFF(ctx(s), {})).toEqual({ from, to: tip, commits: 1 }); return }
    const error = await failure(s.pullFF(ctx(s), {})); expect(error).toMatchObject({ code: 'RESULT_UNKNOWN', commit: tip }); expect(error.message).toContain('Está en otra'); expect(box.head(d, 'main')).toBe(from)
  })
})

it('amend sin reflog no deja preparada la baja del archivo que añadió el hook', async () => {
  const d = box.init('sin-registro')
  box.git(d, 'config', 'core.logAllRefUpdates', 'false')
  box.put(d, 'base.txt', 'base\n')
  box.commitAll(d, 'base')
  box.put(d, 'f.txt', '2\n')
  box.git(d, 'add', 'f.txt')
  hook(d, 'post-commit', [
    '[ -f .git/una ] && exit 0',
    'touch .git/una',
    'echo v > version',
    'git add version',
    'git commit -q --amend -m editado'
  ].join('\n'))
  const s = await box.open(d)
  const outcome = await s.commit(ctx(s), 'revisado').catch(
    (error: { code: string }) => ({ error: error.code })
  )
  if ('error' in outcome) expect(outcome.error).toBe('RESULT_UNKNOWN')
  else expect(outcome.oid).toBe(box.head(d, 'main'))
  expect(box.git(d, 'show', 'main:version').trim()).toBe('v')
  expect(box.read(d, 'version').trim()).toBe('v')
  expect(box.git(d, 'status', '--porcelain')).toBe('')
})

/** Sin `core.logAllRefUpdates` Git no guarda por dónde ha pasado una rama. Lo que no conste no se puede afirmar. */
describe('una rama sin registro', () => {
  const plain = 'unset GIT_INDEX_FILE GIT_TRACE_REFS GIT_TRACE2_PERF'
  /** Una herramienta que no deja traza, como las que no usan Git por debajo. */
  const mute = 'unset GIT_TRACE_REFS'
  const once = '[ -f .git/ya ] && exit 0; touch .git/ya'
  const amend = 'echo v > version; git add version; git commit -q --amend -m editado'
  function bare(flags: string[] = [], log = false): string {
    const d = box.init(`s-${String(Math.random()).slice(2)}`, ...flags); box.git(d, 'config', 'core.logAllRefUpdates', String(log)); box.git(d, 'config', 'core.autocrlf', 'false')
    box.put(d, 'f.txt', '1\n'); box.put(d, 'g.txt', 'g\n'); box.commitAll(d, 'base'); box.git(d, 'branch', 'otra'); box.put(d, 'f.txt', '2\n'); box.git(d, 'add', 'f.txt')
    return d
  }
  const status = (d: string): string => box.git(d, 'status', '--porcelain')

  it.each([['files', '--ref-format=files'], ['reftable', '--ref-format=reftable'], ['sha256', '--object-format=sha256']])('reconoce el reemplazo del hook por la traza de su propio proceso (%s)', async (_name, flag) => {
    const d = bare([flag]); hook(d, 'post-commit', `${once}; env > .git/entorno; ${amend}`)
    const s = await box.open(d); const outcome = await s.commit(ctx(s), 'x')
    expect(outcome).toMatchObject({ oid: box.head(d, 'main'), subject: 'editado', branch: 'main', contentChanged: true, messageChanged: true, aside: [] })
    expect(status(d)).toBe(''); expect(box.read(d, '.git/entorno')).toContain('GIT_TRACE_REFS')
    // El repositorio sigue sin registro: Trama no ha cambiado esa decisión.
    expect(box.tryGit(d, 'reflog', 'exists', 'refs/heads/main').code).toBe(1)
  })
  it('con registro también se acredita el amend propio con la traza privada', async () => {
    const d = bare([], true); hook(d, 'post-commit', `${once}; env > .git/entorno; ${amend}`)
    const s = await box.open(d); expect(await s.commit(ctx(s), 'x')).toMatchObject({ oid: box.head(d, 'main'), aside: [] })
    expect(box.read(d, '.git/entorno')).toContain('GIT_TRACE_REFS'); expect(status(d)).toBe('')
  })
  it('el mismo final que Git a secas, con y sin registro', async () => {
    const bodies = [amend, `${amend}; git commit -q --amend -m otra-vez`, `${amend}; git commit -q --allow-empty -m encima`, 'echo extra > extra; git add extra', `${amend}; echo extra > extra; git add extra`, 'git rm -q --cached g.txt; git commit -q --amend -m sin-g', 'git reset -q HEAD^ -- f.txt; git commit -q --amend --allow-empty -m vacio', 'git commit -q --amend -m solo-mensaje', 'git reset -q --soft HEAD^; echo v > version; git add version; git commit -qm rehecho']
    for (const log of [true, false]) for (const body of bodies) {
      const [mine, native] = [bare([], log), bare([], log)]; for (const d of [mine, native]) hook(d, 'post-commit', `${once}; ${body}`)
      box.git(native, 'commit', '-qm', 'x'); const s = await box.open(mine); const outcome = await s.commit(ctx(s), 'x').catch((error: { code: string }) => error.code)
      const look = (d: string): string[] => [box.git(d, 'ls-files', '--stage'), status(d), box.head(d, 'main^{tree}'), box.git(d, 'log', '--format=%s', 'main')]
      expect(look(mine), `${log ? 'con' : 'sin'} registro: ${body}`).toEqual(look(native))
      if (body.startsWith('git reset -q --soft')) expect(outcome).toBe('RESULT_UNKNOWN'); else expect(outcome, body).toMatchObject({ branch: 'main', aside: [] })
      s.close()
    }
  })
  it('si quien lo rehace no deja constancia, no lo afirma, no culpa a nadie y no deja una baja preparada', async () => {
    const d = bare(); hook(d, 'post-commit', `${once}; ${mute}; ${amend}`)
    const s = await box.open(d); const error = await failure(s.commit(ctx(s), 'x'))
    expect(error.code).toBe('RESULT_UNKNOWN'); expect(error.message).toContain(`main apunta ahora a ${box.head(d, 'main').slice(0, 8)}, que parte del mismo punto y puede ser su reemplazo. No consta si lo ha hecho un hook u otro programa.`)
    expect(error.message).not.toMatch(/Un commit nuevo|cambiado de rama/); expect(error.detail).toContain(box.head(d, 'main'))
    expect(status(d)).toBe(''); expect(box.git(d, 'show', 'main:version')).toBe('v\n')
  })
  it('un tercero que lo rehace, aunque coincidan padre, mensaje y contenido, no se da por propio', async () => {
    const d = bare(); hook(d, 'post-commit', `${once}; ${plain}; GIT_COMMITTER_NAME=ajeno git commit -q --amend --no-edit`)
    const s = await box.open(d); const error = await failure(s.commit(ctx(s), 'x'))
    expect(error.code).toBe('RESULT_UNKNOWN'); expect(error.commit).not.toBe(box.head(d, 'main')); expect(box.git(d, 'log', '-1', '--format=%s %cn', 'main').trim()).toBe('x ajeno'); expect(status(d)).toBe('')
  })
  it('y si lo rehace después del hook, tampoco', async () => {
    const d = bare(); hook(d, 'post-commit', `${once}; ${amend}\n(${plain}; git commit -q --amend --only --allow-empty -m ajeno)`)
    const s = await box.open(d); const error = await failure(s.commit(ctx(s), 'x'))
    expect(error.code).toBe('RESULT_UNKNOWN'); expect(box.git(d, 'log', '-1', '--format=%s', 'main').trim()).toBe('ajeno'); expect(box.git(d, 'show', 'main:version')).toBe('v\n'); expect(status(d)).toBe('')
  })
  it.each([['con constancia', ''], ['sin ella', `${mute}; `]])('un tercero prepara otra versión durante el hook: se conserva y se nombra (%s)', async (_name, quiet) => {
    const d = bare(); hook(d, 'post-commit', `${once}; ${quiet}${amend}\n(${plain}; echo ajeno > version; git add version; echo ajeno > g.txt; git add g.txt)`)
    const s = await box.open(d); const outcome = await s.commit(ctx(s), 'x').catch((error: { code: string; message: string; detail: string }) => error)
    expect(box.git(d, 'show', 'main:version')).toBe('v\n'); expect(box.git(d, 'show', ':version')).toBe('ajeno\n'); expect(status(d)).toBe('M  g.txt\nM  version\n')
    if (!quiet) { expect(outcome).toMatchObject({ aside: [{ path: 'g.txt', committed: false }, { path: 'version', committed: true }] }); return }
    expect(outcome).toMatchObject({ code: 'RESULT_UNKNOWN' }); expect((outcome as { message: string }).message).toContain('Un commit nuevo cambiaría g.txt, cambiaría version.')
  })
  it.each([['con constancia', ''], ['sin ella', `${mute}; `]])('un tercero prepara una baja durante el hook: se respeta y se avisa (%s)', async (_name, quiet) => {
    const d = bare(); hook(d, 'post-commit', `${once}; ${quiet}${amend}\n(${plain}; git rm -q --cached g.txt)`)
    const s = await box.open(d); const outcome = await s.commit(ctx(s), 'x').catch((error: { code: string; message: string; detail: string }) => error)
    expect(status(d)).toBe('D  g.txt\n?? g.txt\n')
    if (!quiet) expect(outcome).toMatchObject({ aside: [{ path: 'g.txt', deleted: true }] })
    else { expect((outcome as { message: string }).message).toContain('Un commit nuevo eliminaría g.txt.'); expect((outcome as { detail: string }).detail).toContain('  eliminaría g.txt') }
  })
  it('lo que el hook preparó y HEAD no tiene no se cuela como preparado', async () => {
    const d = bare(); hook(d, 'post-commit', `${once}; ${mute}; ${amend}; echo extra > extra; git add extra`)
    const s = await box.open(d); expect((await failure(s.commit(ctx(s), 'x'))).code).toBe('RESULT_UNKNOWN')
    expect(status(d)).toBe('?? extra\n'); expect(box.read(d, 'extra')).toBe('extra\n')
  })
  it('un cambio de rama durante el hook se dice con el nombre de la rama, y no arrastra nada', async () => {
    const d = bare(); hook(d, 'pre-commit', `echo g > generado.txt; git add generado.txt; (${plain}; git symbolic-ref HEAD refs/heads/otra)`); hook(d, 'post-commit', `(${plain}; git symbolic-ref HEAD refs/heads/main)`)
    const s = await box.open(d); const error = await failure(s.commit(ctx(s), 'x'))
    expect(error).toMatchObject({ code: 'RESULT_UNKNOWN', commit: box.head(d, 'otra') }); expect(error.message).toContain('no está en main. Está en otra.'); expect(error.message).toContain('Un commit nuevo cambiaría f.txt.')
    expect(box.git(d, 'ls-files', 'generado.txt')).toBe('')
  })
  it('un commit legítimo encima no tapa el propio', async () => {
    const d = bare(); hook(d, 'post-commit', `${once}; (${plain}; git commit -q --allow-empty -m ajeno)`)
    const s = await box.open(d); expect(await s.commit(ctx(s), 'x')).toMatchObject({ oid: box.head(d, 'main^'), contentChanged: false, aside: [] }); expect(status(d)).toBe('')
  })
  it('el primer commit y el de una fusión también se reconocen', async () => {
    const d = box.init('primero'); box.git(d, 'config', 'core.logAllRefUpdates', 'false'); box.put(d, 'a', 'a\n'); box.git(d, 'add', 'a'); hook(d, 'post-commit', `${once}; ${amend}`)
    const first = await box.open(d); expect(await first.commit(ctx(first), 'x')).toMatchObject({ oid: box.head(d, 'main'), aside: [] }); expect(status(d)).toBe('')
    const m = bare(); box.git(m, 'commit', '-qm', 'dos'); box.git(m, 'switch', '-q', 'otra'); box.put(m, 'h', 'h\n'); box.commitAll(m, 'h'); box.git(m, 'switch', '-q', 'main'); box.git(m, 'merge', '-q', '--no-ff', '--no-commit', 'otra'); hook(m, 'post-commit', `${once}; ${amend}`)
    const s = await box.open(m); expect(await s.finishPending(ctx(s), 'fusión')).toMatchObject({ oid: box.head(m, 'main'), aside: [] }); expect(box.git(m, 'log', '-1', '--format=%P', 'main').trim().split(' ')).toHaveLength(2); expect(status(m)).toBe('')
  })
  it('de la traza solo valen los reemplazos de esa rama, encadenados desde el commit propio', () => {
    const [a, b, c, z] = ['a', 'b', 'c', 'f'].map((x) => x.repeat(40)) as [string, string, string, string]
    const line = (ref: string, from: string, to: string, why = 'commit (amend): x'): string => `11:36:37.334269 refs/debug.c:87         1: ${ref} ${from} -> ${to} (F=0xc, T=0x0) "${why}"`
    const main = 'refs/heads/main'
    expect(amendedInTrace([line('HEAD', a, b), line(main, a, b), 'finish: 0', line(main, b, c)].join('\n'), a, main)).toBe(c)
    for (const text of ['', 'otro formato', line('HEAD', a, b), line('refs/heads/otra', a, b), line('refs/heads/main2', a, b), line(main, z, b), line(main, a, b, 'commit: commit (amend)'), line(main, a, b, 'reset: moving to HEAD^'), line(main, a, a)]) expect(amendedInTrace(text, a, main), text).toBeNull()
    // Un ciclo no puede dejarla dando vueltas.
    expect(amendedInTrace([line(main, a, b), line(main, b, a)].join('\n'), a, main)).toBeNull()
  })
})

describe('amend desde un proceso separado', () => {
  for (const log of [true, false]) {
    for (const mode of ['mismo árbol', 'otro archivo', 'encima']) {
      it(`proceso separado con reflog=${log} y ${mode}`, async () => {
        const d = box.init('dos-clientes')
        box.git(d, 'config', 'core.logAllRefUpdates', String(log))
        box.put(d, 'f.txt', 'uno\n')
        box.commitAll(d, 'base')
        box.put(d, 'f.txt', 'dos\n')
        box.git(d, 'add', 'f.txt')
        expect(box.tryGit(d, 'reflog', 'exists', 'refs/heads/main').code === 0).toBe(log)
        const runner = box.runner()
        const session = await box.open(d, runner)
        const run = runner.run.bind(runner)
        let first = ''
        let second = ''
        runner.run = async (request) => {
          const result = await run(request)
          if (launching(request) && result.code === 0 && !first) {
            first = box.head(d)
            if (mode === 'otro archivo') {
              box.put(d, 'ext.txt', 'externo\n')
              box.git(d, 'add', 'ext.txt')
            }
            const args = mode === 'encima' ? ['--allow-empty', '-m', 'posterior'] : ['--amend', '--no-edit']
            box.git(d, '-c', 'user.name=Externo', 'commit', '-q', ...args)
            second = box.head(d)
          }
          return result
        }
        const result = await session.commit(ctx(session), 'revisado').catch(
          (error: { code: string; commit?: string }) => ({ code: error.code, commit: error.commit })
        )
        expect(first).not.toBe('')
        expect(second).not.toBe(first)
        expect(box.head(d)).toBe(second)
        expect(box.git(d, 'status', '--porcelain')).toBe('')
        if (mode === 'otro archivo') expect(box.git(d, 'show', 'HEAD:ext.txt').trim()).toBe('externo')
        if (mode === 'encima') expect(result).toMatchObject({ oid: first, aside: [] })
        else expect(result).toMatchObject({ code: 'RESULT_UNKNOWN', commit: first })
      })
    }
  }
})
