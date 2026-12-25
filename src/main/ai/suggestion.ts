import { AppError } from '../git/app-error'
import { findSecret } from '../safety/secrets'

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069]/

export const badResponse = (why: string): AppError => new AppError('AI_BAD_RESPONSE', `La respuesta del modelo no es válida: ${why}. Tu mensaje no ha cambiado.`)

/** Lo que tiene que cumplir cualquier propuesta, venga del modelo que venga. Una dudosa se rechaza; no se intenta arreglar. */
export function checkSuggestion(raw: { subject: string; body: string }): { subject: string; body: string } {
  const subject = raw.subject.trim()
  const body = raw.body.replace(/\r\n/g, '\n').trim()
  if (subject === '') throw badResponse('el asunto está vacío')
  if (/[\r\n]/.test(subject)) throw badResponse('el asunto ocupa varias líneas')
  if (subject.length > 200 || body.length > 8000) throw badResponse('es demasiado larga')
  if (CONTROL.test(subject) || CONTROL.test(body)) throw badResponse('contiene caracteres de control')
  if ([subject, ...body.split('\n')].some((line) => findSecret(line) !== null)) throw badResponse('parece contener una credencial')
  return { subject, body }
}
