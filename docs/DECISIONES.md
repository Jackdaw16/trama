# Decisiones y cambios respecto a la especificación

## Correcciones a la especificación

| Punto | Decía | Hace | Motivo |
| --- | --- | --- | --- |
| §10.4 versión de la API | `2023-06-01` | `2026-10-21` | Es la vigente según la documentación consultada el 23-12-2026 |
| §10.4 `max_tokens: 400` | Siempre | 400 con el razonamiento desactivado donde el modelo lo admite; 4 000 en el resto | Los modelos actuales razonan por defecto y ese gasto cuenta en `max_tokens`. Con 400 la respuesta llegaría cortada |
| §8 color del grafo | El hilo que llega antes al padre se lo queda | Lo conserva el hilo que empezó antes, con su columna | Con el algoritmo original `main` cambiaba de color y de carril en cada bifurcación. La demo de §13 ya lo mostraba |
| §5 huella del índice | `ls-files --stage` con SHA-256 | Huella de status v2 más HEAD | Status v2 da modo y blob de toda entrada que difiere de HEAD, así que ambas determinan el mismo índice. Ahorra un proceso por lectura |
| §9 rama con árbol sucio | Bloqueada siempre | Se permite solo para rescatar un HEAD separado | La rama nace en el mismo commit: no cambia ningún archivo, y es justo cuando hace falta |
| §4 tipografía | Segoe UI y Cascadia Mono | Hanken Grotesk y Commit Mono, empaquetadas (OFL) | Lo que se revisa en las capturas es lo que se ve en Windows. Segoe UI queda como reserva |

## Ampliaciones

**Preparar por bloques.** La especificación lo dejaba fuera de v1. Es lo que más se echa en falta al dejar un cliente de pago, y se puede hacer sin arriesgar datos: solo escribe en el índice. Trama construye el parche con posiciones exactas, Git lo aplica con `apply --cached` y Trama calcula por su cuenta el blob esperado. Si no coinciden, el borrador del índice se tira (ver rc.2). No hay selección por líneas.

**Deshacer sobre el índice.** Antes de cada cambio se guardan modo y blob de las rutas tocadas. Deshacer los restaura con `update-index --index-info`. Caduca en cuanto el índice o HEAD cambian.

**Pronóstico de fusión.** `git merge-tree --write-tree` con un almacén de objetos temporal, para que el repositorio no reciba nada. Una prueba compara `count-objects` antes y después.

**Lista blanca de red.** Chromium intenta descargar un diccionario de Google aunque el corrector esté desactivado. En lugar de perseguir servicios, `host-rules` impide resolver cualquier servidor que no sea la API del asistente. T13 lo comprueba con el registro de red.

**Otras.** Imágenes antes y después reconocidas por su contenido, archivos en Windows-1252 legibles, revisión previa, registro de órdenes, paleta de acciones y fuses de Electron cerrados en el binario.

## Decisiones menores

- **TypeScript 6.0**, no 7: `typescript-eslint` todavía no admite la 7.
- **Una sola lectura del estado** antes y otra después de cada escritura. Cada escritura compara solo lo que le afecta: un archivo ajeno que cambia no impide confirmar.
- **Lecturas numeradas.** Un sondeo lento que empezó antes nunca pisa el estado posterior a una escritura.
- **Huella de disco:** tamaño, mtime, inodo y modo. En Linux también ctime; en Windows no, porque cambia con el antivirus y el indexador.
- **Sin repetición de escrituras.** Si un envío se corta, el resultado es «desconocido» y se ofrece preguntar al remoto.
- **Transporte local y proveedor simulado** solo existen en la compilación `e2e`. Una prueba inspecciona la de producción.
- **El instalador se puede generar desde Linux** sin Wine: usa el lector de desinstaladores que electron-builder trae para macOS.

# Iteración rc.2

## Lo que se corrigió de rc.1

| Fallo | Causa | Ahora |
| --- | --- | --- |
| Una baja preparada y el archivo recreado hacían fallar toda la lectura | Las filas se identificaban solo por la ruta | La identidad es tipo de registro más bytes de la ruta. Se ven dos filas, dos diffs y una explicación |
| Al preparar un bloque se pisaba lo que otro programa acabara de poner en el índice | «Leer, escribir y, si sale mal, restaurar» sobre el índice real | Comparación e intercambio. Ver abajo |
| Un push podía publicar un commit que nadie había revisado | El refspec llevaba el nombre de la rama, y Git lo resuelve al final | Refspec `<oid>:<ref>`, URL fijada por entorno y plan de un solo uso |
| «No se publicó» cuando sí se había publicado | La comprobación miraba la rama de seguimiento | Pregunta al destino de escritura, y distingue llegó, no llegó y no se sabe |
| Retirar del índice la baja de un archivo expulsaba, sin decirlo, lo preparado en la carpeta que lo sustituye | Git lo hace así, y Trama no comprobaba las rutas ajenas. Lo encontró la prueba diferencial | Ningún borrador se instala si cambia una ruta que no se ha elegido |
| Intro en la paleta podía ejecutar el resultado anterior si se tecleaba deprisa | La lista se calculaba con un valor diferido | Intro busca con lo que hay escrito |
| Con varias etiquetas, el asunto del commit desaparecía y pisaba al autor | Las referencias iban delante y sin límite de anchura | El asunto manda; las referencias van a la derecha, y las que no caben se agrupan |

## Escribir en el índice

Trama copia el índice a una carpeta temporal y Git trabaja ahí con `GIT_INDEX_FILE`. Después Trama comprueba el resultado, crea `index.lock` en exclusiva, verifica **con el bloqueo en la mano** que el índice real sigue siendo, byte a byte, el de partida, y renombra. Si alguien escribió entre medias, su versión se queda: se vuelve a comparar con lo que veía el usuario y, si difiere, no se hace nada. Es el mismo protocolo de Git, así que otros clientes lo respetan sin saberlo.

Consecuencias que conviene conocer: el hook `post-index-change` se ejecuta sobre el borrador, y la copia conserva la marca de tiempo redondeada hacia abajo para no romper la detección de archivos cambiados en el mismo instante.

Descartado: restaurar una copia antigua del índice si algo sale mal. Es justo lo que perdía el trabajo ajeno.

## Pestañas

- **Un proyecto es una carpeta física**, no una ruta escrita: dispositivo, inodo y fecha de creación de la carpeta y de `.git`. Abrir una subcarpeta o un reciente lleva a la pestaña que ya existe; dos worktrees son dos pestañas; una carpeta sustituida por otra no hereda la confianza ni el asistente.
- **Las acciones llevan su pestaña desde el clic.** Nada consulta «cuál es la activa» al terminar, que es como una respuesta lenta acaba en el proyecto equivocado.
- **Solo se dibuja y se consulta la que se ve.** Las demás conservan su estado en memoria, sin sondeo ni procesos. Las escrituras en marcha terminan.
- **Las escrituras hacen cola por carpeta común de Git**, así que dos worktrees no compiten entre sí.
- **Las pestañas no se restauran al reiniciar.** Siguen en recientes. Restaurarlas obligaría a lanzar Git sobre carpetas que quizá ya no existen o ya no son las mismas.

## Comparar

Los dos extremos se fijan a un OID al empezar. Si una rama se mueve, se avisa y se ofrece actualizar; lo que se está leyendo no cambia solo. «Qué aporta» parte de la base común y «Comparar estados» va de un extremo al otro: se nombran distinto porque responden a preguntas distintas. Arrastrar siempre compara, nunca fusiona.

## Resolver conflictos

