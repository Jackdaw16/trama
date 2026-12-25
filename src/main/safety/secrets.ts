/**
 * Detectores heurísticos. Pueden fallar en ambos sentidos: quien los usa debe decirlo y nunca
 * presentarlos como una garantía.
 */
export interface SecretHit { rule: string; label: string }

const SENSITIVE_FILES: [RegExp, string][] = [
  [/(^|\/)\.env(\.(?!example$|sample$|template$|dist$)[^/]*)?$/i, 'archivo de entorno'],
  [/(^|\/)[^/]+\.env$/i, 'archivo de entorno'],
  [/\.(pem|key|pfx|p12|jks|keystore|ppk|kdbx|asc|gpg)$/i, 'clave o almacén de certificados'],
  [/(^|\/)(id_(rsa|dsa|ecdsa|ed25519)[^/]*)$/i, 'clave SSH'],
  [/(^|\/)(\.netrc|_netrc|\.git-credentials|\.pgpass|\.npmrc|\.pypirc|\.htpasswd)$/i, 'archivo de credenciales'],
  [/(^|\/)(credentials?|secrets?)(\.(json|ya?ml|toml|ini|xml|txt|properties))?$/i, 'archivo de credenciales'],
  [/(^|\/)(\.aws|\.ssh|\.gnupg|\.kube|\.docker)\//i, 'carpeta de credenciales'],
  [/(^|\/)service[-_]?account[^/]*\.json$/i, 'cuenta de servicio'],
  [/(^|\/)[^/]+\.tfstate(\.backup)?$/i, 'estado de Terraform'],
  [/(^|\/)(appsettings\.(local|secrets?)\.json|local\.settings\.json)$/i, 'configuración local con secretos']
]

const TOKENS: [RegExp, string, string][] = [
  [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/, 'private-key', 'clave privada'],
  [/\bAKIA[0-9A-Z]{16}\b|\bASIA[0-9A-Z]{16}\b/, 'aws-key', 'clave de AWS'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/, 'github-token', 'token de GitHub'],
  [/\bglpat-[A-Za-z0-9_-]{18,}\b/, 'gitlab-token', 'token de GitLab'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, 'slack-token', 'token de Slack'],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}\b|\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/, 'ai-key', 'clave de un servicio de IA'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'google-key', 'clave de Google'],
  [/\b[rs]k_live_[0-9a-zA-Z]{16,}\b/, 'stripe-key', 'clave de Stripe'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'npm-token', 'token de npm'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/, 'jwt', 'token JWT'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"$%{<]{3,}@[^\s/'"]+/i, 'url-password', 'dirección con contraseña'],
  [/\b(?:AccountKey|SharedAccessKey)=[A-Za-z0-9+/=]{20,}/, 'azure-key', 'clave de Azure']
]

const ASSIGNMENT = /(?:^|[^A-Za-z0-9])["']?([A-Za-z0-9_.-]*(?:password|passwd|contrase(?:ñ|n)a|secret|token|api[-_]?key|private[-_]?key|access[-_]?key|client[-_]?secret|connection[-_]?string)[A-Za-z0-9_.-]*)["']?\s*(?::=|=>|[:=])\s*(["'`]?)([^\s"'`,;]{6,})\2/i
/** Valores que son una referencia o un marcador, no un secreto. */
const PLACEHOLDER = /^(?:\$|%|\{|<|\*+$|x+$|\.+$|process\.env|os\.environ|System\.getenv|env\(|getenv|import\.meta|null|undefined|true|false|none|string|number|boolean|required|optional|changeme|example|your[-_]|tu[-_]|dummy|placeholder|test$)/i

export function sensitivePath(path: string): string | null {
  const normalized = path.replace(/\\/g, '/')
  return SENSITIVE_FILES.find(([re]) => re.test(normalized))?.[1] ?? null
}

export function findSecret(line: string): SecretHit | null {
  for (const [re, rule, label] of TOKENS) if (re.test(line)) return { rule, label }
  const match = ASSIGNMENT.exec(line)
  if (match) {
    const quoted = match[2] !== ''
    const value = match[3]!
    if (!PLACEHOLDER.test(value) && !/[()[\]]/.test(value) && (quoted || (/\d/.test(value) && /[A-Za-z]/.test(value) && value.length >= 8)))
      return { rule: 'assignment', label: `posible secreto en «${match[1]!.slice(0, 40)}»` }
  }
  return null
}
