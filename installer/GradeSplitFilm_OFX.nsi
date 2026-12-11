; GradeSplitFilm OpenFX Plugin - Windows NSIS Installer (Apache-2.0)
; Installs GradeSplitFilm.ofx.bundle into C:\Program Files\Common Files\OFX\Plugins

!include "MUI2.nsh"
!include "x64.nsh"

!define APP_NAME "GradeSplitFilm OpenFX Plugin"
!define APP_VERSION "1.0.0"
!define APP_PUBLISHER "GradeSplitFilm (Apache-2.0)"
!define OFX_PLUGIN_DIR "$COMMONFILES64\OFX\Plugins\GradeSplitFilm.ofx.bundle"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\GradeSplitFilmOFX"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "..\ofx\build\GradeSplitFilm-OFX-${APP_VERSION}-Setup.exe"
InstallDir "${OFX_PLUGIN_DIR}"
RequestExecutionLevel admin
SetCompressor /SOLID lzma

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "..\LICENSE"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Spanish"
!insertmacro MUI_LANGUAGE "English"

; Guard against replacing GradeSplitFilm.ofx while DaVinci Resolve still holds the DLL loaded
Function .onInit
  CheckResolve:
    nsExec::ExecToStack 'cmd /C tasklist /FI "IMAGENAME eq Resolve.exe" /NH | find /I "Resolve.exe"'
    Pop $0
    Pop $1
    StrCmp $0 "0" 0 DoneCheck
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION \
        "DaVinci Resolve (Resolve.exe) sigue abierto en segundo plano.$\r$\n$\r$\nCierra DaVinci Resolve por completo, espera unos segundos y presiona Reintentar." \
        IDRETRY CheckResolve
      Abort
  DoneCheck:
FunctionEnd

Section "GradeSplitFilm OpenFX Bundle (x64 CUDA sm_75/86/89/120 + CPU)" SecMain
  SectionIn RO

  ; OpenFX 1.4 Win64 binary
  SetOutPath "$INSTDIR\Contents\Win64"
  File "..\ofx\build\GradeSplitFilm.ofx.bundle\Contents\Win64\GradeSplitFilm.ofx"

  ; OpenFX 1.4 bundle metadata & license
  SetOutPath "$INSTDIR\Contents"
  File "..\ofx\Info.plist"
  File "..\LICENSE"
  File "..\docs\OFX_INSTALLATION.md"

  ; OpenFX plugin icon for DaVinci Resolve Effects browser
  SetOutPath "$INSTDIR\Contents\Resources"
  File "/oname=com.gradesplit.film.engine.png" "..\build\icon.png"

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  SetRegView 64
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  ; Strictly removes only GradeSplitFilm files; never deletes parent OFX\Plugins or sibling plugins
  Delete "$INSTDIR\Contents\Win64\GradeSplitFilm.ofx"
  RMDir "$INSTDIR\Contents\Win64"
  Delete "$INSTDIR\Contents\Resources\com.gradesplit.film.engine.png"
  RMDir "$INSTDIR\Contents\Resources"
  Delete "$INSTDIR\Contents\Info.plist"
  Delete "$INSTDIR\Contents\LICENSE"
  Delete "$INSTDIR\Contents\OFX_INSTALLATION.md"
  RMDir "$INSTDIR\Contents"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  SetRegView 64
  DeleteRegKey HKLM "${UNINST_KEY}"
SectionEnd
