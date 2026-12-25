// Hace de auxiliar de IA: mismo protocolo por la entrada y la salida, sin modelo. Contesta con lo que lee, para que una prueba
// note si le ha llegado algo que no tocaba. TRAMA_IA_GUION cambia cómo se porta; TRAMA_IA_REGISTRO anota lo recibido.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { clearTimeout, setTimeout } from 'node:timers'

const script = process.env.TRAMA_IA_GUION ?? ''
const delay = Number(process.env.TRAMA_E2E_AI_DELAY ?? process.env.TRAMA_IA_DEMORA ?? 0)
const note = (what) => { if (process.env.TRAMA_IA_REGISTRO) appendFileSync(process.env.TRAMA_IA_REGISTRO, `${JSON.stringify(what)}\n`) }
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const memory = { peak: 1, anon: 1 }
const running = new Map()

note({ event: 'start', pid: process.pid, args: process.argv.slice(2) })
if (script === 'no-arranca') process.exit(1)
if (script !== 'carga-eterna') send({ event: 'ready', level: 'base', context: 2048, threads: 1, loadMs: 1, memory })

/** Una respuesta creíble hecha solo con el texto recibido. */
function answer(user, english) {
  if (process.env.TRAMA_IA_RESPUESTA) return process.env.TRAMA_IA_RESPUESTA
  const [from] = /^-.*?(\d+)/m.exec(user.split(/^(?:Cambios|Changes):$/m)[1] ?? '')?.slice(1) ?? []
  const [to] = /^\+.*?(\d+)/m.exec(user.split(/^(?:Cambios|Changes):$/m)[1] ?? '')?.slice(1) ?? []
  const commits = /^Commits:\n((?:- .*\n)+)/m.exec(user)?.[1].trim().split('\n')
  if (commits) return `${commits.at(-1).slice(2).replace(/^\w+: /, '').replace(/^./, (c) => c.toUpperCase())}\n\n${commits.map((c) => `- ${c.slice(2).replace(/^\w+: /, '')}`).join('\n')}\n`
  const file = /^- (\S+) \(/m.exec(user)?.[1] ?? 'archivo'
  return from && to ? (english ? `fix: change the price from ${from} to ${to}` : `fix: ajusta el precio de ${from} a ${to}`) : english ? `feat: add ${file}` : `feat: añade ${file}`
}

const input = createInterface({ input: process.stdin })
input.on('close', () => { note({ event: 'end' }); process.exit(0) })
input.on('line', (line) => {
  const message = JSON.parse(line)
  note(message)
  if (script === 'no-termina' && message.op === 'cancel') return
  if (message.op === 'cancel') { const timer = running.get(message.id); if (timer) { clearTimeout(timer); running.delete(message.id); send({ id: message.id, stop: 'cancelled' }) } return }
  // Unos cuatro caracteres por token, como en la realidad.
  if (message.op === 'count') { send({ id: message.id, tokens: message.texts.map((t) => Math.ceil(t.length / 4)) }); return }
  if (script === 'muere') process.exit(139)
  if (script === 'basura') { process.stdout.write('esto no es JSON\n'); return }
  if (script === 'colgado') return
  const user = message.content.filter((s) => !s.special).map((s) => s.text).join('')
  const english = message.prefix.some((s) => s.text.startsWith('You write'))
  send({ id: message.id, event: 'output', tokens: 1 })
  running.set(message.id, setTimeout(() => {
    running.delete(message.id)
    const text = answer(user, english)
    send({ id: message.id, text, stop: script === 'cortado' ? 'length' : 'end', promptTokens: 100, cachedTokens: 0, outputTokens: 10, promptMs: 1, outputMs: 1, memory })
  }, script === 'no-termina' ? 600_000 : delay))
})
