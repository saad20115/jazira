#!/usr/bin/env bash
# Deploys the website on the server from GitHub (owner decision 2026-12-09: "نرفع علي السيرفر عبر جيت هب").
#
# Run on the server, inside the checkout of github.com/saad20115/jazira:
#   deploy/deploy.sh <git-ref>        e.g.  deploy/deploy.sh origin/launch-2026-12-07
#
# What it does, in order (it stops at the first failure):
#   1. fetches the ref from GitHub and checks it out (refuses if the checkout has local edits);
#   2. pulls the pinned 3D files (Git LFS);
#   3. builds the two images, tagged with the commit (SERVER_URL from .env.prod);
#   4. starts the DB if needed, runs the migrations, starts the new web and jobs-cron;
#   5. waits for the web health check, then records the new tag in .env.prod (WEB_TAG).
# If the web never turns healthy, the earlier tag is printed with the command that brings it back.
#
# Needs: Docker with compose v2, git with git-lfs, and .env.prod beside docker-compose.prod.yml.
# .env.prod holds the secrets; it stays on the server and is never committed or printed.
# Odoo is not touched: this only acts on the compose project `aljazira-prod`.
set -euo pipefail

REF="${1:?usage: deploy/deploy.sh <git-ref>   (for example origin/launch-2026-12-07)}"
cd "$(dirname "$0")/.."

ENV_FILE=.env.prod
COMPOSE_FILE=docker-compose.prod.yml
LOG_FILE="${ALJAZIRA_DEPLOY_LOG:-$HOME/aljazira-deploys.log}"
MIN_MEMORY_MB=6000 # the build gives Node up to 8000 MB of heap (package.json "build")

say() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
fail() {
  say "STOPPED: $*" >&2
  exit 1
}
env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-; }

# One deploy at a time.
exec 9>"${TMPDIR:-/tmp}/aljazira-deploy.lock"
flock -n 9 || fail "another deploy is running"

[ -f "$ENV_FILE" ] || fail "$ENV_FILE is missing next to $COMPOSE_FILE"
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "the checkout has local edits; nothing was changed"

SERVER_URL="$(env_value SERVER_URL || true)"
[ -n "$SERVER_URL" ] || fail "SERVER_URL is not set in $ENV_FILE"
PREVIOUS_TAG="$(env_value WEB_TAG || true)"

memory_mb=$(awk '/^(MemTotal|SwapTotal):/ { sum += $2 } END { print int(sum / 1024) }' /proc/meminfo)
[ "$memory_mb" -ge "$MIN_MEMORY_MB" ] ||
  fail "this server has ${memory_mb} MB of memory and swap; the build needs at least ${MIN_MEMORY_MB} MB"

say "fetching $REF from GitHub"
git fetch --prune origin
git -c advice.detachedHead=false checkout --detach "$REF"
git lfs pull --include="3d/web/**"
TAG="$(git rev-parse --short=12 HEAD)"
say "commit $TAG; previous tag ${PREVIOUS_TAG:-none}"

say "building images (SERVER_URL=$SERVER_URL)"
docker build --pull=false --build-arg SERVER_URL="$SERVER_URL" --target build -t "aljazira-web-build:$TAG" .
docker build --pull=false --build-arg SERVER_URL="$SERVER_URL" -t "aljazira-web:$TAG" .

compose() { WEB_TAG="$TAG" docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

say "database and migrations"
compose up -d --wait db
compose run --rm migrate

say "starting web $TAG"
compose up -d web jobs-cron

web_id="$(compose ps -q web)"
status=starting
for _ in $(seq 1 60); do
  status="$(docker inspect --format '{{.State.Health.Status}}' "$web_id" 2>/dev/null || echo missing)"
  [ "$status" = healthy ] && break
  sleep 5
done

if [ "$status" != healthy ]; then
  say "web is '$status' after 5 minutes" >&2
  if [ -n "$PREVIOUS_TAG" ]; then
    say "to go back: WEB_TAG=$PREVIOUS_TAG docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d web jobs-cron" >&2
  fi
  printf '%s FAILED %s (%s) previous=%s\n' "$(date -u +%FT%TZ)" "$TAG" "$REF" "${PREVIOUS_TAG:-none}" >>"$LOG_FILE"
  exit 1
fi

if grep -qE '^WEB_TAG=' "$ENV_FILE"; then
  sed -i "s/^WEB_TAG=.*/WEB_TAG=$TAG/" "$ENV_FILE"
else
  printf 'WEB_TAG=%s\n' "$TAG" >>"$ENV_FILE"
fi
printf '%s OK %s (%s) previous=%s\n' "$(date -u +%FT%TZ)" "$TAG" "$REF" "${PREVIOUS_TAG:-none}" >>"$LOG_FILE"
say "done: web $TAG is healthy on 127.0.0.1:3000"
