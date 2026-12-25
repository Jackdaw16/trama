# Validación de las candidatas anteriores

Qué se comprobó de rc.2 a rc.6, siempre en Linux, y qué prueba lo cubre. Esas pruebas siguen en la suite y pasan en cada cambio. Las cifras y los paquetes de entonces **no describen el piloto**: su estado está en [VALIDATION.md](../VALIDATION.md).

## La revisión independiente de rc.5

La salida original está en `docs/evidencia/rc5-revision-rojo.txt`, y la de ahora, en `rc5-revision-verde.txt`.

| Caso | rc.5 | rc.6 | Prueba |
| --- | --- | --- | --- |
| Papelera: un editor guarda el segundo mientras se mueve el primero | Se movía la edición nueva | Se queda en el disco y se nombra | `files` |
| Papelera: el segundo pasa a ser una carpeta | Se movía entera | Intacta | `files` |
| Papelera: otro programa prepara el segundo | Se movía, y quedaba `AD` | El alta y el archivo siguen | `files` |
| Papelera: una regla nueva de `.gitignore`, un repositorio alrededor, o Git que no responde | Sin comprobar | No se mueve | `files` |
| Un hook con `--amend` en una rama sin registro | Resultado incierto y una baja preparada | Éxito, con el OID definitivo acreditado y el índice limpio | `commit-race`, prueba de humo |
| Lo mismo, si quien lo rehace no deja constancia | Igual, y culpaba a un cambio de rama | Resultado incierto, sin culpar a nadie y con el índice limpio | `commit-race` |
| Otro programa rehace el commit, con el mismo padre, mensaje y contenido | Resultado incierto | Igual: no se da por propio | `commit-race` |
| Un tercero prepara otra versión o una baja durante el hook | Quedaba mezclado con la baja falsa | Se conserva, se nombra y se dice qué haría el siguiente commit | `commit-race` |
| Registro activo, cambio de rama y commit legítimo encima | Correcto | Igual | `commit-race` |

Nueve hooks distintos, con registro y sin él, dejan el mismo índice, el mismo estado, el mismo árbol y el mismo historial que Git a secas.

Los dos casos de índice que quedaban de la revisión de rc.4 ya están los dos: la baja preparada por un tercero, que rc.5 resolvía, y este del `--amend`, que no había llegado.

### Lo que no estaba en el informe y también se ha corregido

- **Ctrl+R se perdía** si se pulsaba mientras terminaba otra operación, y lo siguiente podía rechazarse por estado obsoleto. Lo destapó la prueba del paquete, que fallaba una de cada veinte veces: en rc.5 se pasó dos veces y se dio por buena. Repitiendo solo ese paso, 11 rechazos en 220 descartes antes y ninguno en 220 después.
- **Una orden pedida con otra en marcha se ignoraba en silencio.** Sigue sin hacerse, pero se dice.
- **Tres avisos afirmaban de más:** que un registro recreado al momento seguía en su sitio, que un archivo desaparecido tras un error estaba en la papelera, y que Git no había podido escribir un archivo que otro programa acababa de volver a guardar.

## Los cinco cambios de rc.5

