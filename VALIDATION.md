# Validación

Versión **1.0.0-rc.6.pilot.2**, 25-12-2026. Es una candidata para un piloto pequeño. **Nadie la ha usado todavía en un equipo real con Windows, macOS o Fedora, ningún paquete está firmado y ninguna pull request se ha creado en GitHub desde Trama.**

Lo comprobado en rc.2 a rc.6 está en [docs/VALIDACION-ANTERIOR.md](docs/VALIDACION-ANTERIOR.md), y el rendimiento, en [docs/MEDICIONES.md](docs/MEDICIONES.md). Sus cifras no son del piloto.

## Por sistema

La CI de este repositorio pasa la suite completa en los tres sistemas y además construye cada paquete, lo instala, lo prueba y lo desinstala. **Su primera ejecución está en marcha:** hasta que haya resultado, Windows, macOS y Fedora siguen sin comprobar.

## En el equipo de desarrollo

Ubuntu 24.04, Node 24.24.0, Git 2.56.1, usuario sin privilegios y sandbox de Chromium activo.

| Orden | Resultado |
| --- | --- |
| `npm ci` | Correcto, 641 paquetes |
| `npm run test:packaging` | 8 de 8 |
| `npm run verify` | Correcto: tipos y lint sin errores, 59 unitarias, 351 de integración y 42 E2E |
| `npm run dist:fedora`, instalado con `rpm` | Paquete íntegro, sin guiones de instalación. Prueba de humo en X11 y en Wayland, papelera real incluida |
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

1. **Un equipo real de cada sistema**, con la guía de [docs/PILOTO.md](docs/PILOTO.md): Windows 11 con su antivirus, un Mac y Fedora con GNOME, Wayland y SELinux. La CI usa máquinas recién creadas, sin nada de eso.
2. **Una PR de verdad** desde Trama, en un repositorio de pruebas acordado: normal, en borrador, encontrar la que ya existe y desde un fork. Hay que mirar cuenta, origen, destino, dirección devuelta y que no se duplique.
3. **Firmas de distribución:** Authenticode con sello de tiempo, Developer ID con notarización, y una clave OpenPGP propia para el RPM.
4. **Autenticación real:** Git Credential Manager, agente SSH de Windows, llavero de macOS y firma de commits con ventana de PIN.
5. **«Mostrar en el Explorador»** y su equivalente en Finder y GNOME, que hay que mirar a mano, y cuánto tarda un lote grande en ir a la papelera en Windows.
6. **API real de Anthropic.** El formato sigue la documentación; ninguna petición ha salido.
7. **Lector de pantalla.** Se han comprobado nombres, roles y teclado, no el uso con NVDA, VoiceOver u Orca.
