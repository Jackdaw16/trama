#!/usr/bin/env bash
# Instala el RPM de dist/ en un Fedora desechable, lo prueba como usuario normal en X11 y en Wayland, y lo quita.
# Está pensado para un contenedor recién creado: instala paquetes y crea un usuario. No lo ejecutes en tu equipo.
# Espera el proyecto, con npm ci hecho, en /trama y Node 24 en /node. Lo usa .github/workflows/paquetes.yml.
set -euo pipefail
[ -f /.dockerenv ] || [ -f /run/.containerenv ] || { echo 'Solo en un contenedor desechable'; exit 2; }
cat /etc/fedora-release
(cd /trama/dist && sha256sum -c ./*.rpm.sha256)
dnf -y -q install /trama/dist/*.rpm
rpm -q trama; git --version
rpm -V trama
if ldd /opt/trama/trama | grep 'not found'; then exit 1; fi
echo '✓ DNF resuelve todas las dependencias'
# Solo para poder probar: una pantalla de X11, un compositor de Wayland y un bus de sesión.
dnf -y -q install xorg-x11-server-Xvfb xauth weston dbus-daemon util-linux iproute procps-ng
useradd -m prueba
cat > /tmp/humo.sh <<'FIN'
set -euo pipefail
export PATH=/node/bin:$PATH LANG=C.UTF-8 XDG_RUNTIME_DIR=/tmp/sesion
mkdir -p -m 700 "$XDG_RUNTIME_DIR"; cd /trama
echo '— X11'; xvfb-run -a -s '-screen 0 1600x1000x24' npm run --silent smoke:fedora -- --papelera
echo '— Wayland'
weston --backend=headless --width=1600 --height=1000 --socket=prueba --idle-time=0 > /tmp/weston.log 2>&1 & compositor=$!
trap 'kill $compositor' EXIT
for _ in $(seq 50); do [ -S "$XDG_RUNTIME_DIR/prueba" ] && break; sleep 0.2; done
unset DISPLAY; WAYLAND_DISPLAY=prueba XDG_SESSION_TYPE=wayland npm run --silent smoke:fedora -- --papelera
FIN
runuser -u prueba -- dbus-run-session -- bash /tmp/humo.sh
echo '— El modelo de verdad, sin red'
cat > /tmp/modelo.sh <<'FIN'
set -euo pipefail
export PATH=/node/bin:$PATH LANG=C.UTF-8 XDG_RUNTIME_DIR=/tmp/sesion; cd /trama
xvfb-run -a -s '-screen 0 1600x1000x24' node scripts/probar-ia.mjs /opt/trama/trama --sin-red test-results/capturas/ia-fedora.png
FIN
install -d -m 777 /trama/test-results/capturas
# En un espacio de red nuevo solo existe la conexión del equipo consigo mismo.
unshare --net bash -euc 'ip link set lo up; exec runuser -u prueba -- dbus-run-session -- bash /tmp/modelo.sh'
dnf -y -q remove trama
for path in /opt/trama /usr/bin/trama /usr/share/applications/trama.desktop; do [ ! -e "$path" ] || { echo "Queda $path"; exit 1; }; done
echo '✓ se desinstala sin dejar restos'
