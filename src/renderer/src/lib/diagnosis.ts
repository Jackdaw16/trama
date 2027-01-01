import type { ErrorInfo } from '../../../shared/errors'
import type { RepoSnapshot } from '../../../shared/types'
import type { TabDialog } from '@/state/store'
import { plural } from './utils'

/**
 * Qué significa un fallo, qué lo demuestra en este repositorio y qué se puede hacer. Sale de reglas: funciona sin conexión y sin
 * modelo. Las salidas abren diálogos de Trama, que vuelven a mirarlo todo; ninguna fuerza nada.
 */
export interface Way { text: string; label?: string; open?: TabDialog }
export interface Diagnosis { why: string; facts: string[]; ways: Way[] }

const SERVER: [RegExp, string, Way[]][] = [
  [/GH013|push declined due to repository rule|secret scanning|GH009/i, 'GitHub ha encontrado algo que sus reglas no dejan subir: a menudo, una credencial dentro de un commit.', [{ text: 'Lee abajo qué regla es y en qué commit. Si es una credencial, dala por conocida: anúlala donde se creó, aunque no haya llegado a subir.' }, { text: 'Quítala del commit que la lleva y vuelve a publicar.', label: 'Ordenar mis commits…', open: { kind: 'rebase' } }]],
  [/GH001|exceeds GitHub's file size limit|larger than \d+.*MB/i, 'Algún commit lleva un archivo más grande de lo que admite el servidor. Borrarlo en otro commit no basta: el grande sigue en el historial.', [{ text: 'Sácalo del commit que lo añadió.', label: 'Ordenar mis commits…', open: { kind: 'rebase' } }, { text: 'Si tiene que estar en el repositorio, guárdalo con Git LFS.', label: 'Archivos grandes…', open: { kind: 'inside', view: 'lfs' } }]],
  [/TF402455|TF401027|TF401289/i, 'Azure DevOps no deja enviar a esa rama directamente: una directiva exige una pull request, o a tu cuenta le falta ese permiso.', [{ text: 'Publica tu trabajo en otra rama y abre una PR desde ella.', label: 'Crear una rama aquí…', open: { kind: 'branch', start: null, label: null } }]],
  [/commit.*email|author.*not (?:allowed|match)|committer/i, 'El servidor comprueba quién firma los commits, y el autor de alguno no es el que espera.', [{ text: 'Revisa con qué nombre y correo confirmas aquí.', label: 'Identidad…', open: { kind: 'identity' } }]],
  [/pre-receive hook declined|hook declined/i, 'Una comprobación propia del servidor ha dicho que no. Lo que ha escrito suele decir cuál.', []]
]

export function diagnose(info: ErrorInfo, s: RepoSnapshot): Diagnosis {
  const { head, upstream } = s
  const branch = head.kind === 'branch' ? head.branch : null
  const behind = upstream?.behind ?? 0
  const ahead = upstream?.ahead ?? 0
  const facts = [
    branch ? `Estás en ${branch}.` : head.kind === 'detached' ? 'No estás en ninguna rama.' : 'El repositorio no tiene commits.',
    ...(branch ? [upstream ? (upstream.gone ? `Seguía a ${upstream.name}, que ya no existe.` : `Sigue a ${upstream.name}: ${ahead === 0 && behind === 0 ? 'están iguales' : [ahead > 0 && `${plural(ahead, 'commit', 'commits')} por delante`, behind > 0 && `${behind} por detrás`].filter(Boolean).join(' y ')}, según el último Fetch.`) : 'No sigue a ninguna rama remota.'] : []),
    ...(s.counts.paths > 0 ? [`Hay ${plural(s.counts.paths, 'archivo', 'archivos')} sin confirmar${s.counts.conflicts > 0 ? `, ${s.counts.conflicts} en conflicto` : ''}.`] : []), ...(s.blocked ? [s.blocked] : [])
  ]
  const make = (why: string, ...ways: Way[]): Diagnosis => ({ why, facts, ways })
  const log = `${info.message}\n${info.detail ?? ''}`
  const health: Way = { text: 'Comprueba qué puedes leer y escribir en cada remoto.', label: 'Diagnóstico…', open: { kind: 'health' } }
  const sync: Way = { text: 'Trae lo que tiene el servidor, mira qué entra y elige cómo juntarlo con lo tuyo.', label: 'Ver qué entra y qué sale…', open: { kind: 'sync' } }
  switch (info.code) {
    case 'PUSH_REJECTED': case 'DIVERGED': {
      const rule = SERVER.find(([re]) => re.test(log))
      if (rule) return make(rule[1], ...rule[2])
      if (info.code === 'DIVERGED' || behind > 0 || /non-fast-forward|fetch first|stale info|tip of your current branch is behind/i.test(log)) return make(`El servidor tiene commits que este clon no tiene, y los tuyos no van encima de ellos. Aceptar el envío los habría borrado para todos.`, sync, { text: 'Forzar el envío no es una salida: Trama no lo hace nunca.' })
      return make('El servidor ha recibido el envío y lo ha rechazado entero. No ha cambiado nada, ni allí ni aquí.', health)
    }
    case 'BRANCH_PROTECTED': return make('Esa rama solo cambia mediante una pull request. No es un problema de tu cuenta ni de tus commits.', { text: 'Crea una rama con lo que tienes, publícala y abre la PR.', label: 'Crear una rama aquí…', open: { kind: 'branch', start: null, label: null } })
    case 'AUTH_FAILED': return make('El servidor no sabe quién eres: no le llega una credencial, o la que le llega ya no vale. Con SSH es la clave; con HTTPS, lo que tiene guardado el gestor de credenciales.', health, { text: 'Si entras con más de una cuenta, mira a qué dirección apunta el remoto.', label: 'Remotos…', open: { kind: 'remotes' } })
    case 'FORBIDDEN': return make('El servidor te reconoce, pero tu cuenta no tiene permiso. Repetirlo no cambia nada.', { text: 'Comprueba que el remoto es el tuyo y no el original del que salió.', label: 'Remotos…', open: { kind: 'remotes' } }, { text: 'Si es el correcto, pide acceso a quien lo administra.' })
    case 'HOST_KEY': return make('SSH no conoce la clave del servidor, o ha cambiado. Puede ser la primera vez que conectas, o que alguien se haga pasar por él.', { text: 'Compara la huella con la que publica tu proveedor antes de aceptarla en una terminal.' }, health)
    case 'NETWORK': case 'TIMEOUT': return make('No se ha podido hablar con el servidor. Lo que tienes aquí está entero, y todo lo local sigue funcionando sin conexión.', { text: 'Comprueba la red, la VPN y el proxy, y repite.' }, health)
    case 'REPO_NOT_FOUND': return make('Con la cuenta que se está usando, ese repositorio no se ve. Puede que no exista, que haya cambiado de nombre o que sea privado.', { text: 'Revisa la dirección.', label: 'Remotos…', open: { kind: 'remotes' } }, health)
    case 'REMOTE_UNSUPPORTED': case 'INVALID_URL': return make('La dirección del remoto usa un protocolo que Trama no admite, o está mal escrita.', { text: 'Cámbiala por una HTTPS o SSH.', label: 'Remotos…', open: { kind: 'remotes' } })
    case 'HOOK_REJECTED': return make('Un programa que este repositorio ejecuta antes de confirmar ha dicho que no. El commit no se ha creado y lo preparado sigue preparado.', { text: 'Lee abajo lo que ha escrito, arréglalo y vuelve a confirmar. Trama no se salta los hooks.' })
    case 'SIGNING_FAILED': return make('Git está configurado para firmar y el programa que firma no ha podido. No se ha creado ningún commit.', { text: 'Suele faltar la clave en el agente, o que el agente pida la contraseña donde puedas verlo. Prueba a firmar algo desde una terminal.' }, { text: 'Comprueba qué clave usa este repositorio.', label: 'Identidad…', open: { kind: 'identity' } })
    case 'IDENTITY_MISSING': return make('Cada commit lleva nombre y correo, y aquí no hay ninguno configurado.', { text: 'Ponlos para este repositorio.', label: 'Identidad…', open: { kind: 'identity' } })
    case 'INDEX_LOCKED': return make('Otro programa está usando Git en esta carpeta, o se cerró a medias y dejó puesto el bloqueo.', { text: 'Mira de quién es y desde cuándo. Trama no lo borra por ti.', label: 'Diagnóstico…', open: { kind: 'health' } })
    case 'BROKEN_REF': case 'REF_CONFLICT': case 'OBJECTS_MISSING': return make('Hay algo estropeado o incompleto dentro del repositorio, y Git se para antes de empeorarlo.', { text: 'Mira qué es y cómo se arregla.', label: 'Diagnóstico…', open: { kind: 'health' } }, { text: 'Si falta una rama o un commit, búscalo por donde ha pasado.', label: 'Movimientos…', open: { kind: 'moves' } })
    case 'CONFLICTS': return make('Hay archivos que los dos lados han cambiado de forma distinta. Hasta que se decidan, Git no deja seguir.', { text: 'Resuélvelos en Cambios, tramo a tramo. Si prefieres dejarlo, ahí mismo se aborta.' })
    case 'DIRTY_TREE': case 'IGNORED_COLLISION': return make('Lo que has pedido cambiaría archivos que tienen algo sin confirmar, y se perdería.', { text: 'Apártalo en un stash, o confírmalo, y repite.', label: 'Guardar en un stash…', open: { kind: 'stash' } })
    case 'NO_UPSTREAM': case 'UPSTREAM_GONE': return make(info.code === 'NO_UPSTREAM' ? 'Esta rama no sigue a ninguna, así que Git no sabe de dónde traer ni a dónde llevar.' : 'La rama remota que seguía ya no está: suele pasar cuando se fusiona su PR.', ...(head.kind === 'branch' ? [{ text: 'Elige a cuál sigue.', label: 'Rama que sigue…', open: { kind: 'tracking', branch: head.ref } as TabDialog }] : []))
    case 'RESULT_UNKNOWN': return make('Git ha terminado de forma rara y no se puede asegurar cómo ha quedado. Trama no lo repite, porque podría hacerlo dos veces.', { text: 'Mira lo último que consta antes de repetir nada.', label: 'Historial de operaciones…', open: { kind: 'operations' } })
    case 'PERMISSION_DENIED': return make('El sistema no deja escribir en algún archivo. Suele ser un editor o un antivirus que lo tiene abierto, o una carpeta de otro usuario.', { text: 'Cierra lo que lo use y repite. Lo que Git ya hubiera guardado sigue ahí.' })
    default: return make('Git no ha podido hacerlo. Trama no reconoce este caso, así que no te propone nada a ciegas.', { text: 'Abajo está lo que ha dicho Git, tal cual. Antes de repetir, comprueba que no se haya hecho a medias.', label: 'Historial de operaciones…', open: { kind: 'operations' } })
  }
}
/** Códigos en los que entender qué ha pasado ayuda. En los demás, el mensaje ya lo dice todo. */
export const WORTH = new Set<ErrorInfo['code']>(['PUSH_REJECTED', 'DIVERGED', 'BRANCH_PROTECTED', 'AUTH_FAILED', 'FORBIDDEN', 'HOST_KEY', 'NETWORK', 'TIMEOUT', 'REPO_NOT_FOUND', 'REMOTE_UNSUPPORTED', 'HOOK_REJECTED', 'SIGNING_FAILED', 'IDENTITY_MISSING', 'INDEX_LOCKED', 'BROKEN_REF', 'REF_CONFLICT', 'OBJECTS_MISSING', 'RESULT_UNKNOWN', 'PERMISSION_DENIED', 'GIT_FAILED', 'DIRTY_TREE', 'IGNORED_COLLISION', 'UPSTREAM_GONE'])
