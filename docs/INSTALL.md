# Installing for a new client

One install per client (PRD INS-1). This is the whole procedure, in order. `DEPLOY.md` explains each part
in more depth (security, rate limits, backups, monitoring). `RELEASES.md` covers upgrades and rollback.

Plan for about two hours. Most of that is DNS and the client checking their fares.

## 0. What to collect from the client first

| Item | Used in |
|---|---|
| The domain for the app, e.g. `move.clientname.in`, and someone who can add a DNS record | step 2 |
| Legal name, GSTIN, GST state code, registered address, common-carrier registration number | step 6 (settings) |
| Control room phone, customer care phone and email, grievance officer's name, phone and email | step 6 (settings) |
| The booking app's name, brand colour and logo (PNG, JPEG or WebP) | steps 6 and 7 |
| Cities, the PIN codes or areas served, vehicle types, fares and the driver's share | step 6 (cities, fare and earning rules) |
| Accounts for SMS/WhatsApp (DLT sender ID and templates), carriers and push, as they become available | step 8 |

## 1. The server

An Indian data centre, Ubuntu 22.04 or 24.04, 2 vCPU, 4 GB RAM and a 40 GB SSD for a pilot. Use a static IP, open
ports 80 and 443, and keep port 22 for you only. Install Docker with `curl -fsSL https://get.docker.com | sh`, then
secure the VM (`DEPLOY.md` §5).

## 2. DNS

Add an A record for the client's domain that points at the server's IP. TLS (step 4) needs it to resolve, so add it
early.

## 3. The code and its secrets

```bash
git clone <this repository> lms && cd lms
git checkout v0.1.0                  # the newest release (git tag --list 'v*'); CHANGELOG.md says what is in it
cd deploy
./gen-env.sh move.clientname.in ops@clientname.in   # writes deploy/.env and prints the first admin password once
GIT_COMMIT=$(git rev-parse HEAD) docker compose up -d --build
docker compose ps                    # every service healthy or running
```

**Store `deploy/.env` in the client's password manager now.** If `DATA_ENCRYPTION_KEY` is lost, stored bank
account numbers and carrier credentials cannot be recovered.

## 4. TLS

```bash
./enable-tls.sh ops@clientname.in    # Let's Encrypt certificate; certbot renews it on its own
curl -s https://move.clientname.in/api/v1/health   # {"status":"ok",...,"version":"0.1.0","commit":"..."}
```

## 5. The first admin

1. Sign in at `https://move.clientname.in` with the admin email and the printed password.
2. Change the password (Account → Change password).
3. Delete the `ADMIN_PASSWORD` line from `deploy/.env`.

## 6. The client's set-up: one profile file

Settings, vehicle types, cities with their zones and fares, the driver's share and carriers all go in one JSON file.
The file goes through the API, so every value passes the same checks as the console.

```bash
cp install.example.json install.json      # deploy/install*.json is git-ignored
# Edit install.json: replace every example value. Keys starting with _ are notes and are not sent.
./configure.sh --dry-run install.json     # lists what differs from what is stored; changes nothing
./configure.sh install.json               # asks for the admin password
```

- **Money** is in paise (100 paise = 1 rupee). **Rates** are in basis points (100 = 1%).
- **Times** carry the India offset, e.g. `2026-12-10T00:00:00+05:30`.
- **Each run changes only what differs.** It compares the file with what is stored and sends only the values that
  differ, naming them (`update city bengaluru (centreLat)`). The file wins for the values it lists: a console edit to
  one of them is put back, so run `--dry-run` first on a live install. Values the file leaves out are not touched.
  A fare or earning rule that already exists with the same start is left alone. Rules are never edited: to change a
  price, add a rule with a later `validFrom`, or withdraw the old one in the console. Carriers are saved on every run,
  because their stored credentials cannot be compared.
- **A dry run reads, it does not check.** The API checks the values only when they are applied, so a clean dry run
  can still be refused on the real run.
- **The order channels go last.** A `channels` group is applied after the cities and fares, so a refused fare never
  leaves the booking app open on missing prices.
- **A refused value stops the run.** The run names the step, for example
  `add fare rule bengaluru SPACESHIP ... : 422 BAD_VEHICLE_TYPE`. What came before that step stays applied. Fix the
  file and run it again.
- **Exit codes:** 0 applied; 1 refused by the API; 2 a bad file, a bad login or a missing setting.
- **Carriers** hold credentials. Add them only in a copy you delete after applying. A carrier saved again without its
  token keeps the stored token.

The booking channel stays off in the example (`channels.bookingEnabled: false`). Switch it on only after the client
has checked the fares, the terms and the grievance officer's details.

## 7. Logo and the last settings in the console

- Admin → Settings → **Booking app branding**: upload the logo (a PNG, JPEG or WebP uploaded only for this).
- Admin → Settings: check the GST, TDS, e-way bill and cash-cap values with the client's accountant
  (`COMPLIANCE.md`).
- Admin → Users: staff accounts. Settlements need one person to prepare and another to approve.

## 8. Providers

Each provider works without its account, so the install can go live in stages:

| Provider | Until it is set up | How to set it up |
|---|---|---|
| SMS / WhatsApp (codes, trip messages) | Staff can sign in; drivers and consignees get no codes (each message is logged as failed) | `PUT /api/v1/messaging/providers/webhook`, or `NOTIFY_WEBHOOK_URL` and `NOTIFY_WEBHOOK_TOKEN` in `deploy/.env` (`DEPLOY.md` §3, `MESSAGING.md`) |
| Web push | No browser pushes | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` in `deploy/.env` |
| Driver app push | No app pushes | `NATIVE_PUSH=expo` (and `EXPO_ACCESS_TOKEN`), and a client build of `apps/driver` |
| Carriers (Borzo and others) | Orders stay with the client's own drivers | Admin → Carriers, or `carriers` in the profile (`CARRIERS.md`) |
| Maps (road distance, address search, live map) | Quotes estimate the road from the straight line; customers share a point | A Mappls static key, then Admin → Maps; map tiles in Settings → `maps` and their origin in `MAP_TILE_ORIGIN` in `deploy/.env` (`MAPS.md`) |
| Online payments (an aggregator) | Customers pay the driver in cash | An adapter for the client's aggregator, then Admin → Payment gateways and Settings → `payments.onlineBooking` (`PAYMENTS.md`) |
| Demo mode (simulated drivers) | Off: Admin → Demo says so | `DEMO_MODE=true` in `deploy/.env`, **only on a demo install with no real customers** (`DEMO.md`) |

After a change to `deploy/.env`, restart the API: `docker compose up -d api`.

## 9. Before handing over

- [ ] `/api/v1/health` answers `ok` over HTTPS with the expected version.
- [ ] `deploy/.env` is in the client's password manager. `ADMIN_PASSWORD` is gone from it.
- [ ] Settings → company, care and grievance officer are filled in. The printed consignment note shows them.
- [ ] A test order in each city is priced by the fare rules (Orders → New, or the booking app with the channel open).
- [ ] A driver received a sign-in code (messaging works), or the client knows drivers wait for step 8.
- [ ] A backup was taken (`docker compose exec backup sh /usr/local/bin/backup.sh once`) and copied off the server.
- [ ] A restore was practised on a spare VM (`DEPLOY.md` §6).
- [ ] The booking channel is on only if the client approved the fares and terms.
- [ ] `install.json` was deleted if it held carrier credentials.
