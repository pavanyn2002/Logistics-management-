#!/usr/bin/env bash
# Puts back the release and the data from before an upgrade (docs/RELEASES.md). upgrade.sh prints the exact command.
#   ./rollback.sh <backup stamp> <commit> [--yes]      e.g. ./rollback.sh 20261210-023000 3f2a9c1
# Everything written since that backup (orders, trips, payments, uploads) is lost: export what you need first.
# Run as the user who owns the checkout, in the docker group (not with sudo).
set -euo pipefail
cd "$(dirname "$0")"
. ./release-lib.sh

main() {
  local stamp="${1:-}" commit="${2:-}" yes="${3:-}"
  if ! [[ "$stamp" =~ ^[0-9]{8}-[0-9]{6}$ ]] || ! [[ "$commit" =~ ^[0-9a-f]{7,40}$ ]]; then
    echo "usage: ./rollback.sh <backup stamp YYYYMMDD-HHMMSS> <commit> [--yes]" >&2
    exit 2
  fi
  require_clean_tree rollback
  commit="$(git rev-parse --verify "$commit^{commit}")"
  # The backups belong to root (the backup container writes them): they are read from inside it, and the dump is
  # checked to be whole before anything is touched.
  if ! docker compose exec -T backup pg_restore --list "/backups/db-$stamp.dump" >/dev/null; then
    echo "rollback: backups/db-$stamp.dump is missing or not a whole backup; nothing was changed" >&2
    exit 2
  fi

  if [ "$yes" != "--yes" ]; then
    echo "rollback: this replaces ALL data with the backup taken at $stamp and goes back to $(git describe --tags --always "$commit")."
    printf 'Type ROLLBACK to go on: '
    local answer
    read -r answer
    [ "$answer" = "ROLLBACK" ] || { echo "rollback: nothing was changed"; exit 1; }
  fi

  # Built before anything is stopped, so a failed build leaves the running install as it was (and the checkout too).
  local here
  here="$(git rev-parse HEAD)"
  git -c advice.detachedHead=false checkout --quiet "$commit"
  export GIT_COMMIT="$commit"
  if ! docker compose build api web; then
    git -c advice.detachedHead=false checkout --quiet "$here"
    echo "rollback: the previous release did not build; nothing was changed" >&2
    exit 1
  fi
  docker compose stop api
  # One transaction: an empty schema (tables a newer migration added would break the next upgrade), then the backup.
  # If the restore fails, the transaction is undone and the data is as it was.
  docker compose exec -T backup sh -c \
    "{ echo 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'; pg_restore --no-owner -f - /backups/db-$stamp.dump; } | psql -q -v ON_ERROR_STOP=1 --single-transaction"
  if docker compose exec -T backup test -f "/backups/files-$stamp.tgz"; then
    # Readable by the API's user (uid 1000), which writes the uploads volume; the backup container owns the file.
    docker compose exec -T backup chown 1000:1000 "/backups/files-$stamp.tgz"
    docker compose run --rm --no-deps -v "$PWD/backups:/b:ro" --entrypoint sh api -c "tar -xzf /b/files-$stamp.tgz -C /data"
  fi
  docker compose up -d
  if ! wait_for_commit "$commit"; then
    echo "rollback: the API did not answer in time (docker compose logs --since 10m api)" >&2
    exit 1
  fi
  echo "rollback: done; back on $(git describe --tags --always "$commit") with the data from $stamp."
}

# On one line: bash has read all of it before main checks out a release that replaces this file.
main "$@"; exit
