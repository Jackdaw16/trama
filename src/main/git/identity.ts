import type { IdentityChange, IdentityReport, IdentityValue } from '../../shared/types'
import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import { splitNul } from './nul-split'
import type { Repo } from './repo'

/** Quién firma los commits de este repositorio y de dónde sale cada dato. Solo se escribe en la configuración de este clon. */
const KEYS = ['user.name', 'user.email', 'user.signingkey', 'commit.gpgsign', 'gpg.format'] as const
type Key = (typeof KEYS)[number]

export async function readIdentity(runner: GitRunner, repo: Repo): Promise<IdentityReport> {
  const r = await runner.run({ cwd: repo.root, quiet: true, args: ['config', '--show-origin', '--show-scope', '-z', '--get-regexp', '^(user\\.(name|email|signingkey)|commit\\.gpgsign|gpg\\.format)$'] })
  // Sin ninguna, `config` termina con 1.
  if (r.code > 1) throw classifyFailure(r, 'Git no ha podido leer tu identidad.')
  const found = new Map<Key, IdentityValue>()
  const local = new Set<Key>()
  const f = splitNul(r.stdout).map((b) => b.toString('utf8'))
  for (let i = 0; i + 2 < f.length; i += 3) {
    const nl = f[i + 2]!.indexOf('\n')
    const key = (nl < 0 ? f[i + 2]! : f[i + 2]!.slice(0, nl)).toLowerCase() as Key
    const scope = f[i]! as IdentityValue['scope']
    // La última gana. Las de un worktree se aplican sobre las del clon.
    found.set(key, { value: nl < 0 ? 'true' : f[i + 2]!.slice(nl + 1), scope, origin: f[i + 1]!.replace(/^file:/, '') })
    if (scope === 'local') local.add(key)
  }
  const sign = found.get('commit.gpgsign')
  return {
    name: found.get('user.name') ?? null, email: found.get('user.email') ?? null, own: [...local],
    signing: { on: sign !== undefined && !/^(false|no|off|0|)$/i.test(sign.value), from: sign ?? null, format: found.get('gpg.format')?.value ?? 'openpgp', key: found.get('user.signingkey') ?? null }
  }
}

/** null quita lo propio de este clon: vuelve a valer lo global. Nunca toca la configuración global. */
export async function applyIdentity(runner: GitRunner, repo: Repo, change: IdentityChange | null): Promise<void> {
  const set = new Map<Key, string | null>(KEYS.map((k) => [k, null]))
  if (change) {
    const clean = (s: string): string => s.trim()
    // eslint-disable-next-line no-control-regex
    if (clean(change.name) === '' || /[\u0000-\u001f<>]/.test(change.name)) throw new AppError('BAD_REQUEST', 'Escribe un nombre, sin < ni >.')
    if (!/^[^\s<>]+@[^\s<>]+$/.test(clean(change.email))) throw new AppError('BAD_REQUEST', 'Ese correo no parece una dirección.')
    set.set('user.name', clean(change.name)); set.set('user.email', clean(change.email))
    if (change.sign !== null) set.set('commit.gpgsign', String(change.sign))
    if (change.sign && change.key !== null && clean(change.key) !== '') { set.set('user.signingkey', clean(change.key)); set.set('gpg.format', change.format) }
  }
  const before = await readIdentity(runner, repo)
  for (const [key, value] of set) {
    if (value === null && !before.own.includes(key)) continue
    const r = await runner.run({ cwd: repo.root, kind: 'write', args: value === null ? ['config', '--local', '--unset-all', key] : ['config', '--local', '--replace-all', key, value] })
    if (r.code !== 0) throw classifyFailure(r, 'Git no ha podido guardarlo en la configuración de este clon. Puede haber quedado a medias: revisa los datos.')
  }
  const now = await readIdentity(runner, repo)
  if (change && (now.name?.value !== change.name.trim() || now.email?.value !== change.email.trim()))
    throw new AppError('RESULT_UNKNOWN', `Otra configuración manda sobre la de este clon (${now.email?.origin ?? now.name?.origin ?? 'sin identificar'}), así que no se ha podido cambiar quién firma.`)
}
