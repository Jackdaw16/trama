# Trama

[![CI](https://github.com/Jackdaw16/trama/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Jackdaw16/trama/actions/workflows/ci.yml)

Cliente Git de escritorio para Windows 11, macOS y Fedora. Usa el Git que ya tienes instalado, con tu configuración, tus credenciales, tus hooks y tu firma. Sin cuentas, sin telemetría y sin servidor propio.

**Estado: piloto, candidata 1.0.0-rc.6.pilot.2.** Todavía no hay una versión estable, ni Releases, ni paquetes firmados. Qué está comprobado en cada sistema y qué falta: [VALIDATION.md](VALIDATION.md).

![Soltar una rama sobre otra: fusionar, crear una PR o comparar](docs/capturas/menu-al-soltar.png)

## Instalar

Necesitas Git 2.50 o posterior. Para crear PR desde Trama, también [GitHub CLI](https://cli.github.com) con la sesión iniciada una vez: `gh auth login --hostname github.com --web`. Sin ella, Trama prepara el texto y abre la página de GitHub.

| Sistema | Paquete | Aviso |
| --- | --- | --- |
| Windows 11 x64 | Instalador por usuario, sin permisos de administrador | Sin firma: SmartScreen dirá que no conoce al editor |
| macOS, Apple Silicon e Intel | DMG universal, compilado en tu propio Mac | Sin notarizar: no sirve para repartirlo |
| Fedora Workstation | RPM para x86_64 o aarch64 | Sin firma de editor |

Aún no se publican: se compilan como explica [docs/PILOTO.md](docs/PILOTO.md), que incluye también la guía para probar Trama sin arriesgar nada. Desinstalar quita la aplicación; no toca repositorios y conserva las preferencias.

## Qué hace

| Área | Incluye |
| --- | --- |
| Proyectos | Varios repositorios en pestañas. Cada una conserva su vista, su borrador y sus operaciones; las que no se ven no consultan Git |
| Cambios | Estado, diff preparado y sin preparar, preparar y retirar archivos **o bloques**, commit con hooks y firma, primer commit |
| Archivos | Con el clic derecho: descartar lo que no está preparado, restaurar, mover a la papelera, añadir a `.gitignore` con vista previa, copiar la ruta y mostrar en el Explorador, Finder o el gestor de archivos |
| Historial | Grafo de todas las ramas, padres alternativos en merges, archivos y diff de cada commit, búsqueda en lo cargado, columnas a elegir |
| Comparar | Dos ramas, tags o commits: qué aporta uno al otro o en qué se diferencian, con archivos y diffs. Arrastrando, con el teclado o desde el menú |
| Fusionar | Una rama en otra, con revisión previa: commits, archivos, conflictos y mensaje. Avance rápido o commit de fusión. Se puede abortar |
| Pull requests | Crearlas en GitHub.com con la sesión de GitHub CLI, normales o en borrador. Encuentra la que ya esté abierta para el mismo par |
| Conflictos | Resolver una fusión de texto tramo a tramo. Guardar, marcar como resuelto y terminar son tres pasos aparte |
| Ramas y stash | En árbol por carpetas o en lista. Crear (también desde cualquier commit), cambiar con árbol limpio, guardar y aplicar conservando índice y disco |
| Remotos | Clonar por HTTPS o SSH, Fetch, Pull solo si es avance rápido, Push con destino confirmado. Nunca fuerza |
| Asistente | Opcional. Propone el mensaje a partir de lo preparado, con vista exacta de lo que se envía |

| Historial | Cambios | Conflictos |
| --- | --- | --- |
| ![Grafo de ramas con el detalle de un commit](docs/capturas/historial.png) | ![Diff por bloques con lo preparado aparte](docs/capturas/cambios.png) | ![Un conflicto resuelto tramo a tramo](docs/capturas/conflicto.png) |

### Llevar una rama a main

1. Arrastra `feature/busqueda` y suéltala sobre `main`. También vale el menú de la rama, la vista Comparar o Ctrl+K y «fusionar».
2. Elige **Fusionar en main…**, **Crear PR en GitHub…** o **Comparar**. Soltar, invertir y Esc no escriben nada.
3. Revisa y confirma. Si estás en la rama que aporta los cambios, el botón dice **Cambiar a main y fusionar**. Al terminar te quedas en `main` y no se publica nada.

Si hay conflictos se abre el primero. **Abortar fusión…** vuelve al punto de partida; si ya habías decidido algo, antes lo guarda en un stash.

### Lo que la distingue

- **Riel HEAD → Índice → Disco.** Sobre cada diff ves en qué tramo estás. El azul es siempre lo preparado y el ámbar, lo que solo está en disco.
- **Deshacer sobre el índice.** Preparar, retirar o sustituir una versión preparada se deshace con Ctrl+Z, sin tocar el disco.
- **El commit lleva lo que revisaste, y nada más.** Git confirma desde una copia privada del índice, con la rama retenida mientras arranca. Si otro programa prepara algo a la vez, no entra: se queda en el índice y te lo dice. Los hooks funcionan igual. Y si el commit acaba en otra rama porque alguien la cambió, no lo da por bueno: te dice dónde está.
- **Dónde chocaría.** Al comparar, Git calcula la fusión sin escribir en el repositorio, ni siquiera objetos, y Trama enseña las líneas exactas en disputa **antes** de fusionar.
- **Una escritura que no pisa a nadie.** Trama prepara los cambios del índice en una copia y solo la instala si, con el bloqueo de Git en la mano, el índice sigue siendo el que viste y no ha cambiado ninguna ruta que no elegiste.
- **Mientras estabas en otra pestaña.** Al volver a un proyecto cuenta qué ha cambiado y te lleva a verlo.
- **Un envío sin respuesta no se repite a ciegas.** Trama pregunta al destino de escritura si llegó y te lo dice.
- **Nada ignorado se pisa en silencio.** Una fusión de Git sustituye sin avisar un archivo ignorado, como un `.env`, si la otra rama trae uno con el mismo nombre. Trama lo comprueba antes y se detiene.
- **Una PR, una vez.** Trama fija cuenta, repositorio, ramas y commits, y lo comprueba todo otra vez antes de crearla. Si se pierde la respuesta, pregunta a GitHub en lugar de repetir.
- **Seguir el hilo.** Resalta antepasados y descendientes del commit elegido y atenúa el resto.
- **Revisión previa.** Antes de confirmar avisa de marcas de conflicto, posibles secretos, `.only` olvidados y archivos a medias. Es local.
- **Registro de Git.** Cada orden que Trama ha ejecutado, con su resultado y su duración.

## Atajos

En Mac, ⌘ en lugar de Ctrl, salvo en Ctrl+Tab. Ctrl+K busca ramas, archivos, commits y acciones. Ctrl+O abre, Ctrl+R actualiza, Ctrl+W cierra la pestaña, Ctrl+Tab pasa a la siguiente, Ctrl+1, Ctrl+2 y Ctrl+3 cambian de vista, Ctrl+Intro confirma desde el mensaje, Ctrl+Z deshace la última preparación, Espacio prepara o retira el archivo elegido y Mayús+F10 abre el menú del archivo, de la rama o de la pestaña. En el árbol de ramas, las flechas izquierda y derecha pliegan y despliegan. La lista completa está en Ajustes.

## Límites de esta versión

- No hace rebase, squash, amend, reset, borrado de ramas ni push forzado.
- Descartar no se puede deshacer: Ctrl+Z solo recupera el índice. Trama lo dice antes de confirmar.
- Fusionar exige el árbol limpio, también sin archivos nuevos. Los submódulos que cambien se actualizan después con Git.
- Las PR son solo para GitHub.com. Un alias de SSH, como `git@github-trabajo:`, no se reconoce como GitHub. El inicio de sesión se hace en un terminal, con la orden que Trama te da para copiar.
- Solo resuelve conflictos de texto en UTF-8 de una fusión normal o de un stash. Borrado contra modificado, binarios, enlaces, rebase y cherry-pick se explican y se terminan con Git.
- Los submódulos se ven, pero no se administran. Con uno preparado no deja confirmar.
- No opera con remotos mirror, con varias direcciones de push ni con flujos triangulares. Lo explica en cada caso.
- Cambiar de rama exige el árbol limpio, también sin archivos nuevos.
- Los diffs de más de 2 MiB o 20 000 líneas no se muestran; se pueden preparar igual.

## Asistente y privacidad

Está desactivado y se activa repositorio a repositorio en Ajustes. La activación se guarda fuera del repositorio.

- **Qué se envía:** el diff del índice frente a HEAD y las instrucciones. Nada del disco sin preparar, del historial ni de otros archivos. Lo ves entero antes de enviarlo.
- **Qué lo bloquea:** binarios, más de 48 KiB, archivos como `.env` o `.pem`, y texto que parezca una credencial, también en líneas borradas o de contexto. Los detectores pueden fallar: revísalo tú.
- **La clave** vive en memoria hasta que cierras Trama. No se escribe en disco.
- **Sin clave** puedes usar «Copiar solicitud» y pegarla en el asistente que ya tengas.
- La API de Anthropic se factura aparte de una suscripción. El modelo por defecto es `claude-haiku-5-5` y se cambia en Ajustes.

La pila de red de la aplicación solo puede resolver `api.anthropic.com`. Las conexiones con tus remotos las hace Git, y las de GitHub, `gh`. Al crear una PR se envían solo el título, la descripción, las dos ramas y si es un borrador. Trama no lee ni guarda el token de `gh`.

## Desarrollo

Node 24.15 o posterior de la rama 24, y Git 2.50 o posterior en el PATH.

```
npm ci
npm run dev
```

Personas y agentes trabajan con ramas y pull requests. Las normas, la arquitectura y las garantías que no se negocian están en [AGENTS.md](AGENTS.md).

| Orden | Para qué |
| --- | --- |
| `npm run dev` | Aplicación con recarga |
| `npm run typecheck`, `npm run lint` | Comprobaciones estáticas |
| `npm test` | Grafo, contraste y componentes |
| `npm run test:integration` | Git real en carpetas temporales |
| `npm run test:e2e` | Aplicación real con Playwright |
| `npm run verify` | Todo lo anterior. Deja compilado el modo de pruebas: compila de nuevo antes de empaquetar a mano |
| `TRAMA_SEMILLAS=1-300 npm run test:integration -- differential` | Secuencias aleatorias de Trama contra Git a secas |
| `npm run dist:win`, `dist:mac:local`, `dist:fedora` | Paquete de prueba de cada sistema en `dist/` |
| `npm run test:packaging` | Configuración de los paquetes y permisos de los workflows |
| `npm run bench` | Mediciones sobre la compilación de producción |
| `npm run demo` | Repositorio de demostración: imprime la carpeta que abrir |
| `TRAMA_FUSIONES=1-400 npm run test:integration -- merge` | Fusiones al azar de Trama contra `git merge` |
| `node scripts/smoke-packaged.mjs <ejecutable>` | Prueba de humo sobre la aplicación instalada. Con `--papelera` prueba también la papelera de verdad |
| `scripts\probar-instalador.ps1` | En Windows: instala en una ruta con espacios y tildes, pasa la prueba de humo, reinicia y desinstala. Se detiene si ya tienes Trama |

Las decisiones, sus motivos y lo que se midió están en [docs/DECISIONES.md](docs/DECISIONES.md).

## Licencia

Todavía no se ha elegido ninguna. Las licencias de lo que Trama incluye de otros están en [AVISOS-DE-TERCEROS.txt](AVISOS-DE-TERCEROS.txt).
