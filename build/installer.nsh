; Model3D installer: always for the current Windows user only (no administrator rights, no "for all users" page).
; electron-builder reads this through package.json build.nsis.include.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; An update (the app starts the installer with --updated) never shows pages, whatever the old app asked for: apps up to 1.1.1
; start it without /S, and a visible installer that was closed half-way came back at every restart.
; With --force-run (always given by the app) the installer starts the new version when it is done.
!macro customInit
  ${if} ${isUpdated}
    SetSilent silent
  ${endIf}
!macroend

; The app was called "Model3D" before it took the site's name (Ybtianke): the old shortcuts go, the new ones are made by the installer.
!macro customInstall
  Delete "$DESKTOP\Model3D.lnk"
  Delete "$SMPROGRAMS\Model3D.lnk"
  ; the shortcuts of the name before Ybtianke (延边天科)
  Delete "$DESKTOP\延边天科.lnk"
  Delete "$SMPROGRAMS\延边天科.lnk"
!macroend

; The installer shows the site's name, not the program file's name (productName stays "Model3D" so the
; settings and install folders do not move). The page pictures are build/installer*.bmp (scripts/installer-art.py).
!macro customHeader
  !pragma warning push
  !pragma warning disable 6029 ; "Name specified multiple times": electron-builder set it from productName first
  Name "Ybtianke"
  !pragma warning pop
  Caption "Ybtianke ${VERSION}"
  BrandingText "Ybtianke ${VERSION}"
!macroend

; A welcome page first (the standard one, in the Windows language); the finish page offers to start the app.
!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
  !insertmacro ybExistingPage
  Page custom ybExistingShow ybExistingLeave
!macroend

; When Ybtianke is already installed and the installer is started by hand, the next page asks:
; reinstall (the normal install pages go on) or uninstall (the installed copy is removed and the installer ends).
; Updates (--updated) and silent installs never see it.
; (a macro: LogicLib and the installer's own defines are only there once the pages are made)
!macro ybExistingPage
Var ybDir
Var ybReinstall
Var ybUninstall

Function ybExistingShow
  ${if} ${isUpdated}
  ${orIf} ${Silent}
    Abort
  ${endIf}
  ReadRegStr $ybDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${ifNot} ${FileExists} "$ybDir\${APP_EXECUTABLE_FILENAME}"
    ; the Windows entry can be gone while the files are still there: look in the usual folder too
    StrCpy $ybDir "$LOCALAPPDATA\Programs\${APP_FILENAME}"
  ${endIf}
  ${ifNot} ${FileExists} "$ybDir\${APP_EXECUTABLE_FILENAME}"
    Abort
  ${endIf}

  ${if} $LANGUAGE == 2052
    !insertmacro MUI_HEADER_TEXT "已安装 Ybtianke" "请选择要执行的操作。"
  ${else}
    !insertmacro MUI_HEADER_TEXT "Ybtianke is already installed" "Choose what to do."
  ${endIf}
  nsDialogs::Create 1018
  Pop $0
  ${if} $LANGUAGE == 2052
    ${NSD_CreateLabel} 0 0 100% 24u "Ybtianke 已安装在：$\r$\n$ybDir"
    Pop $0
    ${NSD_CreateRadioButton} 10u 36u 100% 12u "重新安装（保留设置和登录）"
    Pop $ybReinstall
    ${NSD_CreateRadioButton} 10u 54u 100% 12u "卸载 Ybtianke"
    Pop $ybUninstall
  ${else}
    ${NSD_CreateLabel} 0 0 100% 24u "Ybtianke is installed in:$\r$\n$ybDir"
    Pop $0
    ${NSD_CreateRadioButton} 10u 36u 100% 12u "Reinstall (keeps your settings and sign-in)"
    Pop $ybReinstall
    ${NSD_CreateRadioButton} 10u 54u 100% 12u "Uninstall Ybtianke"
    Pop $ybUninstall
  ${endIf}
  ${NSD_Check} $ybReinstall
  nsDialogs::Show
FunctionEnd

Function ybExistingLeave
  ${NSD_GetState} $ybUninstall $0
  ${if} $0 != ${BST_CHECKED}
    Return
  ${endIf}
  ${if} $LANGUAGE == 2052
    StrCpy $1 "确定要卸载 Ybtianke 吗？"
  ${else}
    StrCpy $1 "Uninstall Ybtianke?"
  ${endIf}
  MessageBox MB_YESNO|MB_ICONQUESTION "$1" IDYES +2
  Abort
  ${if} ${FileExists} "$ybDir\${UNINSTALL_FILENAME}"
    ; the uninstaller runs from a copy, as during an update, so that the folder can go with it; it closes the app if it is open
    HideWindow
    CopyFiles /SILENT "$ybDir\${UNINSTALL_FILENAME}" "$PLUGINSDIR\old-uninstaller.exe"
    ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /currentuser _?=$ybDir' $0
    Delete "$ybDir\${UNINSTALL_FILENAME}"
    RMDir "$ybDir"
  ${endIf}
  ; the shortcuts too: an uninstaller that lost its Windows entry leaves them
  ${ifNot} ${FileExists} "$ybDir\${APP_EXECUTABLE_FILENAME}"
    Delete "$DESKTOP\Ybtianke.lnk"
    Delete "$SMPROGRAMS\Ybtianke.lnk"
    ${if} $LANGUAGE == 2052
      MessageBox MB_OK|MB_ICONINFORMATION "Ybtianke 已卸载。"
    ${else}
      MessageBox MB_OK|MB_ICONINFORMATION "Ybtianke has been uninstalled."
    ${endIf}
  ${else}
    ${if} $LANGUAGE == 2052
      MessageBox MB_OK|MB_ICONEXCLAMATION "无法卸载 Ybtianke。请关闭 Ybtianke 后再试。"
    ${else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Ybtianke could not be uninstalled. Close Ybtianke and try again."
    ${endIf}
  ${endIf}
  Quit
FunctionEnd
!macroend
