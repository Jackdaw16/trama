import type { Integrity, LostCommit } from '../../shared/types'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Comprobar todos los objetos con `git fsck`. Un objeto suelto no es un daño: es lo que queda al corregir un commit o
 * descartar algo preparado. Lo que importa es lo que falta o no se puede leer, y se cuenta aparte.
 */
const LOOSE = 200

export async function checkIntegrity(runner: GitRunner, repo: Repo, state: RepoState, signal: AbortSignal, onProgress: (phase: string, percent: number | null) => void): Promise<Integrity> {
  const started = Date.now()
  const r = await runner.run({
    cwd: repo.root, signal, timeoutMs: 0, args: ['fsck', '--full', '--progress'],
    onStderr: (chunk) => {
      const last = [...chunk.matchAll(/^(Checking [a-z ]+|Verifying [a-z ]+):\s+(\d+)%/gim)].at(-1)
      if (last) onProgress(/director/.test(last[1]!) ? 'Leyendo objetos sueltos' : /connect/.test(last[1]!) ? 'Siguiendo enlaces' : 'Comprobando objetos', Number(last[2]))
    }
  })
  const lines = `${r.stdout.toString('utf8')}\n${r.stderr}`.split(/[\r\n]+/).map((l) => l.trim())
  const out: Integrity = { damaged: [], missing: [], refs: [], warnings: [], loose: { commits: [], more: false, others: 0 }, limits: [], ms: 0 }
  const commits: string[] = []
  for (const [i, line] of lines.entries()) {
    const loose = /^dangling (commit|tag|tree|blob) ([0-9a-f]{40,64})$/.exec(line)
    const missing = /^missing (commit|tag|tree|blob|unknown) ([0-9a-f]{40,64})/.exec(line)
    const ref = /^(?:error|warning): (refs\/\S+?|HEAD):? (.+)$/.exec(line)
    if (loose) { if (loose[1] === 'commit') commits.push(loose[2]!); else out.loose.others++ }
    else if (missing) out.missing.push({ oid: missing[2]!, type: missing[1]! })
    // Ocupa dos líneas: quién enlaza y a qué.
    else if (/^broken link from/.test(line)) out.missing.push({ oid: /[0-9a-f]{40,64}/.exec(lines[i + 1] ?? '')?.[0] ?? '', type: 'unknown', from: /[0-9a-f]{40,64}/.exec(line)?.[0] ?? '' })
    // La misma sale una vez por cada comprobación que no pasa. Basta con la primera.
    else if (ref) { if (!out.refs.some((r) => r.startsWith(`${ref[1]!.replace(/:$/, '')}:`))) out.refs.push(line.replace(/^(error|warning): /, '')) }
    else if (/^(error|fatal|bad|.*corrupt)/i.test(line) && !/^error in /.test(line)) out.damaged.push(line.replace(/^(error|fatal): /, ''))
    else if (/^(error|warning) in /.test(line)) out.warnings.push(line)
  }
  // Una misma ausencia sale por cada enlace que lleva a ella.
  const gone = new Map<string, Integrity['missing'][number]>()
  for (const m of out.missing) if (m.oid && (!gone.has(m.oid) || gone.get(m.oid)!.type === 'unknown')) gone.set(m.oid, m)
  out.missing = [...gone.values()].slice(0, 500)
  out.damaged = [...new Set(out.damaged)].slice(0, 200)
  // Ha fallado y no se ha entendido por qué: no se puede decir que esté bien.
  if (r.code !== 0 && out.missing.length + out.damaged.length + out.refs.length + out.warnings.length === 0) throw classifyFailure(r, 'Git no ha podido comprobar el repositorio.')
  out.loose.commits = await about(runner, repo, commits.slice(0, LOOSE))
  out.loose.more = commits.length > LOOSE
  if (repo.partialClone) out.limits.push('Es un clon parcial: lo que Git aún no ha descargado no se puede comprobar, y que falte es normal.')
  if (state.shallow.length > 0) out.limits.push('Es un clon poco profundo: la historia anterior al límite no está, y no se ha comprobado.')
  out.ms = Date.now() - started
  return out
}

async function about(runner: GitRunner, repo: Repo, oids: string[]): Promise<LostCommit[]> {
  if (oids.length === 0) return []
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['log', '--no-walk=unsorted', '--stdin', '-z', '--no-show-signature', '--no-color', '--no-decorate', '--format=%H%x00%an%x00%ct%x00%P%x00%s'], stdin: `${oids.join('\n')}\n` })
  if (r.code !== 0) return []
  const f = splitNul(r.stdout).map((b) => b.toString('utf8'))
  const out: LostCommit[] = []
  for (let i = 0; i + 4 < f.length; i += 5) {
    // Un stash descartado es un commit con dos o tres padres y un título propio.
    const parents = f[i + 3]!.split(' ').filter(Boolean)
    const stash = parents.length >= 2 && /^(WIP on|On) [^:]+: /.test(f[i + 4]!)
    // La mitad de un stash que guarda el índice no dice nada por sí sola.
    if (/^(index|untracked files) on [^:]+: /.test(f[i + 4]!)) continue
    out.push({ oid: f[i]!, author: f[i + 1]!, time: Number(f[i + 2]) || 0, subject: f[i + 4]!, stash })
  }
  return out.sort((a, b) => b.time - a.time)
}
