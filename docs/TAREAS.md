# Tareas

GitHub Issues y Azure Boards dentro de Trama, para leer una tarea, empezarla y llevarla hasta su PR sin perder de qué iba. Las capturas son de las pruebas, con datos inventados.

## Qué necesita cada proveedor

Trama usa la sesión de la herramienta oficial. No pide, no lee y no guarda tokens, y no instala ni configura nada: enseña la orden y la ejecutas tú.

| | GitHub Issues | Azure Boards |
| --- | --- | --- |
| Herramienta | [GitHub CLI](https://cli.github.com) | [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) y `az extension add --name azure-devops` |
| Sesión | `gh auth login --hostname github.com --web` | `az login`, con una cuenta que tenga acceso a la organización |
| Leer | Acceso de lectura al repositorio | Acceso al proyecto |
| Crear y comentar | Cualquiera que pueda abrir un issue | Permiso para editar elementos de trabajo en esa área |
| Editar y cambiar de estado | Quien la abrió, o permiso de *triage* o superior | El mismo |
| Asignarse | *Triage* o superior | El mismo |
| Sitios | Solo github.com | Solo Azure DevOps Services, `dev.azure.com` y `visualstudio.com` |

En Windows, instala Azure CLI con el instalador de Microsoft: Trama necesita el Python que trae.

Si entras solo con un token personal (`AZURE_DEVOPS_EXT_PAT` o `az devops login`), o tienes varias cuentas en `az`, todo funciona menos la lista sin conexión: no se puede saber de quién es lo que se guardaría.

## Espacios

Un **espacio** junta repositorios y orígenes de tareas. «Mis tareas» son las que tienes asignadas en todos tus espacios. «Espacio actual», todas las del espacio de este repositorio.

- Un repositorio está en un solo espacio. Si no está en ninguno, Trama enseña lo que dicen sus remotos y espera a que elijas.
- En Azure puedes acotar por equipo, que usa sus áreas, o por una consulta guardada **plana**. Las de árbol no se ofrecen: Azure CLI no sabe leerlas.
- Se guarda en tu perfil, en este equipo. No se escribe nada en los repositorios.

## Empezar

![Empezar una tarea en dos repositorios, cada uno con su base](capturas/empezar-tarea.png)

**Empezar…** propone el mismo nombre para la misma tarea, `feature/4521-calculo-comisiones`, y lo puedes cambiar en cada repositorio. Antes de crear mira el nombre, la base, los cambios sin confirmar, los worktrees y si hay una fusión a medias. No publica, no guarda en stash y no toca la tarea. También puedes vincular una rama que ya tengas.

## La PR

![En el formulario de una PR, nombrar la tarea y cerrarla son dos casillas](capturas/pr-con-tarea.png)

En el formulario de una PR de GitHub, si la rama tiene una tarea, puedes nombrarla en la descripción y, si es un issue, cerrarla al fusionar. En la tarea, **Buscar su PR** dice tres cosas aparte: si hay PR, qué pone su texto y qué consta en el proveedor.

| Tarea | PR en GitHub | PR en Azure Repos |
| --- | --- | --- |
| GitHub Issues | Consta si la PR la cierra y va a la rama predeterminada | No se pueden vincular |
| Azure Boards | `AB#4521` en la descripción la vincula, si el proyecto está conectado con el repositorio. Azure no dice de qué repositorio es la PR, así que Trama responde «no se sabe» | **Asociar en Azure**, y se comprueba |

## Qué se guarda y qué sale

- **En tu perfil:** los espacios, qué rama va con qué tarea, y la última lista de cada origen: identificador, título, estado, responsable y fecha. Ni descripciones ni comentarios. Hasta 60 listas y 30 días, separadas por cuenta. Se borran desde «Configurar espacio».
- **En memoria:** lo que escribes y no envías. Se pierde al cerrar la pestaña, y Trama avisa.
- **Al proveedor:** lo que confirmas, y nada más. Nunca a un servicio de IA.

## Límites

- Hasta 1000 tareas por consulta en Azure, que es lo que devuelve su herramienta. Trama lo dice y sugiere acotar.
- Una descripción de Azure con formato se lee, pero se edita allí: desde un cuadro de texto se perdería.
- En GitHub, comprobar que nadie ha cambiado la tarea y guardar son dos pasos. En Azure, uno solo, salvo al asignar.
- Los comentarios son los 30 últimos.
- Sin tablero Kanban, GitLab, Azure DevOps Server ni GitHub Enterprise.

## Qué es real y qué es simulado

| Función | Estado |
| --- | --- |
| Ramas: crear en varios repositorios, fallo parcial, reintento, vincular, conflictos de nombre | **Real**, con Git en repositorios temporales |
| Espacios, vínculos y caché en disco | **Real**, en un perfil temporal |
| Listar, leer, crear, editar, asignar, mover y comentar en GitHub Issues | **Simulado** con un `gh` de prueba que recibe los mismos argumentos y el mismo JSON |
| Lo mismo en Azure Boards, elegir proyecto, equipo y consulta, y asociar una PR de Azure Repos | **Simulado** con un `az` de prueba. Aparte, cada orden se ha pasado por Azure CLI 2.94.1 y su extensión 1.0.13 de verdad, en Linux y con la red sustituida: aceptan los argumentos y piden la dirección esperada. **Eso no prueba que Azure conteste lo que se espera** |
| Encontrar la PR y saber si consta | **Simulado** |
| Lanzar `az` en Windows sin su guion | **Sin probar** con una instalación real. La búsqueda se prueba con rutas inventadas |
| Nombre de rama con el modelo local | **Simulado** el modelo; reales los filtros. La regla sin modelo es real |
| Una cuenta, un repositorio o un proyecto de verdad | **Pendiente** |

Para probarlo de verdad hacen falta un repositorio de GitHub y un proyecto de Azure DevOps **de pruebas**, y tu permiso para escribir en ellos. En este orden: listar, leer, comentar, crear, asignar, cambiar de estado, y mirar en la web que cada cosa ha quedado una sola vez.
