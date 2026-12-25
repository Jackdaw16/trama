/** `OWNER/REPO` de una dirección de GitHub.com, o null si no lo es sin lugar a dudas. */
const HOSTS = new Set(['github.com', 'www.github.com', 'ssh.github.com'])
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const NAME = /^[A-Za-z0-9._-]{1,100}$/

export function githubSlug(url: string): string | null {
  let host: string
  let path: string
  if (/^(https|ssh):\/\//i.test(url)) {
    let parsed: URL
    try { parsed = new URL(url) } catch { return null }
    if (parsed.search || parsed.hash) return null
    host = parsed.hostname; path = parsed.pathname.slice(1)
    // `ssh.github.com:443` es la entrada oficial por si el puerto 22 está cerrado. HTTPS no se sirve en otro puerto.
    if (parsed.port && !(parsed.protocol === 'ssh:' && ['22', '443'].includes(parsed.port)) && parsed.port !== '443') return null
  } else {
    const scp = /^(?:[^@\s:/]+@)?([^:/@\s]+):(?!\/\/)(.+)$/.exec(url)
    if (!scp || scp[1]!.length === 1) return null
    host = scp[1]!; path = scp[2]!.replace(/^\//, '')
  }
  if (!HOSTS.has(host.toLowerCase())) return null
  const [owner, name, ...rest] = path.replace(/\/$/, '').split('/')
  const repo = name?.replace(/\.git$/i, '')
  if (rest.length > 0 || !owner || !repo || !OWNER.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') return null
  return `${owner}/${repo}`
}
export const sameSlug = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Cada tramo por separado: las barras de una rama forman parte de la ruta, y todo lo demás se escapa. */
export const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/')
/** Rama de otro repositorio como la escribe GitHub: `dueño:rama`. Con el mismo dueño hace falta además el repositorio. */
export const forkBranch = (base: string, head: { repo: string; branch: string }): string => {
  const [owner, name] = head.repo.split('/') as [string, string]
  return `${owner.toLowerCase() === base.split('/')[0]!.toLowerCase() ? `${owner}:${name}` : owner}:${head.branch}`
}
/** Comparación en GitHub con el formulario abierto. Solo repositorios y ramas: ni título ni descripción viajan en ella. */
export function compareUrl(base: { repo: string; branch: string }, head: { repo: string; branch: string }): string {
  const from = sameSlug(base.repo, head.repo) ? encodePath(head.branch) : encodePath(forkBranch(base.repo, head)).replaceAll('%3A', ':')
  return `https://github.com/${base.repo}/compare/${encodePath(base.branch)}...${from}?quick_pull=1`
}