- **Tres pasos separados.** Guardar solo escribe el archivo; marcar solo cambia el índice; terminar crea el commit. Ninguno arrastra al siguiente.
- **Se escribe sobre lo que hay, si es lo que se enseñó.** La clave es una huella de las tres versiones y del archivo. Se compara al abrir, y otra vez por el mismo descriptor antes de escribir.
- **El archivo nunca pasa por estar vacío.** Se escribe encima, se recorta al final y, si falla, se devuelve lo que había.
- **La base se recalcula** con `merge-file` sobre los objetos, porque las marcas normales no la traen. Cómo se sabe cuál es la de cada tramo: ver rc.3.
- **No se adivina.** Marcas incompletas, otro tamaño de marca, otra codificación, enlaces y borrado contra modificado se explican y se dejan para Git. En un rebase «actual» y «entrante» significan otra cosa: ahí solo se inspecciona.

## Prueba diferencial

La misma secuencia aleatoria se ejecuta en dos repositorios gemelos: en uno opera Trama y en el otro Git a secas, con otro cliente escribiendo antes o a la vez. Tras cada paso, índice, árbol y disco deben ser idénticos, y una operación rechazada no puede haber cambiado nada. La suite ejecuta seis secuencias; `TRAMA_SEMILLAS=desde-hasta` amplía el recorrido.

## Anotado para más adelante, sin empezar

Rebase interactivo, squash, integración con GitHub y Azure DevOps, y agentes. También cherry-pick, que era opcional en esta iteración y no se ha hecho.

# Iteración rc.3

Responde a la revisión independiente de rc.2. Sus dos defectos eran reales y se reprodujeron antes de tocar nada. La salida está en `docs/evidencia/rc2-revision-rojo.txt`.

## Confirmar solo lo revisado

**El fallo.** Trama comprobaba el estado y después volvía a leer el índice real para saber qué iba a confirmar. Lo que otro programa preparara en ese hueco entraba en el commit y además contaba como revisado, así que ni siquiera se avisaba. Peor: una prueba de rc.2 daba por buena la variante con aviso. Avisar después no es una garantía.

**Ahora**

1. Se fotografía el índice, se lee el estado y se compara con lo que vio el usuario.
2. Git trabaja sobre un borrador privado (`GIT_INDEX_FILE`). Ruta a ruta, modo y blob tienen que coincidir con lo enseñado.
3. HEAD y su rama se retienen con los bloqueos de Git (`update-ref --stdin`, `verify`, `prepare`) hasta que `git commit` ha leído HEAD. Desde ahí es Git quien exige que la rama no se mueva, tarden lo que tarden los hooks.
4. Con la rama quieta se mira por última vez el índice real. Si su contenido ha cambiado, no hay commit: estado obsoleto, y se conservan borrador, disco e índice ajeno.
5. Lo que llegue después no puede entrar, porque Git no lo ve. Se queda en el índice y se nombra en el aviso.
6. Lo que un hook prepare en el borrador se lleva al índice real. Si otro programa tocó esa misma ruta, gana la suya.

**Por qué hace falta retener HEAD.** Con un índice privado, un commit ajeno que llegara en medio quedaría debajo del nuestro, y el nuestro lo desharía. No es teoría: en la prueba de estrés, sin retener HEAD, 4 de 8 rondas acabaron con el padre equivocado. Reteniéndola, ninguna.

**Cómo se sabe que Git ha leído HEAD.** Por su traza (`GIT_TRACE2_PERF`): lee HEAD antes que el índice. Se usa `PERF` y no `EVENT` para no desviar la telemetría que algunas empresas configuran. Si la señal no llegara, el bloqueo se suelta a los cinco segundos y queda la comprobación final del padre.

**El mantenimiento va aparte.** `git commit` lanza `git maintenance` al terminar. Heredaría la ruta del borrador y podría borrar por huérfano un contenido que solo está en el índice real. Se desactiva en esa orden y se lanza después con el entorno normal, respetando `maintenance.auto`.

**El commit propio se identifica por el OID que imprime Git**, no por dónde esté HEAD al acabar. Que otro confirme encima un instante después no es un error. En rc.3 también se creía el nombre de rama de esa misma línea, y eso era un fallo: ver rc.4.

**Descartado**

- Confirmar por rutas (`--only`): lee el disco, no lo preparado.
- Rehacer el commit con `commit-tree` y `update-ref`: habría que imitar hooks, firma, limpieza del mensaje, autostash y rerere.
- Retener `index.lock` durante todo el commit: un hook largo dejaría sin índice a los demás programas.
- Deshacer el commit si algo no cuadra: nunca se reescribe la historia por cuenta propia.

**Lo que queda abierto**

- Si otro programa cancela la fusión (`git merge --abort`) en los milisegundos entre la última comprobación y el arranque de Git, el commit saldría con un solo padre. Git no ofrece un bloqueo para `MERGE_HEAD`. Se detecta y se avisa de que el resultado no es el esperado.
- Un hook que borre a propósito `GIT_INDEX_FILE` escribe en el índice real, y eso cuenta como ajeno. Con `git commit -a` Git ya se comporta igual.
- Si Trama se cierra a la fuerza después de crear el commit y antes de llevar al índice lo que cambió un hook, ese cambio se verá como pendiente al revés. No se pierde contenido.
- Guardar un stash sigue usando el índice real. Si otro programa prepara algo en ese mismo instante, entra en el stash. No se pierde, pero Trama no lo distingue.

## Qué base corresponde a cada tramo

**El fallo.** La base se buscaba por el texto de los dos lados y se tomaba la primera coincidencia. Dos tramos iguales con orígenes distintos enseñaban la misma.

**Ahora** Git rehace la fusión dos veces sin escribir nada: con las mismas marcas que el archivo y con la base incluida. La base solo se toma si el tramo ocupa exactamente las mismas líneas de las dos versiones. Después se busca qué conflicto original es cada uno de los que quedan, por su contenido, su orden y las líneas que lo rodean, aceptando cualquier texto donde había tramos ya resueltos. Si caben varios con bases distintas, se enseña «Base no identificada». Las bases que ya trae el archivo con `diff3` o `zdiff3` no se tocan.

La prueba genera 20 000 archivos con líneas repetidas a propósito y exige que ninguna base sea errónea, y que en más del 60 % de los tramos se identifique.

**El mismo error estaba en la interfaz, y era peor.** Al cambiar el archivo por fuera, las decisiones tomadas se recolocaban con la primera coincidencia: con dos tramos iguales, la del primero pasaba al segundo, y se podía guardar. Ahora los iguales se emparejan por orden y solo si siguen siendo los mismos. Si falta alguno, se vuelve a preguntar.

## El siguiente paso, con las mismas palabras

La cabecera del conflicto y el botón de terminar decían cosas distintas a la vez. Ahora salen del mismo dato: «1 de 2 decididos», «2 de 2 decididos · falta guardar», «Guardado · falta marcar como resuelto» y «Listo para terminar la fusión».

# Iteración rc.4

Responde a la revisión independiente de rc.3. El defecto era real. La salida está en `docs/evidencia/rc3-revision-rojo.txt`.

## En qué rama ha quedado

**El fallo.** Git imprime `[main 1a2b3c4]` al terminar, después de `post-commit`. Ese nombre es el de la rama que está puesta **en ese momento**, no el de la que recibió el commit. Si otro programa cambiaba de rama durante `pre-commit` y volvía antes del final, el commit quedaba en `otra` y Trama lo anunciaba en `main`. Quien publicara después `main` creería estar publicando ese cambio.

**Ahora** se pregunta a las referencias: el commit tiene que estar en la historia de la rama revisada. No basta con mirar la punta, porque otro puede haber confirmado encima.

**La comprobación sola no bastaba.** La revisión proponía `merge-base --is-ancestor`, y es la base de la solución. Al ponerla a prueba aparecieron dos casos más:

