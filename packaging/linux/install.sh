#!/bin/sh
# Installs this Flybots package for the current user. No sudo, nothing outside your home directory:
#   ~/.local/share/flybots/<version>/            the app
#   ~/.local/bin/flybots                         a link to its launcher
#   ~/.local/share/applications/flybots.desktop  the application-menu entry
# It never touches ~/.voxloom or Flybots' own data (~/.config/Flybots). Run ./uninstall.sh to remove it again.
set -eu
SRC=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
VERSION=$(cat "$SRC/FLYBOTS_VERSION")
[ "$(id -u)" != "0" ] || { echo "install.sh: run this as your own user, not as root." >&2; exit 1; }
[ -n "${HOME:-}" ] && [ -d "$HOME" ] || { echo "install.sh: HOME is not set to a directory." >&2; exit 1; }
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
BIN="$HOME/.local/bin"
APP="$DATA/flybots/$VERSION"
LINK="$BIN/flybots"
ENTRY="$DATA/applications/flybots.desktop"
AUTOSTART="$CONFIG/autostart/flybots.desktop"

# A desktop entry cannot hold these characters in a path without escaping; refuse rather than write a broken entry.
case "$APP" in
  *\"*|*\\*|*\$*|*\`*|*%*|*\&*|*\|*) echo "install.sh: the install path $APP contains a character a desktop entry or this script cannot hold safely (quote, backslash, \$, backtick, %, & or |)." >&2; exit 1 ;;
esac
case "$APP" in
  *"
"*) echo "install.sh: the install path contains a line break." >&2; exit 1 ;;
esac
# Never replace something that is not ours.
if [ -e "$LINK" ] || [ -L "$LINK" ]; then
  ours=0
  if [ -L "$LINK" ]; then case "$(readlink "$LINK")" in "$DATA"/flybots/*/flybots) ours=1 ;; esac; fi
  [ "$ours" = 1 ] || { echo "install.sh: $LINK exists and is not a Flybots launcher link; not replacing it." >&2; exit 1; }
fi

mkdir -p "$DATA/flybots" "$BIN" "$DATA/applications"
rm -rf "$APP"
mkdir -p "$APP"
cp -a "$SRC/." "$APP/"
ln -sfn "$APP/flybots" "$LINK"
sed -e "s|^Exec=.*|Exec=\"$APP/flybots\"|" -e "s|^Icon=.*|Icon=$APP/flybots.png|" "$SRC/flybots.desktop" > "$ENTRY"
chmod 644 "$ENTRY"

# "Launch at login" was switched on for an older install: point it at this one (same entry the app writes).
if [ -f "$AUTOSTART" ] && grep -q "^Exec=\"$DATA/flybots/" "$AUTOSTART"; then
  printf '%s\n' '[Desktop Entry]' 'Type=Application' 'Version=1.0' 'Name=Flybots' 'Comment=Talk to your personal agents' "Exec=\"$APP/flybots\" --hidden" 'Terminal=false' 'X-GNOME-Autostart-enabled=true' > "$AUTOSTART.tmp"
  mv "$AUTOSTART.tmp" "$AUTOSTART"
  echo "Updated the launch-at-login entry to this version."
fi

echo "Flybots $VERSION is installed in $APP"
echo "Start it with: flybots   (or from your application menu)"
case ":$PATH:" in *":$BIN:"*) : ;; *) echo "Note: $BIN is not on your PATH; use $APP/flybots or add it." ;; esac
