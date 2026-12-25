import type { StatusCode } from '../../shared/types'
import { ParseError, decodePath, splitNul } from './nul-split'

export interface StatusEntry {
  type: 'ordinary' | 'renamed' | 'unmerged' | 'untracked' | 'ignored'
  x: StatusCode
  y: StatusCode
  sub: string
  modeHead: string
  modeIndex: string
  modeWorktree: string
  oidHead: string
  oidIndex: string
  score: string
  path: string
  pathBytes: Buffer
  origPath: string | null
  origBytes: Buffer | null
  /** Falso si alguna ruta no se puede representar en UTF-8 sin pérdida. */
  exact: boolean
}

export interface StatusResult {
  /** null cuando la rama no tiene commits. */
  oid: string | null
  /** null en detached HEAD. */
  branch: string | null
  upstream: string | null
  ahead: number | null
  behind: number | null
  entries: StatusEntry[]
}

const SPACE = 32

/** Separa `count` campos estructurales; el resto del registro es la ruta literal, sin recortar. */
function splitFields(record: Buffer, count: number): { fields: string[]; rest: Buffer } {
  const fields: string[] = []
  let from = 0
  for (let i = 0; i < count; i++) {
    const at = record.indexOf(SPACE, from)
    if (at < 0) throw new ParseError('Registro de estado incompleto')
    fields.push(record.toString('latin1', from, at))
    from = at + 1
  }
  const rest = record.subarray(from)
  if (rest.length === 0) throw new ParseError('Registro de estado sin ruta')
  return { fields, rest }
}

function codes(xy: string | undefined): [StatusCode, StatusCode] {
  if (!xy || xy.length !== 2) throw new ParseError('Código XY no válido')
  return [xy[0] as StatusCode, xy[1] as StatusCode]
}

/** Interpreta `git status --porcelain=v2 --branch -z`. Con `-z` las cabeceras también acaban en NUL. */
export function parseStatus(data: Buffer): StatusResult {
  const records = splitNul(data)
  const result: StatusResult = { oid: null, branch: null, upstream: null, ahead: null, behind: null, entries: [] }

  for (let i = 0; i < records.length; i++) {
    const record = records[i]!
    if (record.length < 2 || record[1] !== SPACE) throw new ParseError('Registro de estado desconocido')
    const type = String.fromCharCode(record[0]!)

    if (type === '#') {
      const line = record.toString('utf8', 2)
      if (line.startsWith('branch.oid ')) result.oid = line.slice(11) === '(initial)' ? null : line.slice(11)
      else if (line.startsWith('branch.head ')) result.branch = line.slice(12) === '(detached)' ? null : line.slice(12)
      else if (line.startsWith('branch.upstream ')) result.upstream = line.slice(16)
      else if (line.startsWith('branch.ab ')) {
        const match = /^\+(\d+) -(\d+)$/.exec(line.slice(10))
        if (match) {
          result.ahead = Number(match[1])
          result.behind = Number(match[2])
        }
      }
      continue
    }

    if (type === '?' || type === '!') {
      const bytes = record.subarray(2)
      const path = decodePath(bytes)
      const code = type as StatusCode
      result.entries.push({
        type: type === '?' ? 'untracked' : 'ignored', x: code, y: code, sub: 'N...',
        modeHead: '000000', modeIndex: '000000', modeWorktree: '', oidHead: '', oidIndex: '', score: '',
        path: path.text, pathBytes: Buffer.from(bytes), origPath: null, origBytes: null, exact: path.exact
      })
      continue
    }

    if (type === '1') {
      const { fields, rest } = splitFields(record, 8)
      const [x, y] = codes(fields[1])
      const path = decodePath(rest)
      result.entries.push({
        type: 'ordinary', x, y, sub: fields[2]!, modeHead: fields[3]!, modeIndex: fields[4]!, modeWorktree: fields[5]!,
        oidHead: fields[6]!, oidIndex: fields[7]!, score: '',
        path: path.text, pathBytes: Buffer.from(rest), origPath: null, origBytes: null, exact: path.exact
      })
      continue
    }

    if (type === '2') {
      const { fields, rest } = splitFields(record, 9)
      const [x, y] = codes(fields[1])
      // La ruta nueva va primero; la anterior ocupa el siguiente campo NUL y puede empezar por cualquier byte.
      const orig = records[++i]
      if (!orig || orig.length === 0) throw new ParseError('Renombre sin ruta de origen')
      const path = decodePath(rest)
      const origPath = decodePath(orig)
      result.entries.push({
        type: 'renamed', x, y, sub: fields[2]!, modeHead: fields[3]!, modeIndex: fields[4]!, modeWorktree: fields[5]!,
        oidHead: fields[6]!, oidIndex: fields[7]!, score: fields[8]!,
        path: path.text, pathBytes: Buffer.from(rest), origPath: origPath.text, origBytes: Buffer.from(orig),
        exact: path.exact && origPath.exact
      })
      continue
    }

    if (type === 'u') {
      const { fields, rest } = splitFields(record, 10)
      const [x, y] = codes(fields[1])
      const path = decodePath(rest)
      result.entries.push({
        type: 'unmerged', x, y, sub: fields[2]!, modeHead: fields[4]!, modeIndex: fields[3]!, modeWorktree: fields[6]!,
        oidHead: fields[8]!, oidIndex: `${fields[7]}${fields[8]}${fields[9]}`, score: '',
        path: path.text, pathBytes: Buffer.from(rest), origPath: null, origBytes: null, exact: path.exact
      })
      continue
    }
    throw new ParseError('Tipo de registro de estado desconocido')
  }
  return result
}
