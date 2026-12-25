# Instala Trama en una ruta con espacios y tildes, la prueba, la reinicia y la desinstala.
# Uso, desde la carpeta del proyecto y con npm ci hecho:
#   powershell -ExecutionPolicy Bypass -File scripts\probar-instalador.ps1 [-Instalador ruta\al\instalador.exe]
# Solo usa carpetas nuevas y repositorios de prueba. Deja dos archivos de prueba, «sobra ñ.txt» y «sobra [2].txt», en la Papelera de reciclaje. Si ya tienes Trama instalada se detiene, para no quitártela.
# Con -Huella comprueba además que la aplicación instalada y su desinstalador llevan esa firma y sello de tiempo.
# Prueba también el modelo de IA instalado. Con -CortarRed bloquea mientras tanto toda la red de salida del equipo: necesita ser
# administrador y está pensado para una máquina desechable.
param([string]$Instalador, [string]$Huella, [switch]$CortarRed)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$capturas = Join-Path $root 'test-results\capturas'
New-Item -ItemType Directory -Force $capturas | Out-Null
if (-not $Instalador) { $Instalador = (Get-ChildItem (Join-Path $root 'dist\Trama-*-instalador-x64.exe') | Sort-Object LastWriteTime | Select-Object -Last 1).FullName }
if (-not $Instalador -or -not (Test-Path $Instalador)) { throw 'No encuentro el instalador. Pásalo con -Instalador.' }
$present = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Trama*' }
if ($present) { throw 'Trama ya está instalada. Esta prueba la desinstalaría: usa otro usuario u otro equipo.' }

$dir = Join-Path $env:LOCALAPPDATA 'Trama prueba ñandú'
Start-Process $Instalador -ArgumentList '/S', "/D=$dir" -Wait
$exe = Join-Path $dir 'Trama.exe'
if (-not (Test-Path $exe)) { throw 'La aplicación no se ha instalado' }
Write-Host '✓ se instala en una ruta con espacios y tildes'
if ($Huella) {
  & (Join-Path $PSScriptRoot 'verificar-firma.ps1') -Instalador (Join-Path $dir 'Uninstall Trama.exe') -Aplicacion $exe -Huella $Huella
  Write-Host '✓ la aplicación instalada y su desinstalador están firmados'
}

$witness = Join-Path ([IO.Path]::GetTempPath()) ('trama-testigo-' + [guid]::NewGuid())
New-Item -ItemType Directory $witness | Out-Null
try {
  git -C $witness init -q; Set-Content (Join-Path $witness 'a.txt') 'a'
  node (Join-Path $PSScriptRoot 'smoke-packaged.mjs') $exe (Join-Path $capturas 'windows-instalada.png') --papelera
  $smoke = $LASTEXITCODE
  if ($smoke -eq 0) {
    $opciones = @()
    if ($CortarRed) { Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Block; $opciones += '--sin-red' }
    try {
      node (Join-Path $PSScriptRoot 'probar-ia.mjs') $exe @opciones (Join-Path $capturas 'ia-windows.png')
      $smoke = $LASTEXITCODE
    } finally { if ($CortarRed) { Set-NetFirewallProfile -All -DefaultOutboundAction Allow } }
  }
} finally {
  Start-Process (Join-Path $dir 'Uninstall Trama.exe') -ArgumentList '/S' -Wait
  for ($i = 0; $i -lt 60 -and (Test-Path $exe); $i++) { Start-Sleep 1 }
}
if ($smoke -ne 0) { throw 'La prueba de humo ha fallado' }
if (Test-Path $exe) { throw 'La desinstalación no ha terminado' }
if (-not (Test-Path (Join-Path $witness '.git\HEAD'))) { throw 'La desinstalación ha tocado un repositorio' }
Remove-Item $witness -Recurse -Force
Write-Host '✓ se desinstala sin tocar los repositorios'
