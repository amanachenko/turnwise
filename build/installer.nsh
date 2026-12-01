; Included by electron-builder's NSIS script.
; Uninstalling removes the "Start with Windows" entry the app wrote (app.setLoginItemSettings uses the
; AppUserModelId as the value name). An update runs the old uninstaller too; keep the entry then, the new
; version re-syncs it from config.json on start anyway. Settings and logs in %APPDATA%\Turnwise stay.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.turnwise"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "app.turnwise"
  ${endIf}
!macroend
