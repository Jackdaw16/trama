param(
  [Parameter(Mandatory=$true)][string]$Instalador,
  [Parameter(Mandatory=$true)][string]$Aplicacion,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$Huella
)
$ErrorActionPreference = 'Stop'
foreach ($archivo in @($Instalador, $Aplicacion)) {
  $firma = Get-AuthenticodeSignature -LiteralPath $archivo
  if ($firma.Status -ne 'Valid') { throw "Firma no valida en $archivo ($($firma.Status))" }
  if ($firma.SignerCertificate.Thumbprint -ne $Huella) { throw "Editor inesperado en $archivo" }
  if (-not $firma.TimeStamperCertificate) { throw "Falta el sello de tiempo en $archivo" }
  Write-Output "Firma valida en $archivo"
  Write-Output $firma.SignerCertificate.Subject
  Get-FileHash -LiteralPath $archivo -Algorithm SHA256
}
