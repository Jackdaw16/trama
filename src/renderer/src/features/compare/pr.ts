import { call } from '@/lib/api'
import type { CompareState, RepoTab, Route } from '@/state/store'

/**
 * Borrador de pull request hecho solo con lo que la comparación ha leído. No inventa: lo que Trama no puede saber
 * (si las pruebas pasan, por qué se hizo) queda escrito como pendiente.
 */
export function prDraft({ data, files, source, target, forecast }: CompareState): { title: string; body: string } {
  if (!data) return { title: '', body: '' }
  const commits = data.sourceOnly.rows
  const list = files.contributes ?? files.states
  const [only] = commits
  const title = commits.length === 1 && only ? only.subject : humanize(source.label)
  const escape = (s: string): string => s.replace(/([\\`*_[\]<>|])/g, '\\$1')
  const lines = ['## Qué cambia', '']
  // Del más antiguo al más nuevo: es el orden en que se lee una revisión.
  for (const c of [...commits].reverse()) lines.push(`- ${escape(c.subject || 'Sin asunto')} (${c.oid.slice(0, 8)})`)
  if (data.sourceOnly.total > commits.length) lines.push(`- y ${data.sourceOnly.total - commits.length} commits anteriores`)
  if (list) {
    const add = list.files.reduce((n, f) => n + (f.additions ?? 0), 0)
    const del = list.files.reduce((n, f) => n + (f.deletions ?? 0), 0)
    const verb: Record<string, string> = { A: 'nuevo', D: 'eliminado', R: 'renombrado', C: 'copiado', T: 'cambia de tipo' }
    lines.push('', '## Archivos', '', `${list.files.length}${list.truncated ? ' o más' : ''} ${list.files.length === 1 ? 'archivo' : 'archivos'}, +${add} −${del}`, '')
    for (const f of list.files.slice(0, 30)) lines.push(`- \`${f.path.replace(/`/g, "'")}\`${f.origPath ? ` (antes \`${f.origPath.replace(/`/g, "'")}\`)` : verb[f.status] ? ` (${verb[f.status]})` : ''}${f.additions === null ? ', binario' : `, +${f.additions} −${f.deletions}`}`)
    if (list.files.length > 30) lines.push(`- y ${list.files.length - 30} más`)
  }
  lines.push('', '## Comprobaciones', '', '- [ ] Pruebas ejecutadas')
  lines.push(forecast?.status === 'conflicts' ? `- [ ] Choca con \`${target.label}\` en: ${forecast.conflicts.slice(0, 10).map((p) => `\`${p}\``).join(', ')}${forecast.conflicts.length > 10 ? '…' : ''}`
    : forecast?.status === 'clean' ? `- [x] Encaja con \`${target.label}\` sin conflictos, según una simulación local` : forecast?.status === 'fast-forward' ? `- [x] \`${target.label}\` solo tendría que avanzar`
      : `- [ ] No se sabe si choca con \`${target.label}\``)
  lines.push('', `De \`${source.label}\` (${data.source.oid.slice(0, 8)}) a \`${target.label}\` (${data.target.oid.slice(0, 8)}).`, '')
  return { title, body: lines.join('\n') }
}

/** Lo mismo que lee la vista Comparar, para proponer un texto sin abrirla. Solo lee objetos locales. */
export async function readForDraft(tab: RepoTab, { source, target }: Route): Promise<CompareState> {
  const data = await call('compare', tab.context, target.end, source.end)
  const [base] = data.bases
  const [contributes, forecast] = await Promise.all([
    base ? call('compareFiles', tab.context, base, data.source.oid) : null, call('forecastMerge', tab.context, data.target.oid, data.source.oid).catch(() => null)
  ])
  return { target, source, data, error: null, mode: 'contributes', files: contributes ? { contributes } : {}, filesError: null, forecast, forecastError: null, file: null }
}

function humanize(branch: string): string {
  const name = branch.replace(/^[\w-]+\/(?=.)/, '').replace(/[-_/]+/g, ' ').trim()
  return name ? name[0]!.toLocaleUpperCase('es') + name.slice(1) : branch
}
