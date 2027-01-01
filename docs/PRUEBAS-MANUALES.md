# Batería de pruebas manuales

Para dar por buena la 2.0.0-rc.1 antes de firmarla. Son 51 pruebas; las 38 marcadas con ● son las que no pueden faltar. Lo que las pruebas automáticas no pueden decir es lo que más importa aquí: el antivirus, los servidores de verdad, Maven y .NET de verdad, y si la interfaz se entiende.

## Antes de empezar

1. **Un instalador.** En GitHub, Actions → «Paquetes de prueba» → Run workflow: la rama, el sistema y «Conservar los paquetes». Queda 3 días como artefacto, y lo puede descargar cualquiera con cuenta. También vale compilarlo: [PILOTO.md](PILOTO.md#compilar-y-firmar).
2. **Los repositorios de prueba:** `npm run demo:pruebas` en la carpeta del proyecto. Crea una carpeta temporal con tres repositorios inventados y dice dónde está. Si algo se tuerce, bórrala y créala otra vez.
3. **Para el bloque H**, un repositorio privado nuevo y vacío. Nunca uno del trabajo.

Si algo no sale como dice la tabla, para y anota qué hiciste, qué esperabas y qué pasó, con el texto exacto. Si parece que se ha perdido trabajo, no sigas: mira antes «Historial de operaciones…» y avisa. El repositorio es público: nada de código ni capturas de proyectos privados.

## A. Preparar

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| A1 | ● | Instala el paquete y ábrelo | Arranca. En Ajustes, la versión es 2.0.0-rc.1. Anota qué dicen SmartScreen y el antivirus, con el nombre exacto de la detección si la hay |
| A2 | ● | `npm run demo:pruebas` y abre en Trama las tres carpetas que crea: `tienda`, `regresion-maven` y `regresion-dotnet` | Tres pestañas, cada una con su historial |

## B. Cambios y commits

Con `tienda`, en `feat/carrito`.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| B1 | ● | En la flecha junto a Confirmar, «¿Es un solo cambio?…» | Separa `precio.js` con su prueba, la documentación y el CSS, que solo cambia de formato. «Preparar solo este» deja preparados solo esos archivos |
| B2 | ● | En el diff de `api/precio.js`, prepara una línea suelta y confirma | El commit lleva esa línea y nada más. El resto sigue sin preparar |
| B3 | ● | Descarta los cambios de `docs/uso.md` y pulsa «Recuperar…» en el aviso | Antes de descartar dice que guarda una copia. Desde el historial de operaciones vuelve tal cual |
| B4 | ● | Corrige el último commit, solo el mensaje | Lo preparado sigue preparado. La simulación dice qué está comprobado y qué es una estimación |
| B5 | ● | Deshaz el último commit | Sus cambios se quedan, y su mensaje vuelve al editor |
| B6 |  | Confirma con un hook que falle: crea `.git/hooks/pre-commit` con `exit 1` | No se crea el commit y el aviso ofrece «Entenderlo…». Borra el hook al acabar |

## C. Historial e investigación

Con `tienda`.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| C1 | ● | Clic derecho en `api/envio/calculo.js`, dentro de un commit: historial del archivo | Llega hasta antes de que se moviera de carpeta, y dice quién escribió cada línea |
| C2 |  | Mira la historia de la función `total` en `api/precio.js` | Solo salen los commits que la cambiaron |
| C3 | ● | «Buscar en todo…»: contenido `reducido` | Encuentra el commit del IVA reducido y el de la oferta de verano |
| C4 | ● | Trae `docs/uso.md` de un commit antiguo teniendo cambios sin guardar en él | Lo que había se guarda antes en un stash. El resto de archivos no cambia |
| C5 | ● | Notas de una versión: de `v1.0.0` a `v1.1.0`, en español y en inglés | Separa la novedad, la corrección (con su #12) y lo que rompe compatibilidad. Cada línea lleva su commit |

## D. Ordenar commits propios

Con `tienda`, en `feat/carrito`, sin cambios pendientes (guárdalos en un stash).

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| D1 | ● | «Ordenar mis commits…»: une `wip` con el anterior y «arregla una errata» con «página del carrito» | «Antes y después» enseña el resultado, y los archivos quedan igual que antes |
| D2 | ● | Divide «página del carrito y léeme» con «Proponer un reparto» | Salen dos commits, uno con el léeme. Juntos hacen lo mismo |
| D3 | ● | Abre «Historial de operaciones…» y recupera la rama como estaba | Se abre en otra rama, con los commits originales |
| D4 | ● | Intenta lo mismo en `main` | No deja, y dice por qué |
| D5 |  | Prepara un arreglo y elige «Confirmar como corrección de otro…». Después, «Unirla ahora…» | La corrección acaba dentro de su commit |

## E. Fusionar, llevar y revertir

Con `tienda`, sin cambios pendientes.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| E1 | ● | Arrastra `choca-a` sobre `choca-b` y elige Fusionar | Antes de confirmar, la simulación anuncia el conflicto y dibuja cómo queda |
| E2 | ● | Sigue y mira los tramos de `api/oferta.js` | Las importaciones y la última línea traen propuesta. Los dos descuentos distintos, no: eso lo decides tú |
| E3 | ● | Decide un tramo y aborta la fusión | Todo vuelve a como estaba, y lo decidido queda en un stash |
| E4 | ● | Repite la fusión, usa las propuestas, guarda y termina | Nada se escribe hasta guardar. El commit tiene dos padres |
| E5 | ● | Selecciona dos commits de `feat/carrito` y llévalos a una rama nueva que nazca en `main` | Se copian. Los originales siguen en su sitio |
| E6 |  | Mueve el último commit de `feat/carrito` a una rama nueva | Desaparece de la de origen solo cuando ya está en la nueva |
| E7 | ● | En `choca-a`, revierte con otro commit «feat: añade las ofertas» | Anuncia si choca antes de tocar nada |
| E8 |  | Crea un parche de un commit y aplícalo en otra rama | Dice qué encaja antes de aplicarlo, y no crea ningún commit |

## F. Ramas, tags, stash y carpetas

Con `tienda`.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| F1 | ● | «Limpiar ramas» frente a `main` | Ofrece `feat/ya-fusionada` y `feat/integrada-con-squash`, y dice que la segunda entró con squash |
| F2 | ● | Borra las dos y recupera una desde el aviso | Vuelve con su nombre |
| F3 |  | Protege `feat/*` y prueba a corregir un commit ahí | No deja, y dice qué patrón lo impide. Quita el patrón al acabar |
| F4 |  | Crea y elimina un tag local | Después de eliminarlo se puede volver a crear desde el historial de operaciones |
| F5 | ● | Aparta solo un archivo en un stash y recupéralo | Lo demás no se mueve. Antes de aplicar ves qué cambia |
| F6 | ● | Abre `choca-a` en su propia carpeta | Otra pestaña, otra carpeta. Al retirarla avisa de lo que se perdería |
| F7 | ● | Carpetas en el disco: deja solo `api` | Avisa de que Git borraría `web/.env` y exige confirmarlo. Cancela, guarda una copia del `.env` y repite. Después vuelve al árbol completo |

## G. Dónde se rompió

Con `regresion-maven` y `regresion-dotnet`.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| G1 | ● | Clic derecho en el primer commit: «Aquí funcionaba: buscar dónde se rompió…». Con Maven, «Que lo prueben las pruebas del proyecto» | Enseña la orden exacta y no la lanza hasta que marcas la casilla. El culpable es «simplifica la fórmula». El que no compila sale como «no se puede probar» |
| G2 | ● | Lo mismo con .NET | El mismo resultado. En las pruebas automáticas, Maven y .NET son de mentira: esta es la primera vez con los de verdad |
| G3 |  | Repite sin conexión y con la caché de Maven vacía, o con un JDK que no vale | No marca ningún commit: dice que el problema es del equipo |
| G4 | ● | Durante la búsqueda, mira la carpeta abierta | Tu rama y tus archivos no se han movido. Al terminar, la carpeta de la búsqueda desaparece |

## H. Con un servidor de verdad

Con un repositorio privado **solo para esto**, clonado dos veces: `uno` y `dos`.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| H1 | ● | Publica una rama nueva desde `uno` y haz Fetch en `dos` | Pide confirmar el destino. La rama queda con su seguimiento |
| H2 | ● | Confirma y publica en `dos`. Confirma otra cosa en `uno` y publica sin hacer Fetch | Lo rechaza. «Entenderlo…» dice que hay commits que no tienes y lleva a ver qué entra |
| H3 | ● | Desde ahí, junta los dos lados con un rebase | Solo se reescribe lo tuyo sin publicar |
| H4 | ● | Publica un tag, elimínalo del remoto y tráelo del otro clon | Cada paso dice si es aquí o en el servidor |
| H5 |  | Diagnóstico: comprueba leer y escribir | No publica nada. Con la red cortada, lo explica |
| H6 | ● | Crea una PR en borrador desde Trama | Una sola, con tu cuenta. Si repites, encuentra la que ya hay |
| H7 |  | Añade un submódulo pequeño con Git y clona el repositorio otra vez | Sale «Sin traer». «Traer» lo deja en el commit que se espera |
| H8 |  | Con Git LFS instalado, guarda un archivo grande y clona con `GIT_LFS_SKIP_SMUDGE=1` | Sale como puntero pendiente, con su tamaño. Se descarga solo el que elijas |

## I. IA local

Con la carpeta `tienda`, sin conexión.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| I1 | ● | Pide el mensaje de un commit | Propone algo sobre lo preparado y no confirma nada. Anota si el antivirus lo bloquea, y con qué nombre |
| I2 | ● | En un fallo, «Explicarlo con otras palabras». En «Unos días», «Resumirlo». En un conflicto, «Pedirla» | Puede equivocarse o no decir nada. Anota qué escribe: con el modelo de verdad no se ha evaluado todavía |

## J. Convivir con lo demás

Con un clon de un proyecto tuyo, con el remoto quitado.

| | | Haz esto | Tiene que pasar |
| --- | --- | --- | --- |
| J1 | ● | Trabaja una hora como siempre, con el editor abierto a la vez | Anota lo que eches de menos y lo que te frene |
| J2 | ● | Cierra Trama a mitad de un rebase con conflicto y vuelve a abrirla | Sigue donde estaba, y abortar devuelve la misma rama |
| J3 |  | Recorre lo anterior solo con el teclado | Se llega a todo con Ctrl+K, tabulador y flechas |
| J4 |  | Cambia a tema claro y a una ventana pequeña | Se lee y no se corta nada |

## Cuándo se da por buena

Todas las ● pasan en Windows 11, sin ninguna pérdida de datos y sin avisos que no se entiendan. Después se marca la PR como lista para que la CI pase los tres sistemas, y se firma lo que haya pasado. Qué hace falta para firmar: [PILOTO.md](PILOTO.md#compilar-y-firmar).
