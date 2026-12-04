# Shared by upgrade.sh and rollback.sh (docs/RELEASES.md). Sourced, not run.

# Refuses to go on when tracked files were changed by hand: a checkout would fail or carry the change into the release.
# Run as the user who owns the checkout (not with sudo): git ignores a repository owned by someone else.
require_clean_tree() {
  if ! git rev-parse --git-dir >/dev/null 2>&1; then
    echo "$1: git cannot read this checkout; run as the user who owns it (not with sudo), in the docker group" >&2
    exit 2
  fi
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "$1: tracked files were changed on this server; commit or stash them first:" >&2
    git status --short --untracked-files=no >&2
    exit 2
  fi
}

# The API's /health, read from inside its container (it is not published outside the private network).
api_health() {
  docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>r.text()).then(t=>process.stdout.write(t)).catch(()=>process.exit(1))" 2>/dev/null
}

# The commit the running API reports, or nothing when it is down or too old to report one.
running_commit() {
  api_health | sed -n 's/.*"commit":"\([0-9a-f]*\)".*/\1/p'
}

# Waits for the API to answer from the given commit (migrations run on start). HEALTH_WAIT_SECONDS sets how long
# (default 300). "degraded" counts: the release is serving, only Redis is unwell. A release from before /health
# reported its commit (v0.1.0 and earlier builds) counts once it answers at all.
wait_for_commit() {
  local commit="$1" waited=0 limit="${HEALTH_WAIT_SECONDS:-300}" health=""
  while [ "$waited" -lt "$limit" ]; do
    health="$(api_health || true)"
    case "$health" in
      *'"status":"ok"'*"\"commit\":\"$commit\""* | *'"status":"degraded"'*"\"commit\":\"$commit\""*) echo "$health"; return 0 ;;
      *'"commit":'*) ;;
      *'"status":"ok"'* | *'"status":"degraded"'*) echo "$health (this release does not report its commit)"; return 0 ;;
    esac
    waited=$((waited + 5))
    sleep 5
  done
  echo "Last health answer: ${health:-none}" >&2
  return 1
}
