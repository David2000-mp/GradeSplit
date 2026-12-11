# GradeSplitFilm — Instalador de Toolchain C++17 + CUDA 12.9 (Blackwell sm_120) para Etapa 3
# Ejecutar en PowerShell como Administrador (o dejar que solicite UAC automáticamente).
#
# Orden estricto de compatibilidad verificado en esta máquina:
#   - Driver NVIDIA: 610.88 (CUDA UMD 13.3)
#   - DaVinci Resolve Studio 21.2: cudart64_12.dll
#   - GPU: NVIDIA GeForce RTX 5060 (Blackwell, compute_cap 12.0 / sm_120)
#   1) Visual Studio 2022 Build Tools (17.14.x, toolset v143 + Windows SDK)
#   2) NVIDIA CUDA Toolkit 12.9 (soporte nativo sm_120 + compatible con Resolve cudart64_12 + Driver 610.88)

$ErrorActionPreference = "Stop"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdmin) {
    Write-Host "[GradeSplitFilm] Solicitando elevación UAC para instalar VS 2022 Build Tools y CUDA Toolkit 12.9 ..." -ForegroundColor Yellow
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"" -Wait
    exit $LASTEXITCODE
}

Write-Host "=== 1/3 Verificando CMake y Ninja ===" -ForegroundColor Cyan
winget install --exact --id Kitware.CMake --accept-package-agreements --accept-source-agreements
winget install --exact --id Ninja-build.Ninja --accept-package-agreements --accept-source-agreements

Write-Host "`n=== 2/3 Instalando Visual Studio 2022 Build Tools (C++ Desktop v143) ===" -ForegroundColor Cyan
winget install --exact --id Microsoft.VisualStudio.2022.BuildTools --accept-package-agreements --accept-source-agreements --override "--passive --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

Write-Host "`n=== 3/3 Instalando NVIDIA CUDA Toolkit 12.9 (Blackwell sm_120 + Resolve CUDA 12) ===" -ForegroundColor Cyan
winget install --exact --id Nvidia.CUDA --version 12.9 --accept-package-agreements --accept-source-agreements

Write-Host "`n[GradeSplitFilm] Instalación finalizada. Reinicia tu terminal (o Windows si CUDA lo solicita) y ejecuta:" -ForegroundColor Green
Write-Host "  .\installer\build_ofx_windows.ps1"
Write-Host "  .\installer\install_ofx_windows.ps1"
