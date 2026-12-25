import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const base = mkdtempSync(join(tmpdir(), 'trama-'))
const dir = join(base, 'demo con espacios')
mkdirSync(dir)
const env = { ...process.env }
for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k]
Object.assign(env, { HOME: base, USERPROFILE: base, XDG_CONFIG_HOME: base,
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base,'empty.config'),
  GIT_TERMINAL_PROMPT:'0' })
writeFileSync(env.GIT_CONFIG_GLOBAL, '')
const git = (...args) => execFileSync('git', args, {cwd: dir, env, encoding:'utf8'})
const put = (file, s) => writeFileSync(join(dir,file), s)
const save = msg => { git('add','-A'); git('commit','-m',msg) }
git('init','-q','-b','main')
git('config','user.name','Demo')
git('config','user.email','demo@example.invalid')
put('README.md','# Demo\n')
put('price.ts','export const price = 1\n')
save('chore: inicia el catálogo')
git('tag','-a','v0.1','-m','Base')
git('switch','-q','-c','feat/tax')
put('tax.ts','export const tax = 0.07\n')
save('feat: añade el impuesto')
git('switch','-q','main')
put('README.md','# Demo de precios\n')
save('docs: aclara el ejemplo')
git('merge','-q','--no-ff','feat/tax','-m','Integra el impuesto')
git('init','-q','--bare','-b','main',join(base,'origin.git'))
git('remote','add','origin',join(base,'origin.git'))
git('push','-q','-u','origin','main')
git('mv','README.md','Guía rápida.md')
put('price.ts','export const price = 2\n')
git('add','--','price.ts')
put('price.ts','export const price = 3\n')
put('-nota [1].txt','sin preparar\n')
put('sample.bin',Buffer.from([0,1,2]))
console.log(dir,git('status','--short','--branch'))
