# Trama

[![CI](https://github.com/Jackdaw16/trama/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Jackdaw16/trama/actions/workflows/ci.yml)

Cliente Git de escritorio para Windows 11, macOS y Fedora. Usa el Git que ya tienes instalado, con tu configuración, tus credenciales, tus hooks y tu firma. Sin cuentas, sin telemetría y sin servidor propio.

**Estado: candidata 2.0.0-rc.1, para probarla a mano.** Todavía no hay una versión estable ni paquetes firmados. Qué está comprobado en cada sistema y qué falta: [VALIDATION.md](VALIDATION.md).

![Soltar una rama sobre otra: fusionar, crear una PR o comparar](docs/capturas/menu-al-soltar.png)

## Instalar

Necesitas Git 2.50 o posterior. Para crear PR desde Trama, también [GitHub CLI](https://cli.github.com) con la sesión iniciada una vez: `gh auth login --hostname github.com --web`. Sin ella, Trama prepara el texto y abre la página de GitHub. Para ver tareas de Azure Boards, [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) con su extensión `azure-devops`.

| Sistema | Paquete | Aviso |
| --- | --- | --- |
| Windows 11 x64 | Instalador por usuario, sin permisos de administrador | Sin firma: SmartScreen dirá que no conoce al editor |
| macOS, Apple Silicon e Intel | DMG universal, compilado en tu propio Mac | Sin notarizar: no sirve para repartirlo |
| Fedora Workstation | RPM para x86_64 o aarch64 | Sin firma de editor |

Cuando haya una candidata publicada estará en [Releases](https://github.com/Jackdaw16/trama/releases). También se puede compilar como explica [docs/PILOTO.md](docs/PILOTO.md), que incluye la guía para probar Trama sin arriesgar nada. Desinstalar quita la aplicación; no toca repositorios y conserva las preferencias.

## Qué hace

| Área | Incluye |
| --- | --- |
| Proyectos | Varios repositorios en pestañas. Cada una conserva su vista, su borrador y sus operaciones; las que no se ven no consultan Git |
| Cambios | Estado, diff preparado y sin preparar, preparar y retirar archivos, bloques **o líneas sueltas**, commit con hooks y firma, primer commit. Separar en grupos los cambios que no tienen que ver entre sí |
| Corregir | El último commit, si no está publicado: solo el mensaje, o también con lo preparado, viendo antes cómo queda. La versión anterior se guarda y se puede abrir en otra rama |
| Deshacer | El último commit, si no está publicado. Sus cambios se quedan preparados o sin preparar, y su mensaje vuelve al editor. El disco no cambia |
| Revertir | Cualquier commit de la rama, también lo publicado y las fusiones, con otro que lo deshace. Antes se ve cómo queda cada archivo y si habrá conflictos |
| Ordenar | Los commits que nadie más tiene: cambiarles el orden y el mensaje, unirlos, dividirlos, quitarlos o apoyarlos en otra rama, viendo el antes y el después |
| Llevar commits | Copiar varios a otra rama, o mover los últimos. Parches: crearlos, mirarlos y aplicarlos |
| Archivos | Con el clic derecho: descartar lo que no está preparado (con una copia que se recupera), restaurar, mover a la papelera, añadir a `.gitignore` con vista previa, ver su historial y copiar la ruta |
| Historial | Grafo de todas las ramas, padres alternativos en merges, archivos y diff de cada commit, columnas a elegir. Buscar en todo por mensaje, autor, fecha, ruta o contenido |
| De dónde viene | Las versiones de un archivo con sus renombrados, quién escribió cada línea, la historia de unas líneas o de una función, y traer un archivo de otra versión |
| Dónde se rompió | Buscar el commit culpable probando a mitad de camino en una carpeta aparte, a mano o con las pruebas de Maven o .NET |
| Comparar | Dos ramas, tags o commits: qué aporta uno al otro o en qué se diferencian, con archivos y diffs. Arrastrando, con el teclado o desde el menú |
| Fusionar | Una rama en otra, con revisión previa: commits, archivos, conflictos y mensaje. Avance rápido o commit de fusión. Se puede abortar |
| Pull requests | Crearlas en GitHub.com con la sesión de GitHub CLI, normales o en borrador. Encuentra la que ya esté abierta para el mismo par |
| Tareas | GitHub Issues y Azure Boards en una sola vista: buscar, leer, crear, editar, asignarse, cambiar de estado y comentar. Empezar una tarea con una rama en uno o varios repositorios |
| Conflictos | Tramo a tramo, al fusionar, revertir, llevar commits u ordenarlos. Propone cómo queda cuando una regla lo sostiene. Guardar, marcar como resuelto y terminar son tres pasos aparte |
| Ramas y tags | Por carpetas o en una lista, a elegir en Ajustes. Crear, renombrar, elegir a cuál siguen, proteger con patrones y borrar las que ya están enteras en otra, también con squash. Crear, publicar y eliminar tags |
| Stash | Guardar todo, unos archivos o unas líneas; ver qué lleva, traer solo una parte o abrirlo en una rama |
| Carpetas de trabajo | Abrir otra rama en su propia carpeta y pestaña, y retirarla sin perder nada. Submódulos, Git LFS y tener en el disco solo algunas carpetas |
| Remotos | Clonar por HTTPS o SSH, Fetch, ver qué entra y qué sale antes de Pull, Push con destino confirmado. Añadir, cambiar y quitar remotos. Nunca fuerza una rama |
| Volver atrás | Historial de operaciones: lo que se ha hecho en el clon y cómo deshacerlo, revertirlo o recuperarlo. Diagnóstico de referencias, bloqueos y conexión |
| Contar lo hecho | Notas de una versión, qué aporta una rama y en qué has trabajado, desde los commits. Qué significa un fallo y por dónde se sale |
| Asistente | Propone el mensaje del commit y el texto de una PR con un modelo que va dentro de Trama: sin conexión, sin cuenta y sin clave. También añade sus palabras a lo anterior |

| Historial | Cambios | Conflictos |
| --- | --- | --- |
| ![Grafo de ramas con el detalle de un commit](docs/capturas/historial.png) | ![Diff por bloques con lo preparado aparte](docs/capturas/cambios.png) | ![Un conflicto resuelto tramo a tramo](docs/capturas/conflicto.png) |

### Llevar una rama a main

1. Arrastra `feature/busqueda` y suéltala sobre `main`. También vale el menú de la rama, la vista Comparar o Ctrl+K y «fusionar».
2. Elige **Fusionar en main…**, **Crear PR en GitHub…** o **Comparar**. Soltar, invertir y Esc no escriben nada.
3. Revisa y confirma. Si estás en la rama que aporta los cambios, el botón dice **Cambiar a main y fusionar**. Al terminar te quedas en `main` y no se publica nada.

Si hay conflictos se abre el primero. **Abortar fusión…** vuelve al punto de partida; si ya habías decidido algo, antes lo guarda en un stash.

### Corregir el último commit

![Corregir el último commit: qué entra, el mensaje y la diferencia final](docs/capturas/corregir-commit.png)

1. En la flecha junto a **Confirmar**, elige **Corregir el último commit…**. También está en el historial y en Ctrl+K.
2. Decide si cambias solo el mensaje o añades lo que has preparado. A la derecha ves cómo quedará el commit.
3. Confirma. Trama guarda antes la versión actual en **Puntos de recuperación**, desde donde se abre en otra rama. No caducan: los quitas tú.

No corrige lo publicado, lo que tiene un tag ni nada de `main`. Si no puede asegurar que el commit sea solo tuyo, tampoco, y dice por qué.

### Volver atrás

| Quiero… | Dónde |
| --- | --- |
| Arreglar el último commit | **Corregir el último commit…** |
| Quitarlo y volver a empezar con sus cambios | **Deshacer el último commit…**, en la misma flecha |
| Deshacer algo ya publicado, o de hace tiempo | En el historial, **Revertir con otro commit…** |
| Ordenar, unir o dividir varios | **Ordenar mis commits…** |
| Recuperar lo que descarté, una rama borrada o la versión de antes | **Historial de operaciones…** |
| Encontrar un commit que ya no está en ninguna rama | **Movimientos…** |

Si el último commit ya no es solo tuyo, Trama no lo deshace y ofrece revertirlo.

| Revertir | Limpiar ramas |
| --- | --- |
| ![Revertir un commit: los archivos que cambian, la diferencia y el mensaje](docs/capturas/revertir.png) | ![Limpiar ramas: las que se pueden borrar y por qué se quedan las demás](docs/capturas/limpiar-ramas.png) |

| Ordenar los commits | Historial de operaciones |
| --- | --- |
| ![Ordenar los commits de una rama: cómo está ahora y cómo quedaría](docs/capturas/ordenar-commits.png) | ![Lo que se ha hecho en el clon y cómo volver atrás en cada caso](docs/capturas/historial-de-operaciones.png) |

**Antes de tocar la historia ves la simulación:** qué commits y archivos cambian, si habrá conflictos, qué se arriesga, cómo queda el grafo y cómo se vuelve. Separa lo que Git ha comprobado de lo que solo se estima.

**Limpiar ramas** está junto a «Ramas». Solo ofrece las que no tienen ningún commit fuera de la rama que elijas, no marca ninguna por ti y no toca los remotos.

### Empezar una tarea

![Una tarea de Azure Boards con sus ramas en dos repositorios y su PR](docs/capturas/tareas.png)

<sub>Captura de las pruebas, con datos inventados y sin conexión con GitHub ni con Azure.</sub>

1. Abre **Tareas** (Ctrl+4) y elige de dónde salen. Trama sugiere lo que dicen tus remotos, y puede ser otro sitio: el código en GitHub y el tablero en Azure, por ejemplo.
2. Junta en un **espacio** los repositorios que comparten tablero. Cada tarea sale una vez aunque afecte a tres.
3. En la tarea, **Empezar…** crea una rama en cada repositorio que elijas, con su propia base. Si una falla, las demás se quedan y repites solo esa.

Asignártela, cambiar su estado y nombrarla o cerrarla en una PR son decisiones aparte. Qué necesita cada proveedor, qué se guarda y qué no se puede hacer: [docs/TAREAS.md](docs/TAREAS.md).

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
- **Registro de Git.** Cada orden que Trama ha ejecutado, con su resultado y su duración. En Ctrl+K o en Ajustes.

## Atajos

En Mac, ⌘ en lugar de Ctrl, salvo en Ctrl+Tab. Ctrl+K busca ramas, archivos, commits y acciones. Ctrl+O abre, Ctrl+R relee la carpeta, Ctrl+W cierra la pestaña, Ctrl+Tab pasa a la siguiente, Ctrl+1 a Ctrl+4 cambian de vista, Ctrl+Intro confirma desde el mensaje, Ctrl+Z deshace la última preparación, Espacio prepara o retira el archivo elegido y Mayús+F10 abre el menú del archivo, de la rama o de la pestaña. En el árbol de ramas, las flechas izquierda y derecha pliegan y despliegan. La lista completa está en Ajustes.

## Límites de esta versión

- Solo reescribe commits que nadie más tiene, nunca de `main` ni con fusiones de por medio, y no fuerza ningún Push. Qué hace y qué no cada función: [docs/HOJA-DE-RUTA.md](docs/HOJA-DE-RUTA.md).
- Un punto de recuperación guarda commits y lo que se descarta. Lo preparado, no. Lo descartado se queda dentro del repositorio hasta que quites su punto.
- Explica las referencias rotas y los bloqueos, pero no los arregla por ti.
- Las pruebas automáticas al buscar una regresión son solo de Maven y .NET, y ejecutan código del repositorio: las apruebas tú, viendo la orden.
- Fusionar y revertir exigen el árbol limpio, también sin archivos nuevos. Los submódulos que cambien se actualizan después con Git.
- Las PR son solo para GitHub.com. Un alias de SSH, como `git@github-trabajo:`, no se reconoce como GitHub. El inicio de sesión se hace en un terminal, con la orden que Trama te da para copiar.
- Las tareas son de GitHub.com y de Azure DevOps Services. Ni GitLab, ni Azure DevOps Server, ni tablero Kanban todavía. Las PR de Azure Repos se encuentran y se asocian, pero no se crean.
- Solo resuelve conflictos de texto en UTF-8. Borrado contra modificado, binarios y enlaces se explican y se terminan con Git.
- Los submódulos se traen uno a uno, sin cambiar a qué commit apuntan. Con uno preparado no deja confirmar.
- No opera con remotos mirror, con varias direcciones de push ni con flujos triangulares. Lo explica en cada caso.
- Cambiar de rama exige el árbol limpio, también sin archivos nuevos.
- Los diffs de más de 2 MiB o 20 000 líneas no se muestran; se pueden preparar igual.

## Asistente y privacidad

Prepara cambios y pulsa las estrellas junto al mensaje. Trama propone un asunto y, si hace falta, un cuerpo. Tú lo usas, lo editas o lo descartas. No confirma, no publica y no toca el repositorio. En el formulario de una PR, «Proponer texto» hace lo mismo con el título y la descripción, aunque GitHub no conteste.

![La propuesta, con lo que ha leído el modelo y los botones Descartar y Usar mensaje](docs/capturas/propuesta-commit.png)

<sub>Captura de las pruebas, con un motor de mentira. Lo que propone el modelo de verdad está en [docs/IA-LOCAL.md](docs/IA-LOCAL.md#qué-propuso-el-elegido).</sub>

**El modelo va dentro del instalador.** Funciona sin conexión, sin cuenta, sin clave y sin tarjeta gráfica. Es pequeño y se equivoca: por eso Trama compara lo que escribe con lo que ha leído y quita lo que no se sostiene. Si no queda nada, ofrece un resumen de los archivos y dice que lo ha hecho sin modelo. Cómo se eligió, qué acierta y en qué falla: [docs/IA-LOCAL.md](docs/IA-LOCAL.md).

- **Todo lo demás funciona sin él.** Las explicaciones, las notas, los grupos y las propuestas para un conflicto salen de reglas. El modelo solo añade, aparte y marcado como suyo. Esa parte todavía no se ha evaluado con el modelo de verdad.
- **Qué lee:** en un commit, la diferencia entre HEAD y lo preparado. En una PR, lo que aporta la rama desde la base común. Y cuando se lo pides: un error de Git, los asuntos de tus commits o un tramo en conflicto. Nunca lo que solo está en disco.
- **Qué lo bloquea:** archivos como `.env` o `.pem` y texto que parezca una credencial, también en líneas borradas o de contexto. Los detectores pueden fallar.
- **Dónde vive:** en un proceso aparte, sin puertos ni red, que se carga al usarlo y se cierra al minuto. Nada de lo que lee se guarda ni se registra.

**Anthropic es una alternativa**, solo para el mensaje del commit, y se elige repositorio a repositorio en Ajustes. Antes de enviar ves el texto exacto. La clave vive en memoria hasta que cierras Trama, y esa API se factura aparte de una suscripción. Trama nunca pasa del modelo local a Anthropic por su cuenta, tampoco si el local falla.

La pila de red de la aplicación solo puede resolver `api.anthropic.com`. Las conexiones con tus remotos las hace Git, y las de GitHub y Azure, `gh` y `az`. Al crear una PR se envían solo el título, la descripción, las dos ramas y si es un borrador. Trama no lee ni guarda el token de `gh` ni el de `az`. El texto de una tarea no va a ningún servicio de IA.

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
| `npm run test:humo` | El recorrido de los paquetes instalados, sobre la compilación de producción y sin empaquetar |
| `npm run verify` | Todo lo anterior |
| `TRAMA_SEMILLAS=1-300 npm run test:integration -- differential` | Secuencias aleatorias de Trama contra Git a secas |
| `npm run ia:preparar` | Compila el motor y descarga el modelo, con su hash. Hace falta una vez para usar las estrellas en `npm run dev`. Necesita CMake y un compilador de C++ |
| `npm run ia:evaluar`, `npm run ia:medir` | El modelo de verdad con ejemplos inventados: qué propone, y cuánto tarda y ocupa |
| `npm run dist:win`, `dist:mac:local`, `dist:fedora` | Paquete de prueba de cada sistema en `dist/`, con el motor y el modelo |
| `npm run test:packaging` | Configuración de los paquetes y permisos de los workflows |
| `npm run bench` | Mediciones sobre la compilación de producción |
| `npm run demo` | Repositorio de demostración: imprime la carpeta que abrir |
| `npm run demo:pruebas` | Los repositorios de la [batería de pruebas manuales](docs/PRUEBAS-MANUALES.md) |
| `TRAMA_FUSIONES=1-400 npm run test:integration -- merge` | Fusiones al azar de Trama contra `git merge` |
| `node scripts/smoke-packaged.mjs <ejecutable>` | Prueba de humo sobre la aplicación instalada. Con `--papelera` prueba también la papelera de verdad |
| `node scripts/probar-ia.mjs <ejecutable>` | El modelo dentro de la aplicación instalada. Con `--sin-red` exige que no haya conexión |
| `scripts\probar-instalador.ps1` | En Windows: instala en una ruta con espacios y tildes, pasa la prueba de humo, reinicia y desinstala. Se detiene si ya tienes Trama |

Las decisiones, sus motivos y lo que se midió están en [docs/DECISIONES.md](docs/DECISIONES.md).

## Licencia

Todavía no se ha elegido ninguna. Las licencias de lo que Trama incluye de otros están en [AVISOS-DE-TERCEROS.txt](AVISOS-DE-TERCEROS.txt).
