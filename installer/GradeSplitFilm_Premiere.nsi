; GradeSplitFilm — Adobe Premiere Pro & After Effects Native Plugin Installer (NSIS)
; Installs GradeSplitFilm.aex into Adobe's shared MediaCore Plug-ins directory.

!define APP_NAME "GradeSplitFilm Premiere/AE Plugin"
!define APP_VERSION "1.1.0"
!define PUBLISHER "INTENZA Color / GradeSplitFilm"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "..\premiere\build\GradeSplitFilm-Premiere-${APP_VERSION}-Setup.exe"
InstallDir "$PROGRAMFILES64\Adobe\Common\Plug-ins\7.0\MediaCore"
RequestExecutionLevel admin

Page directory
Page instfiles

Section "GradeSplitFilm Engine (.aex)"
  SetOutPath "$INSTDIR"
  File "..\premiere\build\GradeSplitFilm.aex"
SectionEnd
