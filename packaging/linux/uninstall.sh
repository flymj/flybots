#!/bin/sh
# Removes exactly what install.sh installed for this version: the app directory, the launcher link and the menu entry
# (only when they point at this version), and a launch-at-login entry that starts this version. It never touches
# ~/.voxloom or Flybots' own data (~/.config/Flybots: settings, bot keys, logs).
set -eu
SRC=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
VERSION=$(cat "$SRC/FLYBOTS_VERSION")
[ -n "${HOME:-}" ] || { echo "uninstall.sh: HOME is not set." >&2; exit 1; }
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
APP="$DATA/flybots/$VERSION"
LINK="$HOME/.local/bin/flybots"
ENTRY="$DATA/applications/flybots.desktop"
AUTOSTART="$CONFIG/autostart/flybots.desktop"
cd /

if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$APP/flybots" ]; then rm -f "$LINK"; echo "Removed $LINK"; fi
if [ -f "$ENTRY" ] && grep -q "^Exec=\"$APP/flybots\"" "$ENTRY"; then rm -f "$ENTRY"; echo "Removed $ENTRY"; fi
if [ -f "$AUTOSTART" ] && grep -q "^Exec=\"$APP/flybots\"" "$AUTOSTART"; then rm -f "$AUTOSTART"; echo "Removed $AUTOSTART"; fi
if [ -d "$APP" ]; then rm -rf "$APP"; echo "Removed $APP"; fi
rmdir "$DATA/flybots" 2>/dev/null || true
echo "Flybots $VERSION is removed. Your settings (~/.config/Flybots) and VoxLoom data (~/.voxloom) were left alone."
