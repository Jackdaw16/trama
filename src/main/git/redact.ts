/** Quita credenciales de URLs y tokens reconocibles de cualquier texto que vaya a mostrarse. */
export function redactSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1•••@')
    .replace(/\b(gh[pousr]_|github_pat_|glpat-|xox[abprs]-|sk-ant-|sk-)[A-Za-z0-9_-]{8,}/g, '$1•••')
    .replace(/((?:authorization|token|password|passwd|secret)\s*[:=]\s*)\S+/gi, '$1•••')
}

/** ¿Lleva una clave dentro? Un nombre de usuario solo, como el `git@` de SSH o la organización de Azure, no lo es. */
export const carriesSecret = (url: string): boolean =>
  /^[a-z][a-z0-9+.-]*:\/\/[^\s/@]*:[^\s/@]+@/i.test(url) || /\b(?:gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]{8,}/.test(url) || /^https?:\/\/[A-Za-z0-9_-]{32,}@/i.test(url)

/** Argumentos cuyo valor es contenido del usuario y no debe aparecer en el registro. */
const PRIVATE_VALUES = new Set(['-m', '--message', '-F'])

/** Representación legible de una orden para el registro local. No es una línea ejecutable. */
export function redactArgs(args: readonly string[]): string {
  const out = ['git']
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (PRIVATE_VALUES.has(arg) && args[i + 1] !== undefined) {
      out.push(arg, args[i + 1] === '-' ? '-' : '«texto»')
      i++
      continue
    }
    if (arg.startsWith('--format=')) {
      out.push('--format=…')
      continue
    }
    const clean = redactSecrets(arg)
    out.push(/[\s"']/.test(clean) ? JSON.stringify(clean) : clean)
  }
  const line = out.join(' ')
  return line.length > 400 ? `${line.slice(0, 399)}…` : line
}

/** Acota y limpia la salida de Git o de un hook antes de mostrarla. */
export function safeDetail(text: string, max = 4000): string | undefined {
  const clean = redactSecrets(text)
    // Secuencias ANSI y caracteres de control, salvo salto de línea y tabulador.
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()
  if (!clean) return undefined
  return clean.length > max ? `${clean.slice(0, max)}\n… (salida recortada)` : clean
}
