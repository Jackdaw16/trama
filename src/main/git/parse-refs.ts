import type { StashEntry } from '../../shared/types'
import { ParseError, splitNul } from './nul-split'

export interface RawRef {
  ref: string
  oid: string
  /** OID del objeto pelado en tags anotados. */
  peeled: string
  type: string
  peeledType: string
  upstream: string
  upstreamRemote: string
  upstreamRemoteRef: string
  symref: string
  time: number
}

const FIELDS = [
  '%(refname)', '%(objectname)', '%(*objectname)', '%(objecttype)', '%(*objecttype)',
  '%(upstream)', '%(upstream:remotename)', '%(upstream:remoteref)', '%(symref)', '%(creatordate:unix)'
]
export const REF_FORMAT = `--format=${FIELDS.join('%00')}`

/** Un nombre de ref no puede contener salto de línea ni NUL: línea = registro, NUL = campo. */
export function parseRefs(data: Buffer): RawRef[] {
  const text = data.toString('utf8')
  if (text === '') return []
  if (!text.endsWith('\n')) throw new ParseError('Lista de refs truncada')
  return text.slice(0, -1).split('\n').map((line) => {
    const f = line.split('\0')
    if (f.length !== FIELDS.length) throw new ParseError('Campos de ref inesperados')
    return {
      ref: f[0]!, oid: f[1]!, peeled: f[2]!, type: f[3]!, peeledType: f[4]!, upstream: f[5]!,
      upstreamRemote: f[6]!, upstreamRemoteRef: f[7]!, symref: f[8]!, time: Number(f[9]) || 0
    }
  })
}

export const STASH_FORMAT = '--format=%H%x00%P%x00%gd%x00%gs%x00%ct'

export function parseStashes(data: Buffer): StashEntry[] {
  if (data.length === 0) return []
  const text = data.toString('utf8')
  const f = text.split('\0')
  // Con `-z` cada entrada termina en NUL; el último elemento queda vacío.
  if (f.at(-1) === '') f.pop()
  if (f.length % 5 !== 0) throw new ParseError('Lista de stashes inesperada')
  const out: StashEntry[] = []
  for (let i = 0; i < f.length; i += 5) {
    out.push({
      oid: f[i]!,
      hasUntracked: f[i + 1]!.split(' ').filter(Boolean).length > 2,
      selector: f[i + 2]!,
      title: f[i + 3]!,
      time: Number(f[i + 4]) || 0
    })
  }
  return out
}

/** Refs de rama abiertas en cada worktree: `git worktree list --porcelain -z`. */
export function parseWorktrees(data: Buffer): { path: string; branch: string | null }[] {
  const out: { path: string; branch: string | null }[] = []
  let current: { path: string; branch: string | null } | null = null
  for (const record of splitNul(data)) {
    const line = record.toString('utf8')
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9), branch: null }
      out.push(current)
    } else if (line.startsWith('branch ') && current) current.branch = line.slice(7)
  }
  return out
}
