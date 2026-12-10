Var HellfireHadAutostart

!macro StopRunningHellfire
  IfFileExists "$INSTDIR\hellfire.exe" 0 +2
    nsExec::ExecToStack '"$INSTDIR\hellfire.exe" --quit'
  Pop $0
  nsExec::ExecToStack 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$dir = ''$INSTDIR\''; for ($i = 0; $i -lt 10; $i++) { $p = Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) }; if (-not $p) { break }; Start-Sleep -Milliseconds 500 }; Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue; for ($j = 0; $j -lt 6; $j++) { $rem = Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) }; if (-not $rem) { break }; $rem | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }"'
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $HellfireHadAutostart HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HELLFIRE"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HELLFIRE"
  !insertmacro StopRunningHellfire
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCmp $HellfireHadAutostart "" skip_restore_autostart
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HELLFIRE" '"$INSTDIR\hellfire.exe" --hidden'
  skip_restore_autostart:
  CreateShortCut "$DESKTOP\HELLFIRE.lnk" "$INSTDIR\hellfire.exe" "" "$INSTDIR\resources\assets\icon.ico" 0
  nsExec::ExecToStack 'ie4uinit.exe -show'
  Pop $0
  nsExec::ExecToStack 'ie4uinit.exe -ClearIconCache'
  Pop $0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HELLFIRE"
  !insertmacro StopRunningHellfire
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HELLFIRE"
  Delete "$DESKTOP\HELLFIRE.lnk"
  MessageBox MB_YESNO|MB_ICONQUESTION "Delete my settings and saved credentials too?" IDNO skip_delete_appdata
    RMDir /r "$APPDATA\HELLFIRE"
    nsExec::ExecToStack 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "cmdkey /list | ForEach-Object { if ($_ -match ''Target:\s*(.+)$'') { $t = $Matches[1].Trim(); if ($t -like ''*HELLFIRE/*'' -or $t -like ''*HELLFIRE-Bot*'') { cmdkey /delete:$t | Out-Null } } }"'
    Pop $0
  skip_delete_appdata:
!macroend
