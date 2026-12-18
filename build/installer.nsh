; Model3D installer: always for the current Windows user only (no administrator rights, no "for all users" page).
; electron-builder reads this through package.json build.nsis.include.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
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
!macroend
