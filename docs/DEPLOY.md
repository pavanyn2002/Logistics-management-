# Deploying on your own VM

The whole platform runs on one Linux VM with Docker Compose: nginx (TLS, rate limits, the web
app), the API, PostgreSQL, Redis, a certificate renewer and a nightly backup job. Only nginx is
reachable from outside; the database, Redis and the API listen on a private Docker network.

```
Internet ──► nginx :80/:443 ──► API :3000 ──► PostgreSQL
              │  static web app        └────► Redis (rate-limit counters)
              └─ /.well-known (certificates)
   certbot (renewals)      backup (nightly dump → deploy/backups)
```

## 1. What you need

| | Minimum for a pilot (up to ~500 trips a month) |
|---|---|
| VM | 2 vCPU, 4 GB RAM, 40 GB SSD, Ubuntu 22.04 or 24.04 |
| Location | An Indian data centre, so data stays in India |
| Network | A static public IP; ports 80 and 443 open; port 22 for you only |
| Domain | A DNS A record (for example `app.yourcompany.in`) pointing at the VM |
| Software | Docker Engine with the Compose plugin (`curl -fsSL https://get.docker.com \| sh`) |

## 2. First install

```bash
git clone <this repository> lms && cd lms/deploy

# Generates deploy/.env with random database, Redis, token and encryption secrets,
# and prints the first admin password once.
./gen-env.sh app.yourcompany.in you@yourcompany.in

GIT_COMMIT=$(git rev-parse HEAD) docker compose up -d --build   # first build takes a few minutes; /health reports the commit
docker compose ps                   # every service should be "healthy" or "running"
curl -s http://localhost/api/v1/health   # {"status":"ok","db":true,"redis":true,"version":...,"commit":...}

# Once DNS points at this server:
./enable-tls.sh you@yourcompany.in  # gets a Let's Encrypt certificate and switches to HTTPS
```

Bank details, rate cards, compliance rules and tax settings need a second person's approval (Admin → Approvals;
`approvals` in Admin → Settings). While the first admin is the only user who can approve, such changes apply at once
and are recorded; add a finance user (or a second admin) before go-live so every change gets a second person.
Adding that user is the last change one admin makes alone: from then on, making, promoting, deactivating or resetting
the password of anyone who can approve also waits for another approver. With exactly two approvers, one who forgets
their password cannot approve their own reset: keep a third approver, or have each change their password themselves
(the profile menu) before it is lost.

Open `https://app.yourcompany.in`, log in with the admin email and the printed password, then:

