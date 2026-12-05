#!/usr/bin/env bash
# Creates deploy/.env with freshly generated secrets. Run once per server.
#   ./gen-env.sh app.example.com admin@example.com
set -euo pipefail
cd "$(dirname "$0")"

DOMAIN="${1:-}"
ADMIN_EMAIL="${2:-}"

if [ -f .env ]; then
  echo "deploy/.env already exists; refusing to overwrite it (it holds the database and encryption keys)." >&2
  echo "Edit it by hand, or move it away first if you really want new secrets." >&2
  exit 1
fi
if [ -z "$ADMIN_EMAIL" ]; then
  echo "usage: ./gen-env.sh <domain-or-empty> <admin-email>" >&2
  echo "  e.g. ./gen-env.sh app.example.com ops@example.com" >&2
  echo "       ./gen-env.sh '' ops@example.com      (no domain yet; HTTP only)" >&2
  exit 2
fi

rand() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c "$1"; }

ADMIN_PASSWORD="$(rand 20)"
umask 077
cat > .env <<ENV
# Generated $(date -u +%Y-%m-%dT%H:%M:%SZ). Keep this file secret and back it up somewhere safe:
# without DATA_ENCRYPTION_KEY the stored bank account numbers cannot be read.

DOMAIN=${DOMAIN}
CORS_ORIGINS=${DOMAIN:+https://${DOMAIN}}
# Used to build tracking links in messages to customers and consignees.
PUBLIC_BASE_URL=${DOMAIN:+https://${DOMAIN}}
HTTP_PORT=80
HTTPS_PORT=443
# The live map's tile server origin, e.g. https://tiles.example.com (docs/MAPS.md). Blank: the live view has no map.
MAP_TILE_ORIGIN=
# true only on a demo install with no real customers: Admin → Demo (docs/DEMO.md).
DEMO_MODE=false

POSTGRES_PASSWORD=$(rand 32)
REDIS_PASSWORD=$(rand 32)
JWT_SECRET=$(rand 64)
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)

# First admin account, created on first start only. Change the password after logging in.
ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_PASSWORD=${ADMIN_PASSWORD}

# Number of reverse proxies in front of the API. 1 = the bundled nginx only.
# Use 2 if this VM sits behind a load balancer or CDN that forwards the client address.
TRUST_PROXY_HOPS=1

# Requests per minute allowed per logged-in user (or per address when not logged in).
RATE_LIMIT_GLOBAL_PER_MIN=600
# Requests a minute per platform API key (after the key is verified).
RATE_LIMIT_PLATFORM_PER_MIN=300
# One-time-code requests allowed per address per 10 minutes.
RATE_LIMIT_OTP_PER_IP=30

# Where to send SMS messages when no messaging provider is set up in the console
# (docs/MESSAGING.md). The API POSTs the message with "Authorization: Bearer <token>".
# Until one of them is set, drivers cannot receive login codes.
NOTIFY_WEBHOOK_URL=
NOTIFY_WEBHOOK_TOKEN=

# The VROOM route planner (docs/DEPLOY.md, "Route planning"): start the stack with --profile planner and set
# http://vroom:3000. Blank: routes are planned by the built-in planner.
ROUTE_PLANNER_URL=

# Push notifications: all three, or none. Generate with: npx web-push generate-vapid-keys
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=

BACKUP_KEEP_DAYS=14
ENV

echo "Wrote deploy/.env"
echo
echo "  First admin login:  ${ADMIN_EMAIL}"
echo "  Password:           ${ADMIN_PASSWORD}"
echo
echo "This password is also in deploy/.env. Log in and change it, then remove ADMIN_PASSWORD from the file."
