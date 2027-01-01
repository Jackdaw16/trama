# Trama: guía para agentes

Cliente Git de escritorio para Windows, macOS y Fedora (Electron, React, TypeScript). Usa el Git del equipo. Esta guía vale para cualquier agente: ChatGPT/Codex la lee directamente y Claude la importa desde `CLAUDE.md`. Las normas comunes se cambian **aquí**, no en los dos sitios.

**GitHub es la fuente de verdad.** `main` y sus pull requests mandan sobre cualquier copia, ZIP o recuerdo de una conversación anterior. Empieza siempre por `git fetch` y por leer las PR abiertas.

## Antes de tocar nada

1. Lee `VALIDATION.md` (qué está comprobado y qué falta) y la parte de `docs/DECISIONES.md` que toque a tu cambio.
2. Mira si ya hay una rama o una PR sobre lo mismo. Si la hay, continúa ahí o coordínalo en ella.
3. `npm ci` y las pruebas del área. Si algo falla antes de tu cambio, dilo antes de seguir.

## Trabajar en paralelo

- Una tarea, una rama, una PR pequeña. Ramas: `claude/<tema>`, `codex/<tema>` o `<persona>/<tema>`, con el tema en inglés.
- Nadie escribe en la rama de otro sin que se lo pidan. Para continuar un trabajo ajeno, dilo antes en la PR.
- Abre la PR **en borrador**. Ni abrirla ni subirle commits lanza la CI: se lanza una vez, cuando la persona responsable la marca como lista. Hasta entonces, lo que vale es `npm run verify` en local, y la PR dice qué sistemas faltan por probar.
- Un agente no lanza la CI por su cuenta, tampoco a mano ni cerrando y reabriendo la PR, salvo que se lo pidan. Si hay que corregir algo después de una pasada, agrupa los arreglos y avisa de que hará falta otra.
- `main` solo cambia por pull request con la CI en verde. Quien decide fusionar es la persona responsable del repositorio, no un agente.
- Nunca `push --force` a una rama compartida, ni reescribir `main`, ni borrar ramas de otros.
- Si la persona responsable acepta una entrega asíncrona, deja la CI final en marcha con el enlace y su estado. No esperes sin trabajo pendiente ni declares que ha pasado antes de tiempo.
- La PR es el traspaso: qué cambia, por qué, qué has ejecutado y con qué resultado, y qué queda sin probar. La siguiente persona o agente no tiene tu conversación.
- Una decisión que cambie el rumbo se anota en `docs/DECISIONES.md` dentro de la misma PR. Lo acordado y sin hacer está en `docs/HOJA-DE-RUTA.md`, con un identificador por punto: actualiza su estado al entregar.
- No actualices dependencias de paso dentro de otra tarea.

## Lo que un agente no hace por su cuenta

- Crear Releases o etiquetas, publicar paquetes o subirlos a otro sitio.
- Elegir o añadir una licencia. El proyecto **no tiene licencia todavía** y `package.json` dice `UNLICENSED` a propósito.
- Firmar, notarizar o enviar algo a Apple o Microsoft; comprar o pedir certificados.
- Pedir, escribir o subir secretos. El repositorio es público: nada de tokens, claves, rutas personales, nombres de clientes ni código de otros proyectos, tampoco en capturas, registros o issues.
- Saltarse la protección de secretos de GitHub, una prueba o una regla de lint para que pase la CI.
- Cambiar los ajustes del repositorio, los permisos de los workflows o añadirles secretos.

## Garantías que no se negocian

Un cambio que rompa una de estas no entra, aunque pasen las pruebas:

