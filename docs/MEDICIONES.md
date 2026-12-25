# Mediciones

Las del modelo local están en [IA-LOCAL.md](IA-LOCAL.md#mediciones).

Todas en Linux, en la misma máquina de 2 núcleos y sin GPU. **No son cifras de Windows ni de macOS**, y ninguna es del piloto. Los datos completos están en `docs/evidencia`. Para repetirlas, `npm run bench`; en GitHub, lanza la CI a mano con «medir».

## rc.5 frente a rc.4

`npm run bench` con tres pasadas, una versión detrás de otra. **No son cifras de Windows.**

| Medida | rc.4 | rc.5 | Objetivo |
| --- | --- | --- | --- |
| Primera página, 100 000 commits lineales | 753 ms | 714 ms | < 2 s |
| Primera página, 100 000 commits en 30 ramas | 777 ms | 678 ms | < 2 s |
| Filas de historial montadas a 1080p | 55 | 55 | < 120 |
| Tareas de más de 100 ms al recorrer 8 400 commits | 1, de 119 ms | 1, de 114 ms | 0 |
| Recorrer 60 de 5 002 archivos y ver el último diff | 1 292 ms | 1 239 ms | |
| Preparar 5 002 archivos con comprobación | 2 439 ms | 2 744 ms | |
| Volver a una pestaña con 8 abiertas | 78 ms | 69 ms | |
| Montón del renderer con 8 abiertas | 15,2 MB | 15,3 MB | |
| Procesos Git vivos al terminar | 0 | 0 | 0 |

Las diferencias están dentro del ruido de la máquina, también la tarea larga, que en rc.3 no aparecía y hoy sale en las dos.

## rc.3 frente a rc.2

`npm run bench`, compilación de producción, dos tandas alternadas de cada versión el mismo día. Esa mañana la máquina iba más lenta que la noche de rc.2, también para `git log` a secas: solo valen comparadas entre sí. **No son cifras de Windows.**

| Medida | rc.2 | rc.3 | Objetivo |
| --- | --- | --- | --- |
| Primera página, 100 000 commits lineales | 742 y 753 ms | 708 y 763 ms | < 2 s |
| Primera página, 100 000 commits en 30 ramas | 744 y 844 ms | 693 y 737 ms | < 2 s |
| Filas de historial montadas a 1080p | 55 | 55 | < 120 |
| Tareas de más de 100 ms al recorrer 8 400 commits | 0 | 0 | 0 |
| Volver a una pestaña con 8 abiertas | 74 y 68 ms | 59 y 55 ms | |
| Procesos Git vivos al terminar | 0 | 0 | 0 |
| Confirmar, repositorio de 10 archivos | 41 ms | 67 ms | |
| Confirmar, repositorio de 5 000 archivos | 65 ms | 127 ms | |

En rc.4 no se ha repetido el banco completo, porque solo cambia lo que ocurre al confirmar y al traer cambios. Confirmar cuesta lo mismo que en rc.3: 69 y 74 ms con 10 archivos frente a 69 y 70, y 138 y 139 ms con 5 000 frente a 128 y 139.

Frente a rc.2, confirmar cuesta entre 26 y 62 ms más. Es lo que se tarda en comprobar el borrador, retener la rama y mirar el índice por última vez.

## rc.2 frente a rc.1

`npm run bench`, compilación de producción, mediana de cinco pasadas, rc.1 y rc.2 medidas de nuevo la misma noche en la misma máquina: 2 núcleos Xeon a 2,1 GHz y 8 GiB, sin GPU. **No son cifras de Windows.** Los datos completos están en `docs/evidencia/medidas-rc1.json` y `medidas-rc2.json`. Diferencias de pocas decenas de milisegundos son ruido.

| Medida | rc.1 | rc.2 | Objetivo |
| --- | --- | --- | --- |
| Primera página, 100 000 commits lineales | 534 ms | 508 ms | < 2 s |
| Primera página, 100 000 commits en 30 ramas | 581 ms | 591 ms | < 2 s |
| Proyecto utilizable sin esperar al grafo | 90 ms | 82 ms | |
| Filas de historial montadas a 1080p | 55 | 55 | < 120 |
| Tareas de más de 100 ms al recorrer 8 400 commits | 0 | 0 | 0 |
| Montón del renderer tras 15 ciclos de abrir y cerrar | De 7,6 a 8,2 MB | De 7,0 a 7,9 MB | Sin fuga |
| Recorrer 60 de 5 002 archivos y ver el último diff | 1 037 ms | 1 053 ms | |
| Parche de 18 000 líneas hasta verlo | 158 ms | 180 ms | |
| Preparar 5 002 archivos con comprobación | 1 249 ms | 1 687 ms | |
| Procesos Git vivos al terminar | 0 | 0 | 0 |

Preparar miles de archivos de golpe cuesta algo más. Es el precio de trabajar sobre un borrador y comprobar el índice entero antes de instalarlo.

Con varias pestañas, solo en rc.2 y con ocho repositorios, dos de ellos de 100 000 commits y otro con 5 002 archivos modificados:

| Medida | Resultado |
| --- | --- |
| Volver a una pestaña hasta ver sus filas | 47 ms de mediana, 82 ms el peor caso de 20 |
| Montón del renderer con 1, 4 y 8 abiertas | 11,9, 14,4 y 15,2 MB |
| Memoria de main y renderer con 8 abiertas | 269 y 195 MB |
| Proyectos que consultan Git en 12 s de reposo con 8 abiertas | 1, el que está a la vista |
| Tras cerrar las 8 | 0 procesos Git. Main baja a 190 MB y el renderer, a 190 MB |