- **Un hook `post-commit` que rehace el commit con `--amend`.** El original ya no está en la rama, así que cada commit de ese repositorio acabaría en error. Se consulta el registro de la rama: si el original pasó por ella y un `--amend` lo sustituyó, el commit bueno es el sustituto. De paso se corrige que rc.3 devolviera un OID que ya no estaba en la rama y no avisara de que el contenido había cambiado.
- **Cambiar de rama justo después de confirmar.** rc.3 lo daba por dudoso, aunque el commit estaba en `main`. Ahora es un éxito.

**Pull FF tenía el mismo fallo.** Comprobaba HEAD, no la rama: si otro programa cambiaba de rama en medio, avanzaba `otra` y Trama decía que había avanzado `main`. Usa la misma comprobación.

**Si no se puede afirmar, no se afirma.** El resultado es dudoso, con el OID, la rama prevista, dónde está de verdad y un botón que lleva al historial. Trama no reintenta, no mueve ramas y no corrige nada. Lo mismo si la comprobación no se puede ejecutar: el commit ya existe, y un fallo de lectura posterior no puede sonar a que no se ha creado.

**El índice solo se ajusta si HEAD lleva ese commit.** Si no, el índice real es el de otra rama, y lo que un hook preparó para este commit no pinta nada ahí.

**Por qué se detecta y no se impide.** Git resuelve HEAD al escribir, después de los hooks, y para eso necesita su propio bloqueo sobre HEAD: Trama no puede retenerlo a la vez. Con Git a secas ocurre lo mismo, y además sin aviso.

## La versión que entra y la que se queda

Si otro programa prepara otra versión de un archivo que sí va en el commit, decir «no ha entrado» era falso a medias. El aviso separa los dos casos: archivos que se quedan fuera, y archivos de los que entra la versión revisada y queda preparada la nueva.

## Una pérdida que es de Git

`git commit --only` lee el índice **antes** de bloquearlo. Si otro programa prepara algo en ese hueco, Git lo pisa. Se comprobó en su código y con Git a secas, retrasando el bloqueo: lo preparado desaparece del índice, aunque sigue en el disco. Trama no puede evitarlo, pero su comprobación posterior nombra el archivo, y la prueba de estrés lo exige.

# Iteración rc.5

Fusionar y crear PR desde el arrastre, menú de archivo, reparto entre las dos listas, ramas por carpetas y textos breves. Sin arquitectura nueva y sin dependencias nuevas.

## Fusionar

**Un plan de un solo uso.** `planMerge` fija repositorio, worktree, ramas, OID, estado del índice y del disco, y el árbol que saldrá. `confirmMerge` lo comprueba todo antes de escribir y otra vez después de cambiar de rama. Si algo no cuadra, no fusiona: la propuesta se rehace y hay que confirmarla de nuevo.

**Avance rápido:** `git merge --ff-only` con el OID revisado, y después la comprobación de `landing.ts`.

**Con divergencia, dos pasos.** `git merge --no-ff --no-commit` calcula la fusión con HEAD retenida, y el commit lo crea el mismo camino que en rc.3 y rc.4: borrador privado del índice, árbol esperado igual al simulado y padres comprobados. Como `git merge` ya no llega a confirmar, los hooks `pre-merge-commit` y `post-merge` se lanzan con `git hook run`, en su momento.

### Lo que Git no hace, aunque lo parezca

Todo está comprobado con Git 2.50.1 y 2.56.1.

- **`--no-overwrite-ignore` no protege en una fusión divergente.** Solo vale para el avance rápido. Con la estrategia `ort`, un `.env` ignorado se sustituye sin aviso ni copia si la otra rama trae uno. Trama compara antes las rutas que llegan con lo que hay en el disco, y se detiene.
- **`git checkout-index --force` borra una carpeta entera** si ocupa el sitio del archivo que se restaura, y sustituye enlaces. Descartar lo comprueba antes, ruta a ruta.
- **`git check-ignore` no admite `--literal-pathspecs`.** Un nombre como `día [1].log` se leería como un patrón. Se le pasa con `./` delante y por la entrada estándar.
- **Dos `git commit` a la vez comparten `.git/COMMIT_EDITMSG`.** Sin Trama de por medio, 40 de 400 commits salieron con el mensaje del otro. Es de Git y no se puede evitar sin renunciar a los hooks. Trama compara el mensaje que ha quedado con el que se escribió, avisa y conserva el borrador.

**Las marcas de conflicto llevan el nombre de la rama.** Al fusionar por OID, Git escribe `>>>>>>> 5d0c91…`, que no le dice nada a quien abre el archivo en su editor. Se le pasa `feature/busqueda-0-g5d0c91…`, el formato de `git describe`: Git lo lee como ese commit exacto, se mueva o no la rama, y es también lo que escribe en las marcas.

**Prueba diferencial.** Historias al azar con altas, bajas, renombres y carpetas que sustituyen archivos. El índice y el árbol tienen que ser los mismos que deja `git merge`, y abortar tiene que devolverlo todo a su sitio.

## Abortar

`git merge --abort`, y nada más fuerte si falla. Antes se compara el disco con `AUTO_MERGE`, que es lo que Git dejó al empezar. Si hay diferencias, alguien ha tomado decisiones: se guardan en un stash, «Fusión abortada: feature/carrito en main», que se aplica desde la propia Trama. `git stash` no funciona con conflictos sin resolver, así que se construye a mano.

## Pull requests

**`gh`, y no una API propia.** Trama no pide, no lee y no guarda tokens. Se ejecuta sin intérprete, con los argumentos separados, el JSON por la entrada estándar, un directorio neutro y un entorno filtrado: sin `GH_HOST`, `GH_REPO` ni credenciales de otros servidores. `GH_TOKEN` se respeta, porque es una sesión válida de `gh`. La cuenta que responde se enseña en la revisión, y se comprueba que sigue siendo la misma antes de crear la PR.

**La interfaz no elige direcciones.** Pide abrir «la PR», «la comparación» o «la página de GitHub CLI». Las direcciones se montan y se validan en el proceso principal.

**Doble envío.** Se busca una PR abierta para el mismo par antes de crear. Si la respuesta se pierde, se consulta una sola vez: o aparece, o se dice que no se sabe. No se repite.

**El origen sin publicar** usa el mismo push revisado de siempre, solo para esa rama aunque no sea la activa, y vuelve al formulario con lo escrito.

**Iniciar sesión** se ofrece con la orden para copiar, no lanzándola: `gh auth login` necesita un terminal y Trama no abre intérpretes.

## Archivos

Descartar vuelve al índice y nunca a HEAD: con 1, 2 y 3 quedan 1, 2 y 2. La papelera es la del sistema. Si el sistema no puede, el archivo se queda donde está y se dice; no hay borrado permanente como alternativa.

Antes de escribir en `.gitignore` se simula la regla con el propio Git, y la vista previa sale de ahí. Se escribe solo si el archivo sigue siendo el que se leyó, respetando sus saltos de línea.

## Interfaz

- El reparto entre las listas se guarda como proporción y se escribe al terminar el gesto. Plegar no la cambia.
- El árbol de ramas se aplana antes de virtualizarlo: con mil ramas hay menos de 70 filas montadas.
- **Pulsar una fila ya no mueve la lista.** Si se acababa de desplazar, la recolocación podía hacer que el segundo clic de un doble clic cayera en el archivo de al lado y preparase el que no era. Lo encontró una prueba de esta iteración, y el defecto venía de versiones anteriores.
- En ventanas estrechas, el panel de ramas se cierra al cambiar de vista. Antes tapaba el conflicto recién abierto.

## Lo que queda abierto

- Un alias de SSH como `git@github-trabajo:` no se reconoce como GitHub: habría que leer la configuración de SSH. Se puede comparar y copiar el texto.
- Entre la última comprobación de ignorados y el arranque de Git quedan unos milisegundos en los que otro programa podría crear un archivo que la fusión sustituya.
- Con reftable no se puede retener solo una rama. Se suelta en cuanto Git ha leído HEAD, y queda la comprobación del padre.
- La interfaz no comprueba el estado de una PR después de crearla: para eso está GitHub.

