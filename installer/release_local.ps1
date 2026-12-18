# GradeSplit local release - repeatable and reproducible. It NEVER publishes anything.
#   verify -> build OFX + native tests -> OFX NSIS installer -> Electron installer/portable ->
#   audit package contents (no private files, no session_stills) -> SHA256SUMS.txt -> verify latest.yml
# Usage:  npm run release:local            (or)  powershell -ExecutionPolicy Bypass -File installer/release_local.ps1
#   -OutputDir <dir>   where the Electron artifacts go (default: release)
#   -SkipTests         skip the TypeScript suites (packaging debug only, never for a real release)
#   -AllowDirty        build from a dirty working tree (a real release must come from a clean commit)
param(
  [string]$OutputDir = "release",
  [switch]$SkipTests,
  [switch]$AllowDirty
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Fail([string]$m) { Write-Host "RELEASE BLOCKED: $m" -ForegroundColor Red; exit 1 }
function Run([string]$label, [scriptblock]$sb) {
  & $sb
  if ($LASTEXITCODE -ne 0) { Fail "$label failed (exit $LASTEXITCODE)" }
}

$pkgRaw = Get-Content (Join-Path $Root 'package.json') -Raw
$pkg = $pkgRaw | ConvertFrom-Json
$version = $pkg.version
if ([IO.Path]::IsPathRooted($OutputDir)) { $out = $OutputDir } else { $out = Join-Path $Root $OutputDir }

Step "Preconditions (version $version)"
if ($pkgRaw -match 'session_stills') { Fail "package.json mentions session_stills: private photos must never be packaged." }
$dirty = (git status --porcelain)
if ($dirty -and -not $AllowDirty) { Fail "working tree is not clean (commit first, or pass -AllowDirty for a local test build)." }
$head = (git rev-parse --short HEAD)
Write-Host "Building commit $head"

if (-not $SkipTests) {
  Step "Static checks"
  Run "sync:check" { npm run sync:check }
  Run "tsc (renderer)" { npx tsc --noEmit }
  Run "tsc (electron)" { npx tsc -p tsconfig.electron.json --noEmit }
}

Step "OFX plugin build + native C++/CUDA tests"
Run "OFX build" { powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build_ofx_windows.ps1') -Clean }

if (-not $SkipTests) {
  Step "Cross-language parity + TypeScript suites"
  foreach ($t in 'test:ofx', 'test:film', 'test:optics', 'test:color', 'test:pipeline', 'test:resolve') {
    Run $t { npm run $t }
  }
}

Step "OFX NSIS installer"
$makensis = $null
$cmd = Get-Command makensis -ErrorAction SilentlyContinue
if ($cmd) { $makensis = $cmd.Source }
if (-not $makensis) {
  $cands = @("${env:ProgramFiles(x86)}\NSIS\makensis.exe", "$env:ProgramFiles\NSIS\makensis.exe") +
    @(Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-*\Bin\makensis.exe" -ErrorAction SilentlyContinue | ForEach-Object FullName)
  $makensis = $cands | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $makensis) { Fail "makensis not found (install NSIS or run electron-builder once to cache it)." }
$nsiText = Get-Content (Join-Path $Root 'installer\GradeSplitFilm_OFX.nsi') -Raw
if ($nsiText -notmatch '!define\s+APP_VERSION\s+"([^"]+)"') { Fail "Cannot detect APP_VERSION from GradeSplitFilm_OFX.nsi" }
$ofxVersion = $Matches[1]
$ofxSetup = Join-Path $Root "ofx\build\GradeSplitFilm-OFX-$ofxVersion-Setup.exe"
$ofxBin = Join-Path $Root 'ofx\build\GradeSplitFilm.ofx.bundle\Contents\Win64\GradeSplitFilm.ofx'
$ofxShaFile = Join-Path $Root 'ofx\build\GradeSplitFilm-OFX.sha256'
Get-ChildItem (Join-Path $Root 'ofx\build') -Filter 'GradeSplitFilm-OFX-*-Setup.exe' -ErrorAction SilentlyContinue | Remove-Item -Force
Push-Location (Join-Path $Root 'installer')
try { Run "makensis" { & $makensis /V2 GradeSplitFilm_OFX.nsi } } finally { Pop-Location }
if (-not (Test-Path $ofxSetup)) { Fail "OFX installer was not produced: $ofxSetup" }
if (-not (Test-Path $ofxBin)) { Fail "OFX binary missing: $ofxBin" }
$ofxBinSha = (Get-FileHash $ofxBin -Algorithm SHA256).Hash.ToLower()
[IO.File]::WriteAllText($ofxShaFile, "$ofxBinSha  GradeSplitFilm.ofx`n", (New-Object Text.UTF8Encoding $false))
Write-Host "OFX binary SHA-256 recorded: $ofxBinSha"

Step "Electron app (vite + tsc) and installer/portable (publishing disabled)"
Run "npm run build" { npm run build }
if (Test-Path (Join-Path $out 'latest.yml')) { Remove-Item (Join-Path $out 'latest.yml') -Force }
Run "electron-builder" { npx electron-builder --win --publish never "--config.directories.output=$out" }

Step "Package content audit"
$res = Join-Path $out 'win-unpacked\resources'
if (-not (Test-Path $res)) { Fail "missing $res" }
$forbidden = 'session_stills|(^|[\\/])\.env($|\.)|\.pem$|\.pfx$|\.p12$|\.key$|id_rsa|secrets?\.'
$hits = Get-ChildItem $res -Recurse -File | Where-Object { $_.FullName.Substring($res.Length) -match $forbidden }
if ($hits) { Fail ("private-looking files inside resources/: " + (($hits | ForEach-Object Name) -join ', ')) }
$asar = Join-Path $res 'app.asar'
if (Test-Path $asar) {
  $listing = node -e "const a=require('@electron/asar');console.log(a.listPackage(process.argv[1]).join('\n'))" $asar
  if ($LASTEXITCODE -ne 0) { Fail "could not list app.asar" }
  if ($listing -match $forbidden) { Fail "private-looking entry inside app.asar: $($Matches[0])" }
  Write-Host "app.asar clean ($(@($listing).Count) entries)"
}
$bundledExe = @(Get-ChildItem (Join-Path $res 'ofx_installer') -Filter 'GradeSplitFilm-OFX-*-Setup.exe' -File -ErrorAction SilentlyContinue)
$bundledSha = Join-Path $res 'ofx_installer\GradeSplitFilm-OFX.sha256'
if ($bundledExe.Count -ne 1 -or -not (Test-Path $bundledSha)) { Fail "resources/ofx_installer must contain exactly the OFX installer and GradeSplitFilm-OFX.sha256." }
Write-Host "resources/ clean; bundled OFX installer: $($bundledExe[0].Name) (+ SHA-256 manifest)"

Step "SHA256SUMS.txt"
Copy-Item $ofxSetup $out -Force
$assets = @("INTENZA-Color-Setup-$version.exe", "INTENZA-Color-Portable-$version.exe", (Split-Path $ofxSetup -Leaf))
$lines = foreach ($a in $assets) {
  $p = Join-Path $out $a
  if (-not (Test-Path $p)) { Fail "expected artifact missing: $a" }
  "{0} *{1}" -f (Get-FileHash $p -Algorithm SHA256).Hash.ToLower(), $a
}
[IO.File]::WriteAllText((Join-Path $out 'SHA256SUMS.txt'), (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
$lines | ForEach-Object { Write-Host $_ }

Step "Verify latest.yml"
$yml = Join-Path $out 'latest.yml'
if (-not (Test-Path $yml)) { Fail "latest.yml was not generated." }
$text = Get-Content $yml -Raw
if ($text -notmatch '(?m)^version:\s*(\S+)') { Fail "latest.yml has no version." }
if ($Matches[1] -ne $version) { Fail "latest.yml version $($Matches[1]) != package.json $version" }
$entries = [regex]::Matches($text, '(?ms)-\s+url:\s*(\S+)\s+sha512:\s*(\S+)\s+size:\s*(\d+)')
if ($entries.Count -eq 0) { Fail "latest.yml lists no files." }
foreach ($e in $entries) {
  $name = [uri]::UnescapeDataString($e.Groups[1].Value)
  $f = Join-Path $out $name
  if (-not (Test-Path $f)) { Fail "latest.yml references a missing file: $name" }
  if ((Get-Item $f).Length -ne [int64]$e.Groups[3].Value) { Fail "size mismatch for $name" }
  $hex = (Get-FileHash $f -Algorithm SHA512).Hash
  $b64 = [Convert]::ToBase64String([byte[]]($hex -split '(?<=\G.{2})(?=.)' | Where-Object { $_ } | ForEach-Object { [Convert]::ToByte($_, 16) }))
  if ($b64 -ne $e.Groups[2].Value) { Fail "sha512 mismatch for $name" }
  Write-Host "latest.yml OK: $name"
}

Write-Host "`nRELEASE READY (commit $head, v$version). Artifacts + SHA256SUMS.txt + latest.yml are in: $out" -ForegroundColor Green
Write-Host "Nothing was published. Upload to GitHub Releases manually after a live test in Resolve."
