import type { AiLanguage, Digest, DigestCommit } from './types'

/** Los hechos puestos en palabras, sin modelo. Nada que no esté en los commits. */
export type DigestMode = 'changelog' | 'compare' | 'activity'
type Section = 'breaking' | 'feat' | 'fix' | 'perf' | 'refactor' | 'docs' | 'rest'
const WORDS = {
  es: {
    sections: { breaking: 'Cambios que rompen compatibilidad', feat: 'Novedades', fix: 'Correcciones', perf: 'Rendimiento', refactor: 'Cambios internos', docs: 'Documentación', rest: 'Otros cambios' } satisfies Record<Section, string>,
    one: { breaking: 'cambio incompatible', feat: 'novedad', fix: 'corrección', perf: 'mejora de rendimiento', refactor: 'cambio interno', docs: 'de documentación', rest: 'de otro tipo' }, many: { breaking: 'cambios incompatibles', feat: 'novedades', fix: 'correcciones', perf: 'mejoras de rendimiento', refactor: 'cambios internos', docs: 'de documentación', rest: 'de otro tipo' },
    next: 'Sin publicar', locale: 'es-ES', and: ' y '
  },
  en: {
    sections: { breaking: 'Breaking changes', feat: 'Features', fix: 'Fixes', perf: 'Performance', refactor: 'Internal changes', docs: 'Documentation', rest: 'Other changes' } satisfies Record<Section, string>,
    one: { breaking: 'breaking change', feat: 'feature', fix: 'fix', perf: 'performance change', refactor: 'internal change', docs: 'documentation change', rest: 'other change' }, many: { breaking: 'breaking changes', feat: 'features', fix: 'fixes', perf: 'performance changes', refactor: 'internal changes', docs: 'documentation changes', rest: 'other changes' },
    next: 'Unreleased', locale: 'en-GB', and: ' and '
  }
}
const ORDER: Section[] = ['breaking', 'feat', 'fix', 'perf', 'refactor', 'docs', 'rest']
const sectionOf = (c: DigestCommit): Section => (c.type === 'feat' || c.type === 'fix' || c.type === 'perf' || c.type === 'refactor' || c.type === 'docs' ? c.type : 'rest')
const join = (list: string[], and: string): string => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')}${and}${list.at(-1)!}`)
const capital = (s: string): string => s.charAt(0).toLocaleUpperCase('es') + s.slice(1)
/** El asunto es de otra persona: no puede abrir un título ni un bloque de código en el texto. */
const safe = (s: string): string => s.replace(/\s+/g, ' ').replace(/^([#>*+-]|\d+\.)/, '\\$1').trim()
const item = (c: DigestCommit, said = c.text): string => `- ${c.scope ? `**${safe(c.scope)}:** ` : ''}${capital(safe(said))} (${[c.oid.slice(0, 8), ...c.refs.filter((r) => !said.includes(r))].join(', ')})`

function grouped(commits: DigestCommit[]): Map<Section, DigestCommit[]> {
  const out = new Map<Section, DigestCommit[]>()
  for (const s of ORDER) { const list = s === 'breaking' ? commits.filter((c) => c.breaking !== null) : commits.filter((c) => sectionOf(c) === s); if (list.length > 0) out.set(s, list) }
  return out
}
const lists = (commits: DigestCommit[], language: AiLanguage): string => [...grouped(commits)].map(([s, list]) => `### ${WORDS[language].sections[s]}\n\n${list.map((c) => item(c, s === 'breaking' ? c.breaking! : undefined)).join('\n')}`).join('\n\n')
const tally = (commits: DigestCommit[], language: AiLanguage): string => { const w = WORDS[language]; return join([...grouped(commits)].filter(([s]) => s !== 'breaking').map(([s, l]) => `${l.length} ${l.length === 1 ? w.one[s] : w.many[s]}`), w.and) }
const places = (d: Digest, language: AiLanguage): string => join(d.areas.slice(0, 3).map((a) => (a.path === '.' ? (language === 'es' ? 'la raíz' : 'the root') : `\`${a.path}\``)), WORDS[language].and)

export function digestText(d: Digest, mode: DigestMode, language: AiLanguage, now = Date.now()): string {
  const es = language === 'es'
  const w = WORDS[language]
  const n = (k: number): string => k.toLocaleString(w.locale)
  if (mode === 'changelog') {
    const tag = d.to?.kind === 'tag' ? d.to.label : w.next
    const day = new Date(d.to?.kind === 'tag' ? (d.commits[0]?.time ?? now / 1000) * 1000 : now).toISOString().slice(0, 10)
    return `## ${tag} (${day})\n\n${lists(d.commits, language)}\n`
  }
  const changed = es ? `Cambia${d.files === 1 ? '' : 'n'} ${n(d.files)} ${d.files === 1 ? 'archivo' : 'archivos'} (+${n(d.additions)} −${n(d.deletions)})${d.areas.length > 0 ? `, sobre todo en ${places(d, language)}` : ''}.`
    : `${n(d.files)} ${d.files === 1 ? 'file changes' : 'files change'} (+${n(d.additions)} −${n(d.deletions)})${d.areas.length > 0 ? `, mostly in ${places(d, language)}` : ''}.`
  if (mode === 'compare') {
    const [a, b] = [d.to?.label ?? '', d.from?.label ?? '']
    const head = es ? `\`${a}\` aporta ${n(d.total)} ${d.total === 1 ? 'commit' : 'commits'}${b ? ` a \`${b}\`` : ''}: ${tally(d.commits, language)}. ${changed}${d.missing > 0 ? ` A \`${a}\` le ${d.missing === 1 ? 'falta' : 'faltan'} ${n(d.missing)} de \`${b}\`.` : ''}`
      : `\`${a}\` brings ${n(d.total)} ${d.total === 1 ? 'commit' : 'commits'}${b ? ` to \`${b}\`` : ''}: ${tally(d.commits, language)}. ${changed}${d.missing > 0 ? ` \`${a}\` is missing ${n(d.missing)} from \`${b}\`.` : ''}`
    return `${head}\n\n${lists(d.commits, language)}\n`
  }
  const days = new Map<string, DigestCommit[]>()
  for (const c of d.commits) { const day = new Date(c.time * 1000).toLocaleDateString(w.locale, { weekday: 'long', day: 'numeric', month: 'long' }); days.set(day, [...(days.get(day) ?? []), c]) }
  const head = es ? `${n(d.total)} ${d.total === 1 ? 'commit' : 'commits'}: ${tally(d.commits, language)}. ${changed}` : `${n(d.total)} ${d.total === 1 ? 'commit' : 'commits'}: ${tally(d.commits, language)}. ${changed}`
  const one = d.authors.length < 2
  return `${head}\n\n${[...days].map(([day, list]) => `### ${capital(day)}\n\n${list.map((c) => `${item(c)}${one ? '' : `, ${safe(c.author)}`}`).join('\n')}`).join('\n\n')}\n`
}
