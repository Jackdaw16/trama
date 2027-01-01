import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildCommand, readVerdict } from '../../src/main/cli/build'

const MAVEN = (run: string): string => `[INFO] Results:\n[INFO]\n[INFO] ${run}\n[INFO] BUILD`
describe('qué significa cómo ha acabado la orden', () => {
  const cases: [string, 'maven' | 'dotnet', number, string, string][] = [
    ['pasan', 'maven', 0, MAVEN('Tests run: 3, Failures: 0, Errors: 0, Skipped: 0'), 'good'],
    ['ninguna con ese nombre', 'maven', 0, '[INFO] No tests to run.\n[INFO] BUILD SUCCESS', 'skip'],
    ['una falla', 'maven', 1, '[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 0\n[ERROR] There are test failures.', 'bad'],
    ['no compila', 'maven', 1, '[ERROR] COMPILATION ERROR :\n[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.13.0:compile', 'skip'],
    // Salida real de Maven 3.9 sin red.
    ['sin red', 'maven', 1, '[ERROR] Plugin org.apache.maven.plugins:maven-resources-plugin:3.3.1 or one of its dependencies could not be resolved:\n[ERROR] \tCould not transfer artifact org.apache.maven.plugins:maven-resources-plugin:pom:3.3.1 from/to central: repo.maven.apache.org: Name or service not known', 'stop'],
    ['JDK que no vale', 'maven', 1, '[ERROR] Failed to execute goal maven-compiler-plugin:3.13.0:compile: Fatal error compiling: error: release version 21 not supported', 'stop'],
    ['algo desconocido', 'maven', 1, '[ERROR] Algo raro', 'stop'],
    ['pasan', 'dotnet', 0, 'Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5', 'good'],
    ['una falla', 'dotnet', 1, 'Failed!  - Failed:     1, Passed:     4, Skipped:     0, Total:     5', 'bad'],
    ['no compila', 'dotnet', 1, "Precio.cs(3,5): error CS1002: ; expected [/x/Precio.csproj]\nBuild FAILED.", 'skip'],
    ['sin el SDK', 'dotnet', 145, 'A compatible .NET SDK was not found.\nRequested SDK version: 10.0.100', 'stop'],
    ['sin red', 'dotnet', 1, 'error NU1301: Unable to load the service index for source https://api.nuget.org/v3/index.json.', 'stop'],
    ['filtro sin pruebas', 'dotnet', 0, 'No test matches the given testcase filter `Nada` in /x.dll', 'skip']
  ]
  for (const [name, tool, code, output, verdict] of cases) it(`${tool}: ${name} → ${verdict}`, () => { expect(readVerdict(tool, code, output, true).verdict).toBe(verdict) })
})

describe('la orden que se lanza', () => {
  let dir: string
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'trama-orden-')); for (const n of ['mvn', 'mvn.cmd', 'dotnet', 'dotnet.exe']) { writeFileSync(join(dir, n), ''); chmodSync(join(dir, n), 0o755) } })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  it('en Windows, `mvn.cmd` va por cmd.exe con la ruta entrecomillada; `dotnet.exe`, directo', () => {
    const env = { Path: dir, ComSpec: 'C:\\Windows\\System32\\cmd.exe' }; const m = buildCommand({ tool: 'maven', filter: 'PrecioTest#iva*', folder: '' }, env, 'win32'); expect(m.launcher).toEqual({ file: 'C:\\Windows\\System32\\cmd.exe', verbatim: true }); expect(m.args).toEqual(['/d', '/s', '/c', `""${join(dir, 'mvn.cmd')}" -B -ntp test -Dtest=PrecioTest#iva* -Dsurefire.failIfNoSpecifiedTests=false"`]); expect(m.shown).toBe('mvn -B -ntp test -Dtest=PrecioTest#iva* -Dsurefire.failIfNoSpecifiedTests=false')
    expect(buildCommand({ tool: 'dotnet', filter: '', folder: '' }, env, 'win32')).toMatchObject({ launcher: { file: join(dir, 'dotnet.exe') }, args: ['test', '--nologo'], missing: null })
  })
  it('un filtro con signos de intérprete no pasa, y sin la herramienta se dice', () => {
    for (const filter of ['a&calc', 'a|b', '%PATH%', 'a"b', 'a b', '-X', '`x`', '$(x)']) expect(() => buildCommand({ tool: 'maven', filter, folder: '' }, { PATH: dir })).toThrow('solo admite nombres'); expect(buildCommand({ tool: 'maven', filter: '', folder: '' }, { PATH: join(dir, 'nada') }).missing).toContain('no está en este equipo')
  })
})
