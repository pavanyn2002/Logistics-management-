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
elif [ "${TLS_TERMINATED_UPSTREAM:-}" = "true" ]; then
  # A reverse proxy in front (Traefik under Coolify) holds the certificate and forwards plain HTTP; browsers still
  # reach the site over HTTPS, so send HSTS.
  echo "lms: TLS is terminated by the proxy in front; serving plain HTTP on port 80 with HSTS"
  sed 's|set $hsts "";|set $hsts "max-age=31536000; includeSubDomains";|' /etc/nginx/lms/site-http.conf.template > /etc/nginx/conf.d/site.conf
else
  echo "lms: no TLS certificate yet; serving plain HTTP on port 80"
  cp /etc/nginx/lms/site-http.conf.template /etc/nginx/conf.d/site.conf
fi

# Behind a reverse proxy, every request arrives from the proxy's address, so the per-address limits in nginx.conf
# would treat all visitors as one. TRUSTED_PROXY_CIDRS (comma-separated IPv4 ranges, e.g. the Docker networks) tells
# nginx to take the client address from X-Forwarded-For when the request comes from one of those ranges. Leave it
# unset when nginx itself faces the internet.
rm -f /etc/nginx/conf.d/00-realip.conf
if [ -n "${TRUSTED_PROXY_CIDRS:-}" ]; then
  for cidr in $(printf '%s' "$TRUSTED_PROXY_CIDRS" | tr ',' ' '); do
    if printf '%s' "$cidr" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$'; then
      echo "set_real_ip_from $cidr;" >> /etc/nginx/conf.d/00-realip.conf
    else
      echo "lms: TRUSTED_PROXY_CIDRS entry '$cidr' is not an IPv4 range (a.b.c.d/n); ignored" >&2
    fi
  done
  if [ -f /etc/nginx/conf.d/00-realip.conf ]; then
    printf 'real_ip_header X-Forwarded-For;\nreal_ip_recursive on;\n' >> /etc/nginx/conf.d/00-realip.conf
    echo "lms: client addresses are read from X-Forwarded-For for requests from ${TRUSTED_PROXY_CIDRS}"
  fi
fi
