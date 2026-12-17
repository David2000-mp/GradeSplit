# GradeSplitFilm — Native Adobe Premiere Pro / After Effects C++17 / CUDA Build Script (Apache-2.0)
param(
    [string]$AdobeSdkRoot = "",
    [switch]$CpuOnly,
    [switch]$Clean
)

$ErrorActionPreference = "Stop"
$RepoRoot   = Resolve-Path (Join-Path $PSScriptRoot "..")
$PrDir      = Join-Path $RepoRoot "premiere"
$BuildDir   = Join-Path $PrDir "build"

$machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
$userPath    = [Environment]::GetEnvironmentVariable("Path", "User")
$env:Path    = "$machinePath;$userPath;$env:Path"
$wingetLinks = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links"
if (Test-Path $wingetLinks) { $env:Path = "$wingetLinks;$env:Path" }

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) {
    throw "Visual Studio 2022 Build Tools no está instalado."
}
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) { throw "No se encontró el workload C++ Desktop (VCTools)." }
$vcvars = Join-Path $vsPath "VC\Auxiliary\Build\vcvars64.bat"

if (-not $CpuOnly) {
    $cudaRoot = "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA"
    if (Test-Path $cudaRoot) {
        $cudaVer = Get-ChildItem $cudaRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
        if ($cudaVer) {
            $env:CUDA_PATH = $cudaVer.FullName
            $env:Path = "$($cudaVer.FullName)\bin;$env:Path"
            Write-Host "[GradeSplitFilm-Premiere] CUDA detectado: $($cudaVer.Name)" -ForegroundColor Cyan
        }
    }
}

if ($Clean -and (Test-Path $BuildDir)) {
    Remove-Item -Path $BuildDir -Recurse -Force
}

$cudaFlag = if ($CpuOnly) { "-DGSF_ENABLE_CUDA=OFF" } else { "-DGSF_ENABLE_CUDA=ON" }
$sdkFlag  = if ($AdobeSdkRoot) { "-DADOBE_AE_SDK_ROOT=`"$AdobeSdkRoot`"" } else { "" }

$env:VSLANG = "1033"
$cmd = "set VSLANG=1033 && `"$vcvars`" && cmake -S `"$PrDir`" -B `"$BuildDir`" -G Ninja -DCMAKE_BUILD_TYPE=Release $cudaFlag $sdkFlag && cmake --build `"$BuildDir`" --config Release"
Write-Host "[GradeSplitFilm-Premiere] Compilando targets nativos C++/CUDA de Premiere Pro..." -ForegroundColor Yellow
cmd.exe /c $cmd
if ($LASTEXITCODE -ne 0) {
    throw "Error de compilación CMake/Ninja (exit code $LASTEXITCODE)."
}

$testExe = Join-Path $BuildDir "gradesplit_premiere_tests.exe"
Write-Host "`n[GradeSplitFilm-Premiere] Ejecutando suite nativa C++/CUDA ($testExe)..." -ForegroundColor Yellow
& $testExe
if ($LASTEXITCODE -ne 0) {
    throw "Falló gradesplit_premiere_tests.exe (exit code $LASTEXITCODE)."
}

$aexOut = Join-Path $BuildDir "GradeSplitFilm.aex"
if (Test-Path $aexOut) {
    Write-Host "`n[GradeSplitFilm-Premiere] Plugin nativo listo: $aexOut" -ForegroundColor Green
    Write-Host "Instala copiando a: C:\Program Files\Adobe\Common\Plug-ins\7.0\MediaCore\GradeSplitFilm.aex" -ForegroundColor Green
} else {
    Write-Host "`n[GradeSplitFilm-Premiere] Suite nativa C++/CUDA aprobada. Para compilar GradeSplitFilm.aex descarga el Adobe AE/Premiere SDK en premiere\sdk\ y vuelve a ejecutar este script." -ForegroundColor Cyan
}
