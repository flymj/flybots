#!/bin/sh
# Runs on the Linux server, started by scripts/linux-server.sh: installs or updates the voxloom that people sign in to, each with an account of
# their own. It downloads nothing.
#   sh install.sh ENGINE [--origin http://LAN-ADDRESS|https://HOST] [--port N]
#   sh install.sh --back        # the engine that ran before the last update, on the data as it is now; a second time undoes that
# Everything is in ~/.flybots-server: `engine`, `data`, `executor`, `log`, `serve` (what runs), and `voxloom`, which runs a command of this
# engine on this data. Another VoxLoom or Flybots of the same user is not touched. The Agents of all accounts work as this Linux user.
set -eu
dir=$HOME/.flybots-server; unit=flybots-server
say() { printf '%s\n' "$@"; }
stop() { echo "flybots-server: $*" >&2; exit 1; }

[ "$(id -u)" != 0 ] || stop "sign in as an ordinary user, not root: the Agents work as this user. An administrator can make one with \`useradd -m flybots\`."
new=${1:?the engine file}; shift
back=; if [ "$new" = --back ]; then
  back=1 new=$dir/engine.previous
  [ -s "$new" ] || stop "there is no engine from before an update"
fi
origin= port=
while [ $# -gt 0 ]; do
  case "$1" in
    --origin) origin=${2:?an address}; shift 2 ;;
    --port) port=${2:?a port}; shift 2 ;;
    *) stop "unknown option $1" ;;
  esac
done
umask 077
mkdir -p "$dir/data/control" "$dir/executor" "$dir/link"
chmod 750 "$dir/link"
chmod 700 "$new"
version=$("$new" --version 2>&1) || stop "the engine does not run on this computer. It needs a Linux with glibc (Debian, Ubuntu, RHEL, Alibaba Cloud Linux and others, not Alpine). It said: $version"

printf '#!/bin/sh\nexec "$HOME/.flybots-server/engine" --data-dir "$HOME/.flybots-server/data" "$@"\n' > "$dir/voxloom"
# The console keeps accounts and conversations, the executor runs the Agents. One without the other is of no use: both end together.
cat > "$dir/serve" <<'SERVE'
#!/bin/sh
dir=$HOME/.flybots-server
export VOXLOOM_EXECUTOR_MODE=local VOXLOOM_NATIVE_CLI_MULTI_USER=1 VOXLOOM_EXECUTOR_LINK_DIR="$dir/link" VOXLOOM_EXECUTOR_SECRET_FILE="$dir/data/control/local-executor-secret"
VOXLOOM_EXECUTOR_LINK_GROUP_GID=$(id -g); export VOXLOOM_EXECUTOR_LINK_GROUP_GID
echo $$ > "$dir/pid"
"$dir/engine" --data-dir "$dir/data" console --port 0 & console=$!
models() { cksum < "$dir/data/provisions.json" 2>/dev/null; }
execute() {
  VOXLOOM_EXECUTOR_ALLOW_SAME_UID_LINK=1 "$dir/engine" agent-executor --data-dir "$dir/executor" --link "$dir/link/executor.sock" --secret-file "$VOXLOOM_EXECUTOR_SECRET_FILE" & executor=$!
}
known=$(models); execute
trap 'kill $console $executor 2>/dev/null; wait; rm -f "$dir/pid"; exit 0' TERM INT
while kill -0 $console 2>/dev/null && kill -0 $executor 2>/dev/null; do
  sleep 2 & wait $!
  # The executor reads the models when it starts.
  now=$(models); [ "$now" = "$known" ] || { known=$now; kill $executor 2>/dev/null; wait $executor; execute; }
done
kill $console $executor 2>/dev/null; wait; rm -f "$dir/pid"; exit 1
SERVE
chmod 700 "$dir/voxloom" "$dir/serve"
secret=$dir/data/control/local-executor-secret
[ -s "$secret" ] || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$secret"
run() { "$dir/voxloom" "$@"; }
# Installed plugins are folders that cannot be written to.
drop() { [ ! -e "$1" ] || { chmod -R u+rwX "$1" && rm -rf "$1"; }; }
up() { run endpoint --json >/dev/null 2>&1; }

# Over ssh the user's systemd is there but not always named.
XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}; export XDG_RUNTIME_DIR
systemd=
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then systemd=1; fi

# The running `serve`, and only while the process of that number is this one.
holder() {
  p=$(cat "$dir/pid" 2>/dev/null) && [ -n "$p" ] || return 1
  case "$(ps -ww -p "$p" -o args= 2>/dev/null)" in *"$dir/serve"*) return 0 ;; esac
  return 1
}
halt() {
  [ -z "$systemd" ] || systemctl --user stop "$unit" 2>/dev/null || true
  if holder; then kill "$p"; fi
  i=0; while holder; do [ $i -lt 60 ] || stop "the running server did not end; try again"; sleep 1; i=$((i+1)); done
}
start() {
  if [ -n "$systemd" ]; then systemctl --user restart "$unit" || return 1
  else
    if command -v setsid >/dev/null 2>&1; then s=setsid; else s=; fi
    $s nohup "$dir/serve" </dev/null >>"$dir/log" 2>&1 &
  fi
  sleep 2
  i=0; while [ $i -lt 120 ]; do if up; then return 0; fi; holder || return 1; sleep 1; i=$((i+1)); done
  return 1
}
show_log() { last_lines | sed 's/#token=.*//'; }
last_lines() { if [ -n "$systemd" ]; then journalctl --user -u "$unit" -n 20 --no-pager 2>/dev/null || true; else tail -n 20 "$dir/log" 2>/dev/null || true; fi; }

