# Git avanzado: hoja de ruta

Lo acordado para después de 1.2, punto por punto. Una entrega cubre una fase o parte de ella, con su interfaz, sus pruebas y su documentación. Los números de versión agrupan; no obligan.

**Verificado**: hecho y con pruebas. **Parcial**: hay una parte, y se dice cuál. **Pendiente**: sin empezar. Estado al 27-12-2026.

## 1.3 · Commits y ramas

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| A1 | Recuperación básica | **Verificado** | Punto antes de sustituir o deshacer un commit y de borrar una rama, lista, abrir en otra rama, comparar y quitar con confirmación |
| A2 | Corregir el último commit | **Verificado** | Solo el mensaje o con lo preparado, con la diferencia final. No admite commits de fusión |
| A3 | Deshacer el último commit local | **Verificado** | Cambios preparados o sin preparar. No admite fusiones ni el primer commit |
| A4 | Revertir | **Verificado** | Vista previa por archivo, conflictos, terminar y abortar. En una fusión hay que elegir el padre que se conserva. Uno cada vez, y no el primer commit |
| A5 | Limpiar ramas | **Verificado** | Por ascendencia, con la referencia a elegir. No reconoce lo integrado con squash |
| A6 | Seguimiento y nombres | Parcial | La primera publicación configura el seguimiento. No se cambia ni se renombra |
| A7 | Tags | Parcial | Se ven, se localizan y se comparan |

«Verificado» quiere decir con pruebas, en Linux. Qué sistemas faltan está en [VALIDATION.md](../VALIDATION.md).

Prueba de salida, cumplida en `amend.test.ts` y `amend.spec.ts`: corregir el mensaje conserva lo preparado y lo que no; el original se abre tras reiniciar, también después de `git gc`; si otro proceso mueve HEAD, se cancela.

## 1.4 · Salud del repositorio

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| B1 | Referencias rotas | Pendiente | |
| B2 | Bloqueos | Parcial | Se explica que otro proceso tiene el índice y nunca se borra. Falta decir en qué worktree y cómo comprobarlo |
| B3 | Conectividad | Parcial | Distingue credenciales, clave del servidor, red, repositorio inexistente y rechazo. Faltan las comprobaciones |
| B4 | Operaciones pendientes | Parcial | Reconoce fusión, rebase, cherry-pick, revert y bisect. Termina o aborta la fusión y la reversión de un commit |
| B5 | Reflog visual | Pendiente | |
| B6 | Integridad | Pendiente | |

## 1.5 · Cambios selectivos

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| C1 | Cherry-pick | Pendiente | |
| C2 | Mover commits a otra rama | Pendiente | |
| C3 | Preparar y retirar líneas | Parcial | Por bloques |
| C4 | Stash avanzado | Parcial | Guardar todo y aplicar, con índice y disco aparte |
| C5 | Parches | Pendiente | |

## 1.6 · Historial e investigación

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| D1 | Historial de archivo y blame | Pendiente | |
| D2 | Historial de líneas | Pendiente | |
| D3 | Búsqueda avanzada | Parcial | Por asunto, autor u OID en lo ya cargado |
| D4 | Recuperar un archivo | Pendiente | |
| D5 | Range-diff | Pendiente | |

## 1.7 · Trabajo paralelo y remotos

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| E1 | Worktrees | Parcial | Se abren en pestañas y no se pisan. No se crean ni se retiran |
| E2 | Remotos | Pendiente | |
| E3 | Sincronización | Parcial | Commits por traer y por publicar, y Pull solo si es avance rápido |
| E4 | Protección | Parcial | `main`, `master`, `trunk` y la predeterminada del remoto no se reescriben. Faltan los patrones por proyecto |
| E5 | Identidad | Pendiente | |

## 1.8 · Rebase interactivo

F1, F2 y F3, pendientes. F3 puede partir de los puntos de A1.

## 1.9 · Herramientas especializadas

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| G1 | Bisect asistido | Pendiente | |
| G2 | Submódulos | Parcial | Se ven y no se tocan |
| G3 | Git LFS | Pendiente | |
| G4 | Sparse checkout | Pendiente | |

## 2.0 · Recuperación y asistencia

| | | Estado | Qué hay |
| --- | --- | --- | --- |
| H1 | Historial de operaciones | Parcial | Solo lo que deja un punto de recuperación: A2, A3 y A5 |
| H2 | Simulación | Parcial | Cada operación tiene su revisión; no hay una común |
| H3 | IA local | Parcial | Propone el mensaje del commit y el texto de una PR |
