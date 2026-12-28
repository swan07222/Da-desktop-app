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
  ; (left by an installation that did not finish: see customCheckAppRunning)
  !insertmacro ybPlain $INSTDIR
  ; up to 1.1.4 the app was "Model3D" (Programs\Model3D\Model3D.exe): the new version goes into Programs\Ybtianke. The old
  ; uninstaller, found through its own Windows entry, removes the old folder; a folder the person chose themselves is kept
  ${if} $INSTDIR == "$LOCALAPPDATA\Programs\Model3D"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Ybtianke"
  ${endIf}
!macroend

; ---------- Ybtianke is closed before its files are replaced or removed ----------
; Only Ybtianke itself: its program file in this very folder. The builder's own check ends every program whose path begins with
; this folder's path, and that is Ybtianke Studio too, in the folder beside it (Programs\Ybtianke Studio), with the work open in it.
; Started by the app (an update, going back a version), the app is ending by itself: it gets about 15 seconds for that.
!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    !define YB_APP "un.ybApp"
  !else
    !define YB_APP "ybApp"
  !endif
  Push ""
  Call ${YB_APP}
  Pop $R0
  ${if} ${isUpdated}
  ${orIf} ${isForceRun}
    StrCpy $R1 0
    ${doWhile} $R0 > 0
      ${if} $R1 >= 45
        ${break}
      ${endIf}
      Sleep 250
      IntOp $R1 $R1 + 1
      Push ""
      Call ${YB_APP}
      Pop $R0
    ${loop}
  ${elseIf} $R0 > 0
    ; asked first, as the app itself asks before it quits: what is on its way would be cut off (nobody is there to ask in a silent run)
    ${if} $LANGUAGE == 2052
      StrCpy $R1 "Ybtianke 正在运行。$\r$\n$\r$\n单击“确定”将关闭它：还没传完的上传和正在发送的消息会中断。要等它们完成，请单击“取消”，稍后再试。"
    ${else}
      StrCpy $R1 "Ybtianke is running.$\r$\n$\r$\nOK closes it: uploads that are not finished and messages still being sent stop. To let them finish, choose Cancel and try again later."
    ${endIf}
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$R1" /SD IDOK IDOK +3
    SetErrorLevel 2
    Quit
  ${endIf}
  ${if} $R0 > 0
    DetailPrint "$(appClosing)"
    StrCpy $R1 0
    ${do}
      Push "end"
      Call ${YB_APP}
      Pop $R0
      ${if} $R0 = 0
        ${break}
      ${endIf}
      IntOp $R1 $R1 + 1
      ${if} $R1 >= 3
        ; (nothing was changed: the uninstaller and the app are as they were, and whoever started this one is told by its exit code)
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +3
        SetErrorLevel 2
        Quit
        StrCpy $R1 0
      ${endIf}
      Sleep 500
    ${loop}
  ${endIf}
  ; Windows lets go of its files later, on a busy PC up to a minute after the program has ended. Also when it does not run now: it
  ; may have been closed a moment ago, and the uninstaller said then that a file is in use. A free file is seen at once
  Push "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Call ${YB_APP}Free
  !ifndef BUILD_UNINSTALLER
    ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    Push "$R0\${APP_EXECUTABLE_FILENAME}"
    Call ${YB_APP}Free
  !endif
  Sleep 300
  !ifndef BUILD_UNINSTALLER
    ; The version there now is removed by its own uninstaller, and up to 1.1.11 that one has the builder's check. "\." after its
    ; folder is the same folder for Windows, and no program's path begins with it: nothing more is ended (what had to end has
    ; ended above). The new version writes the entry anew
    ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R0 != ""
      !insertmacro ybPlain $R0
      WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation "$R0\."
    ${endIf}
  !endif
!macroend

; A folder's path without "\." or "\" at its end
!macro ybPlain PATH
  Push $0
  StrCpy $0 ${PATH} 2 -2
  ${if} $0 == "\."
    StrCpy ${PATH} ${PATH} -2
  ${endIf}
  StrCpy $0 ${PATH} 1 -1
  ${if} $0 == "\"
    StrCpy ${PATH} ${PATH} -1
  ${endIf}
  Pop $0
!macroend

