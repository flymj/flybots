#!/usr/bin/env bash
# Deploy the static site only. Archives live outside Git, in the shared downloads directory.
set -euo pipefail
cd "$(dirname "$0")"
host=30.21.200.104
release="$(date -u +%Y%m%dT%H%M%SZ)-$$"
ssh_opts=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10)

ssh "${ssh_opts[@]}" "$host" "umask 022; mkdir -p apps/fly-family/releases && mkdir apps/fly-family/releases/$release"
rsync -rt -e "ssh ${ssh_opts[*]}" nginx.conf public "$host:apps/fly-family/releases/$release/"
ssh "${ssh_opts[@]}" "$host" bash -se -- "$release" "$host" <<'REMOTE'
set -euo pipefail
base="$HOME/apps/fly-family"
cd "$base"
next="releases/$1"
image=nginxinc/nginx-unprivileged@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
name=fly-family-web
mounts=(--read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,noexec,nosuid,size=12m -v "$base:/site:ro")
test -s "$next/public/index.html"
test -s "$next/public/flybots/index.html"
for file in $(grep -oE 'downloads/Flybots-[a-zA-Z0-9.-]+' "$next/public/flybots/index.html" | sort -u); do
  test -r "$file" || { echo "Missing package or checksum: $file" >&2; exit 1; }
done
docker run --rm --network host "${mounts[@]}" --entrypoint nginx "$image" -t -c "/site/$next/nginx.conf"
old=$(readlink current || true)
activate() {
  ln -s "$1" ".current-$$"
  mv -Tf ".current-$$" current
}
if docker container inspect "$name" >/dev/null 2>&1; then
  test "$(docker inspect -f '{{index .Config.Labels "fly.family.site"}}' "$name")" = "$base"
  docker start "$name" >/dev/null
  activate "$next"
  if ! docker exec "$name" nginx -s reload -c /site/current/nginx.conf; then activate "$old"; exit 1; fi
else
  activate "$next"
  docker run -d --name "$name" --label "fly.family.site=$base" --restart unless-stopped \
    "${mounts[@]}" --network host --entrypoint nginx "$image" -c /site/current/nginx.conf -g 'daemon off;'
fi
for n in {1..10}; do
  if curl --noproxy '*' -fsS --connect-timeout 2 "http://$2:27183/" | cmp -s "$next/public/index.html" -; then
    echo "Live at http://$2:27183/ ($next)"
    exit 0
  fi
  sleep 1
done
if [ -n "$old" ]; then activate "$old"; docker exec "$name" nginx -s reload -c /site/current/nginx.conf; fi
echo "Site verification failed. Check docker logs $name." >&2
exit 1
REMOTE
