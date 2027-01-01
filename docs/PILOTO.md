# Piloto: probar, compilar y firmar

Para que unas pocas personas prueben Trama en su equipo, con su forma normal de trabajar y sin arriesgar nada suyo. Es una candidata, no una versión estable. Lo que ya está comprobado y lo que falta, en [VALIDATION.md](../VALIDATION.md).

- [Guía para quien prueba](#guía-para-quien-prueba): recorrido común y lo propio de Windows, Mac y Fedora.
- [Batería de pruebas manuales](PRUEBAS-MANUALES.md): todo lo de 2.0, función a función, antes de firmarla.
- [Compilar y firmar](#compilar-y-firmar): para quien prepara los paquetes.

## Guía para quien prueba

### Antes de empezar

1. Necesitas Git 2.50 o posterior (`git --version`).
2. Clona un repositorio en una carpeta nueva y **quítale el remoto**. Así nada de lo que hagas puede llegar a un servidor:

   ```
   git clone <dirección> prueba-trama
   cd prueba-trama
   git remote remove origin
   ```
3. Abre en Trama esa carpeta, no la de siempre.

No crees una pull request ni publiques nada: esa parte se prueba aparte, con un repositorio acordado.

### Recorrido, unos 20 minutos

| | Haz esto | Tiene que pasar |
| --- | --- | --- |
| 1 | Cambia dos sitios alejados de un mismo archivo. En Cambios, prepara solo uno de los bloques y confirma | El commit lleva ese bloque. El otro sigue en «Sin preparar» |
| 2 | Vuelve a cambiar el archivo y, con el clic derecho, «Descartar cambios sin preparar…». Recupéralos desde el aviso | Trama guarda antes una copia, y vuelve tal cual. Lo preparado no se toca |
| 3 | Crea un archivo nuevo y muévelo a la papelera desde Trama | Está en la papelera del sistema |
| 4 | Crea `prueba-a` desde la rama principal, cambia una línea y confirma. Vuelve a la principal, crea `prueba-b`, cambia **la misma línea** de otra forma y confirma | El grafo enseña las dos ramas |
| 5 | Arrastra `prueba-a` sobre `prueba-b` y pulsa Esc | No ha cambiado nada |
| 6 | Arrástrala otra vez y elige «Fusionar en prueba-b…» | Antes de fusionar enseña las líneas que chocan |
| 7 | Fusiona y, sin resolver, elige «Abortar fusión…» | Vuelves al punto de partida |
| 8 | Fusiona de nuevo, resuelve el conflicto, márcalo como resuelto y termina | Un commit con dos padres y el árbol limpio |
| 9 | Sin conexión, prepara un cambio y pulsa las estrellas junto al mensaje. Repite en el formulario de una PR, con «Proponer texto», y ciérralo sin crearla | Una propuesta que describe solo lo preparado, y que no ha confirmado nada. Anota lo que tarda, y si se equivoca, en qué |
| 10 | Escribe un mensaje de commit a medias, cambia de pestaña y vuelve. Mueve los divisores, cierra Trama y ábrela | El borrador sigue al volver a la pestaña. Al reabrir, los paneles están como los dejaste |
| 11 | En `prueba-a`, confirma con una errata en el mensaje. Prepara otro cambio y, en la flecha junto a Confirmar, elige «Corregir el último commit…» y «Solo el mensaje». Después abre «Puntos de recuperación…» | El mensaje cambia y lo preparado sigue preparado. La versión con la errata está en la lista y se abre en otra rama |
| 12 | En `prueba-a`, confirma algo y, en la misma flecha, «Deshacer el último commit…» con «Dejarlos sin preparar» | El commit desaparece del historial, los archivos siguen en el disco y el mensaje está otra vez en el editor |
| 13 | En el historial, con el clic derecho sobre un commit que no sea el último, «Revertir con otro commit…» | Antes de confirmar ves cómo queda cada archivo. Después hay un commit nuevo y el antiguo sigue ahí |
| 14 | Junto a «Ramas», pulsa «Limpiar ramas» y borra una que ya esté fusionada. Recupérala desde el aviso | Solo ofrece las que están enteras en la referencia. La recuperada vuelve con su nombre |
| 15 | Trabaja un rato con tu flujo normal sobre el clon | Lo que eches de menos o te frene es lo más útil |

Para terminar, desinstala Trama y borra la carpeta. Desinstalar conserva tus preferencias y no toca los repositorios.

### Qué anotar

Sistema y versión, versión de Trama y de Git (las dos en Ajustes), qué hiciste, qué esperabas y qué pasó, con el texto exacto del aviso. Puedes usar la plantilla «Resultado del piloto» en los Issues. **El repositorio es público: no pegues código, nombres de clientes ni capturas de proyectos privados.**

| Sistema | Versión | Acción | Esperado | Observado |
| --- | --- | --- | --- | --- |
| | | | | |

### Windows 11

1. Instala [Git para Windows](https://git-scm.com/download/win).
2. Comprueba la suma del instalador y compárala con la que te hayan pasado por otro medio: `Get-FileHash .\Trama-*.exe -Algorithm SHA256`.
3. Ejecútalo. No pide permisos de administrador.

Verás dos cosas distintas, y conviene anotarlas por separado:

- **«Windows protegió su PC».** Es SmartScreen: el instalador no está firmado y Windows no conoce al editor. Si prefieres no instalar algo sin firma, para aquí: también es un resultado.
- **El análisis del antivirus.** Déjalo terminar. **Si detecta una amenaza, no sigas** ni crees una excepción: anota el nombre exacto de la detección y avisa.

Prueba además a abrir un archivo desde «Mostrar en el Explorador» y, si usas VS Code u otro editor, a guardar en él mientras Trama está abierta.

### Mac

No hay todavía un DMG notarizado, y el de desarrollo no es para repartir: macOS bloqueará el que llegue de otra persona, con razón. Si programas, compila en tu Mac:

```
brew install git node@24
git clone https://github.com/Jackdaw16/trama.git && cd trama
npm ci
npm run dev
```

Con Xcode instalado, `npm run dist:mac:local` deja un DMG en `dist/` para tu propio equipo: arrastra Trama a Aplicaciones y ábrela desde Finder. Fíjate en que encuentre el Git de Homebrew, en copiar y pegar, en los atajos con ⌘, en cerrar con un mensaje a medias y en las rutas con tildes.

### Fedora Workstation

1. Comprueba la suma: `sha256sum -c Trama-*.rpm.sha256`.
2. `sudo dnf install ./Trama-*.rpm`. El paquete de prueba no lleva firma de editor.
3. Ábrela desde las actividades de GNOME, con tu usuario y en la sesión de Wayland normal, con SELinux como lo tengas.

Fíjate en que aparezca la ventana y el icono, en los diálogos de abrir carpeta, en la papelera y en la escala de la pantalla. Para quitarla: `sudo dnf remove trama`. En Silverblue o Kinoite no uses estos pasos: dilo antes.

## Compilar y firmar

Node 24.15 o posterior de la rama 24, Git 2.50 o posterior, CMake 3.21 o posterior, un compilador de C++ (Visual Studio 2022 con «Desarrollo para el escritorio con C++», Xcode, o GCC) y `npm ci`. La primera vez se descargan el código del motor y el modelo de orígenes fijados, se comprueba su SHA-256 y quedan en `.cache/ia`; si algo no coincide, se detiene. Cada paquete se genera en su sistema y deja al lado su `.sha256`. Los comandos no publican nada, salvo el envío a Apple que se indica.

| Sistema | De prueba | Firmado | Prueba de instalación |
| --- | --- | --- | --- |
| Windows x64 | `npm run dist:win` | `npm run dist:win:signed` | `scripts\probar-instalador.ps1` |
| macOS universal | `npm run dist:mac:local` | `npm run dist:mac` | `npm run smoke:mac` |
| Fedora x86_64 o aarch64 | `npm run dist:fedora` | `npm run dist:fedora:signed` | `npm run smoke:fedora`, o `scripts/probar-rpm.sh` en un contenedor |

También se pueden generar en GitHub: *Actions → Paquetes de prueba → Run workflow*, con «conservar» marcado. Quedan 3 días como artefactos, y **cualquiera con cuenta de GitHub puede descargarlos**. No se crea ninguna Release.

Las claves y los certificados viven en el almacén de cada sistema. Nunca en el repositorio, en un secreto de GitHub ni en un chat.

### Una Release

Con el cambio ya en `main`, *Actions → Preparar Release → Run workflow*, escribiendo la versión de `package.json`. Construye los paquetes, los instala, los prueba y deja un **borrador** en Releases con sus sumas. Nadie más lo ve hasta que pulses «Publish release». El DMG se queda fuera salvo que lo marques, porque sin notarizar macOS lo bloquea en otros equipos. La etiqueta se crea al publicar.

### Windows

`dist:win:signed` necesita el certificado de firma de código en el almacén de Windows y su huella pública en `TRAMA_WIN_THUMBPRINT`. Firma con SHA-256 y sello de tiempo, y comprueba el instalador y `Trama.exe`. Después, en un perfil desechable sin Trama instalada:

```
powershell -ExecutionPolicy Bypass -File scripts\probar-instalador.ps1 -Instalador <ruta> -Huella <huella>
```

Instala, comprueba la firma de lo instalado y del desinstalador, prueba y desinstala. Deja dos archivos de prueba en la Papelera de reciclaje.

La firma acredita al editor. No da reputación inmediata en SmartScreen ni evita el análisis del antivirus. Para un particular en España no hay que dar por hecho el acceso a Azure Artifact Signing Public Trust; publicar un MSIX en Microsoft Store es una vía posterior, y este instalador no obtiene por sí solo la firma de Microsoft.

### macOS

`dist:mac:local` firma ad hoc, sin hardened runtime: solo para el equipo que lo compila. `dist:mac` exige Xcode, `TRAMA_MAC_IDENTITY` con el nombre completo del certificado *Developer ID Application* y `TRAMA_NOTARY_PROFILE` con un perfil de `notarytool` guardado en el llavero. **Envía la aplicación a Apple**: hazlo solo si has decidido notarizar. Comprueba identidad, hardened runtime, las dos arquitecturas, los tickets y Gatekeeper.

### Fedora

Para compilar hacen falta `rpm-build` y `desktop-file-utils`; para firmar, además, `rpm-sign`, GnuPG y la huella OpenPGP completa en `TRAMA_RPM_KEY`. La clave pública queda junto al paquete, en `.rpm.asc`. Quien instala tiene que haber recibido su huella por otro medio:

```
sudo rpmkeys --import Trama-*.rpm.asc
rpmkeys --checksig --verbose Trama-*.rpm
```

El orden de versiones está comprobado: una candidata se actualiza a la siguiente y a la estable.

## Referencias

- [SmartScreen](https://learn.microsoft.com/es-es/windows/apps/package-and-deploy/smartscreen-reputation) y [opciones de firma en Windows](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
- [Avast CyberCapture](https://support.avast.com/avast/es/es/home/current/solutions/antivirus-cybercapture-faq)
- [Developer ID](https://developer.apple.com/macos/distribution/) y [notarización](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
- [electron-builder 26](https://www.electron.build/v26/docs/architecture/) y [rpmsign](https://rpm.org/docs/6.0.x/man/rpmsign.1)
