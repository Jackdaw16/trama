import { readFile } from 'node:fs/promises'
import { AppError } from './app-error'
import type { GitRunner } from './exec'
import type { Repo } from './repo'

/**
 * Dónde ha quedado un commit. Se pregunta a las referencias, nunca a HEAD ni a lo que Git imprime al acabar: las dos
 * cosas dicen qué rama está puesta en ese momento, y otro programa puede haberla cambiado antes o después de escribir.
 */

/** ¿Está `oid` en la historia de `ref`? null si no se ha podido comprobar. */
export async function contains(runner: GitRunner, repo: Repo, oid: string, ref: string): Promise<boolean | null> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['merge-base', '--is-ancestor', oid, ref] }).catch(() => null)
  return r?.code === 0 ? true : r?.code === 1 ? false : null
}

/**
 * El reflog también contiene enmiendas hechas por otros clientes. Solo seguimos
 * los reemplazos de la traza privada de esta operación. Ante la duda, null.
 */
export async function amendedInto(oid: string, ref: string, trace: string): Promise<string | null> {
  return amendedInTrace(await readFile(trace, 'utf8').catch(() => ''), oid, ref)
}

/** Así escribe `GIT_TRACE_REFS` cada movimiento. Si un Git lo escribe de otra forma, no se reconoce y no se afirma nada. */
const MOVE = /refs\/debug\.c:\d+\s+\d+: (\S+) ([0-9a-f]{40,64}) -> ([0-9a-f]{40,64}) \(F=0x[0-9a-f]+, T=0x[0-9a-f]+\) "commit \(amend\)/
export function amendedInTrace(trace: string, oid: string, ref: string): string | null {
  const next = new Map<string, string>()
  for (const line of trace.split('\n')) {
    const [, name, from, to] = MOVE.exec(line) ?? []
    if (name === ref && from !== to) next.set(from!, to!)
  }
  let at = oid
  for (let left = next.size; left > 0 && next.has(at); left--) at = next.get(at)!
  return at === oid ? null : at
}

/** El commit existe, pero no consta en la rama en la que tenía que estar. Se dice lo que se ve, no quién lo ha hecho. */
export async function astray(runner: GitRunner, repo: Repo, oid: string, branch: string, found: boolean | null): Promise<AppError> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['for-each-ref', '--count=20', `--contains=${oid}`, '--format=%(refname:lstrip=2)', 'refs/heads'] }).catch(() => null)
  const where = r?.code === 0 ? r.stdout.toString('utf8').split('\n').filter(Boolean) : null
  const short = oid.slice(0, 8)
  const at = found === false ? await runner.run({ cwd: repo.root, quiet: true, args: ['rev-list', '--parents', '--no-walk', oid, `refs/heads/${branch}`, '--'] }).catch(() => null) : null
  const seen = new Map((at?.code === 0 ? at.stdout.toString('latin1').split('\n').filter(Boolean) : []).map((line) => [line.split(' ')[0]!, line.split(' ').slice(1).join(' ')]))
  const tip = [...seen.keys()].find((o) => o !== oid)
  // Mismo punto de partida: ocupa su lugar. Quién lo ha puesto ahí no se puede saber, y decirlo sería inventarlo.
  const swapped = tip !== undefined && where?.length === 0 && seen.get(tip) === seen.get(oid)
  const place = !where || where.includes(branch) ? '' : where.length === 0 ? ' Ninguna rama lo contiene.' : ` Está en ${where.slice(0, 3).join(', ')}${where.length > 3 ? ` y ${where.length - 3} más` : ''}.`
  const message = found === false
    ? `El commit ${short} existe, pero no está en ${branch}.${place} ${swapped ? `${branch} apunta ahora a ${tip.slice(0, 8)}, que parte del mismo punto y puede ser su reemplazo. No consta si lo ha hecho un hook u otro programa.` : 'La rama ha cambiado a la vez, y no ha sido Trama.'} Míralo antes de repetir.`
    : `El commit ${short} existe, pero no se ha podido comprobar que esté en ${branch}.${place} Míralo antes de repetir.`
  return new AppError('RESULT_UNKNOWN', message, { commit: oid, detail: [`Commit         ${oid}`, `Rama prevista  ${branch}`, ...(tip ? [`Apunta ahora a ${tip}`] : []), ...(where ? [`Está en        ${where.join(', ') || 'ninguna rama local'}`] : [])].join('\n') })
}
