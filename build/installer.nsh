; Ybtianke installer: always for the current Windows user only (no administrator rights, no "for all users" page).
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
  ; up to 1.1.4 the app was "Model3D" (Programs\Model3D\Model3D.exe): the new version goes into Programs\Ybtianke. The old
  ; uninstaller, found through its own Windows entry, removes the old folder; a folder the person chose themselves is kept
  ${if} $INSTDIR == "$LOCALAPPDATA\Programs\Model3D"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Ybtianke"
  ${endIf}
!macroend

; The app was called "Model3D" before it took the site's name (Ybtianke): the old shortcuts go, the new ones are made by the installer.
; An update keeps the shortcuts there are: they are pointed at this program file (up to 1.1.4 it was Programs\Model3D\Model3D.exe).
!macro customInstall
  !insertmacro ybRelink "$DESKTOP\Ybtianke.lnk"
  !insertmacro ybRelink "$SMPROGRAMS\Ybtianke.lnk"
  !insertmacro ybRelink "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Ybtianke.lnk"
  !insertmacro ybRelink "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Model3D.lnk"
  Delete "$DESKTOP\Model3D.lnk"
  Delete "$SMPROGRAMS\Model3D.lnk"
  ; the shortcuts of the name before Ybtianke (延边天科)
  Delete "$DESKTOP\延边天科.lnk"
  Delete "$SMPROGRAMS\延边天科.lnk"
!macroend

; A shortcut that is there now points at this program, with the app's taskbar ID
!macro ybRelink LINK
  ${if} ${FileExists} "${LINK}"
    CreateShortCut "${LINK}" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
  ${endIf}
!macroend

; The installer's title is the site's name, Ybtianke (the program file's name too since 1.1.5). The page pictures are build/installer*.bmp (scripts/installer-art.py).
!macro customHeader
  !pragma warning push
  !pragma warning disable 6029 ; "Name specified multiple times": electron-builder set it from productName first
  Name "Ybtianke"
  !pragma warning pop
  Caption "Ybtianke ${VERSION}"
  BrandingText "Ybtianke ${VERSION}"
!macroend

; Keep Windows' localized navigation, focus and screen reader support.
!macro customWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ybWelcome
  !insertmacro MUI_PAGE_WELCOME
  Function ybWelcome
    ${if} $LANGUAGE == 2052
      ${NSD_SetText} $mui.WelcomePage.Title "安装 Ybtianke"
      ${NSD_SetText} $mui.WelcomePage.Text "管理镜头、审核作品，随时与团队沟通。$\r$\n$\r$\n安装后，登录已有账号或申请加入团队。也可以离线使用单独安装的 Ybtianke Studio。$\r$\n$\r$\n单击“下一步”继续。"
    ${elseIf} $LANGUAGE == 1033
      ${NSD_SetText} $mui.WelcomePage.Title "Install Ybtianke"
      ${NSD_SetText} $mui.WelcomePage.Text "Manage shots, review work and talk to your team in one place.$\r$\n$\r$\nAfter setup, sign in or apply to join a team. You can also work offline with Ybtianke Studio, installed separately.$\r$\n$\r$\nSelect Next to continue."
    ${endIf}
  FunctionEnd
  !insertmacro ybExistingPage
  Page custom ybExistingShow ybExistingLeave
!macroend

; When Ybtianke is already installed and the installer is started by hand, the next page asks:
; reinstall (the normal install pages go on) or uninstall (the installed copy is removed and the installer ends).
; Updates (--updated) and silent installs never see it.
; (a macro: LogicLib and the installer's own defines are only there once the pages are made)
!macro ybExistingPage
Var ybDir
Var ybExe
Var ybUninst
Var ybReinstall

Function ybFindExe
  StrCpy $ybExe ""
  ${if} ${FileExists} "$ybDir\${APP_EXECUTABLE_FILENAME}"
    StrCpy $ybExe "${APP_EXECUTABLE_FILENAME}"
    StrCpy $ybUninst "${UNINSTALL_FILENAME}"
  ${elseIf} ${FileExists} "$ybDir\Model3D.exe"
    StrCpy $ybExe "Model3D.exe"
    StrCpy $ybUninst "Uninstall Model3D.exe"
  ${endIf}
FunctionEnd
Var ybUninstall

Function ybExistingShow
  ${if} ${isUpdated}
  ${orIf} ${Silent}
    Abort
  ${endIf}
  ; the installed program file and its uninstaller: Ybtianke.exe, or Model3D.exe (the name up to 1.1.4)
  ReadRegStr $ybDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  Call ybFindExe
  ${if} $ybExe == ""
    ; the Windows entry can be gone while the files are still there: look in the usual folders too
    StrCpy $ybDir "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    Call ybFindExe
  ${endIf}
  ${if} $ybExe == ""
    StrCpy $ybDir "$LOCALAPPDATA\Programs\Model3D"
    Call ybFindExe
  ${endIf}
  ${if} $ybExe == ""
    Abort
  ${endIf}

  ${if} $LANGUAGE == 2052
    !insertmacro MUI_HEADER_TEXT "已安装 Ybtianke" "重新安装或从这台电脑上卸载。"
  ${else}
    !insertmacro MUI_HEADER_TEXT "Ybtianke is already installed" "Reinstall the app or remove it from this PC."
  ${endIf}
  nsDialogs::Create 1018
  Pop $0
  ${if} $LANGUAGE == 2052
    ${NSD_CreateLabel} 0 0 100% 36u "Ybtianke 已安装在：$\r$\n$ybDir"
    Pop $0
    ${NSD_CreateRadioButton} 8u 44u 94% 14u "重新安装（保留设置和登录）"
    Pop $ybReinstall
    ${NSD_CreateRadioButton} 8u 66u 94% 14u "卸载 Ybtianke"
    Pop $ybUninstall
  ${else}
    ${NSD_CreateLabel} 0 0 100% 36u "Ybtianke is installed in:$\r$\n$ybDir"
    Pop $0
    ${NSD_CreateRadioButton} 8u 44u 94% 14u "Reinstall (keeps your settings and sign-in)"
    Pop $ybReinstall
    ${NSD_CreateRadioButton} 8u 66u 94% 14u "Uninstall Ybtianke"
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
  ${if} ${FileExists} "$ybDir\$ybUninst"
    ; the uninstaller runs from a copy, as during an update, so that the folder can go with it; it closes the app if it is open
    HideWindow
    CopyFiles /SILENT "$ybDir\$ybUninst" "$PLUGINSDIR\old-uninstaller.exe"
    ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /currentuser _?=$ybDir' $0
    Delete "$ybDir\$ybUninst"
    RMDir "$ybDir"
  ${endIf}
  ; the shortcuts too: an uninstaller that lost its Windows entry leaves them
  ${ifNot} ${FileExists} "$ybDir\$ybExe"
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
