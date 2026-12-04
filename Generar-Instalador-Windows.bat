@echo off
cd /d "%~dp0"
echo Generando instalador (.exe) y version portable en la carpeta release...
call npm run dist:win
echo.
echo Proceso finalizado. Revisa la carpeta "release".
pause
