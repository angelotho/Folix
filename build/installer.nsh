; Hooks do instalador NSIS do Folix (incluído automaticamente pelo electron-builder).
;
; Atualização rápida: ao abrir o instalador, se o Folix já estiver instalado para o
; usuário atual, pergunta se deve apenas atualizar. Confirmando, o instalador roda em
; modo silencioso (sem as telas do assistente), mantém a pasta, os atalhos e as
; configurações da instalação existente e abre o Folix ao terminar.
;
; Fica de fora (segue o assistente normal):
; - execuções já silenciosas (/S) ou vindas do electron-updater (--updated);
; - a instância elevada do UAC;
; - instalações "para todos os usuários", que exigem elevação e a tela de modo.

!ifndef BUILD_UNINSTALLER

Var folixQuickUpdate

!macro customInit
  StrCpy $folixQuickUpdate "0"

  ${IfNot} ${Silent}
  ${AndIfNot} ${UAC_IsInnerInstance}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "--updated" $R1
    ${If} ${Errors}
    ${AndIf} $hasPerUserInstallation == "1"
    ${AndIf} $hasPerMachineInstallation == "0"
    ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ReadRegStr $R2 HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"

      ${If} $R2 == "${VERSION}"
        MessageBox MB_YESNOCANCEL|MB_ICONQUESTION|MB_TOPMOST|MB_SETFOREGROUND \
          "O ${PRODUCT_NAME} ${VERSION} já está instalado neste computador.$\r$\n$\r$\nDeseja reinstalá-lo agora, mantendo suas configurações?$\r$\n$\r$\nSim: reinstalar sem passar pelo assistente$\r$\nNão: abrir o assistente de instalação$\r$\nCancelar: sair" \
          IDYES folixDoQuickUpdate IDNO folixSkipQuickUpdate
      ${Else}
        ${If} $R2 == ""
          StrCpy $R2 "atual"
        ${EndIf}
        MessageBox MB_YESNOCANCEL|MB_ICONQUESTION|MB_TOPMOST|MB_SETFOREGROUND \
          "O ${PRODUCT_NAME} já está instalado neste computador (versão $R2).$\r$\n$\r$\nDeseja atualizar para a versão ${VERSION}? A pasta de instalação, os atalhos e suas configurações serão mantidos.$\r$\n$\r$\nSim: atualizar sem passar pelo assistente$\r$\nNão: abrir o assistente de instalação$\r$\nCancelar: sair" \
          IDYES folixDoQuickUpdate IDNO folixSkipQuickUpdate
      ${EndIf}
      Quit

      folixDoQuickUpdate:
        StrCpy $folixQuickUpdate "1"
        SetSilent silent

      folixSkipQuickUpdate:
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ; No modo silencioso o assistente não mostra a página final com "Executar o Folix",
  ; então abrimos o app aqui para o usuário ver que a atualização terminou.
  ${If} $folixQuickUpdate == "1"
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${EndIf}
!macroend

!endif
