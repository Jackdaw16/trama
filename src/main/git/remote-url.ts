import { AppError } from './app-error'

export type Transport = 'https' | 'ssh' | 'local' | 'other'
export interface ParsedUrl { transport: Transport; host: string; display: string }

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/
const USER = /^(?!-)[A-Za-z0-9._+-]{1,100}$/

/** Transporte efectivo de una URL ya configurada en el repositorio. */
export function transportOf(url: string): Transport {
  if (/^https:\/\//i.test(url)) return 'https'
  if (/^ssh:\/\//i.test(url)) return 'ssh'
  if (/^file:\/\//i.test(url) || /^[/\\.~]/.test(url) || /^[A-Za-z]:/.test(url)) return 'local'
  if (/^[^\s:/\\]+:(?!:)/.test(url) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return 'ssh'
  return 'other'
}

/** Valida una URL escrita por el usuario para clonar. */
export function parseCloneUrl(input: string): ParsedUrl {
  const url = input.trim()
  const invalid = (why: string): AppError => new AppError('INVALID_URL', why)
  if (url === '') throw invalid('Escribe la dirección del repositorio.')
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(url)) throw invalid('La dirección no puede contener espacios ni caracteres de control.')
  if (url.startsWith('-')) throw invalid('La dirección no puede empezar por un guion.')
  if (url.includes('::')) throw invalid('Trama no usa ayudantes de transporte externos. Usa HTTPS o SSH.')

  if (/^https:\/\//i.test(url)) {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw invalid('La dirección HTTPS no es válida.')
    }
    if (parsed.password) throw invalid('Quita la contraseña o el token de la dirección. Git usará tu gestor de credenciales.')
    if (parsed.username) {
      // Azure DevOps copia las direcciones como https://organización@dev.azure.com/organización/…
      const organization = parsed.pathname.split('/')[1]
      const azure = parsed.hostname === 'dev.azure.com' && parsed.username === organization
      if (!azure) throw invalid('Quita el usuario de la dirección. Git usará tu gestor de credenciales.')
    }
    if (parsed.search || parsed.hash) throw invalid('Quita los parámetros de la dirección.')
    if (!HOST.test(parsed.hostname)) throw invalid('El servidor no es válido.')
    if (parsed.pathname.length < 2) throw invalid('Falta la ruta del repositorio.')
    return { transport: 'https', host: parsed.host, display: url }
  }
  if (/^ssh:\/\//i.test(url)) {
    const match = /^ssh:\/\/(?:([^@/]*)@)?([^:/@]+)(?::(\d{1,5}))?\/(.+)$/i.exec(url)
    if (!match || !HOST.test(match[2]!) || (match[1] !== undefined && !USER.test(match[1]))) throw invalid('La dirección SSH no es válida.')
    return { transport: 'ssh', host: match[3] ? `${match[2]}:${match[3]}` : match[2]!, display: url }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) throw invalid('Trama clona por HTTPS o SSH. Ese protocolo no está admitido.')
  const scp = /^(?:([^@\s:/]+)@)?([^:/@\s]+):(?!\/\/)(.+)$/.exec(url)
  if (scp) {
    if (scp[2]!.length === 1) throw invalid('Parece una carpeta local. Ábrela con «Abrir» en lugar de clonarla.')
    if (!HOST.test(scp[2]!) || (scp[1] !== undefined && !USER.test(scp[1])) || scp[3]!.startsWith('-')) throw invalid('La dirección SSH no es válida.')
    return { transport: 'ssh', host: scp[2]!, display: url }
  }
  throw invalid('Escribe una dirección HTTPS (https://…) o SSH (git@servidor:grupo/repo.git).')
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i

/** Nombre de carpeta que Windows puede crear. Se aplica en todas las plataformas. */
export function validateFolderName(name: string): void {
  const invalid = (why: string): AppError => new AppError('INVALID_FOLDER', why)
  if (name === '' || name === '.' || name === '..') throw invalid('Escribe un nombre para la carpeta.')
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) throw invalid('El nombre contiene un carácter que Windows no admite: < > : " / \\ | ? *')
  if (/[. ]$/.test(name) || name.startsWith(' ')) throw invalid('El nombre no puede empezar por espacio ni terminar en punto o espacio.')
  if (RESERVED.test(name)) throw invalid('Windows reserva ese nombre.')
  if (name.startsWith('-')) throw invalid('El nombre no puede empezar por un guion.')
  if (name.toLowerCase() === '.git') throw invalid('Ese nombre está reservado por Git.')
  if (name.length > 120) throw invalid('El nombre es demasiado largo.')
}

export function folderFromUrl(url: string): string {
  const last = url.trim().replace(/[/\\]+$/, '').split(/[/\\:]/).at(-1) ?? ''
  return decodeURIComponentSafe(last).replace(/\.git$/i, '').replace(/[<>:"|?*]/g, '-')
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
