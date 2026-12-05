#!/usr/bin/env bash
# The regression gate. Every task ends with this passing. Usage:
#   npm run verify            full gate
#   npm run verify -- --fast  skip the browser smoke test and the dependency audit
set -uo pipefail
cd "$(dirname "$0")/.."

FAST=0
[ "${1:-}" = "--fast" ] && FAST=1

# Ports of the local dev databases (deploy/docker-compose.dev.yml). Override when 5432/6379 are taken.
PG_PORT="${LMS_PG_PORT:-5432}"
REDIS_PORT="${LMS_REDIS_PORT:-6379}"
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgresql://lms:lms@127.0.0.1:$PG_PORT/lms_test}"
export TEST_REDIS_URL="${TEST_REDIS_URL:-redis://127.0.0.1:$REDIS_PORT/15}"
SMOKE_DB="${SMOKE_DATABASE_URL:-postgresql://lms:lms@127.0.0.1:$PG_PORT/lms_smoke}"
SHADOW_DB="${SHADOW_DATABASE_URL:-postgresql://lms:lms@127.0.0.1:$PG_PORT/lms_shadow}"

declare -a NAMES=() RESULTS=()
FAILED=0
LOG_DIR="$(mktemp -d)"

step() {
  local name="$1"; shift
  local log="$LOG_DIR/$(echo "$name" | tr ' /' '__').log"
  printf '▶ %-34s ' "$name"
  local start=$SECONDS
  if "$@" >"$log" 2>&1; then
    printf 'ok   (%ss)\n' $((SECONDS - start))
    NAMES+=("$name"); RESULTS+=("ok")
  else
    printf 'FAIL (%ss)\n' $((SECONDS - start))
    tail -n 40 "$log" | sed 's/^/    /'
    NAMES+=("$name"); RESULTS+=("FAIL")
    FAILED=1
  fi
}

skip() { printf '▶ %-34s skipped: %s\n' "$1" "$2"; NAMES+=("$1"); RESULTS+=("skipped ($2)"); }

need_services() {
  node -e "
    const net=require('net');
    const check=(port)=>new Promise((res,rej)=>{const s=net.connect(port,'127.0.0.1');s.on('connect',()=>{s.end();res()});s.on('error',rej);setTimeout(()=>rej(new Error('timeout')),2000)});
    Promise.all([check($PG_PORT),check($REDIS_PORT)]).catch(()=>{console.error('Postgres ($PG_PORT) and Redis ($REDIS_PORT) must be running locally.\nStart them with:  docker compose -f deploy/docker-compose.dev.yml up -d');process.exit(1)});
  "
}

ensure_db() { # create a scratch database if it does not exist
  local url="$1" name="${1##*/}"
  node -e "
    const { PrismaClient } = require('@prisma/client');
    const admin = new PrismaClient({ datasourceUrl: process.argv[1].replace(/\/[^/]+$/, '/postgres') });
    admin.\$queryRawUnsafe('SELECT 1 FROM pg_database WHERE datname = \$1', process.argv[2])
      .then(r => r.length ? null : admin.\$executeRawUnsafe('CREATE DATABASE \"' + process.argv[2] + '\"'))
      .then(() => admin.\$disconnect()).catch(e => { console.error(e.message); process.exit(1); });
  " "$url" "$name"
}

