/**
 * Solo existe en la compilación E2E (`--mode e2e`). En producción `__TRAMA_E2E__` es `false` y
 * este módulo no se incluye en el paquete; `tests/integration/bundle.test.ts` lo comprueba.
 */
import { appendFileSync, mkdirSync, renameSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AiTransport } from './ai/request'
import type { LocalModel } from './ai/local/draft'
import { LocalEngine } from './ai/local/engine'
import { githubSlug } from './github/slug'
import type { AzLocation } from './tasks/az'
import { azureRepo } from './tasks/azure-remote'

export const fakeAiTransport: AiTransport = async (_url, init) => {
  const body = JSON.parse(String(init.body)) as { messages: { content: string }[] }
  const content = body.messages[0]!.content
  // Las pruebas de pestañas necesitan una respuesta lenta de verdad.
  await new Promise((resolve) => setTimeout(resolve, Number(process.env['TRAMA_E2E_AI_DELAY'] ?? 400)))
  if (init.signal?.aborted) throw new Error('aborted')
  const spanish = content.includes('español')
  const text = JSON.stringify(
    spanish
      ? { subject: 'chore: actualiza el precio y renombra la guía', body: 'El precio pasa de 1 a 2.' }
      : { subject: 'chore: update the price and rename the guide', body: 'The price goes from 1 to 2.' }
  )
  return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text }] })
}

/** Lo que saldría de Trama hacia el sistema se anota en un archivo de la prueba en vez de abrirse. */
const note = (what: string): void => { const file = process.env['TRAMA_E2E_OUTSIDE']; if (file) appendFileSync(file, `${what}\n`) }
/** Papelera de mentira: una carpeta de la prueba. Sin ella falla, como un sistema que no la tiene. */
export const fakeTrash = (path: string): Promise<void> => {
  const dir = process.env['TRAMA_E2E_TRASH']
  if (!dir) return Promise.reject(new Error('sin papelera'))
  mkdirSync(dir, { recursive: true })
  renameSync(path, join(dir, basename(path)))
  return Promise.resolve()
}
export const fakeReveal = (path: string): void => note(`carpeta ${path}`)
export const fakeOpen = (url: string): void => note(`abrir ${url}`)

/** Modelo de mentira: un guion de la prueba que habla el mismo protocolo que el auxiliar. Sin él, como una copia sin modelo. */
export const fakeLocalModel = (): LocalModel | null => {
  const [file, script] = [process.env['TRAMA_E2E_NODE'], process.env['TRAMA_E2E_IA']]
  if (!file || !script) return null
  const plan = { weight: 0, launch: () => Promise.resolve({ file, args: [script], env: process.env }) }
  return { name: 'Modelo de prueba', template: 'chatml', engine: new LocalEngine(plan, { threads: 1, freeMemory: () => Number(process.env['TRAMA_E2E_FREE'] ?? 8e9) }) }
}

/** `gh` de mentira: un guion de la prueba. `TRAMA_E2E_GITHUB` dice qué carpeta hace de qué repositorio. */
export const fakeGithub = {
  locate: () => {
    const [file, script, state] = [process.env['TRAMA_E2E_NODE'], process.env['TRAMA_E2E_GH'], process.env['TRAMA_E2E_GITHUB']]
    return file && script && state ? { file, prefix: [script, state] } : null
  },
  slugOf: (url: string): string | null => {
    const map = JSON.parse(process.env['TRAMA_E2E_SLUGS'] ?? '{}') as Record<string, string>
    return map[url] ?? githubSlug(url)
  }
}
/** `az` de mentira. Sin guion, como un equipo que no lo tiene. */
export const fakeAzure = {
  locate: (): AzLocation => {
    const [file, script, state] = [process.env['TRAMA_E2E_NODE'], process.env['TRAMA_E2E_AZ'], process.env['TRAMA_E2E_AZURE']]
    return file && script && state ? { state: 'ready', launcher: { file, prefix: [script, state] } } : { state: 'missing' }
  },
  repoOf: (url: string) => {
    const map = JSON.parse(process.env['TRAMA_E2E_AZURE_REPOS'] ?? '{}') as Record<string, { org: string; project: string; repo: string }>
    return map[url] ?? azureRepo(url)
  }
}
