!define BOTARK_TOAST_KEY "Software\Classes\AppUserModelId\${APP_ID}"

!macro customInstall
  Push $0
  Push $1
  IfFileExists "$INSTDIR\resources\icon.png" 0 botark_toast_done
  ReadRegStr $0 HKCU "${BOTARK_TOAST_KEY}" "IconUri"
  ReadRegStr $1 HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedIcon"
  ; Keep an explicit user override, including one set after installation.
  ${If} $0 == ""
  ${OrIf} $0 == $1
  ${OrIf} $0 == "$INSTDIR\resources\icon.png"
    WriteRegStr HKCU "${BOTARK_TOAST_KEY}" "IconUri" "$INSTDIR\resources\icon.png"
    WriteRegStr HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedIcon" "$INSTDIR\resources\icon.png"
    ReadRegStr $0 HKCU "${BOTARK_TOAST_KEY}" "DisplayName"
    ${If} $0 == ""
      WriteRegStr HKCU "${BOTARK_TOAST_KEY}" "DisplayName" "BotArk"
      WriteRegStr HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedName" "BotArk"
    ${EndIf}
  ${EndIf}
  botark_toast_done:
  Pop $1
  Pop $0
  ClearErrors
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $0
    Push $1
    ReadRegStr $0 HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedIcon"
    ${If} $0 == "$INSTDIR\resources\icon.png"
      ReadRegStr $1 HKCU "${BOTARK_TOAST_KEY}" "IconUri"
      ${If} $1 == $0
        DeleteRegValue HKCU "${BOTARK_TOAST_KEY}" "IconUri"
      ${EndIf}
      DeleteRegValue HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedIcon"
      ReadRegStr $0 HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedName"
      ReadRegStr $1 HKCU "${BOTARK_TOAST_KEY}" "DisplayName"
      ${If} $0 == "BotArk"
      ${AndIf} $1 == $0
        DeleteRegValue HKCU "${BOTARK_TOAST_KEY}" "DisplayName"
      ${EndIf}
      DeleteRegValue HKCU "${BOTARK_TOAST_KEY}" "BotArkManagedName"
      DeleteRegKey /ifempty HKCU "${BOTARK_TOAST_KEY}"
    ${EndIf}
    Pop $1
    Pop $0
    ClearErrors
  ${EndIf}
!macroend
