#!/usr/bin/env bash
# Upgrades this install to a release (docs/RELEASES.md): backs up first, builds the release, and waits until the API
# answers from it. On failure it says how to go back: before the new release started, by checking out the previous
# one (no data lost); after, by restoring the backup.
#   ./upgrade.sh v0.2.0
# Run it again after a failure: it carries on until the API answers from the release.
set -euo pipefail
cd "$(dirname "$0")"
. ./release-lib.sh

stage="checks"
from=""
stamp=""

recovery() {
  case "$stage" in
    checks) echo "upgrade: stopped before anything changed." >&2 ;;
    built)
      echo "upgrade: FAILED before the new release started; the previous one is still running on its data." >&2
      echo "  To stay on it: git checkout $from && GIT_COMMIT=$from docker compose up -d --build" >&2
      echo "  Or fix the cause and run ./upgrade.sh again." >&2 ;;
    started)
      echo "upgrade: FAILED after the new release started (its migrations may have run)." >&2
      echo "  Look first: docker compose logs --since 15m api. A slow migration may still be running: run ./upgrade.sh again to keep waiting." >&2
      echo "  To go back to the previous release and the data from before the upgrade (later orders are lost):" >&2
      echo "    copy deploy/backups off the server, then ./rollback.sh $stamp $from" >&2 ;;
  esac
}

# Everything runs from inside main: the checkout below replaces this file, and bash has already read the whole function.
main() {
  local tag="${1:-}"
  if [ -z "$tag" ]; then
    echo "usage: ./upgrade.sh <release tag>    e.g. ./upgrade.sh v0.2.0 (git tag --list 'v*' lists them)" >&2
    exit 2
  fi
  require_clean_tree upgrade
  git fetch --tags --quiet
  if ! git rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null; then
    echo "upgrade: there is no release tag $tag" >&2
    exit 2
  fi
  local want running
  from="$(git rev-parse HEAD)"
  want="$(git rev-parse "$tag^{commit}")"
  running="$(running_commit || true)"
  if [ "$from" = "$want" ] && [ "$running" = "$want" ]; then
    echo "upgrade: already on $tag"
    exit 0
  fi
  # A re-run after a failure: the checkout already moved. The previous release is the one the API still runs, or, if
  # the API is down, where the checkout was before.
  if [ "$from" = "$want" ]; then
    if [ -n "$running" ]; then from="$running"; else from="$(git rev-parse -q --verify 'HEAD@{1}' || echo "$want")"; fi
    # No second backup: the data may already be migrated. The backup to go back to is the first attempt's.
    stamp="<the stamp the first attempt printed; ls backups>"
    echo "upgrade: carrying on an earlier attempt at $tag"
  else
    echo "upgrade: taking a backup first"
    local out
    out="$(docker compose exec -T backup sh /usr/local/bin/backup.sh once)"
    echo "$out"
    stamp="$(printf '%s\n' "$out" | sed -n 's/^backup: wrote db-\([0-9]\{8\}-[0-9]\{6\}\)\.dump.*/\1/p')"
    if [ -z "$stamp" ]; then
      echo "upgrade: the backup did not say what it wrote; nothing was changed" >&2
      exit 1
    fi
  fi

  stage="built"
  echo "upgrade: $(git describe --tags --always "$from") -> $tag"
  git -c advice.detachedHead=false checkout --quiet "$want"
  export GIT_COMMIT="$want"
  docker compose build
  stage="started"
  docker compose up -d
  if ! wait_for_commit "$want"; then
    echo "upgrade: the API did not answer from $tag in time" >&2
    exit 1
  fi
  stage="done"
  echo "upgrade: done; now on $tag. The backup from before is backups/db-$stamp.dump."
}

trap 'status=$?; if [ "$status" -ne 0 ]; then recovery; fi' EXIT
trap 'exit 130' INT TERM
# On one line: bash has read all of it before main checks out a release that replaces this file.
main "$@"; exit
