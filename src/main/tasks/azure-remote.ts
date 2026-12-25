/** Organización, proyecto y repositorio de una dirección de Azure Repos, o null si no lo es sin lugar a dudas. */
export interface AzureRepo { org: string; project: string; repo: string }

const ORG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
/** Lo que Azure prohíbe en un nombre, más `@`: `az` abriría un archivo si un argumento empieza por ahí. */
// eslint-disable-next-line no-control-regex
const BAD = /[\\/:*?"<>;#${},+=[\]|@\u0000-\u001f\u007f]/
export const isOrg = (name: string): boolean => ORG.test(name)
export const isProject = (name: string): boolean => name.length > 0 && name.length <= 64 && !BAD.test(name) && !/^[-_.\s]|[\s.]$/.test(name)
const isRepo = (name: string): boolean => name.length > 0 && name.length <= 128 && !BAD.test(name) && !/^[-\s]|\s$/.test(name)

const decode = (path: string): string[] | null => {
  try { return path.replace(/^\/|\/$/g, '').split('/').map(decodeURIComponent) } catch { return null }
}
function valid(org: string | undefined, project: string | undefined, repo: string | undefined): AzureRepo | null {
  return org && project && repo && isOrg(org) && isProject(project) && isRepo(repo) ? { org, project, repo } : null
}
/** `PROYECTO/_git/REPO`, o `_git/REPO` cuando se llaman igual. */
function fromGit(org: string, parts: string[]): AzureRepo | null {
  const at = parts.indexOf('_git')
  if (at < 0 || at > 1) return null
  const rest = parts.slice(at + 1).filter((p, i) => !(i === 0 && /^_(optimized|full)$/.test(p)))
  if (rest.length !== 1) return null
  return valid(org, at === 1 ? parts[0] : rest[0], rest[0])
}

export function azureRepo(url: string): AzureRepo | null {
  if (/^https:\/\//i.test(url)) {
    let parsed: URL
    try { parsed = new URL(url) } catch { return null }
    if (parsed.search || parsed.hash || (parsed.port && parsed.port !== '443')) return null
    const parts = decode(parsed.pathname)
    if (!parts) return null
    const host = parsed.hostname.toLowerCase()
    if (host === 'dev.azure.com') return parts[0] ? fromGit(parts[0], parts.slice(1)) : null
    const old = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(host)
    if (!old) return null
    return fromGit(old[1]!, parts[0]?.toLowerCase() === 'defaultcollection' ? parts.slice(1) : parts)
  }
  const ssh = /^ssh:\/\/(?:[^@/\s]+@)?([^:/\s]+)(?::22)?\/(v3\/.+)$/i.exec(url) ?? /^(?:[^@\s:/]+@)?([^:/@\s]+):(v3\/.+)$/i.exec(url)
  if (!ssh || !['ssh.dev.azure.com', 'vs-ssh.visualstudio.com'].includes(ssh[1]!.toLowerCase())) return null
  const parts = decode(ssh[2]!)
  return parts?.length === 4 ? valid(parts[1], parts[2], parts[3]) : null
}