1. **El renderer no elige nada peligroso.** Ni ejecutable, ni argumentos, ni carpeta, ni host, ni URL. Pide operaciones con nombre; `src/main/ipc` valida cada llamada con Zod.
2. **Aislamiento de Electron.** `contextIsolation`, `sandbox`, sin `nodeIntegration`, CSP estricta, protocolo `app://` y los fuses de `electron-builder.yml`. Nunca `--no-sandbox` en lo que se entrega.
3. **Git sin shell.** Argumentos en lista, `--` o `--end-of-options` antes de lo que venga del repositorio, entorno saneado.
4. **Lo que se revisa es lo que se confirma.** El índice se prepara en una copia y se instala solo si nadie lo ha cambiado. No se copia el índice entero sobre el del usuario, no se tocan bloqueos ajenos.
5. **Nada destructivo escondido.** Ni `reset --hard`, ni push forzado (salvo eliminar un tag remoto, con `--force-with-lease` y el objeto enseñado), ni escribir en `refs/remotes/*`, ni `git rm --cached` implícito, ni reintentos automáticos de una escritura. La historia solo se reescribe si consta que es privada (`rewrite.ts`), nunca en `main`, y con su punto de recuperación guardado antes (`recovery.ts`): si la salvaguarda falla, no se sigue.
6. **No afirmar lo que no consta.** Si no se sabe si un envío, un commit o una PR llegó, el resultado es «incierto» y se explica. No se promete atomicidad donde no la hay.
7. **Privacidad.** Sin telemetría ni servidor propio. Trama no lee ni guarda tokens. No se escriben en disco diffs, claves ni borradores de mensajes. Hay dos excepciones: la copia de lo descartado, que es un objeto del propio repositorio y se quita con su punto, y lo que se envía a Azure Boards, que `az` solo acepta en un archivo: privado, y se borra al acabar la orden. La única dirección a la que puede ir la aplicación es `api.anthropic.com`, y solo en un repositorio donde se haya elegido Anthropic y tras ver lo que se envía.
8. **La IA solo propone.** No confirma, no publica y no toca el repositorio. Por defecto es el modelo local; si falla, se dice, y nunca se pasa a la nube. Lee lo preparado, el rango de la PR o, si se le pide, un error, los asuntos de unos commits o un tramo en conflicto, y nada más. Lo que hace una función no depende del modelo: hay siempre una vía con reglas. El contenido va al auxiliar por su entrada estándar: ni en argumentos, ni en registros, ni en disco.

## Pruebas

| Orden | Qué comprueba |
| --- | --- |
| `npm run verify` | Tipos, lint, unitarias, integración, E2E y prueba de humo. Es lo que hay que pasar antes de pedir revisión |
| `npm test` | Unitarias y componentes |
| `npm run test:integration -- <nombre>` | Un archivo de `tests/integration`, con Git de verdad |
| `npm run test:e2e -- <nombre>` | La aplicación real con Playwright |
| `npm run test:humo` | El recorrido que se hace con cada paquete instalado, sobre la compilación de producción. Pulsa controles por su nombre: si cambias uno, falla aquí y no en los tres paquetes |
| `npm run test:packaging` | Configuración de paquetes, versiones, permisos de los workflows y qué decide probar la CI |

Node 24.15 o posterior de la rama 24 y Git 2.50 o posterior. En Linux sin pantalla, `xvfb-run -a npm run test:e2e`, con un usuario normal.

- Las pruebas usan **solo** repositorios temporales, `HOME` aislado, remotos locales y credenciales ficticias. Nunca un repositorio, una cuenta ni una papelera de nadie.
- GitHub se simula con `tests/fixtures/gh-falso.mjs`, Azure con `tests/fixtures/az-falso.mjs`, y el motor de IA, con `tests/fixtures/ia-falsa.mjs`: las pruebas corrientes no necesitan el modelo. Ninguna llama al `gh` ni al `az` de verdad, ni a la API de Anthropic. Los dos falsos rechazan lo que no conocen: una orden nueva se mira antes en la documentación de la herramienta, y no se da por probada la integración real.
- Con el modelo de verdad: `npm run ia:preparar` y luego `npm run ia:evaluar` o `npm run ia:medir`. Si cambias las instrucciones, el contexto o la revisión de lo que escribe, repite la evaluación y actualiza `docs/IA-LOCAL.md` con lo que salga, también lo que salga mal.
- Un fallo se corrige empezando por una prueba que falle. No subas tiempos de espera ni añadas reintentos para tapar una intermitencia: busca la causa.
- `scripts/smoke-packaged.mjs`, `probar-ia.mjs` y `bench.ts` también pulsan controles de la interfaz y no entran en `verify`. Si cambias uno, búscalo allí.
- En una E2E, tras una escritura y antes de la siguiente orden, `await t.idle()`: la lista cambia un instante antes de que la operación acabe, y lo que se pide en ese hueco no se hace.
- `verify` deja en `out-e2e/` la compilación de pruebas y en `out/` la de producción, que es la que se empaqueta. Los `dist:*` la vuelven a hacer.
- En Windows un nombre de archivo no puede llevar `< > : " | ? *`, y sin `reftable` una rama o un tag son archivos. Una prueba con nombres raros tiene que usar allí otro.
- Di qué has ejecutado y dónde. «Debería funcionar en Windows» no es un resultado: la CI sí lo es, y un equipo real vale más que la CI.

