; High-DPI Awareness for Windows NSIS Installer
; Prevents Windows DWM bitmap stretching/blurriness on high-DPI displays (125%, 150%, 200%, etc.)
ManifestDPIAware true

; Optional user-data removal on manual uninstall only.
; Guarded by `${ifNot} ${isUpdated}` so auto-updates and over-the-top upgrades
; never prompt or delete playlists, saved channels, history, or settings.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
      "Do you also want to delete your ViewFlux playlists, saved channels, history, and settings?$\r$\n$\r$\nChoose No to keep your data if you plan to reinstall later." \
      IDNO skipDeleteAppData
    RMDir /r "$APPDATA\ViewFlux"
    RMDir /r "$LOCALAPPDATA\viewflux-desktop-updater"
    skipDeleteAppData:
  ${endIf}
!macroend
