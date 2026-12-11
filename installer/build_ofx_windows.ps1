# GradeSplitFilm — Native C++17 / CUDA (Blackwell sm_120) OpenFX Build & Test Script (Apache-2.0)

param(
    [switch]$CpuOnly,
    [switch]$Clean
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$OfxDir   = Join-Path $RepoRoot "ofx"
$BuildDir = Join-Path $OfxDir "build"

# Refresh PATH from Registry so freshly installed CMake / Ninja / CUDA are found
$machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
$userPath    = [Environment]::GetEnvironmentVariable("Path", "User")
$env:Path    = "$machinePath;$userPath;$env:Path"

# Add WinGet Links explicitly if present
$wingetLinks = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links"
if (Test-Path $wingetLinks) { $env:Path = "$wingetLinks;$env:Path" }

# Locate Visual Studio 2022 Build Tools (vcvars64.bat)
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) {
    throw "Visual Studio 2022 Build Tools no está instalado. Ejecuta installer\setup_toolchain_admin.ps1 como Administrador."
}
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) {
    throw "No se encontró el workload C++ Desktop (VCTools) en Visual Studio 2022."
}
$vcvars = Join-Path $vsPath "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path $vcvars)) {
    throw "No se encontró vcvars64.bat en: $vcvars"
}

# Locate CUDA 12.x if available
if (-not $CpuOnly) {
    $cudaRoot = "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA"
    if (Test-Path $cudaRoot) {
        $cudaVer = Get-ChildItem $cudaRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
        if ($cudaVer) {
            $env:CUDA_PATH = $cudaVer.FullName
            $env:Path = "$($cudaVer.FullName)\bin;$env:Path"
            Write-Host "[GradeSplitFilm] CUDA detectado: $($cudaVer.Name)" -ForegroundColor Cyan
        }
    }
}

if ($Clean -and (Test-Path $BuildDir)) {
    Remove-Item -Path $BuildDir -Recurse -Force
}

$cudaFlag = if ($CpuOnly) { "-DGSF_ENABLE_CUDA=OFF" } else { "-DGSF_ENABLE_CUDA=ON" }

# Force English MSVC diagnostics (/showIncludes -> "Note: including file:") so Ninja tracks .hpp changes reliably
$env:VSLANG = "1033"
$cmd = "set VSLANG=1033 && `"$vcvars`" && cmake -S `"$OfxDir`" -B `"$BuildDir`" -G Ninja -DCMAKE_BUILD_TYPE=Release $cudaFlag && cmake --build `"$BuildDir`" --config Release"
Write-Host "[GradeSplitFilm] Compilando GradeSplitFilm.ofx.bundle + gradesplit_core_tests.exe ..." -ForegroundColor Yellow
cmd.exe /c $cmd
if ($LASTEXITCODE -ne 0) {
    throw "Error de compilación CMake/Ninja (exit code $LASTEXITCODE)."
}

$testExe = Join-Path $BuildDir "gradesplit_core_tests.exe"
Write-Host "`n[GradeSplitFilm] Ejecutando suite nativa C++/CUDA/OFX ($testExe)..." -ForegroundColor Yellow
& $testExe
if ($LASTEXITCODE -ne 0) {
    throw "Falló gradesplit_core_tests.exe (exit code $LASTEXITCODE)."
}

Write-Host "`n[GradeSplitFilm] Build + Tests completados con éxito!" -ForegroundColor Green
Write-Host "Bundle listo en: $(Join-Path $BuildDir 'GradeSplitFilm.ofx.bundle')"