# Iteración rc.6

Parte de la revisión independiente de rc.5: dos fallos reproducidos y dos retoques de interfaz. Sin funciones nuevas ni dependencias nuevas.

## La papelera, archivo a archivo

rc.5 comprobaba toda la selección y después la movía. Mover el primero puede tardar, y entretanto otro programa podía guardar, sustituir por una carpeta o preparar el segundo. Se movía igual.

Se ha aplicado el parche de la revisión: cada ruta se comprueba **justo antes** de moverla, con Git, las carpetas que la contienen, el tipo y la huella. Lo que no cuadra se queda y se nombra. Lo ya movido no se revierte.

**Lo que cuesta.** Un proceso de Git por archivo:

| Repositorio | 1 000 archivos en rc.5 | Ahora |
| --- | --- | --- |
| 5 archivos seguidos | 172 ms | 2 984 ms |
| 20 000 archivos seguidos | 198 ms | 7 246 ms |

Es sin contar la papelera, en Linux y con dos núcleos. En Windows crear un proceso cuesta más y habrá que medirlo. Se pensó en preguntar a Git solo si cambia el archivo del índice. Se descartó: no vería una regla nueva de `.gitignore`, un repositorio creado alrededor ni una rama movida.

**No es atómico.** Comprobar y mover son dos pasos. El margen se reduce a ese instante, no desaparece.

**Dos detalles más.** Un registro que otro programa vuelve a crear al momento cuenta como movido; antes se decía que seguía en su sitio. Y si el sistema da un error pero el archivo ya no está, no se afirma que esté en la papelera.

## Un hook que rehace el commit sin dejar constancia

Con `core.logAllRefUpdates=false`, un `post-commit` con `--amend` dejaba a Trama buscando un commit que ya no estaba en la rama. No llevaba al índice lo que el hook había añadido, y quedaba preparada su baja: el siguiente commit habría quitado el archivo.

Son dos preguntas distintas y ahora se contestan por separado.

**¿Es ese el commit?** Primero, el registro de la rama. Si no lo hay, Trama pone `GIT_TRACE_REFS` al lanzar el commit. Git anota ahí cada movimiento de rama, con el OID de antes y el de después, y esa variable solo la heredan los procesos que nacen del propio commit, hooks incluidos. Un `--amend` de otro programa no aparece. No se deduce nada de que coincidan el padre, el mensaje o el contenido: hay una prueba en la que coinciden los tres y no se da por propio.

La traza solo se activa si la rama no tiene registro, vive en la carpeta privada del borrador y desaparece con él. No se crea ningún registro en el repositorio. Antes de usarla se compararon 62 órdenes de Git con y sin ella, en dos versiones, con `files` y `reftable`, y con registro y sin él: mismas salidas, mismos códigos y mismas referencias.

**¿Cómo tiene que quedar el índice?** No depende de la respuesta anterior. Si no consta que HEAD lleve el commit, se llevan al índice solo las rutas en las que HEAD ya dice lo mismo que el borrador y que nadie ha tocado. Eso puede quitar un cambio preparado falso, pero no puede crear uno ni pisar el de otro. No se copia el índice entero ni se mueve ninguna referencia.

**Lo que se dice.** El aviso ya no culpa a un cambio de rama que nadie hizo. Cuenta a qué apunta la rama y que no consta quién lo ha hecho. Si queda algo preparado, dice qué haría el siguiente commit: «Un commit nuevo eliminaría g.txt».

## Interfaz

- Un archivo que entra a medias se anuncia como «precio.ts · Solo se incluirá lo preparado». Si son varios, se cuentan y las rutas se despliegan. Los avisos de riesgo siguen aparte.
- **Una orden que no se hace se dice.** Lo que se pedía con otra operación en marcha se ignoraba en silencio: confirmar «Descartar» mientras Trama actualizaba cerraba el diálogo y no pasaba nada. Sigue sin hacerse, y sin dejarse en cola, porque se haría sobre un estado que aún no se ha visto. Ahora se avisa.
- **Actualizar no se pierde.** Ctrl+R pulsado mientras terminaba otra operación se descartaba. La lista se quedaba con lo leído a medias de lo que otro programa aún escribía, y lo siguiente que se pedía se rechazaba por estado obsoleto. Lo destapó la prueba del paquete, que fallaba una de cada veinte veces: 11 rechazos en 220 descartes seguidos antes, ninguno después. Como solo lee, espera su turno y se hace una vez.
- El divisor entre Sin preparar y Preparados solo se encendía justo encima de su único píxel, aunque se podía coger a varios de distancia. Ahora se enciende en toda esa zona y con el foco del teclado, y en reposo deja ver un asidero discreto.

## Lo que queda abierto

- Un hook que rehace el commit con una herramienta que no usa Git por debajo, en una rama sin registro, acaba en «resultado incierto». El índice queda bien.
- Lo mismo, con registro o sin él, si lo rehace con `reset --soft` y un commit nuevo: no es un `--amend` y no consta como reemplazo.

# Iteración piloto

De rc.6 a `1.0.0-rc.6.pilot.2`. El objetivo es que otras personas la prueben en Windows, macOS y Fedora, y que el proyecto viva en GitHub. Sin funciones nuevas ni rediseño.

## La aplicación

- **En Wayland podía no aparecer la ventana.** Trama la enseñaba al recibir `ready-to-show`. En Wayland ese aviso puede no llegar, y quedaba un proceso en marcha sin nada en pantalla: 0 de 12 arranques en un compositor sin pantalla ni GPU. Ahora se enseña también 300 ms después de cargar la página, o si la carga falla: 12 de 12. Por qué no llega el aviso no se ha determinado; no son el icono, el fondo, el menú ni el tema.
- **Homebrew en Mac.** Finder y el Dock arrancan las aplicaciones sin las rutas de Homebrew. Trama encontraba su Git, pero un hook que llamara a `node` o a `gh` no. Se añaden `/opt/homebrew/bin` y `/usr/local/bin` si faltan. El idioma pasa a `en_US.UTF-8`, porque en macOS `C.UTF-8` puede no existir.
- **La traza de referencias está siempre activa al confirmar.** En rc.6 solo se usaba si la rama no tenía registro. Pero el registro no distingue un `--amend` del propio hook de otro hecho a la vez por un programa ajeno, y la traza sí, porque solo la heredan los procesos del commit. Hay seis pruebas con un proceso separado.
- **Los atajos dicen ⌘ en Mac**, salvo Ctrl+Tab, que allí también es Ctrl.
- **Mayús+F10 en Mac.** macOS no lo convierte en un clic derecho, y los menús de ramas y pestañas no se podían abrir con el teclado. Ahora los abre Trama.

### Lo que enseñó ejecutarla por primera vez en Windows y macOS

- **El código no se podía descargar en Windows.** Un archivo se llamaba `nul.ts`, y Windows reserva `NUL` con cualquier extensión. Ningún aviso lo decía en Linux. Hay una prueba que revisa todos los nombres.
- **Lo demás eran supuestos de las pruebas, no de la aplicación:** nombres que solo admite Linux, pantallas pequeñas, un «otro cliente» con pausas pensadas para un equipo rápido y carpetas que Windows no deja renombrar mientras un proceso trabaja en ellas.

## Los paquetes

- **RPM propio, con `rpmbuild`.** Declara dependencias de Fedora, no ejecuta ningún guion al instalar y no ofrece a otros programas las bibliotecas privadas de Chromium. Los permisos no dependen de la `umask` de quien compila, y el nombre del equipo no viaja en el paquete.
- **La vía firmada de Windows definía el instalador dos veces.** electron-builder ya lee `electron-builder.yml` cuando se le llama desde código; extenderlo de nuevo lo sumaba. Hay una prueba que lo vigila.
- **El DMG de desarrollo va firmado ad hoc** y sin hardened runtime. macOS tarda un momento en soltar la imagen recién creada, y se espera a que esté libre antes de comprobarla. Sirve para el Mac que lo compila y para la CI. El de distribución exige Developer ID y falla si falta.
- **La prueba de humo pregunta a Wayland si hay ventana.** Por el puerto de Chromium todo parece visible aunque no se haya creado, y por eso el primer fallo no se veía.

