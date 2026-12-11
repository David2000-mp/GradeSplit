# GradeSplitFilm — Windows OpenFX Plugin Installer / Uninstaller (Apache-2.0)
# Installs GradeSplitFilm.ofx.bundle into C:\Program Files\Common Files\OFX\Plugins

param(
    [switch]$Uninstall,
    [string]$BundleSource = (Join-Path $PSScriptRoot "..\ofx\build\GradeSplitFilm.ofx.bundle")
)

$ErrorActionPreference = "Stop"
$OfxTargetRoot = "C:\Program Files\Common Files\OFX\Plugins"
$OfxTargetBundle = Join-Path $OfxTargetRoot "GradeSplitFilm.ofx.bundle"

# Elevate automatically if not Administrator
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdmin) {
    Write-Host "[GradeSplitFilm] Solicitando permisos de Administrador (UAC) para escribir en $OfxTargetRoot ..." -ForegroundColor Yellow
    $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    if ($Uninstall) { $argList += " -Uninstall" }
    $argList += " -BundleSource `"$BundleSource`""
    Start-Process powershell.exe -Verb RunAs -ArgumentList $argList -Wait
    exit $LASTEXITCODE
}

if ($Uninstall) {
    if (Test-Path $OfxTargetBundle) {
        Remove-Item -Path $OfxTargetBundle -Recurse -Force
        Write-Host "[GradeSplitFilm] Desinstalado correctamente: $OfxTargetBundle" -ForegroundColor Green
    } else {
        Write-Host "[GradeSplitFilm] El plugin no estaba instalado en $OfxTargetBundle" -ForegroundColor Cyan
    }
    exit 0
}

$ofxBinary = Join-Path $BundleSource "Contents\Win64\GradeSplitFilm.ofx"
if (-not (Test-Path $ofxBinary)) {
    throw "No se encuentra el binario compilado en: $ofxBinary. Ejecuta primero installer\build_ofx_windows.ps1."
}

New-Item -ItemType Directory -Path $OfxTargetRoot -Force | Out-Null
if (Test-Path $OfxTargetBundle) {
    Remove-Item -Path $OfxTargetBundle -Recurse -Force
}

Copy-Item -Path $BundleSource -Destination $OfxTargetBundle -Recurse -Force
$installedBin = Join-Path $OfxTargetBundle "Contents\Win64\GradeSplitFilm.ofx"
$info = Get-Item $installedBin
Write-Host "[GradeSplitFilm] Instalado correctamente:" -ForegroundColor Green
Write-Host "  Ruta:    $OfxTargetBundle"
Write-Host "  Binario: $($info.FullName) ($([Math]::Round($info.Length / 1KB, 1)) KB)"
Write-Host ""
Write-Host "Reinicia DaVinci Resolve Studio y busca 'GradeSplitFilm' bajo OpenFX -> GradeSplit." -ForegroundColor Cyan