| Cambio | Comprobado | Prueba |
| --- | --- | --- |
| Soltar, invertir y Esc no escriben | HEAD, referencias, índice, disco y registro idénticos antes y después. Ninguna petición a GitHub | `integrate.spec`, `merge` |
| Fusionar con el destino activo y sin activar | Avance rápido, divergencia y conflicto. Cambia de rama, fusiona y se queda en el destino. Dos padres y el árbol previsto | `merge`, `integrate.spec` |
| Lo que detiene una fusión | Árbol sucio, archivos nuevos, ignorados que se pisarían, otra operación, destino en otro worktree, historias sin base común, rama movida entre revisar y confirmar | `merge` |
| Hooks y firma | Los de fusión y los de commit, en su orden. Si un hook rechaza, la fusión queda abierta y se dice. Si la firma falla, no se crea nada. **Firmar con éxito no se ha probado** | `merge` |
| Abortar | Vuelve al punto exacto. Lo ya decidido se guarda en un stash y se recupera | `merge`, `integrate.spec` |
| PR en GitHub (**simulado**) | Origen y destino exactos, cuenta, forks, varios remotos, rama sin publicar, PR ya abierta, sin permisos, cancelar, respuesta perdida, doble clic, sin `gh` y sin sesión | `github`, `integrate.spec` |
| Descartar | 1, 2, 3 pasa a 1, 2, 2. Comodines, corchetes, tildes, enlaces, carpetas en el sitio del archivo, edición externa entre medias y lotes con fallos parciales | `files`, `daily.spec` |
| `.gitignore` | Nombres literales, carpeta, extensión, reglas negadas y anidadas, saltos de línea, sin duplicar y sin preparar | `files`, `daily.spec` |
| Papelera | Si el sistema no puede, el archivo se queda | `files`, `daily.spec`, prueba de humo |
| Reparto de Preparados | Ratón, flechas, doble clic, plegar y centrar. Sobrevive a filtros, recuentos, cambio de vista y reinicio. 1024×640, 1366×768 y 125 % | `daily.spec` |
| Ramas por carpetas | 1 000 ramas, activa a la vista, pliegues recordados, búsqueda por ruta, remoto con `/` en el nombre | `daily.spec`, `integrate.test` |
| Textos | La captura de `docs/local-development-authentication.md` y todos los estados de la tabla | `daily.spec`, `composer.test` |

Accesibilidad: axe-core sin incidencias WCAG 2.1 A y AA en las pantallas de rc.4 y en el menú al soltar, la fusión, abortar, la PR, descartar, `.gitignore` y el árbol. El menú al soltar es la única auditoría en la que se omite una regla, `aria-hidden-focus`, por cómo la biblioteca de menús retiene el foco.

### Defectos encontrados por el camino, y corregidos

- **Doble clic sobre el archivo equivocado.** Justo después de desplazar la lista, el segundo clic podía caer en la fila de al lado. Venía de versiones anteriores.
- **Mensajes cruzados entre dos commits simultáneos.** Es de Git, que comparte un archivo temporal. No se puede impedir, pero ahora se detecta, se avisa y se conserva el borrador.
- **Marcas de conflicto sin nombre.** Fusionar por OID dejaba `>>>>>>> 5d0c…` en el archivo. Ahora lleva el nombre de la rama.
- **El panel de ramas tapaba el conflicto** recién abierto en ventanas estrechas.

## La revisión independiente de rc.3

La prueba entregada fallaba con rc.3 en la última aserción y pasa ahora sin haberla tocado. La salida original está en `docs/evidencia/rc3-revision-rojo.txt`.

| Criterio | Resultado | Prueba |
| --- | --- | --- |
| Un commit que acaba en `otra` no se atribuye a `main` | `RESULT_UNKNOWN`, con el OID, la rama prevista, dónde está y acceso al historial. No se mueve nada | `commit-race`, `conflicts.spec` |
| Lo mismo con un segundo proceso real que va y vuelve | Igual | `commit-race`, `conflicts.spec` |
| La comprobación no se puede ejecutar | Se dice, con el OID. Tampoco se da por fallido el commit | `commit-race` |
| Un commit legítimo con otro encima | Sigue siendo un éxito | `commit-race` |
| Dos versiones del mismo archivo a la vez | El aviso separa la que entró de la que quedó preparada | `commit-race`, `resolution.test`, `conflicts.spec` |

Lo que no estaba en el informe y también se corrigió:

- **Pull FF** anunciaba que había avanzado `main` cuando había avanzado otra rama.
- **Cambiar de rama justo después de confirmar** daba por dudoso un commit que estaba bien.
- **Un hook `post-commit` con `--amend`** dejaba a rc.3 señalando un commit que ya no estaba en la rama, sin avisar del cambio de contenido. Con la comprobación propuesta sin más, cada commit de ese repositorio habría acabado en error.

## La revisión independiente de rc.2

