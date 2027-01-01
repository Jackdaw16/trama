# Validación

Versión **2.0.0-rc.1**, 01-01-2027. Es una candidata para probarla a mano antes de firmarla: añade a 1.3.0-rc.1 todo lo que quedaba de la guía de Git avanzado. **Esta versión no se ha usado todavía en un equipo real, su primera pasada por Windows y macOS encontró fallos que están corregidos pero sin repetir allí, ningún paquete está firmado, y desde Trama no se ha creado ninguna pull request ni se ha leído o escrito ninguna tarea en GitHub ni en Azure.** Cómo probarla: [docs/PRUEBAS-MANUALES.md](docs/PRUEBAS-MANUALES.md).

Las cifras por sistema y las de la IA local son de **1.1.0-rc.1**, que pasó todas sus pruebas en Windows, macOS y Fedora, en máquinas de CI. Corregir, deshacer, revertir y limpiar ramas, de 1.3.0-rc.1, también han pasado en los tres sistemas ([ejecución](https://github.com/Jackdaw16/trama/actions/runs/53160406234), al segundo intento: en el primero falló en macOS una prueba de foco que no siempre falla, y cuya causa sigue sin conocerse). Lo de 2.0.0-rc.1 es del equipo de desarrollo, en Linux, salvo lo que se dice de su primera ejecución en la CI.

Lo comprobado en rc.2 a rc.6 está en [docs/VALIDACION-ANTERIOR.md](docs/VALIDACION-ANTERIOR.md), y el rendimiento, en [docs/MEDICIONES.md](docs/MEDICIONES.md). Sus cifras no son del piloto.

## Por sistema

Cuando una PR se marca como lista, la CI prueba lo que ese cambio puede romper: en Linux, en los tres sistemas o también construyendo, instalando, probando y desinstalando cada paquete. A mano se puede lanzar entera. El estado de cada cambio está en [Actions](https://github.com/Jackdaw16/trama/actions/workflows/ci.yml).

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Máquina de la CI | Windows Server 2025, x64 | macOS 15.8, Apple Silicon | Ubuntu 24.04, x64 |
| Git | 2.56.1.windows.2 | 2.56.1 | 2.56.1 |
| Unitarias | 61 | 61 | 61 |
| Integración | 392, y 17 omitidas | 407, y 2 omitidas | 409 |
| E2E, con la aplicación real | 47 | 47 | 47 |
| Paquete instalado y probado | Instalador, en una ruta con espacios y tildes | DMG, copiado a Aplicaciones | RPM con DNF en un contenedor de Fedora 45, en X11 y en Wayland |
| Modelo local instalado, con la red cortada | Sí | Sí | Sí |
| Papelera del sistema | Sí | Sí | Sí |
| Desinstalar | Sí, sin tocar repositorios | No se prueba | Sí, sin dejar restos |

**Lo que se omite.** En Windows, sobre todo los hooks y la firma **al fusionar**, los permisos de carpeta y los enlaces simbólicos: esas pruebas no están adaptadas, así que ahí hay un hueco. Los hooks al confirmar sí se prueban, también con la aplicación instalada. En Windows y macOS, los nombres de archivo que no son UTF-8, que solo admite Linux.

**Lo que una máquina de CI no enseña.** Windows Server no es Windows 11 y no lleva Avast ni SmartScreen. El DMG se instala donde se compila, sin pasar por Gatekeeper. La mitad Intel del paquete universal solo se ejecuta al preparar una Release o a mano; [se hizo con esta versión](https://github.com/Jackdaw16/trama/actions/runs/51828137449). Un contenedor de Fedora no tiene GNOME ni SELinux.

## En el equipo de desarrollo

Ubuntu 24.04, Node 24.24.0, Git 2.56.1, usuario sin privilegios y sandbox de Chromium activo.

| Orden | Resultado |
| --- | --- |
| `npm run verify`, con 2.0.0-rc.1 | Tipos y lint sin errores, 96 unitarias, 652 de integración, 92 E2E y la prueba de humo. Con la carpeta temporal en una ruta tan larga como la de macOS, que es como salió uno de los fallos |
| `npm run test:packaging` | 13 de 13 |
| 18 operaciones de Tareas con Azure CLI 2.94.1 y la extensión 1.0.13 de verdad, con la red sustituida | Acepta los argumentos y pide la dirección y el cuerpo esperados. No dice qué contestaría Azure |
| Ventana en Wayland, 12 arranques | 0 con el paquete recibido, 12 con el arreglo |
| Firma del RPM con una clave desechable | Se firma y se verifica. Falla sin clave, con una huella corta, con el paquete manipulado y con una clave desconocida |

## Corregir el último commit y recuperarlo

Con Git de verdad, en repositorios temporales y remotos locales. Los casos están en `tests/integration/amend.test.ts` y `tests/e2e/amend.spec.ts`.

| | Qué se ha comprobado |
| --- | --- |
| Lo que ya había | Corregir solo el mensaje deja idénticos el índice y el disco, también con el mismo archivo preparado a medias. Con lo preparado entra solo eso, y la diferencia que se enseña es la que resulta. El resultado es el de `git commit --amend` |
| Recuperar | Tras reiniciar, borrar el registro de Git y ejecutar `git gc --prune=now`, el original se abre en otra rama. También sin el archivo de Trama o con él dañado |
| Cambios a la vez | Otro commit, otra rama, un reset, otra preparación o la publicación del propio commit: se cancela y lo ajeno se queda. También con HEAD movida después de guardar el punto |
| Salvaguarda | Si no se puede crear la referencia o apuntar el registro, no se corrige nada |
| Lo que se rechaza | Ramas protegidas, commits publicados con y sin seguimiento, con tag, de fusión, en el borde de un clon poco profundo, y seis casos en que no se puede saber |
| Índices poco corrientes | Alta pendiente, checkout parcial, renombrado preparado, primer commit, commit vacío y SHA-256 |
| Hooks y firma | Uno que se niega, uno que prepara algo, uno que rehace el commit, firma que falla y firma que se perdería. La firma, con un programa de mentira y no en Windows |

## Deshacer, revertir y limpiar ramas

Con Git de verdad y repositorios temporales, en `uncommit.test.ts`, `revert.test.ts`, `clean.test.ts` y `undo.spec.ts`. El resultado se compara con el de Git sobre una copia del mismo repositorio. También con `reftable` y con SHA-256. [En la CI](https://github.com/Jackdaw16/trama/actions/runs/52164488344) pasaron las 507 de integración en Linux y 505 en macOS, con 2 omitidas. En Windows pasaron 487, con 19 omitidas y un fallo de la propia prueba, que usaba comillas dobles en el nombre de una rama. Corregida, [pasó en los tres](https://github.com/Jackdaw16/trama/actions/runs/53160406234).

| | Qué se ha comprobado |
| --- | --- |
| Deshacer | El índice y el estado quedan como con `git reset --soft` o `--mixed`, y el disco, idéntico. Si algo solo está preparado, no se ofrece dejarlo sin preparar. Avisa de lo que un `.gitignore` ocultaría |
| Lo que no se deshace | Lo protegido, lo publicado, con tag, dudoso, de fusión y el primer commit |
| Revertir | El árbol y el mensaje son los de `git revert`, también al revertir una reversión y con cada padre de una fusión. Mirar la propuesta no escribe ni un objeto |
| Con conflictos | Se resuelve, se termina o se aborta. Lo decidido se guarda antes en un stash. Si un hook rechaza el commit, queda en curso. Una serie empezada con Git no se toca |
| Limpiar | Solo lo que está entero en la referencia. Se quedan la activa, las protegidas, las abiertas en otro worktree y las que tienen allí un rebase o un bisect a medias. Los remotos, igual que estaban |
| Cambios a la vez | Un commit ajeno, otra rama, otra preparación o una rama movida justo antes de escribir: no se hace nada y no queda ningún punto de sobra |

## Git avanzado, de A6 a H3

Con Git de verdad, en repositorios temporales y remotos locales; la parte que escribe, también con `reftable` y SHA-256. Qué hace y qué no cada punto está en [docs/HOJA-DE-RUTA.md](docs/HOJA-DE-RUTA.md).

| | Pruebas | Lo que más importaba comprobar |
| --- | --- | --- |
| A6 y A7, ramas y tags | `tracking`, `tags`, `daily` | Cambiar el seguimiento no toca la rama remota. Un tag se elimina del servidor solo si sigue siendo el que se enseñó |
| B, diagnóstico | `health`, `sequence`, `health.spec` | Ninguna comprobación escribe ni publica. Un bloqueo ajeno no se borra |
| C, cambios selectivos | `copy`, `parts`, `parts.spec` | Mover un commit lo retira del origen solo cuando ya está en el destino. Apartar un archivo no arrastra lo preparado de otro |
| D, investigación | `trace`, `trace.spec` | Traer una versión antigua guarda antes lo que hubiera sin confirmar |
| E, carpetas y remotos | `workspace`, `space.spec` | Una carpeta no se retira con trabajo dentro. Una dirección con un token no se guarda |
| F, ordenar commits | `rebase`, `series.spec` | Abortar devuelve la misma rama, también después de cerrar Trama. Dividir no cambia ningún archivo |
| G, herramientas | `inside`, `inside.spec` | Una regresión conocida se encuentra sin mover la carpeta principal. Sin Git LFS todo lo demás sigue igual. Lo ignorado que Git borraría se enseña antes |
| H, recuperar y contar | `operations`, `tell`, y sus E2E | Lo descartado vuelve tal cual, también tras `git gc`. Sin modelo se entiende un fallo, se ve la evidencia y se recupera lo anterior |

**La primera ejecución en los tres sistemas** ([53193193270](https://github.com/Jackdaw16/trama/actions/runs/53193193270)), antes de corregir nada:

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Integración | 628 pasan, 22 omitidas, **1 falla** | 646 pasan, 2 omitidas, **3 fallan** | 651 pasan |
| E2E | 88 pasan, **2 fallan** | 88 pasan, **2 fallan** | 90 pasan |
| Paquete instalado y probado | Pasa | Pasa | Pasa |

Qué eran y qué se ha cambiado está en [docs/DECISIONES.md](docs/DECISIONES.md#lo-que-encontraron-windows-y-macos). Se han reproducido en Linux antes de corregirlos: el de la ruta de Windows, con un enlace en lugar de barras, y los de la interfaz, reteniendo la respuesta, alargando la ruta o frenando la animación. El de la memoria de macOS, no. **Falta repetir la CI con los arreglos.**

**Simulado en esta parte:** Maven y .NET, con guiones que contestan como los de verdad, salvo la salida de Maven sin red, que es real. El modelo local, con uno de mentira. Los servidores, con repositorios en el disco: un rechazo de GitHub o de Azure se reconoce por sus mensajes documentados, no por haberlos recibido. Git LFS es el de verdad.

## La IA local

El modelo de verdad, desde el paquete instalado, en un perfil limpio y con la red cortada: HEAD dice 1, lo preparado 2 y el disco 3. Exige una propuesta válida que hable del precio y del 2, que no nombre el 3 ni el archivo sin preparar, que no confirme nada y que no deje procesos. Después propone el texto de una PR.

| | Equipo de la CI | Lo que propuso | En frío | Ya cargado |
| --- | --- | --- | --- | --- |
| Windows x64 | EPYC 7763, 4 hilos, 16 GiB | `chore: cambia el precio de 1 a 2` | 6,0 s | 1,8 s |
| macOS, Apple Silicon | M1 virtual, 3 hilos, 7 GiB | El mismo | 7,0 s | 1,4 s |
| macOS, Intel | Core i7-8700B, 4 hilos, 14 GiB | El mismo | **17,0 s** | 1,9 s |
| Fedora x86_64 | EPYC 7763, 4 hilos, 16 GiB | El mismo | 5,0 s | 1,3 s |

El tiempo va desde que se pulsa hasta que se lee, con la ventana incluida. **El Mac con Intel no cumple el objetivo de 10 segundos la primera vez.** Los datos de cada paquete y las capturas de lo propuesto están en [la ejecución](https://github.com/Jackdaw16/trama/actions/runs/51828137449).

| | Qué |
| --- | --- |
| **Real** | El modelo, en la comparación, en las mediciones y en los cuatro paquetes de la tabla |
| **Simulado** | El motor en las pruebas de integración y E2E: un proceso aparte que habla el mismo protocolo y responde textos fijos. Comprueba cancelar, propuestas que caducan, errores, memoria y filtros |
| **Empaquetado sin ejecutar** | La variante de Mac Intel con AVX2 y la de x64 sin AVX2, salvo que el equipo de la CI las elija |
| **Sin probar** | Un equipo con 4 GB, y Fedora aarch64 |

Qué acierta, en qué falla, cuánta memoria usa y cómo repetirlo: [docs/IA-LOCAL.md](docs/IA-LOCAL.md).

## Paquetes y firmas

| Paquete | Cómo se genera | Firma |
| --- | --- | --- |
| Windows x64, instalador NSIS | `npm run dist:win` | **Ninguna.** La vía firmada está escrita y sin probar con un certificado |
| macOS universal, DMG | `npm run dist:mac:local` | **Ad hoc, sin notarizar.** La vía con Developer ID está escrita y sin probar |
| Fedora x86_64, RPM | `npm run dist:fedora` | **Ninguna.** La vía firmada está probada con una clave desechable |
| Fedora aarch64, RPM | Igual, en un equipo aarch64 | Sin generar |

Cada paquete se genera con su `.sha256`. No hay sumas en este documento: valen para un archivo concreto y viajan con él.

## Qué es real y qué es simulado

| | Qué |
| --- | --- |
| **Real** | Git, en repositorios temporales: fusiones, hooks, conflictos, abortar, descartar, ignorar, worktrees y push a remotos locales |
| **Simulado** | GitHub y Azure. Un `gh` y un `az` de prueba reciben los mismos argumentos y el mismo JSON, y responden como la API documentada. Función a función, en [docs/TAREAS.md](docs/TAREAS.md#qué-es-real-y-qué-es-simulado). En las pruebas de integración y E2E también son de mentira la papelera, el gestor de archivos y el navegador |
| **Sin probar** | Todo lo de la lista siguiente |

## Pendiente antes de llamarla estable

1. **La CI de esta versión en los tres sistemas**, y **un equipo real de cada uno**, con [la batería manual](docs/PRUEBAS-MANUALES.md) y la guía de [docs/PILOTO.md](docs/PILOTO.md): Windows 11 con su antivirus (en un equipo de prueba, Avast ha bloqueado dos veces la IA local de una versión anterior, y falta saber con qué detección), un Mac y Fedora con GNOME, Wayland y SELinux. La CI usa máquinas recién creadas, sin nada de eso. En el Mac, también con Intel.
2. **Una PR de verdad** desde Trama, en un repositorio de pruebas acordado: normal, en borrador, encontrar la que ya existe y desde un fork. Hay que mirar cuenta, origen, destino, dirección devuelta y que no se duplique.
3. **Tareas de verdad**, en un repositorio y un proyecto de Azure DevOps de pruebas acordados: leer, crear, comentar, asignar y cambiar de estado, y mirar en la web que queda una sola vez. En Windows, con Azure CLI instalado con su instalador.
4. **Firmas de distribución:** Authenticode con sello de tiempo, Developer ID con notarización, y una clave OpenPGP propia para el RPM.
5. **Autenticación real:** Git Credential Manager, agente SSH de Windows, llavero de macOS y firma de commits con ventana de PIN.
6. **«Mostrar en el Explorador»** y su equivalente en Finder y GNOME, que hay que mirar a mano, y cuánto tarda un lote grande en ir a la papelera en Windows.
7. **API real de Anthropic.** El formato sigue la documentación; ninguna petición ha salido.
8. **La IA local en un equipo con 4 GB** y en uno sin AVX2. La orden está en [docs/IA-LOCAL.md](docs/IA-LOCAL.md#un-equipo-con-4-gb).
9. **El modelo de verdad con lo nuevo que se le pide:** explicar un fallo, resumir la actividad y proponer un conflicto. Los casos están en `npm run ia:evaluar`.
10. **Maven y .NET de verdad** al buscar una regresión.
11. **Lector de pantalla.** Se han comprobado nombres, roles y teclado, no el uso con NVDA, VoiceOver u Orca.
