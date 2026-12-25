#!/bin/bash
# Builds Flybots from the newest main line on GitHub and, on an Apple silicon Mac, puts it in the place of the installed one.
#   bash scripts/build-app.sh             update this checkout and the three beside it, then build
#   bash scripts/build-app.sh --install   the same, then replace Flybots in Applications (macOS); the replaced app is kept as a zip
#   bash scripts/build-app.sh --server-engine x64|arm64   update the same way and stop after the engine for a Linux server (linux-server.sh)
#   bash scripts/build-app.sh --back      put the app that was replaced last back (macOS); needs no build
# From nothing, in a new, empty folder: git clone https://github.com/flymj/flybots.git && bash flybots/scripts/build-app.sh --install
# It needs git (signed in to GitHub) and Node 22.6+ with npm; on a Mac also `xcode-select --install`. The other three repositories are cloned
# beside this one, and the pinned Bun goes to `.tools` there. Nothing here touches Flybots' data: the new version opens it as it is and makes
# its own backup first. Written for the bash 3.2 of macOS.
set -euo pipefail
script=$(cd "$(dirname "$0")" && pwd -P)/build-app.sh
cd "$(dirname "$script")/.."
flybots=$(pwd -P); work=$(dirname "$flybots"); origin=$(git remote get-url origin)
kept=${FLYBOTS_PREVIOUS_APPS:-$HOME/Flybots-previous}
say() { printf '\n== %s\n' "$*"; }
stop() { echo "build-app: $*" >&2; exit 1; }

install=; back=; updated=; server=
while [ $# -gt 0 ]; do
  case "$1" in
    --install) install=1 ;;
    --back) back=1 ;;
    --updated) updated=1 ;; # from this script itself, once this checkout is up to date
    --server-engine) case "${2:-}" in x64|arm64) server=$2; shift ;; *) stop "--server-engine takes x64 or arm64" ;; esac ;;
    *) stop "unknown option $1 (--install or --back)" ;;
  esac
  shift
done
[ -z "$install$back" ] || [ "$(uname -s)" = Darwin ] || stop "--install and --back are for macOS. On Linux build without them, unpack the archive and run its install.sh; the older version stays installed beside it."

clean() { [ -z "$(git -C "$1" status --porcelain --untracked-files=no)" ] || stop "$1 has changes. Undo them there, or start in an empty folder."; }
# <folder>: to the newest main line, cloned when it is not there.
newest() {
  if [ ! -e "$1" ]; then git clone --quiet "${origin/flybots/$(basename "$1")}" "$1"; return; fi
  clean "$1"
  local branch
  branch=$(git -C "$1" symbolic-ref --quiet --short HEAD || true)
  case "$branch" in main|master) ;; *) stop "$1 is not on its main branch. Start in an empty folder." ;; esac
  git -C "$1" pull --quiet --ff-only origin "$branch" || stop "$1 could not be updated"
}
# <folder> <commit>: to the commit that this version is built with, cloned when it is not there.
pinned() {
  [ -e "$1" ] || git clone --quiet "${origin/flybots/$(basename "$1")}" "$1"
  clean "$1"
  git -C "$1" rev-parse --verify --quiet "$2^{commit}" >/dev/null || git -C "$1" fetch --quiet origin || stop "$1 could not be updated"
  [ "$(git -C "$1" rev-parse HEAD)" = "$2" ] || git -C "$1" -c advice.detachedHead=false checkout --quiet "$2" || stop "$1 does not have $2"
}

target=/Applications/Flybots.app
if [ ! -e "$target" ] && [ -e "$HOME/Applications/Flybots.app" ]; then target=$HOME/Applications/Flybots.app; fi
target=${FLYBOTS_APP:-$target}

# <app>: takes the place of the installed one, which becomes a zip first. Whatever fails, one whole app is left in place.
replace() {
  local new=$1 incoming="${target%.app}.incoming.app" outgoing="${target%.app}.outgoing.app" version zip
  [ -d "$new" ] || stop "$new is missing"
  rm -rf "$incoming"
  # One left by an interrupted run is the installed app itself when nothing took its place.
  if [ -e "$outgoing" ]; then if [ -e "$target" ]; then rm -rf "$outgoing"; else mv "$outgoing" "$target"; fi; fi
  if running; then
    echo "Quit Flybots now: its icon in the menu bar, then Quit. (Closing the window is not enough.) Waiting…"
    while running; do sleep 1; done
  fi
  ditto "$new" "$incoming" && codesign --verify --deep --strict "$incoming" || { rm -rf "$incoming"; stop "the new app could not be copied next to $target; nothing was replaced"; }
  if [ -e "$target" ]; then
    version=$(defaults read "$target/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo unknown)
    mkdir -p "$kept"
    zip="$kept/Flybots-$version-$(date +%Y%m%d-%H%M%S).zip"
    ditto -c -k --sequesterRsrc --keepParent "$target" "$zip.partial" && mv "$zip.partial" "$zip" || { rm -rf "$incoming" "$zip.partial"; stop "the installed app could not be kept in $kept; nothing was replaced"; }
    echo "The replaced app is kept in $zip"
    mv "$target" "$outgoing" || { rm -rf "$incoming"; stop "macOS did not let this Terminal replace $target. Allow it in System Settings, Privacy & Security, App Management, and run this again."; }
  fi
  if ! mv "$incoming" "$target"; then
    [ ! -e "$outgoing" ] || mv "$outgoing" "$target"
    stop "the new app could not be put in place; the old one is still there"
  fi
  rm -rf "$outgoing"
  echo "Installed $target"
  open "$target"
}
# The app, or the engine it started. Flybots Preview is another app.
running() { pgrep -x Flybots >/dev/null || pgrep -f "^$target/Contents/" >/dev/null; }

if [ -n "$back" ]; then
  last=$(ls "$kept"/Flybots-*.zip 2>/dev/null | sed 's/.*-\([0-9]\{8\}-[0-9]\{6\}\)\.zip$/\1 &/' | sort | tail -1 | cut -d' ' -f2- || true)
  [ -n "$last" ] || stop "there is no replaced app in $kept"
  echo "Putting back $last"
  unpacked=$(mktemp -d)
  trap 'rm -rf "$unpacked"' EXIT
  ditto -x -k "$last" "$unpacked"
  replace "$unpacked/$(basename "$target")"
  exit 0
fi

if [ -z "$updated" ]; then
  newest "$flybots"
  # The newest version of this script does the rest.
  exec bash "$script" --updated ${install:+--install} ${server:+--server-engine "$server"}
fi
if [ -z "$server" ]; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) platform=macos; xcode-select -p >/dev/null 2>&1 || stop "run \`xcode-select --install\` first" ;;
    Linux-x86_64) platform=linux ;;
    *) stop "this builds on an Apple silicon Mac or on Linux x64 only (a Terminal that runs under Rosetta counts as neither)" ;;
  esac
