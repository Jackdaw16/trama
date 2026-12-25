# Contenido ya compilado por Electron. Evitar el procesado de símbolos de los binarios.
%global debug_package %{nil}
# El nombre del equipo que compila no viaja en el paquete.
%global _buildhost localhost
%global _build_id_links none
%global __brp_strip %{nil}
%global __brp_strip_static_archive %{nil}
%global __brp_strip_comment_note %{nil}
Name:           trama
Version:        %{trama_version}
Release:        1
Summary:        Cliente Git de escritorio
License:        LicenseRef-Proprietary
ExclusiveArch:  x86_64 aarch64
Requires:       git-core >= 2.50
Requires:       gtk3, nss, alsa-lib, libXScrnSaver, libXtst, libnotify, xdg-utils
Requires:       libdrm, mesa-libgbm, libxkbcommon, at-spi2-core, cups-libs
Requires:       libX11, libXrandr, libXdamage, libXfixes, libXcomposite, libxcb
# Las bibliotecas privadas de Chromium no deben ofrecerse a otras aplicaciones.
%global __provides_exclude_from ^/opt/trama/.*$
%global __requires_exclude ^(libffmpeg|libEGL|libGLESv2|libvk_swiftshader|libvulkan)\\.so.*$

%description
Trama utiliza el Git del sistema para revisar y preparar cambios, confirmar,
comparar y fusionar ramas. GitHub CLI es opcional.

%install
install -d "%{buildroot}/opt/trama" "%{buildroot}%{_bindir}"
cp -a "%{_sourcedir}/app/." "%{buildroot}/opt/trama/"
chmod 0755 "%{buildroot}/opt/trama/trama"
if test -f "%{buildroot}/opt/trama/chrome-sandbox"; then
  chmod 0755 "%{buildroot}/opt/trama/chrome-sandbox"
fi
# Los permisos no dependen de la umask de quien compila.
chmod -R u=rwX,go=rX "%{buildroot}/opt/trama"
ln -s /opt/trama/trama "%{buildroot}%{_bindir}/trama"
install -Dm0644 "%{_sourcedir}/trama.desktop" "%{buildroot}%{_datadir}/applications/trama.desktop"
install -Dm0644 "%{_sourcedir}/icon.png" "%{buildroot}%{_datadir}/icons/hicolor/512x512/apps/trama.png"

%files
%defattr(-,root,root,-)
/opt/trama
%{_bindir}/trama
%{_datadir}/applications/trama.desktop
%{_datadir}/icons/hicolor/512x512/apps/trama.png
