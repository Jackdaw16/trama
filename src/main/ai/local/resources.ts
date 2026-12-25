import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Plan } from './engine'
import type { Template } from './prompt'

/** Ficha que `npm run ia:preparar` deja junto al modelo. */
const card = z.object({
  name: z.string().min(1).max(80), template: z.enum(['chatml', 'chatml-no-think', 'granite']), context: z.number().int().min(512).max(32_768), file: z.string().regex(/^[\w.-]+\.gguf$/)
})
export interface LocalResources { name: string; template: Template; plan: Plan }

/** El modelo y su auxiliar viajan con Trama, fuera del ASAR. Null si esta copia no los lleva. */
export function findResources(dir: string, platform = process.platform, arch = process.arch): LocalResources | null {
  const suffix = platform === 'win32' ? '.exe' : ''
  const base = join(dir, `trama-ia${suffix}`)
  try {
    const { name, template, context, file } = card.parse(JSON.parse(readFileSync(join(dir, 'ia.json'), 'utf8')))
    const model = join(dir, file)
    const weight = statSync(model).size
    if (!statSync(base).isFile()) return null
    let chosen: Promise<string> | null = null
    // En x64 hay dos variantes. La básica arranca en cualquier procesador y dice si este admite la rápida.
    const pick = async (): Promise<string> => {
      if (arch !== 'x64') return base
      const { stdout } = await promisify(execFile)(base, ['--nivel'], { timeout: 10_000, windowsHide: true, env: environment(platform) })
      const fast = join(dir, `trama-ia-avx2${suffix}`)
      return stdout.trim() === 'avx2' && statSync(fast, { throwIfNoEntry: false })?.isFile() ? fast : base
    }
    return {
      name, template,
      plan: {
        weight,
        launch: async ({ threads, repack }) => ({
          file: await (chosen ??= pick()), env: environment(platform), cwd: dir,
          args: ['--modelo', model, '--contexto', String(context), '--hilos', String(threads), ...(repack ? ['--reordenar'] : [])]
        })
      }
    }
  } catch {
    return null
  }
}
/** Solo lo que el sistema necesita para arrancar un proceso: ni claves, ni proxys, ni rutas de la sesión. */
const environment = (platform: string): NodeJS.ProcessEnv => (platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] } : { LC_ALL: 'C' })
