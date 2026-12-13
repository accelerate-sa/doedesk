!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define T3StrRep '${UnStrRep}'
!else
  ${StrRep}
  !define T3StrRep '${StrRep}'
  Var t3AppWasRunning
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    Var doeHadDesktopLink
  !endif
!endif

; The old uninstaller can delete the shortcut even when asked to keep it.
; Remember the user's choice before it runs, not after uninstallOldVersion.
!macro customInit
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    !insertmacro setLinkVars
    ${If} ${FileExists} "$oldDesktopLink"
      StrCpy $doeHadDesktopLink 1
    ${EndIf}
  !endif
!macroend

!macro customAppRunningMessages
  !ifndef BUILD_UNINSTALLER
    StrCpy $t3AppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:T3CODE_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'DoeDesk', 'DoeDesk (Nightly)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "DoeDesk"
      ${OrIf} $1 == "DoeDesk (Nightly)"
        ${T3StrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

; Removing the app removes the de-identified copies its chats worked in: the folder
; <system drive>\DoeDesk-<mark>, named as `neutralCopyRoot` names it (the first eight characters
; of the SHA-256 of the lower-cased `domain\user`). An update runs this uninstaller too, and
; keeps them. Chats, settings and the vault under the home folder stay, as on every system.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    ; The registrations of chats' containers that a stopped app left behind. The launcher is
    ; still here: this runs before the files are removed.
    Push $0
    Push $1
    Push $2
    FindFirst $0 $1 "$LOCALAPPDATA\Packages\doedesk.chat.*"
    ${DoWhile} $1 != ""
      nsExec::Exec '"$INSTDIR\resources\resource-monitor\doedesk-confine.exe" remove $1'
      Pop $2
      FindNext $0 $1
    ${Loop}
    FindClose $0
    nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "$$a = ($$env:USERDOMAIN + [char]92 + $$env:USERNAME).ToLowerInvariant(); $$h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($$a))).Replace('-', '').ToLowerInvariant().Substring(0, 8); $$r = $$env:SystemDrive + [char]92 + 'DoeDesk-' + $$h; if (Test-Path -LiteralPath $$r) { Remove-Item -LiteralPath $$r -Recurse -Force }"`
    Pop $0
    Pop $1
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

!macro customInstall
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${If} $doeHadDesktopLink == 1
    ${AndIfNot} ${isNoDesktopShortcut}
    ${AndIfNot} ${FileExists} "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${EndIf}
  !endif

  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif

  # The template relaunches after a silent install only with --force-run, which WinGet does not pass.
  ${If} ${Silent}
  ${AndIfNot} ${isForceRun}
  ${AndIf} $t3AppWasRunning == 1
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${EndIf}
!macroend
