import type { BrokenRef } from '../../shared/types'
import { classifyFailure } from './classify'
import type { GitRequest, GitRunner } from './exec'
import { REF_FORMAT, parseRefs, type RawRef } from './parse-refs'

const SPACES = ['refs/heads', 'refs/remotes', 'refs/tags']

/**
 * Ramas, copias remotas y tags. Una sola referencia que apunte a un objeto que no está basta para que Git se niegue a
 * enseñar las demás: entonces se leen sin abrir los objetos, se apartan las rotas y se sigue con el resto.
 */
export async function readRefs(runner: GitRunner, opts: Pick<GitRequest, 'cwd' | 'quiet' | 'signal'>): Promise<{ refs: RawRef[]; broken: BrokenRef[] }> {
  const all = await runner.run({ ...opts, args: ['for-each-ref', REF_FORMAT, ...SPACES] })
  // Git las omite y lo avisa: el archivo existe, pero dentro no hay un identificador.
  const unreadable = [...new Set([...all.stderr.matchAll(/^warning: ignoring broken ref (refs\/.+)$/gm)].map((m) => m[1]!.trim()))].map((ref): BrokenRef => ({ ref, problem: 'unreadable', oid: null }))
  if (all.code === 0) return { refs: parseRefs(all.stdout), broken: unreadable }

  const plain = await runner.run({ ...opts, args: ['for-each-ref', '--format=%(objectname) %(refname)', ...SPACES] })
  const rows = plain.stdout.toString('utf8').split('\n').filter(Boolean).map((l) => ({ oid: l.slice(0, l.indexOf(' ')), ref: l.slice(l.indexOf(' ') + 1) }))
  const failed = (): never => { throw classifyFailure(all, 'Git no ha podido leer las ramas.') }
  if (plain.code !== 0 || rows.length === 0) return failed()
  const there = await runner.run({ ...opts, args: ['cat-file', '--batch-check=%(objecttype)'], stdin: `${rows.map((r) => r.oid).join('\n')}\n` })
  const types = there.stdout.toString('latin1').split('\n')
  const missing = rows.filter((_, i) => types[i]?.endsWith(' missing'))
  if (there.code !== 0 || missing.length === 0) return failed()
  const healthy = rows.filter((r) => !missing.includes(r))
  const broken = [...unreadable, ...missing.map(({ ref, oid }): BrokenRef => ({ ref, problem: 'missing', oid }))]
  if (healthy.length === 0) return { refs: [], broken }
  const rest = await runner.run({ ...opts, args: ['for-each-ref', REF_FORMAT, '--stdin'], stdin: `${healthy.map((r) => r.ref).join('\n')}\n` })
  return rest.code === 0 ? { refs: parseRefs(rest.stdout), broken } : failed()
}

/** Todas las ramas, tags y copias remotas como puntas de un recorrido, sin las rotas. Cada `--exclude` vale para la opción que lo sigue. */
export function tips(broken: BrokenRef[]): string[] {
  return ([['refs/heads/', '--branches'], ['refs/tags/', '--tags'], ['refs/remotes/', '--remotes']] as const)
    .flatMap(([space, option]) => [...broken.filter((b) => b.ref.startsWith(space)).map((b) => `--exclude=${b.ref.slice(space.length)}`), option])
}
