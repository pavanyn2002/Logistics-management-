#!/usr/bin/env bash
# Gets a free Let's Encrypt certificate and switches the site to HTTPS.
# Before running: DNS for the domain must point at this server, and ports 80 and 443 must be open.
#   ./enable-tls.sh ops@example.com
set -euo pipefail
cd "$(dirname "$0")"

EMAIL="${1:-}"
# shellcheck disable=SC1091
DOMAIN="$(grep -E '^DOMAIN=' .env | cut -d= -f2-)"
if [ -z "$EMAIL" ] || [ -z "$DOMAIN" ]; then
  echo "usage: ./enable-tls.sh <email-for-expiry-notices>   (DOMAIN must be set in deploy/.env)" >&2
  exit 2
fi

docker compose up -d web
docker compose run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot \
  -d "$DOMAIN" --email "$EMAIL" --agree-tos --no-eff-email --non-interactive
docker compose restart web
echo "HTTPS is on: https://$DOMAIN"
