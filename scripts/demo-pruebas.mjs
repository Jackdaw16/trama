// Repositorios inventados para la batería de docs/PRUEBAS-MANUALES.md. Solo crea una carpeta temporal nueva y dice cuál es.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const base = mkdtempSync(join(tmpdir(), 'trama-pruebas-'))
const env = { ...process.env }
for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k]
Object.assign(env, { HOME: base, USERPROFILE: base, XDG_CONFIG_HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base, 'vacia.config'), GIT_TERMINAL_PROMPT: '0' })
writeFileSync(env.GIT_CONFIG_GLOBAL, '')
let clock = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 12
let dir = ''
const git = (...args) => { const date = `${clock} +0000`; return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }) }
const put = (file, text) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text) }
const save = (message, files = {}, body) => { clock += 7200; for (const [f, t] of Object.entries(files)) if (t === null) rmSync(join(dir, f)); else put(f, t); git('add', '-A'); git('commit', '-qm', message, ...(body ? ['-m', body] : [])) }
const init = (name) => { dir = join(base, name); mkdirSync(dir); git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Prueba'); git('config', 'user.email', 'prueba@example.invalid'); git('config', 'core.autocrlf', 'false') }
const lines = (n, f) => `${Array.from({ length: n }, (_, i) => f(i + 1)).join('\n')}\n`

// ── tienda: casi todo ──────────────────────────────────────────────────────
init('tienda')
const price = (iva, extra = '') => `export const iva = ${iva}\n\nexport function total(base) {\n  return base * (1 + iva / 100)\n}\n${extra}`
save('feat: crea la tienda', { 'LEEME.md': '# Tienda\n', '.gitignore': '.env\nnode_modules/\n', 'api/precio.js': price(21), 'api/envio.js': lines(30, (n) => `export const tramo${n} = ${n * 10}`), 'web/index.html': '<h1>Tienda</h1>\n', 'web/estilos.css': 'h1 {\ncolor: gray\n}\n', 'docs/uso.md': 'Cómo se usa.\n' })
save('feat(envio): calcula el envío por tramos', { 'api/calculo.js': 'export const envio = (kg) => kg * 2\n' })
git('tag', '-a', 'v1.0.0', '-m', 'Primera versión')
save('refactor: mueve el cálculo del envío', { 'api/calculo.js': null, 'api/envio/calculo.js': 'export const envio = (kg) => kg * 2\n' })
save('fix(precio): aplica el IVA reducido a los libros', { 'api/precio.js': price(21, '\nexport const reducido = 4\n') }, 'Cierra #12.')
save('feat(web)!: cambia la dirección de la ficha', { 'web/ficha.html': '<h2>Ficha</h2>\n' }, 'BREAKING CHANGE: /producto pasa a ser /ficha')
git('tag', '-a', 'v1.1.0', '-m', 'Segunda versión')
// Integrada con squash: los commits son otros.
git('switch', '-qc', 'feat/integrada-con-squash'); save('wip 1', { 'web/pie.html': '<footer>\n' }); save('wip 2', { 'web/pie.html': '<footer>Tienda</footer>\n' })
git('switch', '-q', 'main'); git('merge', '--squash', 'feat/integrada-con-squash'); save('feat(web): añade el pie')
git('switch', '-qc', 'feat/ya-fusionada'); save('docs: aclara el uso', { 'docs/uso.md': 'Cómo se usa, paso a paso.\n' }); git('switch', '-q', 'main'); clock += 7200; git('merge', '-q', '--no-ff', '-m', 'Integra la aclaración', 'feat/ya-fusionada')
// Chocan en la misma línea, en importaciones y en dos partes distintas de una línea.
const sale = (imports, rate, call) => `${imports.join('\n')}\n\n${lines(8, (n) => `// importado ${n}`)}\nexport const descuento = ${rate}\n${lines(8, (n) => `// separador ${n}`)}\n${call}\n`
save('feat: añade las ofertas', { 'api/oferta.js': sale(["import { total } from './precio.js'"], 10, 'aplicar(base, tasa, redondeo)') })
git('switch', '-qc', 'choca-a'); save('feat: sube el descuento', { 'api/oferta.js': sale(["import { total } from './precio.js'", "import { envio } from './envio/calculo.js'"], 15, 'aplicar(importe, tasa, redondeo)') })
git('switch', '-qc', 'choca-b', 'main'); save('feat: descuento de verano', { 'api/oferta.js': sale(["import { total } from './precio.js'", "import { reducido } from './precio.js'"], 20, 'aplicar(base, tasa, decimales)') })
// Commits propios, desordenados a propósito.
git('switch', '-qc', 'feat/carrito', 'main')
save('añade el carrito', { 'api/carrito.js': 'export const carrito = []\n' }); save('wip', { 'api/carrito.js': 'export const carrito = []\nexport const anadir = (x) => carrito.push(x)\n' })
save('página del carrito y léeme', { 'web/carrito.html': '<h2>Carrito</h2>\n', 'LEEME.md': '# Tienda\n\nCon carrito.\n' }); save('arregla una errata del carrito', { 'web/carrito.html': '<h2>Tu carrito</h2>\n' }); save('vacía el carrito', { 'api/vaciar.js': 'export const vaciar = (c) => { c.length = 0 }\n' })
// Cambios sin confirmar que no tienen que ver entre sí, y un archivo que Git ignora.
git('switch', '-q', 'feat/carrito')
put('api/precio.js', price(21, '\nexport const reducido = 4\nexport const superreducido = 2\n')); put('api/precio.test.js', "import { superreducido } from './precio.js'\n"); put('docs/uso.md', 'Cómo se usa, paso a paso y con dibujos.\n'); put('web/estilos.css', 'h1 {\n  color: gray\n}\n'); put('web/.env', 'CLAVE=solo-existe-aqui\n')

// ── regresion-maven y regresion-dotnet: desde el commit 9 el precio está mal, y el 7, que es el primero que se prueba, no compila ─
const steps = ['crea el cálculo', 'nombra el redondeo', 'explica el cálculo', 'añade el margen', 'ordena los métodos', 'añade otra tasa', 'empieza el cambio de tipos', 'termina el cambio de tipos', 'simplifica la fórmula', 'explica la fórmula', 'añade el envío', 'renombra el envío', 'limpia los comentarios', 'prepara la versión']
init('regresion-maven')
const java = (n) => `package tienda;\n\n/** Paso ${n}. */\npublic class Precio {\n  public static double total(double base) { return base * ${n >= 9 ? '1.12' : '1.21'}; }\n${n === 7 ? '  esto no compila\n' : ''}}\n`
put('.gitignore', 'target/\n'); put('src/test/java/tienda/PrecioTest.java', 'package tienda;\n\nimport static org.junit.jupiter.api.Assertions.assertEquals;\nimport org.junit.jupiter.api.Test;\n\nclass PrecioTest {\n  @Test void conIva() { assertEquals(121, Precio.total(100), 0.001); }\n}\n')
put('pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion><groupId>prueba</groupId><artifactId>tienda</artifactId><version>1</version>
  <properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
  <dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.4</version><scope>test</scope></dependency></dependencies>
  <build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><version>3.5.2</version></plugin></plugins></build>
</project>
`)
steps.forEach((s, i) => save(s, { 'src/main/java/tienda/Precio.java': java(i + 1) }))
init('regresion-dotnet')
const cs = (n) => `namespace Tienda;\n\n/// <summary>Paso ${n}.</summary>\npublic static class Precio\n{\n    public static decimal Total(decimal b) => b * ${n >= 9 ? '1.12m' : '1.21m'};\n${n === 7 ? '    esto no compila\n' : ''}}\n`
put('.gitignore', 'bin/\nobj/\n'); put('PrecioTests.cs', 'using Xunit;\n\nnamespace Tienda;\n\npublic class PrecioTests\n{\n    [Fact]\n    public void ConIva() => Assert.Equal(121m, Precio.Total(100m));\n}\n')
put('Tienda.csproj', `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework><RollForward>Major</RollForward><Nullable>enable</Nullable><IsPackable>false</IsPackable></PropertyGroup>
  <ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" /><PackageReference Include="xunit" Version="2.9.2" /><PackageReference Include="xunit.runner.visualstudio" Version="2.8.2" /></ItemGroup>
</Project>
`)
steps.forEach((s, i) => save(s, { 'Precio.cs': cs(i + 1) }))
rmSync(env.GIT_CONFIG_GLOBAL)
console.log(base)