; ybApp: Push "" and Pop how many of the app's processes run; Push "end" ends them and Pop tells how many are left. Theirs is
; Ybtianke.exe, or Model3D.exe (the name up to 1.1.4), in $INSTDIR or, when installing, in the folder of the version there now.
; A program that has ended has an exit code. Windows can go on listing it for a minute, does not let it be opened with full rights
; then and does not call the wait for it over: it was counted as running, and the uninstaller gave up with the app closed.
; ybAppFree: Push a program file; back when no process holds it any more, after a minute at most (nothing is kept from going on
; then: the files are moved away as a whole, or stay as a whole)
!macro ybAppFunction NAME
Function ${NAME}
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $R8 $INSTDIR
  !insertmacro ybPlain $R8
  StrCpy $R9 $R8
  !ifndef BUILD_UNINSTALLER
    ReadRegStr $R9 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    !insertmacro ybPlain $R9
  !endif
  StrCpy $R7 0 ; how many
  ; The plug-in was unpacked a moment ago: while a virus scanner still holds its file, a call does nothing and leaves what it was
  ; given, which is no address (using it ended the installer). It is asked again, for 10 seconds; without it nobody can be looked
  ; for, and the installation goes on. Once it has answered it stays loaded
  StrCpy $R3 0
  ${do}
    System::Alloc 556 ; a PROCESSENTRY32W
    Pop $R2
    ${if} $R2 U> 65535
      ${break}
    ${endIf}
    StrCpy $R2 0
    IntOp $R3 $R3 + 1
    ${if} $R3 > 40
      ${break}
    ${endIf}
    Sleep 250
  ${loop}
  ${if} $R2 = 0
    Goto done
  ${endIf}
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .R1'
  System::Call '*$R2(i 556)'
  System::Call 'kernel32::Process32FirstW(p R1, p R2) i .R3'
  ${doWhile} $R3 != 0
    System::Call '*$R2(i, i, i .R3, i, i, i, i, i, i, &w260 .R4)'
    ${if} $R4 == "${APP_EXECUTABLE_FILENAME}"
    ${orIf} $R4 == "Model3D.exe"
      ; SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
      System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i R3) p .R5'
      ${if} $R5 = 0
        ; started as administrator: it cannot be ended from here, but it counts, and the person is asked to close it
        System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i R3) p .R5'
      ${endIf}
      ${if} $R5 != 0
        StrCpy $R6 259 ; STILL_ACTIVE
        System::Call 'kernel32::GetExitCodeProcess(p R5, *i .R6)'
        ${if} $R6 = 259
          System::Call 'kernel32::QueryFullProcessImageNameW(p R5, i 0, w .R6, *i ${NSIS_MAX_STRLEN})'
        ${else}
          StrCpy $R6 "" ; ended
        ${endIf}
        ${if} $R6 == "$R8\$R4"
        ${orIf} $R6 == "$R9\$R4"
          IntOp $R7 $R7 + 1
          ${if} $R0 == "end"
            System::Call 'kernel32::TerminateProcess(p R5, i 0)'
            StrCpy $R4 0
            ${do}
              StrCpy $R6 259
              System::Call 'kernel32::GetExitCodeProcess(p R5, *i .R6)'
              ${if} $R6 <> 259
                IntOp $R7 $R7 - 1
                ${break}
              ${endIf}
              ${if} $R4 >= 50
                ${break}
              ${endIf}
              IntOp $R4 $R4 + 1
              Sleep 100
            ${loop}
          ${endIf}
        ${endIf}
        System::Call 'kernel32::CloseHandle(p R5)'
      ${endIf}
    ${endIf}
    System::Call 'kernel32::Process32NextW(p R1, p R2) i .R3'
  ${loop}
  System::Free $R2
  System::Call 'kernel32::CloseHandle(p R1)'
  done:
  StrCpy $R0 $R7
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

Function ${NAME}Free
  Exch $R0
  Push $R1
  Push $R2
  StrCpy $R2 0
  ${doWhile} ${FileExists} "$R0"
    ; Windows opens the file of a running program for nobody who wants to write (nothing is written here)
    ClearErrors
    FileOpen $R1 "$R0" a
    ${ifNot} ${Errors}
      FileClose $R1
      ${break}
    ${endIf}
    ${if} $R2 >= 240
      ${break}
    ${endIf}
    IntOp $R2 $R2 + 1
    Sleep 250
  ${loop}
  ClearErrors
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!macroend

