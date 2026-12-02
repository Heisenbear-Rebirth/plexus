; Plexus installer options: desktop shortcut, Start menu entry and starting at
; sign-in are the user's choice on one page after the install folder.
!include nsDialogs.nsh
!include LogicLib.nsh

!macro customPageAfterChangeDir
  Var PlexusDesktopBox
  Var PlexusStartMenuBox
  Var PlexusAutostartBox
  Var PlexusDesktopChoice
  Var PlexusStartMenuChoice
  Var PlexusAutostartChoice

  Page custom PlexusOptionsShow PlexusOptionsLeave

  Function PlexusOptionsShow
    !insertmacro MUI_HEADER_TEXT "附加选项" "选择需要的入口。以后都可以在 Windows 设置或 Plexus 托盘菜单里更改。"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateCheckbox} 0 4u 100% 14u "创建桌面快捷方式"
    Pop $PlexusDesktopBox
    ${NSD_Check} $PlexusDesktopBox
    ${NSD_CreateCheckbox} 0 24u 100% 14u "添加到开始菜单"
    Pop $PlexusStartMenuBox
    ${NSD_Check} $PlexusStartMenuBox
    ${NSD_CreateCheckbox} 0 44u 100% 14u "登录 Windows 时自动启动（只显示托盘图标和灵动岛）"
    Pop $PlexusAutostartBox
    ; An upgrade keeps the earlier choice: the old uninstaller removes it later.
    ReadRegStr $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Plexus"
    ${If} $1 != ""
      ${NSD_Check} $PlexusAutostartBox
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function PlexusOptionsLeave
    ${NSD_GetState} $PlexusDesktopBox $PlexusDesktopChoice
    ${NSD_GetState} $PlexusStartMenuBox $PlexusStartMenuChoice
    ${NSD_GetState} $PlexusAutostartBox $PlexusAutostartChoice
  FunctionEnd
!macroend

!macro customInstall
  ${If} $PlexusDesktopChoice == ${BST_CHECKED}
    CreateShortCut "$DESKTOP\Plexus.lnk" "$INSTDIR\Plexus.exe" "" "$INSTDIR\Plexus.exe" 0
  ${EndIf}
  ${If} $PlexusStartMenuChoice == ${BST_CHECKED}
    CreateShortCut "$SMPROGRAMS\Plexus.lnk" "$INSTDIR\Plexus.exe" "" "$INSTDIR\Plexus.exe" 0
  ${EndIf}
  ; The same value the app's tray toggle reads and writes.
  ${If} $PlexusAutostartChoice == ${BST_CHECKED}
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Plexus" '"$INSTDIR\Plexus.exe" --hidden'
  ${EndIf}
!macroend

!macro customUnInstall
  Delete "$DESKTOP\Plexus.lnk"
  Delete "$SMPROGRAMS\Plexus.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Plexus"
!macroend