## Dónde está cada cosa

| Carpeta | Qué hay |
| --- | --- |
| `src/main/git` | Todo lo de Git, sin conocer Electron. Base: `exec` (ejecutor), `env`, `locate`, `session`, `state`, `index-file` (borrador del índice), `index-ops`, `guards` (ramas protegidas), `rewrite` (¿es privado?), `recovery` (puntos de recuperación), `operations` (historial de lo hecho), `head-hold` (retener la rama), `landing` (en qué rama ha quedado). Escribir: `commit`, `amend`, `uncommit`, `revert`, `rebase`, `picks` (llevar commits), `sequence` (seguir, saltar y abortar), `merge`, `merge-abort`, `conflicts`, `discard`, `restore-file`, `stash` y `stash-parts`, `patches`, `clean`, `tags`, `tracking`, `remotes`, `remote-admin`, `worktrees`, `identity`, `ignore`, `bisect`, `submodules`, `lfs`, `sparse`. Solo leer: `compare`, `series` (range-diff), `trace` (archivo, líneas y autoría), `search`, `moves` (reflog), `health`, `connection`, `fsck`, `digest` (hechos para contarlos), `groups` (qué cambios van juntos) |
| `src/main/github` | `slug` (de una dirección a un repositorio), `cli` (ejecutar `gh`), `pulls` (revisar, crear y encontrar una PR) |
| `src/main/cli` | `run`: lanzar `gh`, `az` o las pruebas de un proyecto sin intérprete, con límites y cancelación. `build`: qué orden de Maven o .NET se lanza y qué significa cómo ha acabado |
| `src/main/tasks` | `service` (espacios, listas, escrituras, empezar una tarea y su PR), `provider` (lo que se le pide a un proveedor), `github`, `azure`, `az` (localizar y ejecutar `az`), `remotes`, `cache`, `names` |
| `src/main/ipc`, `src/preload` | Validación de cada llamada y un método expuesto por operación |
| `src/main/workspace.ts` | Sesiones abiertas y su cola de escrituras |
| `src/main/ai`, `src/main/safety` | `collect` (qué se lee y qué se bloquea, común a los dos motores), `assistant`, `request` y `suggestion` (Anthropic), y el detector de posibles secretos |
| `src/main/ai/local` | `engine` (el proceso auxiliar: cargar, cancelar, soltar), `context` (de un diff a hechos), `prompt`, `faithful` (qué parte de lo escrito se sostiene), `summary` (sin modelo), `draft` y `tell` (explicar, resumir y proponer un conflicto) |
| `native` | El auxiliar en C++ sobre llama.cpp, y `ia.json`: versión del motor, modelos, orígenes y hashes. Los pesos no se suben a Git |
| `src/shared` | Tipos, errores y contrato entre procesos |
| `src/renderer/src/state` | `store` (ventana y pestañas), `app` (acciones) y un archivo por tema: `amend`, `undo`, `integrate`, `parts`, `series`, `trace`, `space`, `refs`, `tasks`, `history`, `compare`, `assistant`, `proposal`, `told` |
| `src/renderer/src/lib` | Lógica pura, con sus unitarias: `outlook` (la simulación), `diagnosis` (qué significa un fallo), `suggest` (cómo queda un conflicto), `resolution`, `patch` |
| `src/renderer/src/features` | `workspace`, `history`, `changes`, `commit`, `diff`, `compare`, `series`, `stash`, `trace`, `inside`, `digest`, `tasks`, `settings` |
| `packaging`, `scripts` | Paquetes de los tres sistemas y sus pruebas de instalación |

