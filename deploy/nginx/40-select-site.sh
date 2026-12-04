#!/bin/sh
# Writes the security headers, then picks the HTTPS site when a certificate for $DOMAIN exists, otherwise plain HTTP.
set -eu

# The live map's tile server (docs/MAPS.md), allowed as an image source: one https origin, optionally with a
# wildcard first label (https://*.tiles.example.com). Anything else is left out, so the map shows no tiles.
TILES="${MAP_TILE_ORIGIN:-}"
if [ -n "$TILES" ] && ! printf '%s' "$TILES" | grep -Eq '^https://(\*\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:[0-9]{1,5})?$'; then
  echo "lms: MAP_TILE_ORIGIN '$TILES' is not an https origin (https://host[:port]); map tiles stay blocked" >&2
  TILES=""
fi
MAP_TILE_ORIGIN="$TILES" envsubst '${MAP_TILE_ORIGIN}' < /etc/nginx/lms/headers.conf.template > /etc/nginx/lms/headers.conf

CERT="/etc/letsencrypt/live/${DOMAIN:-}/fullchain.pem"
if [ -n "${DOMAIN:-}" ] && [ -f "$CERT" ]; then
  echo "lms: TLS certificate found for ${DOMAIN}; serving HTTPS"
  envsubst '${DOMAIN}' < /etc/nginx/lms/site-https.conf.template > /etc/nginx/conf.d/site.conf
  # Pick up renewed certificates without a restart.
  ( while :; do sleep 12h; nginx -s reload 2>/dev/null || true; done ) &
else
  echo "lms: no TLS certificate yet; serving plain HTTP on port 80"
  cp /etc/nginx/lms/site-http.conf.template /etc/nginx/conf.d/site.conf
fi
