!pragma warning disable 6010

!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "LogicLib.nsh"
!include "LogicLib.nsh"
!include "LogicLib.nsh"
!include "LogicLib.nsh"
!include "LogicLib.nsh"
!include "LogicLib.ns"

; Force a per-user installation and skip the install-mode selection page.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

Var PopCineDesktopCheckbox
Var PopCineStartCheckbox
Var PopCineTaskbarCheckbox
Var PopCineDesktopState
Var PopCineStartState
Var PopCineTaskbarState

!macro customPageAfterChangeDir
  Page custom PopCineShortcutsPageCreate PopCineShortcutsPageLeave
!macroend

Function PopCineShortcutsPageCreate
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 28u "Choisissez les raccourcis à créer pour PopCiné :"
  Pop $1

  ${NSD_CreateCheckbox} 0 38u 100% 16u "Créer un raccourci sur le Bureau"
  Pop $PopCineDesktopCheckbox
  ${NSD_SetState} $PopCineDesktopCheckbox ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 64u 100% 16u "Ajouter PopCiné au menu Démarrer"
  Pop $PopCineStartCheckbox
  ${NSD_SetState} $PopCineStartCheckbox ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 90u 100% 28u "Créer un raccourci dans le dossier de la barre des tâches"
  Pop $PopCineTaskbarCheckbox
  ${NSD_SetState} $PopCineTaskbarCheckbox ${BST_UNCHECKED}

  nsDialogs::Show
FunctionEnd

Function PopCineShortcutsPageLeave
  ${NSD_GetState} $PopCineDesktopCheckbox $PopCineDesktopState
  ${NSD_GetState} $PopCineStartCheckbox $PopCineStartState
  ${NSD_GetState} $PopCineTaskbarCheckbox $PopCineTaskbarState
FunctionEnd

!macro customInstall
  ${If} $PopCineDesktopState == ${BST_CHECKED}
    CreateShortCut "$DESKTOP\PopCiné.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  ${EndIf}

  ${If} $PopCineStartState == ${BST_CHECKED}
    CreateDirectory "$SMPROGRAMS\PopCiné"
    CreateShortCut "$SMPROGRAMS\PopCiné\PopCiné.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  ${EndIf}

  ${If} $PopCineTaskbarState == ${BST_CHECKED}
    CreateDirectory "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
    CreateShortCut "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\PopCiné.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  ${EndIf}
!macroend