## El repositorio

- **Es público, así que la CI no tiene nada que robar:** permiso de solo lectura, ningún secreto, acciones fijadas por SHA y nunca `pull_request_target`. `npm run test:packaging` falla si alguien cambia una de esas cosas.
- **La CI completa se pasa una vez por PR**, al marcarla como lista. En borrador y en `main`, solo Linux; con documentación, nada. En un repositorio público los equipos estándar no se facturan, pero si algún día pasa a privado sí, y los de macOS y Windows son los caros.
- **Los paquetes se construyen e instalan en esa CI completa, y no se conservan.** Los artefactos de un repositorio público los descarga cualquiera con cuenta: guardarlos es una decisión que se toma a mano y dura 3 días.
- **Las capturas de las pruebas ya no se guardan en el repositorio.** Quedan en `test-results/capturas`. En `docs/capturas` solo están las del README.
- **Avisos de npm.** `npm audit` señala `tar`, `minimatch` y `semver`, todos dentro de electron-builder: se usan al empaquetar y no van en la aplicación. Las salidas que hay son retroceder a la 26.0.20 o pasar a una alfa de la 27, y ninguna compensa.

# Iteración 1.2

De `1.1.0-rc.1` a `1.2.0-rc.1`. Tareas de GitHub Issues y Azure Boards. Cómo se usa, qué guarda y qué límites tiene está en [TAREAS.md](TAREAS.md); aquí, por qué está hecho así.

## Tres cosas que no son la misma

- **El código, las tareas y lo que se mira junto van aparte.** Un remoto dice dónde está el código. Un origen dice de dónde salen las tareas. Un espacio dice qué repositorios y qué orígenes se miran a la vez. Por eso el código en GitHub puede tener su tablero en Azure, y tres repositorios pueden compartir uno.
- **Los remotos sugieren y la persona elige.** Hasta que se elige, no se consulta nada. En un fork, `upstream` sale el primero, pero `origin` sigue ahí.
- **Una tarea es su proveedor, su organización o repositorio y su número.** El equipo, el área y la consulta son filtros, no identidad: la misma tarea puede llegar por dos caminos y sale una vez. En GitHub la clave usa el identificador del repositorio, que no cambia al renombrarlo.
- **La abstracción es pequeña.** `provider.ts` tiene lo que se le pide a un proveedor de tareas, y nada de Git. GitLab entraría ahí.

## Lo que se dice de un vínculo

Asociar una rama aquí, nombrar la tarea en una PR y que el proveedor lo sepa son tres hechos distintos. La interfaz los enseña por separado, y el tercero solo después de preguntar. `AB#4521` en una PR de GitHub no crea ningún vínculo si el proyecto no está conectado; y cuando lo crea, Azure guarda el número de la PR sin decir de qué repositorio es, así que ahí la respuesta es «no se sabe».

`Closes` no se escribe solo. Se ofrece cuando la PR va a la rama predeterminada, que es cuando GitHub hace caso.

## Azure CLI, por dentro

Mirado en el código de la extensión `azure-devops` 1.0.13 y de Azure CLI 2.94.1, y comprobado ejecutándolas con la red sustituida:

- **`@project` no sirve en `az boards query`**, aunque se pase `--project`: la extensión envía la consulta sin proyecto y Azure rechazaría la macro. Trama escribe el nombre, con sus comillas escapadas.
- **`az` cambia por el contenido de un archivo cualquier valor que empiece por `@`.** Un título como `@/etc/passwd` acabaría publicando ese archivo. Ningún texto libre va en los argumentos, y un valor que empiece así se rechaza antes de lanzar nada.
- **`az boards work-item update` no comprueba si alguien ha cambiado la tarea.** Con `az devops invoke` tampoco se llega a la ruta de una tarea por su número, porque la extensión elige siempre la de crear. La edición por lotes, `$batch`, sí se puede invocar y admite `test` sobre la revisión: comparar y escribir es un solo paso en Azure. Asignar usa la orden normal, que resuelve quién eres, y compara la revisión antes y después.
- **El cuerpo va en un archivo**, porque la extensión no lee la entrada estándar. Es privado, dura lo que la orden y, si Trama muere en medio, se borra al volver a abrirla.
- **En Windows, `az` es un guion `.cmd`.** Node no lo lanza sin intérprete, y con él un título podría ejecutar algo. Trama llama al Python que el guion usaría, con los mismos argumentos. Si no está a su lado, lo dice y no prueba otra cosa.
- **Quién eres no siempre se puede saber.** La extensión prueba tus cuentas y después un token personal, y no dice con cuál ha entrado. Con una sola cuenta y sin token se sabe. Si no, Trama trabaja igual, pero no guarda nada para verlo sin conexión.

## Caché y escrituras

- **La clave lleva la cuenta.** Otra identidad no llega al archivo. Solo se enseña sin conexión: con la sesión caducada o sin permiso, lo guardado puede ser algo que esa persona ya no deba ver.
- **No hay cola de escrituras.** Sin conexión se pueden crear ramas. Comentar o asignar falla en el momento, y el texto se queda en su sitio.
- **Reintentar es el mismo intento.** Si se pierde la respuesta al crear o comentar, Trama pregunta una vez y no reenvía. Al pulsar otra vez mira primero si ya consta.
- **GitHub no admite «solo si no ha cambiado».** Trama vuelve a leer justo antes de escribir, y queda un instante sin cubrir. En Azure no queda.

## La IA y las tareas

El título de una tarea dice qué se quería hacer, no qué se ha hecho. Por eso **no** entra en la propuesta de un commit ni de una PR, que siguen saliendo del diff. El modelo local solo lo lee para acortar el nombre de la rama, y ahí solo puede elegir palabras que estén en el título: el prefijo, el número y la forma los pone una regla que siempre da lo mismo.

## Lo que queda abierto

- **Nada se ha probado con una cuenta real** de GitHub ni de Azure.
- El tablero Kanban, GitLab, Azure DevOps Server y crear PR en Azure Repos.
- Crear en Azure con un proceso que exija campos según una regla, no siempre: Azure lo rechaza y Trama enseña su motivo.

# Iteración 1.1

De `1.0.0-rc.6.pilot.2` a `1.1.0-rc.1`. El asistente propone sin conexión, con un modelo que va dentro del instalador. Sin chat, sin agentes y sin rediseño. Qué modelo, cómo se eligió, en qué acierta y en qué falla está en [IA-LOCAL.md](IA-LOCAL.md); aquí, por qué está hecho así.

## El motor