if [ -n "$systemd" ]; then
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/$unit.service" <<UNIT
[Unit]
Description=Flybots server: the accounts, Agents and conversations that people sign in to

[Service]
ExecStart="$dir/serve"
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --quiet "$unit"
fi

if [ -n "$back" ]; then
  halt
  swap() { mv -f "$dir/engine" "$dir/engine.other" && mv -f "$new" "$dir/engine" && mv -f "$dir/engine.other" "$new"; }
  swap
  if ! start; then
    show_log >&2; halt; swap; start || stop "neither engine starts; the last lines of the earlier one are above."
    stop "the earlier engine did not start on today's data, so the server runs as before. Its last lines are above. The data from before the update is in $dir/data.previous."
  fi
  say "" "The server runs $(printf '%s\n' "$version" | head -n 1) again, with everything that is there now."
  exit 0
fi

first=1; [ ! -e "$dir/engine" ] || first=
if [ -z "$first" ]; then
  # The new engine may change the data, so going back needs both.
  drop "$dir/data.next"; drop "$dir/data.previous"
  need=$(du -sk "$dir/data" | cut -f1); free=$(df -Pk "$dir" | awk 'NR==2 {print $4}')
  [ "$free" -gt $((need + 200000)) ] || stop "there is no room for a copy of the data ($((need / 1024)) MB) before the update; the server runs as before."
fi
halt
if [ -z "$first" ]; then
  if ! { cp -a "$dir/data" "$dir/data.next" && mv "$dir/data.next" "$dir/data.previous" && cp -p "$dir/engine" "$dir/engine.previous"; }; then
    start || true; stop "the data could not be copied before the update; the server runs as before."
  fi
fi
mv -f "$new" "$dir/engine"
if ! start; then
  show_log >&2
  halt
  if [ -n "$first" ]; then rm -f "$dir/engine"; stop "the engine did not start; its last lines are above."; fi
  mv -f "$dir/engine.previous" "$dir/engine"
  drop "$dir/data.failed"; mv "$dir/data" "$dir/data.failed"; mv "$dir/data.previous" "$dir/data"
  start && drop "$dir/data.failed" || stop "neither the new engine nor the previous one starts; the last lines of the new one are above. The data is in $dir/data."
  stop "the new engine did not start, so the previous one runs again. The last lines of the new one are above."
fi

state=$(run account-server status --json)
case "$state" in *'"open":true'*) opened=1 ;; *) opened= ;; esac
if [ -n "$origin$port" ] || [ -z "$opened" ]; then
  if [ -z "$origin" ] && [ -z "$opened" ]; then
    # The address this computer uses itself to reach others; without one, only itself.
    address=$(ip -4 route get 10.255.255.255 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)
    [ -n "$address" ] || address=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -m 1 '^[0-9.]*$' || true)
    origin=http://${address:-127.0.0.1}:${port:-47825}
  fi
  set -- open; [ -z "$origin" ] || set -- "$@" --origin "$origin"; [ -z "$port" ] || set -- "$@" --port "$port"
  [ -n "$opened" ] || set -- "$@" --registration code
  run account-server "$@" >/dev/null || stop "people cannot sign in at ${origin:-this address}. Run this again with --origin and an address of the internal network, or an https one."
  halt; start || { show_log >&2; stop "the server did not start again; its last lines are above."; }
fi

say "" "The server runs $(printf '%s\n' "$version" | head -n 1)."
run account-server status
case "$(run provisions list --json 2>/dev/null)" in *'"providerId"'*) ;; *)
  say "" "The Agents need a model. Name one that this computer can reach, for example:" \
    "  ~/.flybots-server/voxloom provisions add-provider --provider main --label Main --base-url https://MODEL-SERVER/v1 --api-key KEY --models MODEL" \
    "  ~/.flybots-server/voxloom provisions set-default-model --provider main --model MODEL" ;;
esac
say "" "For each person, one invitation code:" "  ~/.flybots-server/voxloom account-server invite"
if [ -z "$systemd" ]; then
  say "" "This computer has no systemd for its users, so nothing starts the server again after a restart of the computer. For that, add this line with \`crontab -e\`:" \
    "  @reboot $dir/serve >>$dir/log 2>&1"
elif [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ] && ! loginctl enable-linger 2>/dev/null; then
  say "" "One step for an administrator, or the server ends when you log out:" "  sudo loginctl enable-linger $(id -un)"
fi
