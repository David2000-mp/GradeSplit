# INTENZA Color — Automated Build + GitHub Release Publisher
# Ensures auto-updater (`electron-updater`) always receives `latest.yml`, Setup, `.blockmap` and Portable!
param(
  [string]$NotesFile = ""
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$pkg = Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version
$tag = "v$version"

Write-Host "==> Building INTENZA Color $tag..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Packaging Windows NSIS + Portable installers..." -ForegroundColor Cyan
npm run pack:win
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$relDir = Join-Path $Root 'release'
$yml = Join-Path $relDir 'latest.yml'
$setup = Join-Path $relDir "INTENZA-Color-Setup-$version.exe"
$blockmap = "$setup.blockmap"
$portable = Join-Path $relDir "INTENZA-Color-Portable-$version.exe"

foreach ($f in @($yml, $setup, $blockmap, $portable)) {
  if (-not (Test-Path $f)) {
    Write-Error "Missing release asset: $f"
    exit 1
  }
}

# Verify latest.yml version matches package.json
$ymlText = Get-Content $yml -Raw
if ($ymlText -notmatch "(?m)^version:\s*$([regex]::Escape($version))\s*$") {
  Write-Error "latest.yml version does not match package.json ($version)!"
  exit 1
}

Write-Host "==> Pushing main + tag $tag to origin..." -ForegroundColor Cyan
git push origin main $tag
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Publishing GitHub Release $tag (marked Latest)..." -ForegroundColor Cyan
$ghArgs = @("release", "create", $tag, $yml, $setup, $blockmap, $portable, "--title", "INTENZA Color $tag", "--latest")
if ($NotesFile -and (Test-Path $NotesFile)) {
  $ghArgs += @("--notes-file", $NotesFile)
} else {
  $ghArgs += @("--generate-notes")
}

& gh @ghArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n✓ INTENZA Color $tag published to GitHub Releases with latest.yml + installers!" -ForegroundColor Green