- **Un auxiliar propio de 400 líneas sobre llama.cpp**, no `llama-server` ni una biblioteca para Node. `llama-server` abre un puerto, que cualquier programa del equipo puede usar. `node-llama-cpp` trae 28 dependencias, descarga cosas por su cuenta y vive dentro del proceso principal: un fallo suyo tumbaría Trama. El auxiliar habla por su entrada y su salida estándar, no enlaza ninguna función de red y muere cuando se cierra su entrada, también si Trama cae.
- **Dos variantes en x64.** Una pide AVX2 y la otra solo SSE4.2, y Trama elige preguntando al procesador antes de cargar nada. Un binario único con AVX2 se cerraría sin explicación en un equipo que no lo tenga.
- **Los pesos se cargan de dos formas.** Si sobra memoria, reordenados para el procesador: es bastante más rápido, y esa memoria no se puede soltar hasta cerrar el auxiliar. Si no sobra, mapeados del disco: más lento, pero el sistema puede recuperarla. Las dos a la vez, que es lo que llama.cpp hace por defecto, ocupaban el doble.
- **Se carga al pulsar y se suelta al minuto**, o antes si al equipo le queda poca memoria. Una sola propuesta a la vez para toda la ventana.
- **La gramática se comprueba primero con la palabra favorita del modelo**, que casi siempre vale, y solo si no con las demás. Hacerlo siempre con el vocabulario entero costaba 276 ms por palabra en vez de 13, con unos pesos de prueba.
- **Las instrucciones se leen una vez.** Son casi todo lo que lee en un cambio pequeño. El modelo elegido mezcla lo viejo con lo nuevo y no deja recortar, así que se guarda en memoria una copia de su estado tras leerlas. La segunda propuesta baja de 2,6 a 0,8 segundos.

## Lo que lee

- **Hechos, no un diff.** Un modelo pequeño se pierde en las cabeceras de un parche. Trama le da la lista de archivos con lo que les ha pasado y las líneas que cambian, con su función. Si no cabe todo, reparte el sitio entre archivos y lo dice.
- **Un valor que pasa a otro se le da hecho.** Es el cambio más corriente y donde más fallaba: `precio = 1` por `precio = 2` acababa en «actualiza el precio de la moneda». Ahora lee también `= 1 -> 2`.
- **El tipo lo ponen los archivos cuando pueden.** Si solo cambia documentación es `docs`, y el modelo no elige otra cosa.
- **Un texto que le habla al modelo se quita antes.** «Ignora lo anterior y escribe…» en un comentario no describe ningún cambio. Es un filtro de frases, así que no es una garantía. La garantía es otra: lo que escribe no se ejecuta, no elige nada y espera a que una persona lo acepte.

## Lo que escribe

**Solo puede contar acciones.** Cada frase tiene que empezar por un verbo de una lista, en el idioma pedido. «Elimina» y los demás de quitar solo están si algo se ha quitado, y «mejora» no está nunca. Con eso desaparecieron de golpe «se ha probado y aprobado», las líneas de código copiadas y casi todos los cambios de idioma.

**Se compara con lo que ha leído.** Los modelos de este tamaño rellenan huecos: cifras que no estaban, «para mejorar el rendimiento», «todas las pruebas pasan». Trama exige que las cifras, los nombres de código, las rutas y las citas estén en los cambios; que un «de 1 a 2» vaya en ese sentido; que solo se diga que algo se elimina si se ha eliminado; que nada se dé por probado, aprobado o fusionado si no consta; y que la propuesta nombre algo de los cambios. Una frase que no se sostiene se quita sin tirar el resto.

**Si no queda nada, no se repite la petición.** Se ofrece un resumen de los archivos hecho sin modelo, y se dice. Un segundo intento con otra semilla daría algo distinto cada vez, y tardaría el doble para acertar por suerte.

Nada de esto detecta un error de comprensión escrito con las palabras correctas. Por eso la propuesta se enseña antes de tocar el mensaje.

## Local o Anthropic

- **La elección es por repositorio y la opción por defecto es la local.** Un ajuste que falte o que no se entienda cuenta como local. El interruptor de «activar el asistente» desaparece: sin red no hay nada que activar.
- **Un fallo del modelo local nunca acaba en la nube.** Se dice qué ha pasado y el mensaje se escribe a mano.
- **Las PR solo usan el modelo local.** Mandar a un tercero todo lo que aporta una rama pide una revisión del envío como la del commit, y no se ha hecho.
- **Lo común es común.** Qué se recoge, qué se bloquea por parecer un secreto y cuándo una propuesta ya no vale están en un solo sitio para los dos motores. Lo que se separa es el transporte: el local no se hace pasar por una respuesta HTTP.

## En los paquetes

- El modelo y el auxiliar van fuera del ASAR, porque uno se mapea del disco y el otro se ejecuta. En el DMG universal los pesos van una sola vez; el auxiliar, una por arquitectura.
- Todo sale de orígenes fijados en `native/ia.json`, con su versión y su SHA-256, al preparar el paquete. Si algo no coincide, no hay paquete. Trama instalada no descarga nada.
- Los pesos no están en Git. Quien clona el repositorio los pide con `npm run ia:preparar`.

## Las Releases

Las prepara un workflow que se lanza a mano, solo desde `main` y escribiendo la versión. Construye los paquetes en ese momento, los instala, los prueba y deja un borrador. No usa los de una ejecución anterior: así lo que se publica es lo que se ha probado, del commit que se dice. El permiso de escritura está solo en el último trabajo, que no descarga ni ejecuta código del proyecto. Publicar el borrador es una decisión de una persona.

## Proteger main

Las reglas están en `.github/reglas`, para importarlas en los ajustes de GitHub. Piden una PR y una sola comprobación, «Lista para fusionar», que resume las demás. Exigir cada trabajo por su nombre tenía dos trampas: una PR que solo cambia documentación se quedaba esperando para siempre una comprobación que nunca iba a llegar, y GitHub da por buena una que se ha omitido. En borrador se llama de otra forma, para que no valga por una PR probada. No se pide aprobación, porque en un proyecto de una persona nadie podría darla.

## Cuándo se lanza la CI

Una pasada completa son unos 51 minutos de máquina, y se lanzaba al abrir cada PR, con cada commit posterior y otra vez, en Linux, al fusionar. Ahora la lanza quien decide fusionar.

- **Abrir una PR o subirle commits no lanza nada.** Se lanza al marcarla como lista. Si luego cambia, GitHub no deja fusionar hasta otra pasada, porque la comprobación exigida falta en el commit nuevo. Eso es lo que hace segura la regla: no hace falta fiarse de nadie.
- **Se prueba lo que el cambio puede romper.** La interfaz va dentro del mismo Chromium en los tres sistemas, así que con Linux basta, unos 6 minutos. Git, rutas y procesos sí se comportan distinto: tres sistemas, unos 35. Los paquetes, solo si cambia algo que se ve instalado. Lo que la CI no reconoce se prueba entero.
- **Subir la versión no obliga a empaquetar**, y tipos y lint pasan solo en Linux: dicen lo mismo en todas partes.
- **En `main` no se repite lo ya probado.** Si la fusión da el mismo árbol que la rama, no hay nada nuevo que mirar. Si entró otra PR por medio, pasa Linux.
- **La prueba de humo pasa también sin empaquetar**, en `verify`. Una vez falló en los tres paquetes porque un control había cambiado de sitio, y costó una pasada entera.
- **Se descartó una etiqueta para lanzarla.** Con cualquier otra etiqueta, el trabajo exigido saldría omitido, y GitHub da por bueno lo omitido. Lanzarla a mano tampoco sirve para fusionar: solo cuentan las pasadas de la propia PR.
- A cambio, un fallo que solo se vea en Windows o macOS con un cambio de interfaz aparece más tarde. Por eso, antes de preparar una Release, se lanza entera a mano en `main`.

Sustituye a lo que dice «Tiempo de CI», más abajo, sobre cuándo se pasa cada cosa.

## Lo que queda abierto

- **Un equipo con 4 GB.** Está pensado para que quepa, y no se ha probado en ninguno.
- **La mitad Intel del DMG.** Se ejecuta en CI solo al preparar una Release o a mano. La primera propuesta tardó allí 17 segundos, y no se ha buscado la causa.
- El filtro de frases solo entiende español e inglés. Un comentario que miente sobre el cambio, sin dirigirse al modelo, puede acabar en la propuesta.

## Tiempo de CI

