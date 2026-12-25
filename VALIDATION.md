# Validación

Versión **1.0.0-rc.6.pilot.2**, 25-12-2026. Es una candidata para un piloto pequeño. Pasa todas sus pruebas en Windows, macOS y Fedora, en máquinas de CI. **Nadie la ha usado todavía en un equipo real, ningún paquete está firmado y ninguna pull request se ha creado en GitHub desde Trama.**

Lo comprobado en rc.2 a rc.6 está en [docs/VALIDACION-ANTERIOR.md](docs/VALIDACION-ANTERIOR.md), y el rendimiento, en [docs/MEDICIONES.md](docs/MEDICIONES.md). Sus cifras no son del piloto.

## Por sistema

Cuando una PR está lista, la CI ejecuta la suite completa en los tres sistemas y además construye cada paquete, lo instala, lo prueba y lo desinstala. La primera vez que todo pasó fue en la [PR 1](https://github.com/Jackdaw16/trama/pull/1). El estado de cada cambio está en [Actions](https://github.com/Jackdaw16/trama/actions/workflows/ci.yml).

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Máquina de la CI | Windows Server 2025, x64 | macOS 15.8, Apple Silicon | Ubuntu 24.04, x64 |
| Git | 2.56.1.windows.2 | 2.56.1 | 2.56.1 |
| Unitarias | 61 | 61 | 61 |
| Integración | 334, y 17 omitidas | 349, y 2 omitidas | 351 |
| E2E, con la aplicación real | 42 | 42 | 42 |
| Paquete instalado y probado | Instalador, en una ruta con espacios y tildes | DMG, copiado a Aplicaciones | RPM con DNF en un contenedor de Fedora 45, en X11 y en Wayland |
| Papelera del sistema | Sí | Sí | Sí |
| Desinstalar | Sí, sin tocar repositorios | No se prueba | Sí, sin dejar restos |

**Lo que se omite.** En Windows, sobre todo los hooks y la firma **al fusionar**, los permisos de carpeta y los enlaces simbólicos: esas pruebas no están adaptadas, así que ahí hay un hueco. Los hooks al confirmar sí se prueban, también con la aplicación instalada. En Windows y macOS, los nombres de archivo que no son UTF-8, que solo admite Linux.

**Lo que una máquina de CI no enseña.** Windows Server no es Windows 11 y no lleva Avast ni SmartScreen. El DMG se instala donde se compila, sin pasar por Gatekeeper. La mitad Intel del paquete universal se comprueba que existe, no que funcione. Un contenedor de Fedora no tiene GNOME ni SELinux.

## En el equipo de desarrollo

Ubuntu 24.04, Node 24.24.0, Git 2.56.1, usuario sin privilegios y sandbox de Chromium activo.

| Orden | Resultado |
| --- | --- |
| `npm run verify` | Correcto: tipos y lint sin errores, 61 unitarias, 351 de integración y 42 E2E |
| `npm run test:packaging` | 9 de 9 |
| Ventana en Wayland, 12 arranques | 0 con el paquete recibido, 12 con el arreglo |
| Firma del RPM con una clave desechable | Se firma y se verifica. Falla sin clave, con una huella corta, con el paquete manipulado y con una clave desconocida |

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
| **Simulado** | GitHub. Un `gh` de prueba recibe los mismos argumentos y el mismo JSON, y responde como la API documentada. En las pruebas de integración y E2E también son de mentira la papelera, el gestor de archivos y el navegador |
| **Sin probar** | Todo lo de la lista siguiente |

## Pendiente antes de llamarla estable

1. **Un equipo real de cada sistema**, con la guía de [docs/PILOTO.md](docs/PILOTO.md): Windows 11 con su antivirus, un Mac y Fedora con GNOME, Wayland y SELinux. La CI usa máquinas recién creadas, sin nada de eso. En el Mac, también con Intel.
2. **Una PR de verdad** desde Trama, en un repositorio de pruebas acordado: normal, en borrador, encontrar la que ya existe y desde un fork. Hay que mirar cuenta, origen, destino, dirección devuelta y que no se duplique.
3. **Firmas de distribución:** Authenticode con sello de tiempo, Developer ID con notarización, y una clave OpenPGP propia para el RPM.
4. **Autenticación real:** Git Credential Manager, agente SSH de Windows, llavero de macOS y firma de commits con ventana de PIN.
5. **«Mostrar en el Explorador»** y su equivalente en Finder y GNOME, que hay que mirar a mano, y cuánto tarda un lote grande en ir a la papelera en Windows.
6. **API real de Anthropic.** El formato sigue la documentación; ninguna petición ha salido.
7. **Lector de pantalla.** Se han comprobado nombres, roles y teclado, no el uso con NVDA, VoiceOver u Orca.
