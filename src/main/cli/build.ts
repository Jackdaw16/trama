import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { BisectTest } from '../../shared/types'
import { AppError } from '../git/app-error'
import type { Launcher } from './run'

/**
 * Ejecutar las pruebas de un proyecto de Maven o de .NET. Es código del repositorio: solo se lanza con una orden que se ha enseñado
 * entera y que alguien ha aprobado. La orden no se escribe: se compone con lo elegido, y lo elegido solo admite caracteres sin
 * significado para ningún intérprete.
 */
const SAFE = /^[\w.$*#,+-]*$/
export interface BuildCommand { launcher: Launcher; args: string[]; shown: string; missing: string | null }

export function findTool(name: 'mvn' | 'dotnet', env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | null {
  const windows = platform === 'win32'
  const names = windows ? (name === 'mvn' ? ['mvn.cmd', 'mvn.exe'] : ['dotnet.exe']) : [name]
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? ''
  const homes = name === 'mvn' ? [env['MAVEN_HOME'], env['M2_HOME']].flatMap((h) => (h ? [join(h, 'bin')] : [])) : [env['DOTNET_ROOT'] ?? '']
  for (const dir of [...path.split(windows ? ';' : delimiter), ...homes].map((d) => d.replace(/^"|"$/g, '')).filter(Boolean))
    for (const file of names) {
      const at = join(dir, file)
      if (!existsSync(at)) continue
      try { accessSync(at, windows ? constants.F_OK : constants.X_OK); return at } catch { /* no se puede ejecutar */ }
    }
  return null
}

export function buildCommand(test: BisectTest, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): BuildCommand {
  const filter = test.filter.trim()
  if (!SAFE.test(filter) || filter.startsWith('-')) throw new AppError('BAD_REQUEST', 'El filtro solo admite nombres de pruebas: letras, números y los signos . $ * # , + -')
  const tool = test.tool === 'maven' ? 'mvn' : 'dotnet'
  const args = test.tool === 'maven'
    ? ['-B', '-ntp', 'test', ...(filter ? [`-Dtest=${filter}`, '-Dsurefire.failIfNoSpecifiedTests=false'] : [])]
    : ['test', '--nologo', ...(filter ? ['--filter', filter] : [])]
  const shown = [tool, ...args].join(' ')
  const file = findTool(tool, env, platform)
  if (!file) return { launcher: { file: tool }, args, shown, missing: `${test.tool === 'maven' ? 'Maven (mvn)' : '.NET (dotnet)'} no está en este equipo, o Trama no lo encuentra en el PATH.` }
  // Un `.cmd` solo lo ejecuta cmd.exe. Nada de lo que recibe puede llevar comillas ni signos suyos.
  if (/\.cmd$/i.test(file)) {
    if (/["%&|<>^]/.test(file)) return { launcher: { file }, args, shown, missing: 'La carpeta donde está Maven lleva signos que cmd.exe interpreta. Trama no lo lanza.' }
    return { launcher: { file: env['ComSpec'] ?? 'C:\\Windows\\System32\\cmd.exe', verbatim: true }, args: ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`], shown, missing: null }
  }
  return { launcher: { file }, args, shown, missing: null }
}

export interface TestVerdict { verdict: 'good' | 'bad' | 'skip' | 'stop'; reason: string }
const some = (text: string, ...list: RegExp[]): boolean => list.some((r) => r.test(text))
/**
 * Qué significa que la orden haya acabado así. Un fallo de las pruebas es una regresión; que no compile es una revisión que no se puede
 * comprobar; que falte una dependencia o el SDK es un problema de este equipo y no dice nada del código. Si no se reconoce, no se adivina.
 */
export function readVerdict(tool: BisectTest['tool'], code: number, output: string, filtered: boolean): TestVerdict {
  const runs = [...output.matchAll(/Tests run: *(\d+), *Failures: *(\d+), *Errors: *(\d+)/g)]
  const ran = Math.max(0, ...runs.map((m) => Number(m[1])))
  if (code === 0) {
    if (filtered && (tool === 'maven' ? ran === 0 : some(output, /No test matches the given testcase filter/i))) return { verdict: 'skip', reason: 'Aquí no existe ninguna prueba con ese nombre.' }
    if (tool === 'maven' && ran === 0) return { verdict: 'skip', reason: 'No se ha ejecutado ninguna prueba.' }
    return { verdict: 'good', reason: 'Las pruebas pasan.' }
  }
  if (some(output, /Could not (?:resolve|transfer|find) (?:artifact|dependencies)/i, /could not be resolved/i, /Name or service not known|UnknownHostException|Connection (?:refused|timed out)/i, /JAVA_HOME/i, /No compiler is provided/i, /release version \d+ not supported|invalid target release/i,
    /\bNU(?:1301|1100|1101|1102)\b/, /Unable to load the service index/i, /(?:compatible )?\.NET SDK (?:was not|could not be) found|NETSDK1045/i, /No space left on device|OutOfMemoryError/i))
    return { verdict: 'stop', reason: 'El problema es de este equipo, no del código: faltan dependencias, red, memoria o la versión adecuada del SDK.' }
  if (some(output, /COMPILATION ERROR/, /Failed to execute goal [^\n]*compiler/i, /error CS\d+/, /\berror MSB\d+/, /Non-parseable POM|Non-resolvable parent POM|The build could not read/i)) return { verdict: 'skip', reason: 'Esta versión no compila, así que no se puede comprobar.' }
  if (some(output, /There are test failures/i, /Failed!\s+- Failed: *[1-9]/, /Test Run Failed/i) || runs.some((m) => Number(m[2]) + Number(m[3]) > 0)) return { verdict: 'bad', reason: 'Alguna prueba falla.' }
  if (some(output, /No tests (?:were executed|matching pattern)/i, /MSB1003|MSB1009/, /there is no POM in this directory/i)) return { verdict: 'skip', reason: 'En esta versión no existe el proyecto o la prueba.' }
  return { verdict: 'stop', reason: `La orden ha terminado con el código ${code} y no se reconoce por qué. Mira la salida y decide tú.` }
}