| Punto | rc.2 | Desde rc.3 | Prueba |
| --- | --- | --- | --- |
| P1. Otro programa prepara un archivo durante el commit | Entraba, y `contentChanged` era `false` | Se rechaza si se ve a tiempo. Si llega después, queda fuera, sigue en el índice y se avisa | `rc2-review`, `commit-race`, `conflicts.spec` |
| La misma garantía al terminar una fusión | Sin comprobar | Igual, y también si otro programa la cancela | `commit-race` |
| Un hook legítimo cambia el contenido | Se avisaba | Se avisa, y el índice queda como lo dejaría Git | `commit-race`, `changes` |
| P2. Dos tramos iguales con bases distintas | Los dos enseñaban la primera | Cada uno la suya, o «Base no identificada» | `rc2-review`, `conflict-base`, `conflicts.spec` |
| Texto del siguiente paso | Tres mensajes a la vez | Uno, el mismo en la cabecera y en el botón | `resolution.test`, `conflicts.spec` |

Defectos que no estaban en el informe y también se corrigieron:

- Al cambiar un archivo por fuera, la decisión de un tramo podía pasar a otro igual, y guardarse.
- Si alguien confirmaba encima del commit recién creado, Trama decía que no sabía qué había pasado.
- La prueba de rc.2 «confirmar mientras otro cliente prepara algo lo avisa» daba por bueno el defecto P1. Ahora exige que no entre.

Lo que queda abierto está en `docs/DECISIONES.md`, apartado rc.3.

## Los cuatro fallos de rc.1

Las cuatro pruebas del anexo fallaban con rc.1 y pasan ahora sin haberlas tocado. La salida original está en `docs/evidencia/rc1-rojo.txt`.

| Fallo | rc.1 | Desde rc.2 |
| --- | --- | --- |
| Baja preparada y archivo recreado | Excepción al leer el estado | Dos filas, dos diffs |
| Otro cliente escribe en el índice a la vez | Su versión se perdía | Se conserva, y no se escribe nada |
| La rama se mueve entre revisar y enviar | Se publicaba el commit nuevo | Se publica el revisado |
| Envío sin respuesta que sí llegó | «No publicado» | «Publicado», preguntando al destino de escritura |

Hay un quinto fallo, también presente en rc.1, que encontró la prueba diferencial: retirar del índice la baja de un archivo expulsaba en silencio lo preparado en la carpeta que lo sustituía. Está corregido, con su prueba en `integrity.test.ts`.

## Dónde se prueba cada cosa

| Requisito | Dónde |
| --- | --- |
| Integridad de índice, push e identidad | `rc2-regressions.test.ts`, `integrity.test.ts`, `differential.test.ts` |
| En qué rama ha quedado un commit o un Pull | `commit-race.test.ts`, `conflicts.spec.ts` |
| El commit lleva solo lo revisado | `commit-race.test.ts`, `rc2-review.test.ts`, `conflicts.spec.ts` |
| De qué texto parte cada conflicto | `conflict-base.test.ts`, `rc2-review.test.ts`, `resolution.test.ts` |
| Pestañas A → B → A, respuestas lentas, worktrees, carpeta sustituida | `tabs.test.ts`, `tabs.spec.ts` |
| Comparación, arrastre, teclado, ramas que se mueven | `compare.test.ts`, `compare.spec.ts` |
| Conflictos: guardar, marcar, terminar, edición externa, disco lleno | `conflicts.test.ts`, `conflicts.spec.ts` |
| Hooks, fallo de red, cancelación, envío incierto | `changes.test.ts`, `remotes.test.ts`, `value.spec.ts`, `compare.spec.ts` |
| Fusionar, abortar y hooks de fusión | `merge.test.ts`, `integrate.spec.ts` |
| Descartar, papelera e ignorar | `files.test.ts`, `daily.spec.ts` |
| Pull requests, con GitHub simulado | `github.test.ts`, `integrate.spec.ts` |
| Asistente con proveedor simulado | `assistant.test.ts`, `value.spec.ts`, `tabs.spec.ts` |
| Aislamiento y red | `boundary.test.ts`, `bundle.test.ts`, `app.spec.ts` |
| Matriz T01 a T16 de la especificación original | Las mismas pruebas que en rc.1, adaptadas a pestañas |
