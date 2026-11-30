#!/bin/sh
# Picks the HTTPS site when a certificate for $DOMAIN exists, otherwise plain HTTP.
set -eu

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
