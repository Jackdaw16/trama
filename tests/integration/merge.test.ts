import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepoSession } from '../../src/main/git/session'
import type { MergeOutcome, MergePlan } from '../../src/shared/types'
import { createSandbox, ctx, failure, row, windows, type Sandbox } from '../fixtures/harness'

let box: Sandbox
beforeEach(async () => { box = await createSandbox() })
afterEach(() => box?.dispose())

const MAIN = 'refs/heads/main'
const FEAT = 'refs/heads/feature/busqueda'
const file = (edit: Record<number, string> = {}): string => Array.from({ length: 20 }, (_, i) => edit[i] ?? `línea ${i}`).join('\n') + '\n'

/** `main` y `feature/busqueda` desde una base común. Termina en la rama que aporta, que es el recorrido principal. */
function branches({ diverge = true, clash = false, on = 'feature/busqueda', flags = [] as string[] } = {}): string {
  const d = box.init('repo', ...flags)
  box.put(d, 'f.txt', file()); box.put(d, 'otro.txt', 'base\n'); box.commitAll(d, 'base')
  box.git(d, 'switch', '-q', '-c', 'feature/busqueda')
  box.put(d, 'f.txt', file({ 3: 'tres de la rama' })); box.commitAll(d, 'cambia tres')
  box.put(d, 'src/búsqueda [nueva].ts', 'export {}\n'); box.commitAll(d, 'añade búsqueda')
  if (diverge || clash) { box.git(d, 'switch', '-q', 'main'); if (clash) box.put(d, 'f.txt', file({ 3: 'tres de main' })); else box.put(d, 'otro.txt', 'main\n'); box.commitAll(d, 'avanza main') }
  box.git(d, 'switch', '-q', on)
  return d
}
const plan = (s: RepoSession, target = MAIN, source = FEAT): Promise<MergePlan> => s.planMerge(ctx(s), target, source)
async function merge(s: RepoSession, target = MAIN, source = FEAT): Promise<MergeOutcome> {
  const p = await plan(s, target, source)
  expect(p.stops).toEqual([])
  return s.confirmMerge(p.planId!, p.message)
}
/** Todo lo que un gesto podría haber tocado: HEAD, rama, referencias, índice, archivos y stash. */
const everything = (d: string): string => [box.tryGit(d, 'symbolic-ref', 'HEAD').stdout, box.git(d, 'for-each-ref'), box.fingerprint(d), box.git(d, 'reflog', '--all')].join('\n')
function hook(d: string, name: string, body: string): void {
  writeFileSync(join(d, '.git/hooks', name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(d, '.git/hooks', name), 0o755)
}

describe('revisar una fusión', () => {
  it('enseña origen, destino, commits, archivos y mensaje, y no toca nada', async () => {
    const d = branches(); const s = await box.open(d); const before = everything(d)
    const p = await plan(s)
    expect(p).toMatchObject({ kind: 'merge', active: false, from: 'feature/busqueda', own: 1, conflicts: [], stops: [], message: "Merge branch 'feature/busqueda'" })
    expect(p.target).toMatchObject({ ref: MAIN, label: 'main', oid: box.head(d, 'main') })
    expect(p.source).toMatchObject({ ref: FEAT, label: 'feature/busqueda', oid: box.head(d, 'feature/busqueda') })
    expect(p.commits.rows.map((c) => c.subject)).toEqual(['añade búsqueda', 'cambia tres'])
    expect(p.files!.files.map((f) => `${f.status} ${f.path}`)).toEqual(['M f.txt', 'A src/búsqueda [nueva].ts'])
    expect(everything(d)).toBe(before)
  })

  it('identifica el avance rápido, lo que ya está integrado y las historias sin base común', async () => {
    const d = branches({ diverge: false }); box.git(d, 'branch', 'gemela', 'main')
    box.git(d, 'switch', '-q', '--orphan', 'suelta'); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'sin padres'); box.git(d, 'switch', '-q', 'feature/busqueda')
    const s = await box.open(d)
    expect(await plan(s)).toMatchObject({ kind: 'fast-forward', message: null })
    expect(await plan(s, FEAT, MAIN)).toMatchObject({ kind: 'up-to-date', planId: null })
    // Mismo commit y otro nombre: nada que integrar.
    expect(await plan(s, MAIN, 'refs/heads/gemela')).toMatchObject({ kind: 'up-to-date', planId: null, commits: { total: 0 } })
    expect(await plan(s, MAIN, 'refs/heads/suelta')).toMatchObject({ kind: 'unrelated', planId: null })
  })

  it('avisa si el destino va por detrás de su remota, y si se deja atrás un commit sin rama', async () => {
    const d = branches(); box.git(d, 'config', 'remote.origin.url', '/x'); box.git(d, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
    box.git(d, 'update-ref', 'refs/remotes/origin/main', box.git(d, 'commit-tree', '-p', 'main', '-m', 'publicado', 'main^{tree}').trim()); box.git(d, 'branch', '-q', '--set-upstream-to=origin/main', 'main')
    box.git(d, 'switch', '-q', '--detach'); box.git(d, 'commit', '-q', '--allow-empty', '-m', 'suelto')
    const p = await plan(await box.open(d))
    expect(p.notes).toEqual([expect.stringContaining('main tiene un commit por traer de origin/main') as string, expect.stringContaining('un commit que ninguna rama contiene') as string]); expect(p).toMatchObject({ from: null, planId: expect.any(String) as string })
  })

  it('el destino tiene que ser una rama local; una remota solo puede aportar', async () => {
    const d = branches(); box.git(d, 'update-ref', 'refs/remotes/origin/main', 'main'); box.git(d, 'update-ref', 'refs/remotes/origin/feature/busqueda', 'feature/busqueda')
    const s = await box.open(d); const before = everything(d)
    expect((await failure(plan(s, 'refs/remotes/origin/main'))).code).toBe('NOT_FOUND')
    expect((await failure(plan(s, MAIN, MAIN))).code).toBe('BAD_REQUEST')
    expect((await failure(plan(s, MAIN, 'refs/tags/v1'))).code).toBe('BAD_REQUEST')
    expect(everything(d)).toBe(before)
    const p = await plan(s, MAIN, 'refs/remotes/origin/feature/busqueda')
    expect(p).toMatchObject({ kind: 'merge', source: { kind: 'remote', oid: box.head(d, 'feature/busqueda') }, message: "Merge remote-tracking branch 'origin/feature/busqueda'" })
    const remotes = box.git(d, 'for-each-ref', 'refs/remotes')
    expect(await s.confirmMerge(p.planId!, p.message)).toMatchObject({ status: 'merged' })
    expect(box.git(d, 'for-each-ref', 'refs/remotes')).toBe(remotes)
  })

  it('dice lo que impide fusionar y no deja confirmarlo', async () => {
    const d = branches(); const s = await box.open(d)
    box.put(d, 'nuevo.md', 'sin seguimiento\n'); await s.refresh()
    expect(await plan(s)).toMatchObject({ planId: null, stops: [{ code: 'dirty', files: ['nuevo.md'] }] })
    box.git(d, 'add', 'nuevo.md'); await s.refresh()
    expect(await plan(s)).toMatchObject({ planId: null, stops: [{ code: 'dirty', files: ['nuevo.md'] }] })
    box.git(d, 'rm', '-qf', 'nuevo.md')
    box.git(d, 'worktree', 'add', '-q', join(box.base, 'otra'), 'main'); await s.refresh()
    expect(await plan(s)).toMatchObject({ planId: null, stops: [{ code: 'worktree' }] })
  })
})

describe('fusionar', () => {
  for (const flags of [[], ['--ref-format=reftable']])
    it(`cambia al destino, crea el commit con los dos padres y se queda ahí${flags.length ? ' (reftable)' : ''}`, async () => {
      const d = branches({ flags }); const s = await box.open(d)
      const [main, feature] = [box.head(d, 'main'), box.head(d, 'feature/busqueda')]
      const outcome = await merge(s)
      expect(outcome).toMatchObject({ status: 'merged', branch: 'main', switched: true, from: main, commits: 2, commit: { contentChanged: false, aside: [] } })
      expect(box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main')
      expect(box.git(d, 'log', '-1', '--format=%P%n%s').trim()).toBe(`${main} ${feature}\nMerge branch 'feature/busqueda'`)
      expect(box.head(d, 'feature/busqueda')).toBe(feature)
      expect(box.git(d, 'status', '--porcelain')).toBe('')
      expect(s.snapshot).toMatchObject({ operation: null, blocked: null, head: { branch: 'main' } })
      expect(box.read(d, 'f.txt')).toBe(file({ 3: 'tres de la rama' }))
      // El resultado es el mismo que daría Git.
      const native = join(box.base, 'nativa'); box.git(box.base, 'clone', '-q', d, native); box.git(native, 'reset', '-q', '--hard', main); box.git(native, 'merge', '-q', '--no-edit', feature)
      expect(box.head(d, 'HEAD^{tree}')).toBe(box.head(native, 'HEAD^{tree}'))
    })

  it('con el destino ya activo no cambia de rama', async () => {
    const d = branches({ on: 'main' }); const s = await box.open(d)
    expect((await plan(s)).active).toBe(true)
    expect(await merge(s)).toMatchObject({ status: 'merged', switched: false })
    expect(box.git(d, 'reflog', '-2', '--format=%gs').trim().split('\n')[0]).toMatch(/^commit \(merge\)/)
  })

  it('aplica el avance rápido sin crear ningún commit', async () => {
    const d = branches({ diverge: false }); const s = await box.open(d); const tip = box.head(d, 'feature/busqueda')
    expect(await merge(s)).toMatchObject({ status: 'fast-forward', branch: 'main', switched: true, oid: tip, commits: 2 })
    expect(box.head(d, 'main')).toBe(tip)
    expect(box.git(d, 'reflog', '-1', '--format=%gs', 'main').trim()).toBe('merge feature/busqueda: Fast-forward')
    // No hay fusión que abortar.
    expect((await failure(s.planAbort(ctx(s)))).code).toBe('NOT_FOUND')
  })

  it('una fusión normal lo es aunque la configuración pida otra cosa', async () => {
    const d = branches(); box.git(d, 'config', 'branch.main.mergeOptions', '--squash --autostash'); box.git(d, 'config', 'merge.ff', 'only')
    expect(await merge(await box.open(d))).toMatchObject({ status: 'merged' })
    expect(box.git(d, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
  })

  it('cada revisión vale para una sola confirmación', async () => {
    const d = branches(); const s = await box.open(d); const p = await plan(s)
    const twice = await Promise.allSettled([s.confirmMerge(p.planId!, p.message), Promise.resolve().then(() => s.confirmMerge(p.planId!, p.message))])
    expect(twice.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(box.git(d, 'rev-list', '--count', '--merges', 'main').trim()).toBe('1')
  })
})

describe('frente a Git', () => {
  /** Historias al azar: altas, bajas, renombres, permisos, carpetas por archivos. Trama y `git merge` tienen que coincidir en todo. */
  const [from, to] = (process.env['TRAMA_FUSIONES'] ?? '1-12').split('-').map(Number) as [number, number]
  it(`mismo resultado que git merge en ${to - from + 1} historias al azar, y abortar lo deshace del todo`, async () => {
    const seen = { 'fast-forward': 0, merged: 0, conflicts: 0, nada: 0 }
    for (let seed = from; seed <= to; seed++) {
      let x = seed * 7919 + 1
      const random = (n: number): number => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n) }
      const d = box.init(`azar-${seed}`); box.git(d, 'config', 'core.autocrlf', 'false')
      const names = ['a.txt', 'b [1].txt', 'c/d.txt', 'c/é.txt', 'f', 'g/h/i.txt']
      const body = (tag: string): string => Array.from({ length: 14 }, (_, i) => (random(9) === 0 ? `${tag} ${i}` : `línea ${i}`)).join('\n') + '\n'
      for (const n of names) box.put(d, n, body('base'))
      box.commitAll(d, 'base'); box.git(d, 'branch', 'otra')
      const wander = (branch: string, steps: number): void => {
        box.git(d, 'switch', '-q', branch)
        for (let i = 0; i < steps; i++) {
          const tracked = box.git(d, 'ls-files', '-z').split('\0').filter(Boolean); const f = tracked[random(tracked.length)] ?? 'a.txt'
          const act = random(6)
          if (act <= 2) box.put(d, f, body(branch)); else if (act === 3) box.put(d, `${branch}-${i}/nuevo.txt`, body(branch)); else if (act === 4 && tracked.length > 2) box.git(d, 'rm', '-q', '--', `:(literal)${f}`); else box.git(d, 'mv', '--', f, `movido-${branch}-${i}.txt`)
          box.git(d, 'add', '-A'); box.tryGit(d, 'commit', '-qm', `${branch} ${i}`)
        }
      }
      wander('main', random(4)); wander('otra', 1 + random(3)); if (random(2)) box.git(d, 'switch', '-q', 'main')
      const native = join(box.base, `nativa-${seed}`); box.git(box.base, 'clone', '-q', d, native); box.git(native, 'switch', '-q', 'main'); const real = box.tryGit(native, 'merge', '--no-edit', `otra-0-g${box.head(d, 'otra').slice(0, 16)}`)
      const [main, start] = [box.head(d, 'main'), box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()]; const s = await box.open(d); const p = await plan(s, MAIN, 'refs/heads/otra')
      if (p.planId === null) { seen.nada++; expect(p.kind, `semilla ${seed}`).toBe('up-to-date'); expect(box.head(native)).toBe(main); continue }
      const o = await s.confirmMerge(p.planId, p.message); seen[o.status]++
      expect(o.switched, `semilla ${seed}`).toBe(start !== 'main'); expect(o.status === 'conflicts', `semilla ${seed}: ${real.stdout}`).toBe(real.code !== 0)
      expect(box.git(d, 'ls-files', '--stage'), `semilla ${seed}`).toBe(box.git(native, 'ls-files', '--stage'))
      if (o.status === 'conflicts') {
        expect(p.conflicts.length).toBeGreaterThan(0); if (random(2)) { const u = s.snapshot.files.find((f) => f.kind === 'unmerged')!; box.put(d, u.path, 'decidido\n'); await s.refresh() }
        const a = await s.planAbort(ctx(s)); await s.confirmAbort(a.planId)
        expect([box.head(d), box.git(d, 'status', '--porcelain'), s.snapshot.operation], `semilla ${seed}`).toEqual([main, '', null])
      } else expect(box.head(d, 'HEAD^{tree}')).toBe(box.head(native, 'HEAD^{tree}'))
      expect(box.git(d, 'status', '--porcelain')).toBe(''); s.close()
    }
    if (process.env['TRAMA_FUSIONES']) console.log(seen)
    expect(seen.merged + seen.conflicts + seen['fast-forward']).toBeGreaterThan(0)
  }, 1_200_000)
})

describe('lo revisado ya no es lo que hay', () => {
  const cases: [string, (d: string) => void, RegExp][] = [
    ['el destino se ha movido', (d) => box.git(d, 'update-ref', MAIN, box.git(d, 'commit-tree', '-p', 'main', '-m', 'ajeno', 'main^{tree}').trim()), /main ya no está en/],
    ['el origen se ha movido', (d) => box.git(d, 'commit', '-q', '--allow-empty', '-m', 'ajeno'), /feature\/busqueda ya no está en/],
    ['hay otra rama puesta', (d) => box.git(d, 'switch', '-q', '-c', 'nueva'), /La rama en la que estás/],
    ['el árbol está sucio', (d) => box.put(d, 'f.txt', 'editado\n'), /Los archivos han cambiado/],
    ['ha aparecido un archivo nuevo', (d) => box.put(d, 'suelto', 'x\n'), /Los archivos han cambiado/]
  ]
  for (const [name, change, why] of cases)
    it(`${name}: no empieza y lo dice`, async () => {
      const d = branches(); const s = await box.open(d); const p = await plan(s)
      change(d); const before = everything(d)
      const error = await failure(s.confirmMerge(p.planId!, p.message))
      expect(error.code).toBe('STALE_STATE'); expect(error.message).toMatch(why)
      expect(everything(d)).toBe(before)
    })

  it.skipIf(windows)('si algo cambia justo después de cambiar de rama, se para ahí y dice en cuál se ha quedado', async () => {
    const d = branches(); const s = await box.open(d); const p = await plan(s)
    hook(d, 'post-checkout', `echo ajeno > suelto.txt`)
    const error = await failure(s.confirmMerge(p.planId!, p.message))
    expect(error.code).toBe('STALE_STATE'); expect(error.message).toMatch(/ahora estás en main\.$/)
    expect(box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main')
    expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(false)
    expect(box.head(d, 'main')).toBe(p.target.oid)
  })

  it.skipIf(windows)('el origen se mueve durante el cambio de rama: tampoco se fusiona lo que no se ha visto', async () => {
    const d = branches(); const s = await box.open(d); const p = await plan(s)
    hook(d, 'post-checkout', `git update-ref ${FEAT} $(git commit-tree -p ${FEAT} -m ajeno ${FEAT}^{tree})`)
    const error = await failure(s.confirmMerge(p.planId!, p.message))
    expect(error.message).toMatch(/feature\/busqueda ya no está en .* ahora estás en main/)
    expect(box.head(d, 'main')).toBe(p.target.oid)
  })
})

describe('archivos ignorados', () => {
  /** Git sobrescribe lo ignorado en una fusión normal aunque se le pida lo contrario. Es la pérdida que se evita. */
  function ignored(diverge: boolean, on: string): string {
    const d = box.init(); box.put(d, '.gitignore', '*.log\ncaché/\n'); box.commitAll(d, 'base')
    box.git(d, 'switch', '-q', '-c', 'feature/busqueda'); box.put(d, 'nota.log', 'de la rama\n'); box.put(d, 'caché/dentro', 'x\n'); box.git(d, 'add', '-f', 'nota.log', 'caché/dentro'); box.git(d, 'commit', '-qm', 'sigue lo ignorado')
    box.git(d, 'switch', '-q', 'main'); if (diverge) { box.put(d, 'm', '1\n'); box.commitAll(d, 'main') }
    box.git(d, 'branch', 'tercera', 'main'); box.git(d, 'switch', '-q', on)
    return d
  }
  it('Git los pisaría: comprobado con Git directamente', () => {
    const d = ignored(true, 'main'); box.put(d, 'nota.log', 'MÍO\n')
    box.git(d, 'merge', '--no-ff', '--no-commit', '--no-overwrite-ignore', '-m', 'x', 'feature/busqueda')
    expect(box.read(d, 'nota.log')).toBe('de la rama\n')
  })
  for (const diverge of [true, false]) for (const on of ['main', 'tercera'])
    it(`se avisa al revisar (${diverge ? 'fusión' : 'avance rápido'}, desde ${on})`, async () => {
      const d = ignored(diverge, on); box.put(d, 'nota.log', 'MÍO\n'); box.put(d, 'caché/mía', 'MÍA\n')
      expect(box.git(d, 'status', '--porcelain')).toBe('')
      expect(await plan(await box.open(d))).toMatchObject({ planId: null, stops: [{ code: 'ignored', files: ['nota.log'] }] })
      expect(box.read(d, 'nota.log')).toBe('MÍO\n')
    })
  it('y si aparece entre la revisión y la confirmación, tampoco se pierde', async () => {
    const d = ignored(true, 'main'); const s = await box.open(d); const p = await plan(s)
    box.put(d, 'nota.log', 'MÍO\n')
    const error = await failure(s.confirmMerge(p.planId!, p.message))
    expect(error).toMatchObject({ code: 'IGNORED_COLLISION', detail: 'nota.log' })
    expect(box.read(d, 'nota.log')).toBe('MÍO\n'); expect(box.head(d, 'main')).toBe(p.target.oid)
  })
  it('un archivo seguido en la rama de partida no cuenta como estorbo', async () => {
    const d = ignored(true, 'feature/busqueda')
    expect(await merge(await box.open(d))).toMatchObject({ status: 'merged' })
    expect(box.read(d, 'nota.log')).toBe('de la rama\n')
  })
})

describe.skipIf(windows)('hooks, firma y otros programas', () => {
  it('se ejecutan los hooks de una fusión y los de un commit', async () => {
    const d = branches(); const log = join(box.base, 'hooks')
    for (const h of ['pre-merge-commit', 'pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-merge']) hook(d, h, `echo ${h} >> '${log}'`)
    await merge(await box.open(d))
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['pre-merge-commit', 'pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-merge'])
  })
  for (const h of ['pre-merge-commit', 'commit-msg'])
    it(`si ${h} la rechaza, no hay commit y la fusión queda abierta para corregirla o abortarla`, async () => {
      const d = branches(); hook(d, h, 'echo "a main no se fusiona a mano" >&2; exit 1')
      const s = await box.open(d); const p = await plan(s)
      const error = await failure(s.confirmMerge(p.planId!, p.message))
      expect(error).toMatchObject({ code: 'HOOK_REJECTED' }); expect(error.detail).toContain('a main no se fusiona a mano')
      expect(error.message).toMatch(/sin confirmar: termínala o abórtala en Cambios\. El cambio de rama sí se hizo/)
      expect(box.head(d, 'main')).toBe(p.target.oid)
      expect(s.snapshot).toMatchObject({ operation: 'merge', counts: { conflicts: 0 } })
      expect((await s.pendingInfo(ctx(s))).message).toBe(p.message)
      const a = await s.planAbort(ctx(s))
      expect(a).toMatchObject({ edited: [], undone: 2, source: 'feature/busqueda' })
      await s.confirmAbort(a.planId)
      expect(box.git(d, 'status', '--porcelain')).toBe('')
    })
  it('si la firma falla, no se crea nada', async () => {
    const d = branches(); box.git(d, 'config', 'commit.gpgSign', 'true'); box.git(d, 'config', 'gpg.program', 'false')
    const s = await box.open(d); const p = await plan(s)
    expect((await failure(s.confirmMerge(p.planId!, p.message))).code).toBe('SIGNING_FAILED')
    expect(box.head(d, 'main')).toBe(p.target.oid)
  })
  it('lo que otro programa prepara mientras corre un hook no entra en la fusión', async () => {
    const d = branches()
    hook(d, 'pre-merge-commit', `env -u GIT_INDEX_FILE sh -c 'echo ajeno > ajeno.txt; git add ajeno.txt'`)
    const s = await box.open(d); const p = await plan(s)
    const error = await failure(s.confirmMerge(p.planId!, p.message))
    expect(error.code).toBe('STALE_STATE')
    expect(box.head(d, 'main')).toBe(p.target.oid)
    expect(box.git(d, 'diff', '--cached', '--name-only').split('\n')).toContain('ajeno.txt')
  })
  it('si la configuración de Git lleva a otro resultado, no se confirma a ciegas', async () => {
    const d = branches({ clash: true, on: 'main' }); box.git(d, 'config', 'branch.main.mergeOptions', '-X theirs')
    const s = await box.open(d); const p = await plan(s)
    expect(p.conflicts).toEqual(['f.txt'])
    const error = await failure(s.confirmMerge(p.planId!, p.message))
    expect(error).toMatchObject({ code: 'STALE_STATE' }); expect(error.message).toMatch(/no ha encontrado ninguno.*termínala o abórtala/)
    expect(s.snapshot.operation).toBe('merge')
  })
  it('nadie puede mover la rama a mitad de la fusión', async () => {
    const d = branches({ on: 'main' }); const log = join(box.base, 'movida')
    // Un driver de fusión corre dentro de `git merge`: es el momento exacto en el que otro cliente podría confirmar.
    box.put(d, '.gitattributes', 'f.txt merge=espia\n'); box.put(d, 'f.txt', file({ 15: 'quince de main' })); box.commitAll(d, 'atributos')
    writeFileSync(join(box.base, 'espia.sh'), `#!/bin/sh\n[ -e '${log}.ya' ] && git update-ref refs/heads/main main~1 2>>'${log}'; echo "$?" >> '${log}'\ngit merge-file -q "$1" "$2" "$3"\n`, { mode: 0o755 })
    box.git(d, 'config', 'merge.espia.driver', `${join(box.base, 'espia.sh')} %A %O %B`)
    const s = await box.open(d); const p = await plan(s); writeFileSync(`${log}.ya`, '')
    expect(await s.confirmMerge(p.planId!, p.message)).toMatchObject({ status: 'merged' })
    expect(readFileSync(log, 'utf8')).toMatch(/cannot lock ref[\s\S]*\n(1|128)\n$/)
  })
})

describe('conflictos y abortar', () => {
  async function clash(on = 'feature/busqueda'): Promise<{ d: string; s: RepoSession; main: string }> {
    const d = branches({ clash: true, on }); const main = box.head(d, 'main'); const s = await box.open(d)
    const p = await plan(s)
    expect(p).toMatchObject({ kind: 'merge', conflicts: ['f.txt'], planId: expect.any(String) as string })
    expect(await s.confirmMerge(p.planId!, 'Mensaje propio\n\ncon cuerpo')).toMatchObject({ status: 'conflicts', conflicts: 1, branch: 'main', switched: true })
    return { d, s, main }
  }
  it('deja la fusión abierta, con su mensaje, para terminarla en Cambios', async () => {
    const { d, s, main } = await clash()
    expect(s.snapshot).toMatchObject({ operation: 'merge', counts: { conflicts: 1 }, head: { branch: 'main' } })
    // Las marcas dicen de qué rama viene cada parte, no solo un número de commit.
    expect(readFileSync(join(d, 'f.txt'), 'utf8')).toMatch(new RegExp(`^>>>>>>> feature/busqueda-0-g${box.head(d, 'feature/busqueda').slice(0, 16)}$`, 'm')); expect(readFileSync(join(d, '.git/MERGE_HEAD'), 'utf8').trim()).toBe(box.head(d, 'feature/busqueda'))
    expect((await s.pendingInfo(ctx(s))).message).toBe('Mensaje propio\n\ncon cuerpo')
    const doc = await s.readConflict(ctx(s), row(s, 'f.txt').id)
    if (doc.kind !== 'text') throw new Error(doc.reason)
    await s.saveConflict(ctx(s), row(s, 'f.txt').id, doc.key, [['decidido']])
    const again = await s.readConflict(ctx(s), row(s, 'f.txt').id)
    await s.resolveConflict(ctx(s), row(s, 'f.txt').id, (again as typeof doc).key)
    await s.finishPending(ctx(s), 'Mensaje propio')
    expect(box.git(d, 'log', '-1', '--format=%P').trim()).toBe(`${main} ${box.head(d, 'feature/busqueda')}`)
  })
  it('abortar sin haber tocado nada lo deja como antes y no guarda ningún stash', async () => {
    const { d, s, main } = await clash()
    const p = await s.planAbort(ctx(s))
    expect(p).toMatchObject({ branch: 'main', oid: main, source: 'feature/busqueda', edited: [], undone: 2, kept: [] })
    expect(await s.confirmAbort(p.planId)).toEqual({ branch: 'main', saved: null })
    expect(box.git(d, 'status', '--porcelain')).toBe(''); expect(box.head(d)).toBe(main)
    expect(box.git(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main'); expect(box.git(d, 'stash', 'list')).toBe('')
    expect(s.snapshot.operation).toBeNull()
  })
  it('las decisiones y ediciones se guardan antes en un stash que Trama puede volver a aplicar', async () => {
    const { d, s, main } = await clash()
    // Conflicto resuelto a mano, un archivo ya fusionado y retocado, otro que la fusión no toca, y uno nuevo.
    box.put(d, 'f.txt', 'RESUELTO A MANO\n'); box.put(d, 'src/búsqueda [nueva].ts', 'export const x = 1\n'); box.put(d, 'otro.txt', 'ajeno a la fusión\n'); box.put(d, 'nuevo', 'x\n')
    await s.refresh()
    const p = await s.planAbort(ctx(s))
    expect(p.edited.sort()).toEqual(['f.txt', 'src/búsqueda [nueva].ts']); expect(p.kept.sort()).toEqual(['nuevo', 'otro.txt'])
    const { saved } = await s.confirmAbort(p.planId)
    expect(saved!.title).toBe('Fusión abortada: feature/busqueda en main')
    expect(box.head(d)).toBe(main); expect(s.snapshot.operation).toBeNull()
    expect(box.read(d, 'f.txt')).toBe(file({ 3: 'tres de main' })); expect(box.exists(d, 'src/búsqueda [nueva].ts')).toBe(false)
    expect(box.read(d, 'otro.txt')).toBe('ajeno a la fusión\n'); expect(box.read(d, 'nuevo')).toBe('x\n')
    expect(s.snapshot.stashes).toMatchObject([{ oid: saved!.oid, title: expect.stringContaining('Fusión abortada') as string, hasUntracked: false }])
    // Recuperación por el camino normal: árbol limpio y aplicar.
    box.git(d, 'checkout', '-q', '--', 'otro.txt'); box.git(d, 'clean', '-qfd'); await s.refresh()
    await s.applyStash(ctx(s), saved!.oid)
    expect(box.read(d, 'f.txt')).toBe('RESUELTO A MANO\n'); expect(box.read(d, 'src/búsqueda [nueva].ts')).toBe('export const x = 1\n')
  })
  it('lo ya marcado como resuelto también cuenta como decisión', async () => {
    const { d, s } = await clash(); box.put(d, 'f.txt', 'elegido\n'); box.git(d, 'add', 'f.txt'); await s.refresh()
    const p = await s.planAbort(ctx(s)); expect(p.edited).toEqual(['f.txt'])
    const { saved } = await s.confirmAbort(p.planId)
    expect(box.git(d, 'show', `${saved!.oid}:f.txt`)).toBe('elegido\n')
  })
  it('si algo cambia después de revisarlo, no se aborta', async () => {
    const { d, s } = await clash(); const p = await s.planAbort(ctx(s))
    box.put(d, 'f.txt', 'recién escrito\n')
    expect((await failure(s.confirmAbort(p.planId))).code).toBe('STALE_STATE')
    expect(box.read(d, 'f.txt')).toBe('recién escrito\n'); expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(true); expect(box.git(d, 'stash', 'list')).toBe('')
  })
  it('una fusión empezada con otra herramienta y sin rastro de Git se trata toda como editada', async () => {
    const d = branches({ clash: true, on: 'main' }); expect(box.tryGit(d, 'merge', 'feature/busqueda').code).toBe(1); box.git(d, 'update-ref', '-d', 'AUTO_MERGE')
    const s = await box.open(d); const p = await s.planAbort(ctx(s))
    expect(p.edited.sort()).toEqual(['f.txt', 'src/búsqueda [nueva].ts'])
    expect((await s.confirmAbort(p.planId)).saved).not.toBeNull()
  })
  it('sin nombre configurado también se puede guardar y abortar', async () => {
    const { d, s } = await clash(); writeFileSync(join(box.home, 'gitconfig'), '[user]\n\tuseConfigOnly = true\n')
    box.put(d, 'f.txt', 'mío\n'); await s.refresh()
    const p = await s.planAbort(ctx(s))
    expect((await s.confirmAbort(p.planId)).saved).not.toBeNull(); expect(s.snapshot.operation).toBeNull()
  })
})
