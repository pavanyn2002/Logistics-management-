#!/usr/bin/env bash
# Applies an install profile to the running install (docs/INSTALL.md step 6). Safe to run again.
#   ./configure.sh --dry-run install.json     says what it would change, changes nothing
#   ./configure.sh install.json
# Signs in as an admin: LMS_ADMIN_EMAIL (or ADMIN_EMAIL from deploy/.env) and LMS_ADMIN_PASSWORD (asked for if not set).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

dry=""
file=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry="--dry-run" ;;
    -*) echo "configure: unknown option $arg" >&2; exit 2 ;;
    *) file="$arg" ;;
  esac
done
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "usage: ./configure.sh [--dry-run] <install.json>   (start from deploy/install.example.json)" >&2
  exit 2
fi

if [ -z "${LMS_ADMIN_EMAIL:-}" ] && [ -f "$here/.env" ]; then
  LMS_ADMIN_EMAIL="$(sed -n 's/^ADMIN_EMAIL=//p' "$here/.env" | head -n 1)"
fi
if [ -z "${LMS_ADMIN_EMAIL:-}" ]; then
  echo "configure: set LMS_ADMIN_EMAIL to an admin's email" >&2
  exit 2
fi
if [ -z "${LMS_ADMIN_PASSWORD:-}" ]; then
  printf 'Password for %s: ' "$LMS_ADMIN_EMAIL"
  read -rs LMS_ADMIN_PASSWORD
  echo
fi
export LMS_ADMIN_EMAIL LMS_ADMIN_PASSWORD

# The password goes to the container in its environment, never on a command line other users can see.
docker compose -f "$here/docker-compose.yml" exec -T -e LMS_ADMIN_EMAIL -e LMS_ADMIN_PASSWORD api \
  node dist/install/cli.js ${dry:+"$dry"} - < "$file"
