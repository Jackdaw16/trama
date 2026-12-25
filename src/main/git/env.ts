/**
 * Entorno de los procesos Git. Se conserva lo que el usuario necesita para trabajar (HOME, PATH,
 * agente SSH, gestor de credenciales) y se retira todo lo que redirige a otro repositorio, inyecta
 * configuración o filtra claves de servicios de IA.
 */
const KEEP_GIT = new Set([
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_ASKPASS',
  'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_PROXY_SSL_CAINFO',
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL',
  // Indican qué archivo de configuración usa el Git del propio usuario. No inyectan valores.
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'
])

const AI_SECRET = /^(ANTHROPIC|OPENAI|CLAUDE|GEMINI|GOOGLE_AI|MISTRAL|COHERE|GROQ|XAI|DEEPSEEK|AZURE_OPENAI)(_|$)/i

export interface EnvironmentOptions {
  /** Solo lo cambia el arnés de pruebas. En producción es siempre `https:ssh`. */
  allowProtocol?: string
  platform?: NodeJS.Platform
}

/** Finder y el Dock arrancan las aplicaciones sin las rutas de Homebrew: es lo mismo que añade `brew shellenv` en un terminal. */
const HOMEBREW = ['/opt/homebrew/bin', '/usr/local/bin']

export function buildGitEnv(source: NodeJS.ProcessEnv, options: EnvironmentOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (upper.startsWith('GIT_') && !KEEP_GIT.has(upper)) continue
    if (AI_SECRET.test(upper)) continue
    if (upper === 'LANGUAGE' || upper === 'LC_ALL' || upper === 'LC_MESSAGES') continue
    if (upper === 'ELECTRON_RUN_AS_NODE' || upper === 'NODE_OPTIONS') continue
    env[key] = value
  }
  const mac = (options.platform ?? process.platform) === 'darwin'
  if (mac) {
    // Sin ellas, Git LFS, la firma con GPG y los hooks que llaman a otros programas fallarían solo dentro de Trama.
    const path = (env['PATH'] ?? '').split(':').filter(Boolean)
    env['PATH'] = [...HOMEBREW.filter((dir) => !path.includes(dir)), ...path].join(':')
  }
  // Mensajes en inglés, que es lo que se interpreta. `C.UTF-8` no existe en todos los macOS.
  env['LC_ALL'] = mac ? 'en_US.UTF-8' : 'C.UTF-8'
  env['GIT_TERMINAL_PROMPT'] = '0'
  // `:` es el valor especial de Git para «no abrir ningún editor».
  env['GIT_EDITOR'] = ':'
  env['GIT_SEQUENCE_EDITOR'] = ':'
  env['GIT_ALLOW_PROTOCOL'] = options.allowProtocol ?? 'https:ssh'
  return env
}