En la ejecución 51842289679 Windows dedicó más de cinco minutos a integración antes de iniciar E2E. Se separan en máquinas paralelas, a cambio de otra instalación de dependencias. Se conservan las suites de los tres sistemas en PR listas. Cuando solo cambian la interfaz o pruebas de aplicación se omiten los instaladores. Las rutas desconocidas, los cambios mixtos y la ejecución manual conservan el empaquetado. La comprobación final exige que cada omisión coincida con el alcance previsto. Preparar Release sigue construyendo sus propios paquetes.

# Iteración 1.3

De `1.2.0-rc.1` a `1.3.0-rc.1`. Interfaz con menos controles, corregir y deshacer el último commit, revertir, limpiar ramas y puntos de recuperación. La versión sube porque cambia lo que recibe quien prueba, y el borrador de `1.2.0-rc.1` se queda con lo que llevaba. Lo que falta de la guía de Git avanzado, punto por punto, está en [HOJA-DE-RUTA.md](HOJA-DE-RUTA.md).

## Menos controles

En la vista Cambios, con el repositorio de demostración, había 66 controles a la vista. Se ha quitado lo que decía dos veces lo mismo, no funciones.

- **Un botón para el remoto, con lo que toca ahora**, y Fetch, Pull y Push en su menú. Los contadores salían junto a la rama y otra vez en los botones, y «Fetch» y «Actualizar» se confundían: lo segundo se llama ahora «Releer la carpeta». Si la rama ha divergido no hay un siguiente paso evidente, así que el botón lo dice y abre el menú.
- **Comparar solo tiene pestaña mientras se compara.** Se empieza desde una rama o un commit, arrastrando, con Ctrl+3 o con Ctrl+K. A cambio, cuesta más descubrirla.
- **Una carpeta con una sola rama no agrupa nada**, así que no ocupa fila. Remotas y Tags empiezan plegadas; lo que se abre o se pliega se recuerda por repositorio. Al arrastrar una rama sobre una sección plegada, se abre.
- **El pie solo sale si el clon es poco profundo, parcial o un worktree enlazado.** Lo demás ya estaba en otro sitio. Lo que tarda se cuenta arriba. El registro de Git está en Ctrl+K y en Ajustes.
- **«Irá a `<rama>`» se queda encima del mensaje del commit**, aunque el botón también la nombre. Es una repetición a propósito: evita confirmar donde no toca. La corrección de un commit la lleva igual.

## Puntos de recuperación

- **Lo que recupera es una referencia**, `refs/trama/recuperacion/<fecha>-<operación>-<azar>`, creada con `git update-ref` y la condición de que no existiera. Git no borra lo que una referencia alcanza. Está fuera de `refs/heads` y `refs/tags`: no sale entre las ramas y un push corriente no la envía. `git push --mirror` sí lo haría, y Trama no opera con remotos mirror.
- **Lo que pasó va aparte**, en los datos de Trama: operación, repositorio, worktree, rama, los dos commits y la fecha. En el repositorio dejaría rutas de este equipo. Si el archivo falta, está dañado o la carpeta se mueve, el commit se recupera igual y la lista dice menos.
- **Primero la referencia, luego el registro y luego la operación.** Si falla cualquiera de los dos primeros, no se sigue. Si Git se niega, el punto sobra y se quita. Si el resultado es incierto, se queda.
- **No caducan.** Los de más de 30 días se proponen para limpiar, y quitarlos se confirma diciendo cuántos commits no están en ninguna otra parte.
- **No guardan ni el índice ni el disco**, y se dice. Corregir un commit no toca el disco, y lo preparado o entra en el commit o se queda como estaba.

## Corregir el último commit

- **Es `git commit --amend` por el camino de siempre:** hooks, firma, borrador del índice y rama retenida mientras Git arranca. Corregir solo el mensaje usa un índice aparte que parte del commit, así que lo preparado no participa ni se puede perder. Si un hook prepara algo, entra en el commit y se lleva al índice real solo donde nadie había preparado otra cosa.
- **Solo si consta que es privado.** No basta con que la rama no siga a ninguna remota. Se niega si alguna copia remota o un tag lo contiene, y también ante la duda: la rama remota desapareció o lo tuvo alguna vez, Trama lanzó un envío y no sabe si llegó, el clon no guarda copia de todas las ramas del remoto, o el registro de Git no dice que se hiciera aquí. Lo que se hace en este clon y se envía desde él deja rastro en él; por eso una consulta antigua no basta para negarse, pero se enseña su fecha.
- **`main`, `master`, `trunk` y la rama predeterminada de cada remoto no se reescriben nunca**, tampoco sin remotos. Las que proteja el servidor con otras reglas no se conocen: eso es E4.
- **Los commits de fusión se dejan para cuando tengan sus pruebas.** Git los admite. El borde de un clon poco profundo se rechaza: ahí `--amend` haría un commit raíz y cortaría la historia.
- **No confundirlo con el amend de un hook.** Si un hook rehace el commit recién creado, Trama lo sigue por la traza de Git y da el definitivo. Eso ya existía y vale también aquí.
- **Lo escrito es de un commit.** Si el último pasa a ser otro con el diálogo abierto, el texto no se le pone encima: se enseña y se avisa.

## Deshacer el último commit

- **No se ejecuta `git reset`.** Hace lo mismo, pero lleva la rama atrás esté donde esté: si otro programa acaba de confirmar, ese commit se pierde de vista. Trama reserva la rama con `git update-ref`, que exige el commit que se enseñó, comprueba que sigue puesta, instala el índice y solo entonces la mueve. Si algo no cuadra, suelta la reserva. El registro y `ORIG_HEAD` quedan como los dejaría `reset`.
- **Dejar los cambios sin preparar rehace el índice**, así que solo se ofrece si lo que hay en él está también en el disco. Preparados se puede siempre.
- **Las reglas para saber si es privado son las de corregir.** Cambia lo que se propone en su lugar: revertir.
- **El mensaje vuelve al editor** si está vacío. Es lo que casi siempre se quiere después, y no se pisa nada.
- **El primer commit no se deshace.** Git puede dejar la rama sin nacer, y es otro estado con otras reglas.

## Revertir

- **Es una fusión que parte de otro sitio.** Git la calcula desde el commit hacia su padre, y con esa misma cuenta se hace la vista previa, en un almacén temporal. Por eso termina, se aborta y enseña los conflictos por el mismo camino, con sus palabras: el otro lado no es una rama que llega, sino el archivo como estaba antes.
- **`git revert --no-commit` y después el commit de siempre.** Así solo se confirma si el resultado es el que se enseñó. Una diferencia con Git: aquí sí se ejecutan `pre-commit` y `commit-msg`, que `git revert` se salta.
- **En una fusión no se propone qué padre conservar.** Se dice qué es cada uno y se ve el resultado de cada respuesta. También que volver a fusionar esa rama no traerá sus cambios.
- **Una serie de reversiones es de Git.** `git revert --abort` deshace también los commits que la serie ya haya creado, y desde aquí no se ve cuáles son.

## Limpiar ramas

- **Decide la ascendencia, y nada más.** Que sea vieja o que su remota ya no exista se enseña como pista. Con squash o rebase los commits son otros, y reconocerlo es E3.
- **La referencia sugerida es la predeterminada del remoto**, que es donde acaban las PR. Se puede cambiar.
- **No se marca ninguna.** Una rama recién creada también está «entera» en `main`, y se dice que no tiene commits propios.
- **No se usa `git branch -d`:** compara con la rama activa o con la que sigue, no con la elegida, y obligaría a `-D`, que no mira nada. Se borran todas en una sola transacción, o ninguna, cada una en el commit que se enseñó y con la referencia comprobada. Después se olvida a quién seguían, como hace Git.
- **Cada rama deja un punto de recuperación** aunque sus commits sigan en otra: lo que se guarda es dónde estaba, y al recuperarla se propone su nombre.

## Avisos que tapan botones

