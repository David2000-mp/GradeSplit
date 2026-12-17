; GradeSplitFilm — Adobe Premiere Pro & After Effects Native Plugin Installer (NSIS)
; Installs GradeSplitFilm.aex into Adobe's shared MediaCore Plug-ins directory.

!define APP_NAME "INTENZA Color Premiere/AE Plugin"
!define APP_VERSION "1.1.0"
!define PUBLISHER "INTENZA Color"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "..\premiere\build\INTENZA-Color-Premiere-${APP_VERSION}-Setup.exe"
InstallDir "$PROGRAMFILES64\Adobe\Common\Plug-ins\7.0\MediaCore"
RequestExecutionLevel admin

Page directory
Page instfiles

Section "INTENZA Color Engine (.aex)"
  SetOutPath "$INSTDIR"
  File "..\premiere\build\IntenzaColor.aex"
SectionEnd
