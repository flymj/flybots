#!/bin/sh
# Install the extracted package beside any earlier versions; user data stays in place.
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
command -v python3 >/dev/null || { echo "install.sh: install Python 3 and run this command again." >&2; exit 1; }
exec python3 -I "$DIR/install.py" install "$@"