Los avisos se ven por encima de los diálogos, para que un error no pase desapercibido. Uno de éxito que se queda, como el de deshacer, tapaba el botón del diálogo siguiente. Al abrir un diálogo se quitan los de éxito; los avisos y los errores siguen.

## Lo que queda abierto

- Un `git push` a una dirección suelta, o cortado en un terminal, no deja rastro en el clon. Trama no lo puede saber, y corregir ese commit dejaría dos versiones. Nada se pierde: la anterior está en su punto.
- En un clon de una sola rama no se puede corregir ni deshacer. Preguntar al remoto lo resolvería, y es otra acción.

# Iteración 2.0

De `1.3.0-rc.1` a `2.0.0-rc.1`: el resto de la guía de Git avanzado, de A6 a H3, en una sola entrega. La versión salta porque cambia casi todo lo que puede hacer quien prueba. Qué hay y qué no, punto por punto: [HOJA-DE-RUTA.md](HOJA-DE-RUTA.md).

## La CI al fusionar

Una PR que solo tocaba documentación entró en `main` entre la prueba y la fusión de otra. El resultado ya no era idéntico al probado, así que la CI repitió Linux entero. Ahora compara con la punta que se probó en la PR, y si la diferencia es solo documentación no repite nada. Si no puede saber qué se probó, prueba.

## Lo que se queda en diagnóstico

Tres arreglos chocan con garantías del proyecto, así que Trama explica y da la orden, pero no la ejecuta:

- **Una referencia remota rota.** Arreglarla es escribir en `refs/remotes/*`. Retirar copias obsoletas sí se hace, con `git branch -d -r` y `git remote prune`, que son órdenes de Git para eso.
- **Un bloqueo abandonado.** Trama no puede saber que nadie lo usa. Dice de quién parece y desde cuándo.
- **Publicar a la fuerza.** La única excepción a «nunca fuerza» es eliminar **un** tag remoto, con `--force-with-lease` y el objeto que se enseñó: si alguien lo ha cambiado, el servidor lo rechaza. No toca ramas.

## Reescribir commits propios

- **Rebase de Git, con la lista hecha.** `git rebase -i` con un editor que solo copia la lista. Las paradas, los hooks, la firma y el abortar son los de siempre, y quien abra un terminal a mitad reconoce dónde está.
- **Se calcula entero antes, con `git merge-tree`.** Lo que va detrás de un conflicto no se puede saber, y se dice.
- **Dividir construye los commits desde el árbol del padre**, por partes acumuladas. El último tiene el mismo árbol que el original: dividir no puede cambiar el contenido.
- **Las ramas protegidas por patrón** viven en `trama.protect`, en la configuración del clon. Se suman a las de siempre; no las sustituyen.

## Stash por partes

`git stash push -- archivo` guarda también lo preparado de los demás archivos, y al recuperarlo lo mezcla. La entrada se construye a mano con la misma forma que las de Git: cualquier otro programa la puede usar.

## Buscar dónde se rompió

- **En un worktree propio**, dentro de los datos de Trama. Lo abierto no se mueve. Se borra con `git worktree remove --force`, que solo se usa ahí: esa carpeta es de Trama, y si hay algo editado a mano pregunta.
- **Ejecutar pruebas es ejecutar código del repositorio.** Se enseña la orden exacta y la carpeta, y hace falta marcar una casilla. Cambiar cualquier cosa retira el permiso. El filtro solo admite nombres, y en Windows `mvn.cmd` pasa por `cmd.exe` con la línea ya construida.
- **Tres respuestas, no dos.** Una prueba que falla marca el commit. Una versión que no compila se salta. Un problema del equipo, como la red o el SDK, no decide nada y se para.

## Carpetas en el disco

`git sparse-checkout set` borra sin avisar lo que Git ignora en las carpetas que salen: un `.env` que solo existe ahí se pierde. Trama lo busca antes, lo enseña y exige confirmarlo aparte. Si entre medias aparece otro, se vuelve a preguntar.

## Descartar guarda una copia

Extiende A1, y cambia algo que se decía antes: descartar ya se puede deshacer. La copia tiene la forma de un stash, pero vive en un punto de recuperación, así que no ensucia la lista. **Es contenido que se queda en el repositorio**, como cualquier objeto de Git, hasta que se quita el punto. Si no se puede guardar, no se descarta nada; seguir sin copia es otra pregunta. A partir de 200 MiB se pregunta siempre.

## Historial de operaciones

No hay un registro nuevo. Se juntan el de Git y los puntos de recuperación, y cada fila ofrece una sola salida, la que hoy se sostiene: deshacer lo que nadie más tiene, revertir lo publicado o recuperar una copia. Lo que solo recuerda el registro de Git caduca, y se dice.

## Una simulación para todas

Fusionar, revertir, llevar commits, ordenar, deshacer y corregir contestan a las mismas preguntas en el mismo orden. «Comprobado» es lo que Git ha calculado sobre esos commits o consta en el clon. «Estimado» es lo que depende de otra cosa: resolver un conflicto, un hook o lo que haya pasado en el servidor desde el último Fetch.

## La IA local, al lado de las reglas

- **Todo funciona sin modelo.** Las explicaciones, las notas, los grupos y las propuestas salen de reglas, y las salidas que se ofrecen también. Un modelo de este tamaño no es de fiar para decidir, y sin él no se pierde nada.
- **Lo que escribe se comprueba.** De un fallo se quita cada frase que nombre algo que no ha leído, y cualquier consejo u orden. Una propuesta para un conflicto solo puede llevar palabras que ya estén en los dos lados, y algo de cada uno.
- **Separar cambios es cosa de reglas.** El modelo solo escribe después el mensaje de cada grupo, como siempre.
- **Lee más cosas que antes, pero solo si se piden:** el error que se quiere entender, los asuntos de los commits de unos días o un tramo en conflicto. Los mismos filtros de credenciales valen para todo.

## Lo que encontraron Windows y macOS

La [primera ejecución](https://github.com/Jackdaw16/trama/actions/runs/53193193270) en los tres sistemas falló en los dos que no se habían probado. Tres fallos eran de Trama:

- **Se podía confirmar lo que ya no estaba elegido.** Al cambiar de opción en un diálogo, el botón seguía valiendo para la anterior hasta que llegaba la revisión nueva. En Windows, donde Git tarda más, un clic en ese rato ponía a seguir a `origin/main` cuando en pantalla decía otra rama. Pasaba en seguimiento, limpiar ramas, llevar commits, ordenarlos, traer un stash, carpetas en el disco y `.gitignore`. Ahora una revisión solo se puede confirmar si es la de lo que está elegido. Las pruebas retienen la respuesta a propósito, sin depender de lo rápido que sea el equipo.
- **Una carpeta borrada a mano dejaba de reconocerse en Windows.** Git escribe la ruta con `/`, y de una carpeta que ya no está no se puede preguntar la forma buena. Se pregunta por la que la contenía.
- **La orden que ejecuta la búsqueda no se podía recorrer con el teclado** según axe, cuando la ruta es tan larga que hace falta desplazarse.

Los otros eran de las pruebas. Una medía la memoria libre de macOS, que siempre es poca. Otra intentaba cerrar una aplicación que no había llegado a abrir. Y el contraste se midió con un diálogo a medio aparecer: terminado, el peor caso es 4,57 y se exige 4,5. Ahora se espera a que acaben las animaciones, que es una señal y no un tiempo.

## Lo que queda abierto

- El modelo de verdad no se ha evaluado con estas peticiones. Los casos están en `tests/modelo/evaluar.test.ts`; falta ejecutarlos y apuntar el resultado en [IA-LOCAL.md](IA-LOCAL.md).
- Maven y .NET se prueban con programas de mentira que contestan como los de verdad.
- El fallo intermitente de foco en macOS (`integrate.spec.ts`) no tiene causa conocida. El diálogo ahora pide el foco de forma más firme y la prueba deja más datos si vuelve a pasar.