; ---------- The files go as a whole, or stay as a whole ----------
; The builder does this for an update only; a real uninstall deleted one file after the other, and one still in use left a program
; without its uninstaller. Everything is moved aside first, and back again when one file cannot be moved.
!macro customRemoveFiles
  InitPluginsDir
  CreateDirectory "$PLUGINSDIR\old-install"
  Push ""
  Call un.atomicRMDir
  Pop $R0
  ${if} $R0 == 0
  ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    StrCpy $R0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" ; (Temp on another drive: copied, and the one here could not be deleted)
  ${endIf}
  ${if} $R0 != 0
    DetailPrint "File is busy, aborting: $R0"
    Push ""
    Call un.restoreFiles
    Pop $R1
    ${ifNot} ${isUpdated}
      ${if} $LANGUAGE == 2052
        MessageBox MB_OK|MB_ICONEXCLAMATION "Ybtianke 没有卸载，仍可照常使用：有文件正被占用。$\r$\n$R0$\r$\n$\r$\n请关闭占用它的程序或重启电脑，然后再卸载。" /SD IDOK
      ${else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "Ybtianke was not uninstalled and still works: one of its files is in use.$\r$\n$R0$\r$\n$\r$\nClose the program that uses it or restart the PC, then uninstall again." /SD IDOK
      ${endIf}
    ${endIf}
    SetErrorLevel 2
    Abort "$R0"
  ${endIf}
  ; out of the folder, so that it can go
  SetOutPath $TEMP
  RMDir /r $INSTDIR
  ${ifNot} ${isUpdated}
    !insertmacro ybNoLogin
    !insertmacro ybNoSetups
  ${endIf}
!macroend

; "Start with Windows" (backend/app/login.js): Electron writes it under the app's taskbar ID
!macro ybNoLogin
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
!macroend

; The setup programs kept for an update and for going back a version (backend/updates/installers.js, electron-updater), over 100 MB each:
; without the app they are of no use. By their names, whatever else is there stays
!macro ybNoSetups
  Delete "$APPDATA\Ybtianke\installers\Ybtianke-Setup-*.exe"
  Delete "$APPDATA\Ybtianke\installers\Model3D-Setup-*.exe"
  Delete "$APPDATA\Ybtianke\installers\*-Setup-*.exe.part"
  Delete "$APPDATA\Ybtianke\installers\*-Setup-*.exe.release.json"
  RMDir "$APPDATA\Ybtianke\installers"
  Push $R1
  StrCpy $R1 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" -14 ; its folder, without \installer.exe
  Delete "$R1\installer.exe"
  Delete "$R1\current.blockmap"
  RMDir /r "$R1\pending"
  RMDir "$R1"
  Pop $R1
!macroend

; The version there now could not be removed for the new one. An update started by the app is seen by nobody: the version that is
; still there starts again and says so (backend/updates/updates.js), instead of an app that is gone
!macro customUnInstallCheck
  IfErrors 0 +3
  DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  Return
  ${if} $R0 != 0
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    !insertmacro ybPlain $R1
    ${if} ${isForceRun}
    ${andIf} ${Silent}
    ${andIf} ${FileExists} "$R1\${APP_EXECUTABLE_FILENAME}"
      ${StdUtils.ExecShellAsUser} $R2 "$R1\${APP_EXECUTABLE_FILENAME}" "open" "--update-failed"
    ${else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    ${endIf}
    SetErrorLevel 2
    Quit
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
  ; (here: a function of its own, once the builder's names for the program file are there)
  !ifdef BUILD_UNINSTALLER
    !insertmacro ybAppFunction un.ybApp
  !else
    !insertmacro ybAppFunction ybApp
  !endif
!macroend

; Keep Windows' localized navigation, focus and screen reader support.
; What an uninstall leaves on this PC, and where: said before it happens (the uninstaller's first page, and the question of ybExistingLeave)
!macro ybStays VAR
  ${if} $LANGUAGE == 2052
    StrCpy ${VAR} "以下内容会留在这台电脑上，重新安装后可以继续使用：$\r$\n· 登录、保存的聊天和设置：$APPDATA\Ybtianke$\r$\n· Studio 里的镜头：$DOCUMENTS\Ybtianke Studio$\r$\n· 下载的文件$\r$\n$\r$\n如果别人也使用这台电脑，请先在应用里退出登录。"
  ${else}
    StrCpy ${VAR} "This stays on the PC, and is there again after a new install:$\r$\n- your sign-in, saved chats and settings, in $APPDATA\Ybtianke$\r$\n- your shots in Studio, in $DOCUMENTS\Ybtianke Studio$\r$\n- files you downloaded$\r$\n$\r$\nIf other people use this PC, sign out in the app first."
  ${endIf}
!macroend

!macro customUnWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ybWelcome
  !insertmacro MUI_UNPAGE_WELCOME
  Function un.ybWelcome
    !insertmacro ybStays $0
    ${if} $LANGUAGE == 2052
      ${NSD_SetText} $mui.WelcomePage.Title "卸载 Ybtianke"
      ${NSD_SetText} $mui.WelcomePage.Text "$0$\r$\n$\r$\n单击“下一步”继续。"
    ${else}
      ${NSD_SetText} $mui.WelcomePage.Title "Uninstall Ybtianke"
      ${NSD_SetText} $mui.WelcomePage.Text "$0$\r$\n$\r$\nSelect Next to continue."
    ${endIf}
  FunctionEnd
!macroend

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
!macro ybButtons ON
  GetDlgItem $3 $HWNDPARENT 1
  EnableWindow $3 ${ON}
  GetDlgItem $3 $HWNDPARENT 2
  EnableWindow $3 ${ON}
  GetDlgItem $3 $HWNDPARENT 3
  EnableWindow $3 ${ON}
!macroend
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
  ${ifNot} ${FileExists} "$ybDir\$ybUninst"
    ; nothing here can remove the program: a new install brings the uninstaller back
    ${if} $LANGUAGE == 2052
      MessageBox MB_OK|MB_ICONEXCLAMATION "找不到 Ybtianke 的卸载程序，现在无法卸载。$\r$\n$\r$\n请先选择“重新安装”，完成后再卸载。设置和登录都会保留。"
    ${else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "The uninstaller of Ybtianke is missing, so it cannot be removed now.$\r$\n$\r$\nChoose Reinstall first, then uninstall it. Your settings and sign-in are kept."
    ${endIf}
    ${NSD_Uncheck} $ybUninstall
    ${NSD_Check} $ybReinstall
    Abort
  ${endIf}
  ; is it open? (ybApp looks in $INSTDIR)
  Push $INSTDIR
  StrCpy $INSTDIR $ybDir
  Push ""
  Call ybApp
  Pop $2
  Pop $INSTDIR
  !insertmacro ybStays $1
  ${if} $LANGUAGE == 2052
    ${if} $2 > 0
      StrCpy $1 "Ybtianke 正在运行，将被关闭：还没传完的上传和正在发送的消息会中断。$\r$\n$\r$\n$1"
    ${endIf}
    StrCpy $1 "确定要卸载 Ybtianke 吗？$\r$\n$\r$\n$1"
  ${else}
    ${if} $2 > 0
      StrCpy $1 "Ybtianke is running and will be closed: uploads that are not finished and messages still being sent stop.$\r$\n$\r$\n$1"
    ${endIf}
    StrCpy $1 "Uninstall Ybtianke?$\r$\n$\r$\n$1"
  ${endIf}
  MessageBox MB_YESNO|MB_ICONQUESTION "$1" IDYES +2
  Abort
  ; it can take a minute (Windows lets go of the files of a program that was open): the page stays and says so
  ${if} $LANGUAGE == 2052
    !insertmacro MUI_HEADER_TEXT "正在卸载 Ybtianke…" "可能需要一分钟，请稍候。"
  ${else}
    !insertmacro MUI_HEADER_TEXT "Uninstalling Ybtianke…" "This can take a minute."
  ${endIf}
  !insertmacro ybButtons 0
  ; the uninstaller runs from a copy, as during an update, so that the folder can go with it; it closes the app if it is open
  ; ("\.": see customCheckAppRunning)
  CopyFiles /SILENT "$ybDir\$ybUninst" "$PLUGINSDIR\old-uninstaller.exe"
  !insertmacro ybPlain $ybDir
  StrCpy $0 ""
  ClearErrors
  ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /currentuser _?=$ybDir\.' $0
  ${ifNot} ${FileExists} "$ybDir\$ybExe"
    ; the program is gone: what an older uninstaller leaves goes too (never before that: without its uninstaller a program cannot be
    ; removed), and the shortcuts, which one that lost its Windows entry leaves
    Delete "$ybDir\$ybUninst"
    RMDir "$ybDir"
    Delete "$DESKTOP\Ybtianke.lnk"
    Delete "$SMPROGRAMS\Ybtianke.lnk"
    !insertmacro ybNoLogin
    !insertmacro ybNoSetups
    ${if} $LANGUAGE == 2052
      MessageBox MB_OK|MB_ICONINFORMATION "Ybtianke 已卸载。"
    ${else}
      MessageBox MB_OK|MB_ICONINFORMATION "Ybtianke has been uninstalled."
    ${endIf}
    Quit
  ${endIf}
  !insertmacro ybButtons 1
  ${if} $LANGUAGE == 2052
    !insertmacro MUI_HEADER_TEXT "已安装 Ybtianke" "重新安装或从这台电脑上卸载。"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Ybtianke 没有卸载：Windows 还在使用它的文件。$\r$\n$\r$\n请关闭 Ybtianke，等一分钟后再点“下一步”。还不行，请重启电脑再试，或先选择“重新安装”。"
  ${else}
    !insertmacro MUI_HEADER_TEXT "Ybtianke is already installed" "Reinstall the app or remove it from this PC."
    MessageBox MB_OK|MB_ICONEXCLAMATION "Ybtianke was not uninstalled: Windows is still using its files.$\r$\n$\r$\nClose Ybtianke, wait a minute and select Next again. If that does not help, restart the PC, or choose Reinstall first."
  ${endIf}
  Abort
FunctionEnd
!macroend