migrations_match_schema() {
  ensure_db "$SHADOW_DB" || return 1
  (cd apps/api && npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DB" --exit-code)
}

no_focused_or_skipped_tests() {
  ! grep -rnE "\b(it|describe|test)\.(only|skip)\(|\bx(it|describe)\(|\bfit\(" apps/api/src apps/api/test apps/web/src apps/web/e2e apps/connectors/src apps/connectors/test apps/driver/src apps/driver/App.tsx 2>/dev/null
}

no_secrets_committed() {
  ! git ls-files | grep -E '(^|/)\.env$|deploy/\.env$|\.pem$|\.key$|sandbox-ca'
}

smoke() {
  ensure_db "$SMOKE_DB" || return 1
  local api_log="$LOG_DIR/smoke-api.log" web_log="$LOG_DIR/smoke-web.log" rc=0
  (cd apps/api && DATABASE_URL="$SMOKE_DB" npx prisma migrate deploy) || return 1
  ( cd apps/api && NODE_ENV=development PORT=3100 DATABASE_URL="$SMOKE_DB" REDIS_URL="redis://127.0.0.1:$REDIS_PORT/14" \
      JWT_SECRET="smoke-secret-smoke-secret-smoke-secret-12" DATA_ENCRYPTION_KEY="$(node -e "console.log(Buffer.alloc(32,9).toString('base64'))")" \
      STORAGE_DIR="$LOG_DIR/storage" OTP_DEV_ECHO=true ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD='ChangeMe!12345' \
      RATE_LIMIT_GLOBAL_PER_MIN=100000 RATE_LIMIT_OTP_PER_IP=100000 node dist/main.js >"$api_log" 2>&1 ) &
  local api_pid=$!
  ( cd apps/web && API_PROXY_TARGET=http://127.0.0.1:3100 npx vite preview --bypass-lock --host 127.0.0.1 --port 4174 --strictPort >"$web_log" 2>&1 ) &
  local web_pid=$!
  for _ in $(seq 1 60); do
    curl -sf http://127.0.0.1:4174/api/v1/health >/dev/null 2>&1 && break
    sleep 1
  done
  if curl -sf http://127.0.0.1:4174/api/v1/health >/dev/null 2>&1; then
    (cd apps/web && BASE_URL=http://127.0.0.1:4174 node e2e/smoke.mjs) || rc=1
  else
    echo "smoke: servers did not come up"; tail -n 20 "$api_log" "$web_log"; rc=1
  fi
  kill "$api_pid" "$web_pid" 2>/dev/null
  pkill -P "$api_pid" 2>/dev/null; pkill -P "$web_pid" 2>/dev/null
  stop_port 3100; stop_port 4174
  wait "$api_pid" "$web_pid" 2>/dev/null
  return $rc
}

# On Windows (Git Bash) killing the subshell leaves the node child running, holding the port and the Prisma
# engine file, so the next gate run fails. Stop whatever still listens on the smoke ports. No-op elsewhere.
stop_port() {
  command -v taskkill >/dev/null 2>&1 || return 0
  local pid
  for pid in $(netstat -ano 2>/dev/null | awk -v p=":$1" '$2 ~ p"$" && $4 == "LISTENING" {print $5}' | sort -u); do
    taskkill //F //PID "$pid" >/dev/null 2>&1
  done
}

echo "Regression gate — $(git rev-parse --short HEAD 2>/dev/null || echo 'no commit') on $(git branch --show-current 2>/dev/null)"
step "services reachable"            need_services
step "no .only / .skip in tests"     no_focused_or_skipped_tests
step "no secrets tracked by git"     no_secrets_committed
step "api: generate + typecheck"     bash -c "cd apps/api && npx prisma generate >/dev/null && npm run typecheck"
step "api: migrations match schema"  migrations_match_schema
step "api: unit tests"               npm test -w apps/api
step "api: end-to-end tests"         npm run test:e2e -w apps/api
step "api: production build"         npm run build -w apps/api
if [ -f apps/web/package.json ]; then
  step "web: typecheck"              npm run typecheck -w apps/web
  step "web: unit tests"             npm test -w apps/web
  step "web: production build"       npm run build -w apps/web
  if [ "$FAST" = 1 ]; then skip "web: browser smoke test" "--fast"; else step "web: browser smoke test" smoke; fi
else
  skip "web: all steps" "apps/web not present"
fi
# Store connectors (L34): built over the storefront API, tested against fake stores and a fake platform.
step "connectors: typecheck"         npm run typecheck -w apps/connectors
step "connectors: unit tests"        npm test -w apps/connectors
step "connectors: production build"  npm run build -w apps/connectors
# The native driver app lives outside the workspaces (own lock file); its checks run once its packages are installed.
if [ -d apps/driver/node_modules ]; then
  step "driver app: typecheck"       bash -c "cd apps/driver && npm run typecheck"
  step "driver app: unit tests"      bash -c "cd apps/driver && npx jest --ci"
else
  skip "driver app: all steps" "run npm install in apps/driver"
fi
if [ "$FAST" = 1 ]; then skip "dependency audit" "--fast"; else step "dependency audit (high+)" npm audit --omit=dev --audit-level=high; fi
if command -v docker >/dev/null 2>&1; then
  step "deploy: compose file valid"  bash -c "cd deploy && POSTGRES_PASSWORD=x REDIS_PASSWORD=x JWT_SECRET=x DATA_ENCRYPTION_KEY=x docker compose config -q"
else
  skip "deploy: compose file valid" "docker not installed"
fi

echo
echo "Summary"
for i in "${!NAMES[@]}"; do printf '  %-34s %s\n' "${NAMES[$i]}" "${RESULTS[$i]}"; done
echo
if [ "$FAILED" = 1 ]; then
  echo "GATE FAILED — do not commit, do not report the task as done. Logs: $LOG_DIR"
  exit 1
fi
echo "GATE PASSED"
rm -rf "$LOG_DIR"
