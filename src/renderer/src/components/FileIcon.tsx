import { Braces, Container, Database, FileCode2, FileImage, FileLock2, FileText, FileType2, FlaskConical, Hash, Settings2, SquareTerminal, type LucideIcon } from 'lucide-react'

/** El icono dice qué clase de archivo es; el color se reserva para el estado de Git. */
const RULES: [RegExp, LucideIcon][] = [
  [/\.(test|spec)\.\w+$|(^|\/)(__tests__|tests?)\/.*\.\w+$/i, FlaskConical],
  [/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.lock|poetry\.lock|packages\.lock\.json)$/i, FileLock2],
  [/(^|\/)(dockerfile|docker-compose[^/]*|containerfile)$/i, Container],
  [/\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i, FileImage],
  [/\.(css|scss|less)$/i, Hash],
  [/\.(json|jsonc|xml|xsd|csproj|sln)$/i, Braces],
  [/\.(sql|db|sqlite)$/i, Database],
  [/\.(sh|bash|zsh|ps1|bat|cmd)$/i, SquareTerminal],
  [/\.(ya?ml|toml|ini|env|properties|conf|config)$|(^|\/)\.[^/.]+(rc|ignore|attributes|config)?$/i, Settings2],
  [/\.(ttf|otf|woff2?)$/i, FileType2],
  [/\.(m?[jt]sx?|java|kt|cs|py|go|rs|rb|php|c|h|cc|cpp|hpp|swift|scala|vue|svelte|html?|razor)$/i, FileCode2]
]
export function FileIcon({ path, size = 14 }: { path: string; size?: number }) {
  const Icon = RULES.find(([re]) => re.test(path))?.[1] ?? FileText
  return <Icon size={size} strokeWidth={1.75} className="shrink-0 text-fg-3" aria-hidden />
}
