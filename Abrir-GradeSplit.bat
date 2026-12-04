@echo off
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Compilando GradeSplit...
  call npm run build
)
if not exist "dist-electron\main.js" (
  echo Compilando Electron...
  call npm run build:electron
)
start "" npx electron .