1. Change the admin password (Account → Change password) and delete the `ADMIN_PASSWORD` line from `deploy/.env`.
2. Admin → Settings → **company**: your legal name, GSTIN, GST state code, address, common-carrier registration number. These print on consignment notes and decide CGST/SGST versus IGST.
3. Admin → Settings: confirm the GST, TDS, e-way bill and cash-cap values with your accountant (see `docs/COMPLIANCE.md`).
4. Admin → Users: create accounts for your staff. Use a different person for preparing and approving settlements.
   For the customer booking app at `/book`: Admin → Settings → **Booking app branding** (the app's name and colour) and the
   logo (upload a PNG, JPEG or WebP on its own, not a file used elsewhere), the company's customer care and grievance
   officer, then switch on the booking channel in **Order channels**.
5. Copy `deploy/.env` to a password manager. **If you lose `DATA_ENCRYPTION_KEY`, stored bank account numbers cannot be recovered.**

### Without a domain yet

`./gen-env.sh '' you@yourcompany.in` gives a plain-HTTP install on port 80 for trying things out on
a private network. Do not put real data on it: logins and one-time codes would travel unencrypted.

## 3. Sending login and delivery codes (required for drivers)

Drivers, agencies and consignees receive 6-digit codes by SMS or WhatsApp. The same channel carries
trip assignment, dispatch and delivery messages, document-expiry reminders and SOS alerts to your
control room (set its number in Admin → Settings → company). The platform sends through a
gateway you control: an admin sets it up with `PUT /api/v1/messaging/providers/webhook` (address,
token, DLT template ids, callback secret for delivery reports). `docs/MESSAGING.md` has the
request your adapter receives, delivery reports, retries and the message log.

Point it at a small adapter for your SMS gateway (the gateway needs your DLT-registered sender ID
and templates — see `docs/COMPLIANCE.md` §5). The original set-up, `NOTIFY_WEBHOOK_URL` and
`NOTIFY_WEBHOOK_TOKEN` in `deploy/.env`, still works when no provider is set up in the console
(SMS only; `to` now carries the country code). Until one of them is configured, staff can log in
but drivers cannot: each message is logged as failed.

**Push notifications** (drivers' new offers and trips, customers' order progress) need a VAPID key
pair: run `npx web-push generate-vapid-keys`, put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and
`VAPID_SUBJECT` (`mailto:` your operations address) in `deploy/.env`, and restart the API. Keep the
private key secret and do not change the pair later: browsers subscribed with the old key stop
receiving pushes until they subscribe again.

**The driver app's pushes** go through the Expo push service: set `NATIVE_PUSH=expo` in `deploy/.env` (and
`EXPO_ACCESS_TOKEN` if the client's Expo project requires access tokens). Build the app for the client first
(`apps/driver/README.md`: the API host and the Expo project linked to the client's Firebase project); a release build
with the placeholder host or a plain `http://` address refuses to start.

## 4. Rate limiting

Two layers, tuned for different jobs:

| Layer | Counts by | Default | Change in |
|---|---|---|---|
| nginx (edge) | client address | API 50 req/s (burst 100); login/OTP 2 req/s (burst 20); uploads 2 req/s; 200 connections; live streams (`/api/v1/stream`, held open up to 30 min) 2,000 connections of their own | `deploy/nginx/nginx.conf`, `common.conf` |
| API, all routes | logged-in user, else address | 600 requests a minute | `RATE_LIMIT_GLOBAL_PER_MIN` |
| API, password login | email, and address | 5 per 15 min per email; 20 per 15 min per address | `apps/api/src/modules/auth.ts` |
| API, OTP request | phone, and address | 3 per 10 min per phone; 30 per 10 min per address | `RATE_LIMIT_OTP_PER_IP` |
| API, OTP verify | phone | 8 per 10 min; a code dies after 5 wrong guesses | `auth.ts` |
| API, public tracking link | address | 30 a minute | `trips.ts` |
| API, uploads / delivery codes | user | 60 per 10 min / 10 per 10 min | `documents.ts`, `trips.ts` |

Why the edge limits are loose: Indian mobile networks put thousands of phones behind one public
address, so a tight per-address limit would lock out real drivers. The API limits are the precise
ones because the API knows who is calling. Throttled requests get HTTP 429 with a `Retry-After` header.

After going live, open Admin → Audit log and check that the address column shows real visitor
addresses, not a `172.x` Docker address. If it shows Docker addresses, per-address limits are being
shared by everyone; check that Docker's default iptables networking is enabled on the VM.

If Redis is down the API keeps running and falls back to in-memory counters (health shows `degraded`).

**If the VM is behind a load balancer or CDN**, set `TRUST_PROXY_HOPS=2` in `deploy/.env` and make
sure that proxy sets `X-Forwarded-For`; otherwise every user appears to come from the proxy's address
and shares one limit.

## 5. Securing the VM

```bash
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

- SSH: key login only (`PasswordAuthentication no`), no root login, ideally restricted to your office IP.
- Turn on unattended security updates: `sudo apt install unattended-upgrades`.
- `deploy/.env` is created readable by its owner only; keep it that way and never commit it.
- Docker publishes ports itself and bypasses `ufw` for them — that is why the compose file publishes
  only 80 and 443. Do not add `ports:` to the postgres, redis or api services.
- Built in already: API container runs as a non-root user on a read-only filesystem with all Linux
  capabilities dropped; Redis requires a password; request bodies are capped; security headers and a strict
  Content-Security-Policy are set; bank account numbers are encrypted at rest; every change is audit-logged.
- The Content-Security-Policy allows images only from the site itself, plus the live map's tile server when
  `MAP_TILE_ORIGIN` is set in `deploy/.env` (one https origin; anything else is ignored; `MAPS.md`). After changing it:
  `docker compose up -d web`.

## 6. Backups and restore

The `backup` service writes `deploy/backups/db-<date>.dump` and `files-<date>.tgz` every night at
about 02:30 India time and keeps 14 days (`BACKUP_KEEP_DAYS`).

**Copy `deploy/backups/` off the VM** (object storage, another server). A backup on the same disk
does not survive losing the VM.

```bash
docker compose exec backup sh /usr/local/bin/backup.sh once     # take one now
```

To go back to the release and data from before an upgrade, use `./rollback.sh` (`docs/RELEASES.md`). By hand:

```bash
# Restore the database (stops the API, replaces all data, in one transaction):
docker compose stop api
docker compose exec -T backup sh -c "{ echo 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'; pg_restore --no-owner -f - /backups/db-YYYYMMDD-HHMMSS.dump; } | psql -q -v ON_ERROR_STOP=1 --single-transaction"
docker compose start api

# Restore uploaded files (the backup belongs to root; the API's user writes the uploads):
docker compose exec -T backup chown 1000:1000 /backups/files-YYYYMMDD-HHMMSS.tgz
docker compose run --rm --no-deps -v "$PWD/backups:/b:ro" --entrypoint sh api -c "tar -xzf /b/files-YYYYMMDD-HHMMSS.tgz -C /data"
```

Practise a restore on a spare VM before you depend on it, and again every quarter.

## 7. Updating

Installs run tagged releases. Upgrade to one with:

```bash
cd lms/deploy && ./upgrade.sh v0.2.0
```

It takes a backup, checks out the tag, rebuilds and waits until `/health` reports the new commit.
Migrations run automatically when the API starts. If anything fails it prints the `./rollback.sh`
command that restores the previous release and the backup. `docs/RELEASES.md` has the details and
the rules releases follow; `docs/INSTALL.md` is the procedure for a new client.

## 8. Watching it

| Check | How |
|---|---|
| Is it up? | `curl https://your.domain/api/v1/health` — point an uptime monitor at this |
| Service state | `docker compose ps` |
| Logs | `docker compose logs --since 1h api` / `web` / `postgres` |
| Who is being throttled | `docker compose logs web \| grep ' 429 '` |
| Who did what | Admin → Audit log in the app |
| Disk | `df -h` and `docker system df`; logs are capped at 100 MB per service |

## 8a. Route planning (optional)

The console plans routes with its built-in planner, which is enough for tens of orders a hub a day. For more, run
VROOM (BSD licence) beside the API; it is pinned and needs no map data, as the API sends it the travel times:

```bash
# in deploy/.env
ROUTE_PLANNER_URL=http://vroom:3000
docker compose --profile planner up -d
```

The plan page then shows "Planned by: VROOM route planner". If VROOM stops answering, plans are made by the built-in planner and the
page says so; nothing else depends on it. Leave `ROUTE_PLANNER_URL` empty to turn it off.

Travel times come from the maps provider's distance matrix when one is configured (section on maps): each plan asks for
the cells between its stops it has not seen in the last 30 minutes, at most 50×50 a request, so a plan of 200 orders
costs up to 16 requests the first time. Without a provider, or for legs it cannot answer, times are straight-line
estimates and the plan says so.

## 9. Testing the stack locally

```bash
cd deploy
POSTGRES_PASSWORD=x REDIS_PASSWORD=x JWT_SECRET=$(openssl rand -hex 32) \
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32) ADMIN_EMAIL=a@b.co ADMIN_PASSWORD=change-me-now-123 \
HTTP_PORT=8080 HTTPS_PORT=8443 docker compose up -d --build
curl -s http://localhost:8080/healthz && curl -s http://localhost:8080/api/v1/health
docker compose down -v      # removes the test data
```

## 10. When one VM is no longer enough

Move PostgreSQL to a managed or dedicated database server first (change `DATABASE_URL`), then run a
second API container behind nginx. Rate limits already live in Redis, so they stay correct across
several API instances. Uploaded files would need to move from the local volume to object storage.
