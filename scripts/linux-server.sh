#!/bin/bash
# Sets up a Linux computer as the server that everybody signs in to, each with an account of their own, or updates it. Run it in the folder that
# build-preview.sh was run in (or a new, empty one with only this repository), on a Mac or on Linux:
#   bash flybots/scripts/linux-server.sh me@server [--origin http://LAN-ADDRESS|https://HOST] [--port N]
#   bash flybots/scripts/linux-server.sh here ...                                         # on the server itself
# It needs what build-preview.sh needs, here only: the server gets the finished engine (x64 or arm64, with glibc) over ssh and downloads nothing.
# Without --origin the first time, people sign in at http://THE-SERVER'S-OWN-ADDRESS:47825 (README, "A Linux server for everybody"). Run it again,
# after `git pull` in flybots and voxloom, to update the server; the address, accounts and data stay.
set -euo pipefail
cd "$(dirname "$0")/.."
stop() { echo "linux-server: $*" >&2; exit 1; }
host=${1:-}; [ $# -eq 0 ] || shift
case "$host" in ''|-*) stop "say which computer: bash flybots/scripts/linux-server.sh me@server [--origin http://LAN-ADDRESS|https://HOST]" ;; esac
while [ $# -gt 0 ]; do
  # These words go into a command on the server.
  case "$1" in
    --origin) [[ "${2:-}" =~ ^https?://[][A-Za-z0-9.:-]+$ ]] || stop "--origin is http://ADDRESS of the internal network or https://HOST, without a path"; origin=$2 ;;
    --port) [[ "${2:-}" =~ ^[0-9]{1,5}$ ]] || stop "--port is a number"; port=$2 ;;
    *) stop "unknown option $1" ;;
  esac
  shift 2
done
options="${origin:+ --origin $origin}${port:+ --port $port}"

temp=$(mktemp -d /tmp/flybots-server.XXXXXX)
# One login for all the steps.
ssh=(ssh -o ControlMaster=auto -o "ControlPath=$temp/%C" -o ControlPersist=60)
trap '[ "$host" = here ] || "${ssh[@]}" -O exit "$host" 2>/dev/null || true; rm -rf "$temp"' EXIT
there() { if [ "$host" = here ]; then sh -c "$1"; else "${ssh[@]}" "$host" "$1"; fi; }

kind=$(there 'uname -sm' | tail -n 1)
case "$kind" in
  'Linux x86_64') arch=x64 target=linux-x64-baseline ;;
  'Linux aarch64') arch=arm64 target=linux-arm64 ;;
  *) stop "$host is \"$kind\"; the server must be Linux on x86_64 or aarch64" ;;
esac
bash scripts/build-preview.sh --server-engine "$arch"
engine=../voxloom/dist/voxloom-$target-a2a+group-memory-basic+outcome-memory+personal-memory
[ -s "$engine" ] || stop "the build left no $engine"

printf '\n== the server %s\n' "$host"
incoming=.flybots-server/incoming
cp packaging/server/install.sh "$temp/install.sh"
gzip -c "$engine" > "$temp/engine.gz"
tar -C "$temp" -cf - install.sh engine.gz | there "umask 077; cd && mkdir -p $incoming && tar -C $incoming -xf - && gzip -df $incoming/engine.gz"
run="cd && sh $incoming/install.sh $incoming/engine$options; status=\$?; rm -rf $incoming; exit \$status"
if [ "$host" = here ]; then sh -c "$run"; else "${ssh[@]}" -t "$host" "$run"; fi
