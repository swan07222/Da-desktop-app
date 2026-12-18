; Model3D installer: always for the current Windows user only (no administrator rights, no "for all users" page).
; electron-builder reads this through package.json build.nsis.include.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The app was called "Model3D" before it took the site's name (延边天科): the old shortcuts go, the new ones are made by the installer.
!macro customInstall
  Delete "$DESKTOP\Model3D.lnk"
  Delete "$SMPROGRAMS\Model3D.lnk"
!macroend
