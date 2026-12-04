#!/bin/sh
# Remove only this installed version and desktop entries that still point to it.
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
command -v python3 >/dev/null || { echo "uninstall.sh: install Python 3 and run this command again." >&2; exit 1; }
exec python3 -I "$DIR/install.py" uninstall "$@"
