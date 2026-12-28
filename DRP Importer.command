#!/bin/bash
# DRP Importer - unified one-click installer / uninstaller for macOS.
# Double-click this file:
#   - not installed yet -> installs the extension
#   - already installed -> lets you reinstall (update) or uninstall it

DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$DIR/com.drpimporter.premiere"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.drpimporter.premiere"

show_info() {
  if ! osascript - "$1" <<'APPLESCRIPT' >/dev/null 2>&1
on run argv
  display alert "DRP Importer" message (item 1 of argv) as informational buttons {"OK"} default button 1
end run
APPLESCRIPT
  then
    printf '%s\n' "$1"
  fi
}

show_error() {
  if ! osascript - "$1" <<'APPLESCRIPT' >/dev/null 2>&1
on run argv
  display alert "DRP Importer" message (item 1 of argv) as critical buttons {"OK"} default button 1
end run
APPLESCRIPT
  then
    printf 'ERROR: %s\n' "$1" >&2
  fi
}

choose_action() {
  osascript <<'APPLESCRIPT' 2>/dev/null
display alert "DRP Importer" message "DRP Importer is already installed.

What would you like to do?" as informational buttons {"Cancel", "Uninstall", "Reinstall"} default button "Reinstall" cancel button "Cancel"
return button returned of result
APPLESCRIPT
}

install_extension() {
  mkdir -p "$(dirname "$DEST")" || return 1
  rm -rf "$DEST" || return 1
  cp -R "$SRC" "$DEST" || return 1
  xattr -dr com.apple.quarantine "$DEST" >/dev/null 2>&1 || true
  find "$DEST" \( -name ".DS_Store" -o -name "._*" \) -delete >/dev/null 2>&1 || true
  # Enable CEP PlayerDebugMode so unsigned panels load in Premiere Pro
  for VER in 9 10 11 12 13 14 15 16; do
    defaults write "com.adobe.CSXS.$VER" PlayerDebugMode 1 >/dev/null 2>&1 || true
  done
  return 0
}

if [ ! -f "$SRC/CSXS/manifest.xml" ]; then
  show_error "The com.drpimporter.premiere folder was not found next to this script. Please extract the whole folder and try again."
  exit 1
fi

if [ -f "$DEST/CSXS/manifest.xml" ]; then
  ACTION="$(choose_action)"
  case "$ACTION" in
    "Uninstall")
      rm -rf "$DEST"
      if [ -d "$DEST" ]; then
        show_error "Could not remove the extension. Please try again."
        exit 1
      fi
      show_info "DRP Importer was uninstalled successfully."
      exit 0
      ;;
    "Reinstall")
      if install_extension; then
        show_info "DRP Importer was reinstalled successfully!

Close and reopen Adobe Premiere Pro, then open:
Window > Extensions > DRP Importer"
      else
        show_error "Installation failed. Please check permissions and try again."
      fi
      exit 0
      ;;
    "Cancel")
      exit 0
      ;;
    *)
      show_error "Could not show the installer dialog. Please run this script from Terminal to see the error."
      exit 1
      ;;
  esac
fi

if install_extension; then
  show_info "DRP Importer was installed successfully!

Close and reopen Adobe Premiere Pro, then open:
Window > Extensions > DRP Importer"
else
  show_error "Installation failed. Please check permissions and try again."
  exit 1
fi
exit 0
