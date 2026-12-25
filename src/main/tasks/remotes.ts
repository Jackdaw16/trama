import type { SourceCandidate, TaskSource } from '../../shared/types'
import { inspectRemote } from '../git/remotes'
import type { RepoSession } from '../git/session'
import type { RepoState } from '../git/state'
import { githubSlug, sameSlug } from '../github/slug'
import { azureRepo, type AzureRepo } from './azure-remote'

/** Con qué proveedor habla cada remoto, por la dirección que Git usaría de verdad. Quien no se reconoce, no sale. */
export interface CodeRemote { remote: string; github: string | null; azure: AzureRepo | null }
export interface Readers { slugOf?: ((url: string) => string | null) | undefined; azureOf?: ((url: string) => AzureRepo | null) | undefined }

export async function codeRemotes(session: RepoSession, state: RepoState, { slugOf = githubSlug, azureOf = azureRepo }: Readers = {}): Promise<CodeRemote[]> {
  const out: CodeRemote[] = []
  for (const { name } of state.remotes) {
    const config = await inspectRemote(session.runner, session.repo, session.policy, name).catch(() => null)
    if (!config) continue
    const found = { remote: name, github: slugOf(config.fetchUrl), azure: azureOf(config.fetchUrl) }
    if (found.github || found.azure) out.push(found)
  }
  return out
}

/**
 * Orígenes que sugieren los remotos, del más al menos probable pero sin elegir ninguno. Un fork suele tener sus tareas en
 * el repositorio del que sale, así que `upstream` va antes que `origin`; quien decide es quien lo usa.
 */
export function candidatesFrom(remotes: CodeRemote[]): SourceCandidate[] {
  const out: SourceCandidate[] = []
  for (const r of [...remotes].sort((a, b) => Number(b.remote === 'upstream') - Number(a.remote === 'upstream'))) {
    const source: TaskSource = r.github ? { provider: 'github', repo: r.github, stableId: null } : { provider: 'azure', org: r.azure!.org, project: r.azure!.project, stableId: null, team: null, areas: [], query: null }
    if (!out.some((c) => sameOrigin(c.source, source))) out.push({ remote: r.remote, source, label: labelOf(source) })
  }
  return out
}
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
export const sameOrigin = (a: TaskSource, b: TaskSource): boolean =>
  a.provider === 'github' ? b.provider === 'github' && sameSlug(a.repo, b.repo) : b.provider === 'azure' && same(a.org, b.org) && same(a.project, b.project)
export const labelOf = (s: TaskSource): string => (s.provider === 'github' ? s.repo : `${s.org} / ${s.project}${s.query ? ` · ${s.query.name.split('/').at(-1)!}` : s.team ? ` · ${s.team}` : ''}`)