fi
{ command -v npm && node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 6) ? 0 : 1)'; } >/dev/null 2>&1 \
  || stop "Node 22.6 or newer, with npm, is needed"

say "1/5 the four repositories"
case "$(git -C "$work/voxloom" symbolic-ref --quiet --short HEAD 2>/dev/null || true)" in
  main|master|'') ;;
  *) stop "$work/voxloom is not on its main branch. Start in an empty folder." ;;
esac
voxloom=$(sed -n 's/^export const BUNDLED_VOXLOOM_REVISION = "\([0-9a-f]*\)"$/\1/p' scripts/lib/package-lib.ts)
pinned "$work/voxloom" "$voxloom"
runtime=$(sed -n 's/^export const BUNDLED_RUNTIME_REVISION = "\([0-9a-f]*\)"$/\1/p' scripts/lib/package-lib.ts)
pinned "$work/flyclaw-runtime" "$runtime"
# Check the Runtime requirement of the pinned engine.
needed=$(sed -n 's/^REQUIRED_RUNTIME=.*:-\([0-9a-f]*\)}"$/\1/p' "$work/voxloom/scripts/deploy-remote.sh")
git -C "$work/flyclaw-runtime" merge-base --is-ancestor "$needed" "$runtime" 2>/dev/null \
  || stop "the pinned VoxLoom needs a newer Runtime than this Flybots names, so they cannot be built together yet. Nothing was built; try again once Flybots is updated."
# VoxLoom's web input method is built from this one.
pinned "$work/aerie" "$(sed -n 's/^PIN_AERIE=.*:-\([0-9a-f]*\)}"$/\1/p' "$work/voxloom/scripts/deploy-remote.sh")"
for repo in flybots voxloom flyclaw-runtime aerie; do echo "$repo $(git -C "$work/$repo" rev-parse --short HEAD)"; done

# Packaging empties the folder where a Flybots Preview of before 0.2.0 may be.
preview=release/mac-arm64/"Flybots Preview.app"
if [ -z "$server" ] && [ -d "$preview" ]; then
  ! pgrep -f "^$flybots/release/mac-arm64/Flybots Preview.app/Contents/" >/dev/null || stop "quit Flybots Preview first: it runs from the folder that this build uses"
  rm -rf "release/Flybots Preview.app"
  mv "$preview" "release/Flybots Preview.app"
  echo "Flybots Preview is now $flybots/release/Flybots Preview.app"
fi

say "2/5 Bun"
version=$(cat .bun-version)
[ "$(sed -n 's/.*"packageManager": "bun@\([0-9.]*\)".*/\1/p' "$work/voxloom/package.json")" = "$version" ] || stop "VoxLoom and Flybots pin different Bun versions"
tools=$work/.tools/bun-$version
[ "$("$tools/node_modules/.bin/bun" --version 2>/dev/null)" = "$version" ] \
  || npm install --silent --no-audit --no-fund --registry https://registry.npmjs.org --prefix "$tools" "bun@$version"
export PATH="$tools/node_modules/.bin:$PATH"
[ "$(bun --version)" = "$version" ] || stop "Bun $version did not install"
echo "bun $version"

say "3/5 the engine (VoxLoom)"
(
  cd "$work/voxloom"
  bun install --frozen-lockfile
  # Bun links this package's files to the Runtime checkout, which has no packages of its own. As a copy it finds VoxLoom's.
  rm -rf node_modules/@aerie/agent-core
  cp -R ../flyclaw-runtime/agent-core node_modules/@aerie/agent-core
  export VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory
  servers="linux-x64-baseline linux-arm64"
  case "$server" in
    x64) servers=linux-x64-baseline ;;
    arm64) servers=linux-arm64 ;;
    *) bun run compile; [ "$platform" = macos ] || servers= ;; # a Mac's app also carries the engines it copies to Linux servers
  esac
  for target in $servers; do VOXLOOM_BUILD_TARGET=bun-$target bun run compile; done
)
[ -z "$server" ] || exit 0

say "4/5 Flybots' packages"
bun install --frozen-lockfile

say "5/5 the app"
if [ "$platform" = linux ]; then bun scripts/package.ts linux; else bun scripts/package.ts macos --zip-only; fi # no disk image: it takes time
say "done"
if [ "$platform" = linux ]; then ls release/Flybots-[0-9]*-linux-x64.tar.gz; else echo "$flybots/release/mac-arm64/Flybots.app"; fi
[ -z "$install" ] || replace "$flybots/release/mac-arm64/Flybots.app"
