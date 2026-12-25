import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Mundo ficticio de Tareas: un «GitHub» y un «Azure» que son dos archivos JSON, consultados con `gh` y `az` de mentira. */
export interface FakeIssue { repo: string; number: number; title: string; body?: string; state: 'open' | 'closed'; state_reason?: string; user?: string; assignees?: string[]; labels?: string[]; milestone?: string; locked?: boolean; comments?: { user: string; body: string; created_at: string }[]; updated_at?: string; pull_request?: boolean; tarda?: number }
export interface FakePull { number: number; state: string; title: string; body: string; draft?: boolean; merged_at?: string; head: { ref: string; sha: string; repo: { full_name: string } }; base: { ref: string; sha: string; repo: { full_name: string } }; html_url: string }
export interface FakeGithub {
  login: string | null
  repos: Record<string, { dir: string; id: number; name?: string; main?: string; archived?: boolean; sinIssues?: boolean; source?: string; permissions?: Record<string, boolean>; tarda?: number }>
  pulls: FakePull[]; issues: FakeIssue[]; next: number; mode: string
}
export interface FakeItem { id: number; rev?: number; title: string; type: string; state: string; project: string; area?: string; who?: string; creator?: string; description?: string; markdown?: boolean; changed?: string; comments?: { who: string; text: string; at: string }[]; fields?: Record<string, string | number>; relations?: { rel: string; url: string }[] }
export interface FakeOrg {
  projects: { id: string; name: string; teams?: { id: string; name: string; field?: string; areas: [string, boolean][] }[]; types: { name: string; states: [string, string][]; transitions?: Record<string, string[]>; required?: { referenceName: string; name: string; allowedValues?: string[]; helpText?: string }[] }[] }[]
  items: FakeItem[]; next: number; queries?: { id: string; name: string; items: number[]; tree?: boolean; columns?: string[] }[]
  pulls?: { id: number; repo: string; branch: string; title: string; description?: string; status?: string; linked?: number[] }[]
  people?: Record<string, string>; yo?: string; veto?: string[]; oculto?: string[]; tarda?: number
}
export interface FakeAzure { logins: string[] | null; extension?: boolean; orgs: Record<string, FakeOrg>; mode: string }

const fixture = (name: string): string => fileURLToPath(new URL(name, import.meta.url))
export const GH_FAKE = fixture('gh-falso.mjs')
export const AZ_FAKE = fixture('az-falso.mjs')

/** Un proceso hecho a medida: ni los tipos ni los estados son los de Scrum. */
export const PROCESS: FakeOrg['projects'][number]['types'] = [
  { name: 'Historia', states: [['Nueva', 'Proposed'], ['En curso', 'InProgress'], ['Lista para probar', 'Resolved'], ['Hecha', 'Completed'], ['Descartada', 'Removed']], transitions: { Nueva: ['En curso', 'Descartada'], 'En curso': ['Nueva', 'Lista para probar'], 'Lista para probar': ['En curso', 'Hecha'], Hecha: ['En curso'], Descartada: ['Nueva'] } },
  { name: 'Bug', states: [['Nueva', 'Proposed'], ['Hecha', 'Completed']], required: [{ referenceName: 'Custom.Entorno', name: 'Entorno', allowedValues: ['Producción', 'Pruebas'], helpText: 'Dónde se ha visto' }] },
  { name: 'Test Case', states: [['Design', 'Proposed']] }
]
export const ANA = 'ana@contoso.example'

export function azureWorld(): FakeAzure {
  return {
    logins: [ANA], mode: '', orgs: {
      contoso: {
        people: { [ANA]: 'Ana Prueba', 'luis@contoso.example': 'Luis Ejemplo' }, next: 5000,
        projects: [
          { id: '11111111-1111-4111-8111-111111111111', name: 'Comisiones', types: PROCESS, teams: [{ id: 't1', name: 'Equipo Núcleo', areas: [['Comisiones\\Núcleo', true]] }, { id: 't2', name: 'Equipo Web', areas: [['Comisiones\\Web', false]] }] },
          { id: '22222222-2222-4222-8222-222222222222', name: "L'Atelier", types: PROCESS }
        ],
        items: [
          { id: 4521, title: 'Cálculo de comisiones por tramo', type: 'Historia', state: 'En curso', project: 'Comisiones', area: 'Comisiones\\Núcleo', who: ANA, changed: '2026-12-23T09:00:00Z', description: '<div>Afecta a la API, a la web y al worker.</div><div><br></div><div>El tramo alto empieza en 10&nbsp;000.</div>', comments: [{ who: 'luis@contoso.example', text: '<div>El redondeo es a dos decimales.</div>', at: '2026-12-22T10:00:00Z' }] },
          { id: 4522, title: 'El informe mensual sale vacío', type: 'Bug', state: 'Nueva', project: 'Comisiones', area: 'Comisiones\\Núcleo\\Informes', who: 'luis@contoso.example', changed: '2026-12-22T09:00:00Z' },
          { id: 4400, title: 'Exportar liquidaciones', type: 'Historia', state: 'Hecha', project: 'Comisiones', area: 'Comisiones\\Núcleo', who: ANA, changed: '2026-12-10T09:00:00Z' },
          { id: 4600, title: 'Rediseño del menú', type: 'Historia', state: 'Nueva', project: 'Comisiones', area: 'Comisiones\\Web', changed: '2026-12-21T09:00:00Z', description: '<p>Con <b>tabla</b> y <img src="x"></p>' }
        ],
        queries: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'Para esta semana', items: [4600, 4521] }, { id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'Épicas', items: [], tree: true }], pulls: []
      },
      // Otra organización con el mismo número.
      fabrikam: { projects: [{ id: '33333333-3333-4333-8333-333333333333', name: 'Tienda', types: PROCESS }], next: 9000, items: [{ id: 4521, title: 'Cambiar el tipo de letra', type: 'Historia', state: 'Nueva', project: 'Tienda', who: ANA, changed: '2026-12-24T09:00:00Z' }] }
    }
  }
}

export class JsonWorld<T> {
  constructor(readonly file: string, public data: T) { this.save() }
  save(): void { writeFileSync(this.file, JSON.stringify(this.data)) }
  load(): T { this.data = JSON.parse(readFileSync(this.file, 'utf8')) as T; return this.data }
  set(change: (data: T) => void): void { this.load(); change(this.data); this.save() }
  calls<C>(): C[] { return existsSync(`${this.file}.log`) ? readFileSync(`${this.file}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as C) : [] }
}
export const worldFile = (base: string, name: string): string => join(base, `${name}.json`)
