#!/bin/bash
# Builds Flybots Preview, which runs beside an installed Flybots and keeps its own data, from GitHub: on an Apple silicon Mac or on Linux x64.
# In a new, empty folder:
#   git clone https://github.com/flymj/flybots.git && bash flybots/scripts/build-preview.sh
# It needs git (signed in to GitHub) and Node 22.6+ with npm; on a Mac also `xcode-select --install`. The other three repositories are cloned
# beside this one, and the pinned Bun goes to `.tools` there. `--release` builds Flybots itself; scripts/build-app.sh uses that.
# `--server-engine x64|arm64` (used by linux-server.sh) stops after the engine for a Linux server of that kind.
set -euo pipefail
cd "$(dirname "$0")/.."
flybots=$(pwd -P); work=$(dirname "$flybots"); origin=$(git remote get-url origin)
edition=--preview name="Flybots Preview" file=Flybots-Preview
[ "${1:-}" != --release ] || { edition=--zip-only name=Flybots file=Flybots; }
say() { printf '\n== %s\n' "$*"; }
stop() { echo "build-preview: $*" >&2; exit 1; }

server=
if [ "${1:-}" = --server-engine ]; then
  case "${2:-}" in x64) server=linux-x64-baseline ;; arm64) server=linux-arm64 ;; *) stop "--server-engine takes x64 or arm64" ;; esac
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

# <folder> <branch or commit>: cloned beside this one when it is not there. One that is there is used as it is, if it has no changes and is at that commit.
sibling() {
  local dir=$work/$1 want=$2 wanted
  if [ ! -e "$dir" ]; then
    git clone --quiet "${origin/flybots/$1}" "$dir"
    git -C "$dir" -c advice.detachedHead=false checkout --quiet "$want"
  fi
  if [ "$want" != main ]; then
    wanted=$(git -C "$dir" rev-parse --verify --quiet "$want^{commit}") || stop "$dir does not have $want. Run \`git fetch\` there."
    [ "$(git -C "$dir" rev-parse HEAD)" = "$wanted" ] || stop "$dir is not at $want. Run \`git checkout $want\` there, or start in an empty folder."
  fi
  [ -z "$(git -C "$dir" status --porcelain --untracked-files=no)" ] || stop "$dir has changes. Start in an empty folder."
  echo "$1 $(git -C "$dir" rev-parse --short HEAD)"
}
say "1/5 the other repositories"
runtime=$(sed -n 's/^export const BUNDLED_RUNTIME_REVISION = "\([0-9a-f]*\)"$/\1/p' scripts/lib/package-lib.ts)
echo "flybots $(git rev-parse --short HEAD)"
sibling voxloom main
sibling flyclaw-runtime "$runtime"
# VoxLoom's web input method is built from this one.
sibling aerie "$(sed -n 's/^PIN_AERIE=.*:-\([0-9a-f]*\)}"$/\1/p' "$work/voxloom/scripts/deploy-remote.sh")"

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
  if [ -n "$server" ]; then VOXLOOM_BUILD_TARGET=bun-$server bun run compile; exit; fi
  bun run compile
  # A Mac's app also carries the engines it copies to Linux servers.
  if [ "$platform" = macos ]; then for target in linux-x64-baseline linux-arm64; do VOXLOOM_BUILD_TARGET=bun-$target bun run compile; done; fi
)
[ -z "$server" ] || exit 0

say "4/5 Flybots' packages"
bun install --frozen-lockfile

say "5/5 the app"
# --zip-only is for macOS: the .app is what is wanted here, and the disk image takes time.
[ "$edition$platform" != --zip-onlylinux ] || edition=
bun scripts/package.ts "$platform" $edition
say "done"
if [ "$platform" = macos ]; then echo "$flybots/release/mac-arm64/$name.app"; else ls "$flybots/release/$file"-[0-9]*-linux-x64.tar.gz; fi
