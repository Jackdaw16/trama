# Git avanzado: hoja de ruta

Lo acordado para después de 1.2, punto por punto. Los números de versión agrupan; no obligan. Con 2.0.0-rc.1 están todos hechos.

**Verificado**: hecho, con interfaz y con pruebas. Estado al 01-01-2027. Las pruebas de 1.3 (A1 a A5) han pasado en Windows, macOS y Linux. **Las de todo lo demás han pasado en Linux**; en Windows y macOS, la primera ejecución encontró fallos ya corregidos, y falta repetirla. Qué se ha comprobado y cómo está en [VALIDATION.md](../VALIDATION.md).

## 1.3 · Commits y ramas

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| A1 | Recuperación básica | **Verificado** | Punto antes de sustituir o deshacer un commit y de borrar una rama; abrir en otra rama, comparar y quitar |
| A2 | Corregir el último commit | **Verificado** | Solo el mensaje o con lo preparado. No admite commits de fusión |
| A3 | Deshacer el último commit local | **Verificado** | Cambios preparados o sin preparar. No admite fusiones ni el primer commit |
| A4 | Revertir | **Verificado** | Con vista previa, también de una fusión. Uno cada vez, y no el primer commit |
| A5 | Limpiar ramas | **Verificado** | Las que están enteras en otra, también con squash o rebase |
| A6 | Seguimiento y nombres | **Verificado** | Cambiar, quitar y renombrar sin tocar la rama remota |
| A7 | Tags | **Verificado** | Crear, ver, publicar uno, traer y eliminar, con lo local y lo remoto por separado. No firma tags ni los mueve |

## 1.4 · Salud del repositorio

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| B1 | Referencias rotas | **Verificado** | Dice cuáles y por qué, y da la orden. **No las repara**: habría que escribir en `refs/remotes/*` |
| B2 | Bloqueos | **Verificado** | Cuáles, en qué worktree y desde cuándo. **No los borra** |
| B3 | Conectividad | **Verificado** | Leer y escribir en cada remoto, con `push --dry-run`. Con remotos locales; no con servidores de verdad |
| B4 | Operaciones pendientes | **Verificado** | Seguir, saltar y abortar merge, rebase, cherry-pick y revert |
| B5 | Movimientos | **Verificado** | Por dónde ha pasado cada rama, con filtros, y las ramas que ya no están |
| B6 | Integridad | **Verificado** | `git fsck` a petición, con progreso y cancelable. Explica; no arregla |

## 1.5 · Cambios selectivos

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| C1 | Cherry-pick | **Verificado** | Varios, en otro orden, a otra rama o a una nueva. No copia fusiones |
| C2 | Mover commits | **Verificado** | Los últimos, si son privados. Se retiran del origen cuando ya están en el destino |
| C3 | Líneas | **Verificado** | Preparar, retirar y apartar líneas sueltas |
| C4 | Stash avanzado | **Verificado** | Por archivos, bloques o líneas, ver antes de aplicar, traer solo algunos y abrir en una rama |
| C5 | Parches | **Verificado** | Crear y aplicar, mirando antes qué encaja. Aplicarlo no crea commits |

## 1.6 · Historial e investigación

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| D1 | Archivo y autoría | **Verificado** | Con renombrados. En otra versión y quién escribió cada línea |
| D2 | Líneas y funciones | **Verificado** | Un rango o una función. Encontrar la función depende de lo que Git sabe de ese lenguaje |
| D3 | Búsqueda | **Verificado** | Mensaje, autor, fechas, ruta y contenido, en todo el historial |
| D4 | Recuperar un archivo | **Verificado** | Lo que hubiera sin confirmar se guarda antes en un stash |
| D5 | Comparar series | **Verificado** | Dos versiones de una rama, commit a commit |

## 1.7 · Trabajo paralelo y remotos

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| E1 | Worktrees | **Verificado** | Crear, abrir en una pestaña y retirar sin perder nada |
| E2 | Remotos | **Verificado** | Añadir, cambiar, renombrar, limpiar y quitar. Una dirección con un token dentro no se guarda |
| E3 | Sincronización | **Verificado** | Qué entra, qué sale y qué chocaría, y cómo juntarlo |
| E4 | Protección | **Verificado** | Patrones por clon. No conoce las reglas del servidor |
| E5 | Identidad | **Verificado** | Perfiles, y cuál usa cada repositorio. Las claves las sigue llevando Git |

## 1.8 · Rebase interactivo

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| F1 | Ordenar los commits | **Verificado** | Reordenar, renombrar, unir, quitar y cambiar la base. Solo privados, y sin fusiones de por medio |
| F2 | Dividir y corregir | **Verificado** | Por archivos o bloques, y correcciones que se unen a su commit |
| F3 | Antes y después | **Verificado** | Con conflictos calculados, seguir, saltar y abortar también después de cerrar Trama |

## 1.9 · Herramientas especializadas

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| G1 | Buscar dónde se rompió | **Verificado** | A mano, o con Maven o .NET tras aprobar la orden exacta. Maven y .NET, con programas de mentira en las pruebas |
| G2 | Submódulos | **Verificado** | Esperado y real, y traerlos uno a uno. No cambia a qué commit apuntan |
| G3 | Git LFS | **Verificado** | Qué falta por descargar y descargarlo. No activa LFS ni elige qué archivos lo usan |
| G4 | Carpetas en el disco | **Verificado** | Elegir carpetas, ver qué desaparece y volver. Con patrones propios, solo volver |

## 2.0 · Recuperación y asistencia

| | | Estado | Qué hay, y qué no |
| --- | --- | --- | --- |
| H1 | Historial de operaciones | **Verificado** | Lo hecho con Trama o con otro programa, y la salida de cada cosa. Descartar guarda antes una copia |
| H2 | Simulación | **Verificado** | La misma en fusionar, revertir, llevar commits, ordenar, deshacer y corregir. Las demás operaciones siguen con su revisión propia |
| H3 | IA local | **Verificado** sin modelo | Explicar fallos, notas de una versión, qué aporta una rama, actividad, separar cambios y proponer conflictos funcionan con reglas. **Lo que añade el modelo de verdad no se ha evaluado todavía**: solo con uno de mentira |

Pruebas de salida: 1.9, en `inside.spec.ts`, encuentra una regresión conocida sin mover la carpeta principal, y sin Git LFS todo lo demás sigue igual. 2.0, en `operations.spec.ts` y `tell.spec.ts`: sin modelo se diagnostica un fallo, se ve lo que lo demuestra y se recupera lo anterior.