Si algo falla solo en un sistema, empieza por lo que depende de él: `replace` y `acquire` en `index-file.ts`, `pathIdentity` en `repo.ts`, `rewrite` en `conflicts.ts`, `env.ts`, `locate.ts`, `locateGh` en `github/cli.ts`, `locateAz` en `tasks/az.ts` y `kill` en `exec.ts`. `GIT_INDEX_FILE` llega a los hooks con barras normales a propósito.

`landing.ts` lee dos trazas de Git, `GIT_TRACE2_PERF` y `GIT_TRACE_REFS`. Si una versión futura cambia su formato, Trama deja de afirmar lo que ya no puede leer, y lo avisa la prueba «una rama sin registro».

## Convenciones

- En inglés: código, nombres de rama, mensajes de commit y pull requests, con su título y su descripción. En español: comentarios, textos de la interfaz, pruebas y documentación. Los commits más antiguos están en español y se quedan así: `main` no se reescribe.
- Un comentario explica el porqué, no lo que ya dice el código.
- Textos de interfaz: qué ha pasado, qué puede hacer la persona y nada de jerga de Git si hay una palabra corriente. Sin exclamaciones ni disculpas.
- Mensajes de commit: `type: summary` en minúscula y en imperativo (`fix: keep the draft when switching tabs`), con `feat`, `fix`, `docs`, `test`, `build`, `ci` o `refactor`, y el motivo en el cuerpo si no es evidente. El título de la PR, igual: es el del commit si se fusiona con squash.
- La interfaz tiene un sistema visual cerrado: el azul es lo preparado y el ámbar, lo que solo está en disco. No abras rediseños dentro de otra tarea.
- Dependencias nuevas, solo con motivo escrito en la PR. Tras cambiar dependencias, `npm run licenses` actualiza `AVISOS-DE-TERCEROS.txt`.

## Versiones y paquetes

- La versión está en `package.json` y `package-lock.json`. Sube cuando cambia lo que se entrega a quien prueba.
- `.github/workflows/ci.yml` se lanza al marcar una PR como lista, al reabrirla o a mano. Prueba según lo que cambia: solo documentación, nada; interfaz, contrato, unitarias y E2E, Linux; `src/main`, `src/preload` o integración, los tres sistemas; empaquetado, dependencias, workflows, el arranque, la IA local o algo que no conoce, también los paquetes. Subir la versión no cuenta. En `main` solo pasa Linux si la fusión da algo distinto de la punta probada en la PR; si lo distinto es solo documentación, nada. A mano se eligen sistemas y paquetes, pero **una pasada a mano no cuenta para fusionar**: GitHub solo acepta las de la propia PR. Antes de preparar una Release, lánzala a mano en `main` con todo. **«Lista para fusionar» resume el resultado y es la única comprobación que exige la protección de `main`**: si le cambias el nombre, cambia también `.github/reglas/main.json` y avisa, porque GitHub no lo lee del repositorio.
- `.github/workflows/paquetes.yml` se lanza a mano y puede conservar los paquetes 3 días como artefactos. **Cualquiera con cuenta de GitHub puede descargarlos.** No crea Releases.
- `.github/workflows/publicar.yml`, «Preparar Release», es el único que puede escribir. Lo lanza la persona responsable desde `main` y deja un **borrador**; publicarlo es otro paso, a mano.
- `.github/workflows/modelo.yml` compara modelos con los mismos ejemplos. Pesa: solo a mano y cuando se cambie de modelo.
- Cómo se compila, se firma y se prueba en un equipo real: `docs/PILOTO.md`. `VALIDATION.md` se actualiza cuando cambia lo que está comprobado, con la versión y el sistema en que se hizo.
