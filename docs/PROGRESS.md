# Progress

The single record of what is built, what is not, and what the regression gate last said.
Updated at the end of every task (see `.claude/skills/ship-task/SKILL.md`).

**Status words:** `Done` = built, tested for success and refusal, gate green. `Partial` = works but
something named is missing. `Not started` = nothing built.

## Where things stand

Release 1 scope is the P0 rows of `docs/PRD.md` section 5.

| PRD ID | Requirement | Status | Proof / what is missing |
|---|---|---|---|
| ONB-1 | Onboard a driver | Partial | `supply.e2e`, `auth.e2e`. Photo capture and DigiLocker pull not built. |
| ONB-2 | Verify licence against Sarathi | Not started | Needs ULIP or KYC-provider credentials. Staff verify documents by hand today. |
| ONB-3 | Vehicle onboarding with Vahan auto-fetch | Partial | Manual entry and document verification work. Auto-fetch needs credentials. |
| ONB-4 | Onboard agency / fleet owner | Partial | GSTIN/PAN format checks only; no online GSTIN check or penny-drop. |
| ONB-5 | Link driver ↔ vehicle ↔ owner | Partial | Driver belongs to one owner/agency (`parentId`). Many-to-many not built. |
| ONB-6 | Document expiry, status, audit trail | Done | `compliance.e2e` "blocks an unverified or rejected document" |
| CUS-1 | Customer master | Partial | One GSTIN and address per customer; no credit limit. |
| CUS-2 | Lane rate cards | Done | `journey.e2e` (price from rate card), `domain.spec` lane pricing |
| CUS-3 | Accessorial charges | Partial | Charges are added per trip by hand; no automatic detention from geofence times. |
| CUS-6 | GST treatment per customer | Done | `finance.e2e` forward charge intra/inter-state; `journey.e2e` reverse charge |
| ORD-1 | Create order | Done | `journey.e2e`, `compliance.e2e` |
| ORD-2 | Order intake | Partial | Web form only. |
| ORD-3 | Vehicle type and overload warning | Done | `compliance.e2e` OVER_CAPACITY and OVERLOAD rule |
| SRC-1 | Eligible supply for an order | Partial | Type, availability, documents and permit states. No distance-to-pickup ranking. |
| SRC-2 | Direct assignment | Partial | Staff assign directly and the driver is messaged (`notifications.e2e`); the driver is not asked to accept. |
| SRC-3 | Agency indent | Done | `supply.e2e` "sources a vehicle through an agency" |
| SRC-5 | Compliance gate with logged override | Done | `compliance.e2e` (9 tests), `domain.spec` compliance rules |
| SRC-6 | Hire price separate from customer price | Done | `journey.e2e` P&L assertions |
| TRP-1 | Trip lifecycle | Done | `domain.spec` trip state machine; `journey.e2e` full path, cancel, concurrency |
| TRP-2 | Consignment note (LR) | Partial | Gap-free number and printable page. No QR code; server-side PDF not built. |
| TRP-3 | E-way bill capture and alerts | Done (capture) | `journey.e2e`, `compliance.e2e` expiry; API update of Part B is P1. |
| TRP-4 | Loading checklist with photos | Partial | Photos can be uploaded to a trip; no enforced checklist. |
| TRP-5 | Geofenced arrival and detention | Partial | Arrival marked far from the site is flagged; waiting time and billable hours are computed (`notifications.e2e`, `domain.spec` detention). Arrival is still tapped by the driver, not detected automatically, and the charge is added by hand. |
| TRP-6 | ePOD | Done | `journey.e2e` OTP and photo paths, rejection and resubmission |
| TRP-10 | Tracking link | Done | `journey.e2e` (works, leaks nothing, expires), `ratelimit.e2e` |
| RTE-1 | Truck-legal route, tolls | Not started | Needs a maps provider. Distance is entered or estimated straight-line × 1.3. |
| RTE-3 | Live tracking | Partial | Driver-phone GPS through the web app while the screen is open. No GPS-device or SIM feeds. |
| RTE-4 | ETA | Not started | Planned end time only. |
| RTE-5 | Alerts | Partial | Document expiry, e-way expiry, stale tracking, late delivery. No route deviation or over-speed. |
| FIN-1 | Trip advances | Done | `finance.e2e` caps and concurrency |
| FIN-4 | Supplier settlement | Done | `finance.e2e`, `domain.spec` settlement identity |
| FIN-5 | Balance payout with maker–checker | Partial | Approval by a second person is enforced; payment is recorded by hand (no payout provider). |
| FIN-6 | Customer invoice | Partial | Correct tax and gap-free numbers. One invoice series (not per branch/state); no PDF. |
| FIN-8 | Trip profit and loss | Done | `journey.e2e` |
| FIN-12 | Supplier/driver ledger in app | Done | `journey.e2e`, `supply.e2e` visibility assertions |
| CMP-1 | Rules as data | Done | `compliance.e2e` "relax a rule to a warning" |
| CMP-2 | Pre-dispatch gate | Done | as SRC-5 |
| CMP-3 | Expiry reminders | Done | Staff alerts and a message to the owner or driver at 30/15/7/1 days (`notifications.e2e`, `compliance.e2e`). Delivery depends on the SMS webhook. |
| CMP-7 | Privacy: consent, access, erasure | Partial | Consent records, export and erasure work (`supply.e2e`). Consent text per language and in-app notices not built. |
| SAF-1 | SOS button | Done | `notifications.e2e` "SOS raises a critical alert". Not wired to a vehicle panic button. |
| CTL-1 | Live map of active trips | Not started | Trip list with last position; no map (needs a maps provider). |
| CTL-2 | Exception queue | Partial | Alerts list with acknowledge/resolve and a banner for critical alerts on every staff page; no owner or escalation. |
| CTL-3 | Notifications | Partial | Text messages through the webhook (codes, milestones, reminders, SOS). No push notifications; language is English only. |
| CTL-4 | Customer milestone notifications | Partial | Dispatched (with tracking link) and delivered messages (`notifications.e2e`). No "vehicle placed" or "delayed" message. |
| ANL-1 | Operational dashboard | Partial | Counts and month totals; no on-time or detention metrics. |
| ADM-1 | Role-based access, maker–checker | Done | `auth.e2e`, `finance.e2e`, `supply.e2e` |
| ADM-2 | Audit log | Done | `supply.e2e` "protects bank and identity details" |
| ADM-3 | Masters | Partial | Vehicle types and rules seeded; no UI to add vehicle types, locations or branches. |
| — | Rate limiting (edge and API) | Done | `ratelimit.e2e`, `auth.e2e` lockouts, nginx config |
| — | Self-hosted deployment | Partial | Both images built and the whole stack run in a sandbox: migrations, login, uploads on the read-only container, nginx over HTTP and HTTPS (self-signed), edge limits, backup and restore, and the browser journey through nginx. **Not yet run on a real VM**, and `enable-tls.sh` (Let's Encrypt) is untested because it needs a real domain. |
| — | Web app: staff console, driver/supplier view, tracking page | Done | `apps/web/e2e/smoke.mjs` drives order-to-cash through the browser on every gate run; 36 unit tests. See Known gaps for what the screens do not cover. |

### Release 1 (PRD 0.2 §5.14–5.22)

| PRD ID | Requirement | Status | Proof / what is missing |
|---|---|---|---|
| CHN-1 | Channels switched on or off in admin | Partial | `platform.e2e` "refuses orders while the API channel is closed", "marks staff orders as console orders and can be switched off"; `channels.spec`. Console and API work; the booking and upload switches exist but those channels are not built yet (L5, CHN-7). No admin screen yet (L11). |
| CHN-2 | Channel, platform and external reference on every order; idempotent create | Done | `platform.e2e` "returns the same order when a request is repeated", "refuses a different order that reuses a reference", "creates exactly one order when the same request arrives twice at once" |
| CHN-3 | Platform API with per-client hashed keys | Done | `platform.e2e` clients-and-keys and authentication groups (11 tests); `docs/PLATFORM_API.md`. No admin screen yet (L11). |
| CHN-5 | Per-channel rules | Not started | Comes with the fare engine (L4); today every channel prices from the customer's rate card. |
| CHN-3c | Materials marketplace connected (task L13) | Done (in the fork) | `materials-commerce-platform-logistics` `logistics-platform.test.ts` (26) and `logistics-platform.contract.test.ts` (live run, 2 Dec 2026), and `scripts/smoke-logistics-platform.ts`: a marketplace order on the running materials stack quoted, booked, driven by an owner-driver with a POD photo and delivered by poll on this API (2 Dec 2026, 8/8 steps). Polling until webhooks (L2). |
| CHN-3b | What a marketplace adapter needs (task L1b): serviceability and quotes by PIN code, status events, proof of delivery, safe repeated cancel | Done | `platform.e2e` "adapter support" group (6 tests); `service-area.spec`; `docs/PLATFORM_API.md`. Serviceability and quotes now answer from cities and zones (L3). |
| SVC-1 | Service type on each order, enabled per install | Partial | `platform.e2e` "refuses a service type the install does not sell"; `channels.spec`. The type is recorded and gated, and same-city orders are checked against zones (L3); fares and dispatch are L4–L8. |
| SVC-2 | Cities and serviceable zones; same-city orders outside them refused with a clear message (task L3) | Done | `zones.spec` (20: shapes, holes, PIN codes, excluded zones, cross-city, overlap); `cities.e2e` "cities and zones" and "same-city orders" groups; `platform.e2e` serviceability and quote tests. Zones are shapes and/or PIN codes; PostGIS deferred (TRD 16.5). The console has no zone screens yet (L11): admins use the API. |
| SVC-3 | Vehicle catalogue: types, payload, body size, photo, service types (task L3) | Done | `cities.e2e` "vehicle catalogue" group: add, filter by service type, withdraw, refuse orders and quotes on a type not offered, public photo. Console catalogue screen is L11. |

Everything marked P1 or P2 in the PRD is **Not started** unless listed above.

## Next up

Release 1 (Bengaluru same-city pilot) is planned in `docs/PLAN.md` §0.1, tasks L1–L19; the requirements
are PRD 0.2 sections 5.14–5.22. In this order; each is one task for the ship-task skill.

1. **L2 — Outbox and signed status webhooks** (CHN-4).
3. **L4 — Fare engine and quotes** (FARE-1 to FARE-4).
4. **L5 — Customer booking API, cash orders and driver cash-in-hand** (BKG-1, BKG-2, BKG-5, BKG-6, PAY-1).
5. **L6 — Driver presence and live positions** (DSP-1).
6. **L7 — Auto-dispatch and atomic driver acceptance** (DSP-2 to DSP-4; closes SRC-2).
7. **L8 — Real-time channel** (DSP-5, BKG-4).
8. **L9 — Carrier adapters: framework, mock, Borzo** (CAR-1, CAR-3, CAR-4).
9. **L10 — Customer booking web app with branding**; **L11 — console screens for the above**; **L19 — install kit**.
10. **L13 — materials marketplace adapter**: built in the bundle fork `materials-commerce-platform-logistics`, branch `feat/logistics-platform-adapter` (2 Dec 2026): 22 unit tests, and an end-to-end contract test that passed against a running install of this platform at `a7b8de3`. Left: switch it to webhooks once L2 is configured for the marketplace. See `docs/BUNDLE.md`.
11. Tasks that wait for an account or decision: L12 driver app (Play Console), L14 Karnataka rule pack (lawyer),
    L15 SMS/WhatsApp, L16 payments, L17 Mappls, L18 Porter. Status webhooks (L2) are built but each platform's URL
    is configured only once the client confirms it with the business (owner, 2 Dec 2026).

The release 0 follow-ups (government verification, payouts, PDFs, languages) remain open below and in the PRD tables.

## Known gaps and risks

- **Zones and the vehicle catalogue have no console screens yet** (L11): admins manage them through the API.
- **No external integrations are connected.** Vahan/Sarathi, e-way bill portal, FASTag, maps, payouts, SMS and GPS devices all need accounts and credentials that only the business can obtain (see `docs/PLAN.md` §3).
- **Legal numbers are unconfirmed.** Defaults for GST (5% forward charge), TDS (1% / 2% / 20%), e-way bill (₹50,000, 200 km/day) and the cash cap (₹35,000) come from `docs/COMPLIANCE.md` and must be confirmed by a CA before real invoices are issued. All are editable in Admin → Settings.
- **Permit check covers origin and destination states only**, not states crossed in between (needs a route).
- **Detention free hours default to 12 at each end** — a placeholder; set them from your contracts in Admin → Settings.
- **TDS has no annual threshold logic**; it is applied to every settlement.
- **Driver tracking stops when the phone screen is off** (browser limitation).
- **Web app gaps:** no map (only an "open in maps" link); vehicle editing is limited to FASTag and GPS; a party's optional fields cannot be cleared once set; the critical-alert banner reads only the newest 100 open alerts.
- **Opening a POD photo or PDF in a new tab has not been tested under the production security policy** (the rest of the journey has).
- **The eligible-vehicle list shows at most 200 vehicles per type**, least recently used first.
- **The API container image is about 670 MB**, mostly the database toolkit; fine for one VM, worth trimming later.
- **No second approver for bank-detail or rate-card changes** (the TRD asks for maker–checker on these); only settlements have it today.
- **No two-factor login for staff.** Passwords, lockouts and rotating sessions only.
- **A deactivated user's current session lasts up to 15 minutes** (until the access token expires); it cannot be renewed.
- **Refresh token is kept in browser storage.** The strict Content-Security-Policy limits the risk; moving to an HttpOnly cookie is a possible hardening task.
- **Pinned older major versions** (TypeScript 5.9, NestJS 11, Prisma 6) — chosen for stability; upgrading is its own task.
- **Single VM** means a VM failure is an outage. Off-site backups are the recovery path.
- **Not load-tested.** Sizing in `docs/DEPLOY.md` is an estimate.

## Bug log

Bugs found during development, their cause, and the test that now prevents a repeat.

| # | Found | Bug | Cause | Regression test |
|---|---|---|---|---|
| 1 | Build, e2e run | Owner-drivers could not update their own trips | Owner-drivers get the SUPPLIER login role, which was not allowed to change trip status | `supply.e2e` "agency can update status on behalf of a driver"; `domain.spec` "maps roles to actors" |
| 2 | Build, e2e run | Drivers on the same mobile network would throttle each other on delivery codes and uploads | Limits were counted per IP address; mobile carriers share one address among many phones | `ratelimit.e2e` "counts logged-in users by identity" |
| 3 | Self-review | Saving one company setting reset the other fields in that group to defaults | Settings were stored by replacing the whole group | `finance.e2e` "saving one setting keeps the others in its group" |
| 4 | Self-review | Anyone who knew a staff email could lock that person out with five wrong passwords | Lockout counted per email only | `auth.e2e` "locks out an address … without locking out the real owner elsewhere" |
| 5 | Web build | Staff were shown "too many requests" after opening many pages | Session renewal was capped at 60 per 15 minutes per address; every page load renews once and an office shares one address | Limit raised to 1,500; covered by the smoke test's page loads |
| 6 | Web build | A person logging in correctly several times was locked out | Successful logins counted towards the lockout | `auth.e2e` "does not count successful logins towards the lockout" |
| 7 | Stack test | The install-to-home-screen manifest was served with the wrong content type | nginx had no type for `.webmanifest` | Checked by hand through nginx; no automated test |
| 8 | Gate | Dependency audit flagged two high-severity advisories in libraries used by the database migration tool | The tool pins old versions | Patched versions pinned in the root `package.json` `overrides`; the audit step of the gate |
| 9 | Review of L1 | A made-up but well-formed API key header gave each request its own rate-limit bucket, so rotating fake keys escaped the per-address limit | The limiter trusted the key's shape before the key was verified | `ratelimit.e2e` "counts made-up API keys by address"; per-key limit now applied after verification ("limits each verified platform key on its own") |
| 10 | Review of L1 | A platform kept reading and cancelling orders after its customer was suspended or erased | The key check looked at the key and client, not the customer | `platform.e2e` "cuts off a platform when its customer is suspended or erased"; erasure also deactivates the customer's API clients |
| 11 | Review of L1b | A quote and its order could be priced on different lanes: the quote used the service-area city, the order the address's own city text ("Bangalore", a suburb), so booking failed with `NO_RATE` or took another price | Lane rates are by city name; the order did not use the area's city | `platform.e2e` "prices an order inside the service area on the area city, as its quote" |
| 12 | Review of L1b | Two cancels of one platform order at once: the loser got `409 NOT_CANCELLABLE` | Both read the order open before either cancelled it | Covered by the re-read after a failed cancel in `PlatformOrdersService.cancel` (no concurrent test) |
| 13 | Review of L3 | An admin could set any stored image as a vehicle type's photo, which the public photo route then served: a driving licence scan, a POD photo or a driver's upload could be published, and a catalogue photo could later become a document's scan | The photo check looked only at the file's type | `cities.e2e` "serves a type photo publicly…": only an admin's own upload that belongs to nothing else; documents refuse a catalogue photo (`FILE_IN_USE`) |
| 14 | Review of L3 | The platform API's defaults disagreed: quotes and serviceability defaulted to same-city scheduled, orders to intercity, so a client that left `serviceType` out was quoted one service and booked another (another lane, `NO_RATE` or `VEHICLE_NOT_OFFERED`) | Each endpoint had its own default | `platform.e2e` "needs the service type on serviceability, quotes and orders": `serviceType` is now required from a platform |
| 15 | Review of L3 | An excluded zone drawn only as a shape kept out nothing that came with PIN codes alone (most platform requests) | Exclusions fell back to PIN codes, and a shape-only zone has none | `cities.e2e` "validates zone shapes and PIN codes": `EXCLUDED_ZONE_NEEDS_PINCODES` |
| 16 | Review of L3 | The data migration from the interim setting could fail a deploy: 1.5 transit days, or a city name in another script, gave a cast error or an empty city code | It cast and slugged without checking | Checked by hand on a copy (`lms_mig_test`) with those values: city `city-…`, 2 days, the bad prefix dropped |
| 17 | Review of L3 | A zone read that started before an edit could put the old zones back in the editing process's cache for 10 seconds | The load cached its result without checking for an edit meanwhile | Generation counter in `CitiesService.served` (no concurrent test) |
| 18 | Review of L3 | Renaming a city left its lane rates unmatched, so every same-city quote and order got `NO_RATE` | Rates match the city by name | `cities.e2e` "refuses to rename a city its lane rates are priced on" (`CITY_IN_USE`) |

## Gate history

One line per run of `npm run verify` at the end of a task.

| Date | Commit | Result | Notes |
|---|---|---|---|
| 30 Nov 2026 | after `28528c3` | PASSED, 14 of 14 steps | API: 51 unit + 62 end-to-end tests. Web: 36 unit tests + browser journey (15 steps). Audit clean. Also run by hand: full container stack with the browser journey through nginx. |
| 2 Dec 2026 | L1 (on `80d9bbf`) | PASSED, 14 of 14 steps | API: 63 unit + 86 end-to-end tests (24 new: `platform.e2e`, `ratelimit.e2e`). Web: 36 unit tests + browser journey. Audit clean. Gate run on Windows with dev databases on ports 55432/56379 and Playwright from `NODE_PATH`; smoke-step cleanup fixed for Windows. |
| 2 Dec 2026 | L1b (on `2fa25ef`) | PASSED, 14 of 14 steps | API: 6 new unit tests (`service-area.spec`) and 6 new end-to-end tests (`platform.e2e` adapter-support group). Web unchanged; browser journey passed. Audit clean. |
| 2 Dec 2026 | L1b review fixes (on `b4edaf7`) | PASSED, 14 of 14 steps | Bug log rows 11–12; 1 new end-to-end test. Materials adapter contract test rerun against this build: passed. |
| 3 Dec 2026 | L3 (on `4ca7619`) | PASSED, 14 of 14 steps | API: 85 unit tests (20 new in `zones.spec`; the 4 interim service-area tests removed) and 110 end-to-end tests (16 new in `cities.e2e`, 3 new in `platform.e2e`). Run three times: after the build, after bug 13, after the review fixes (bugs 14–18). Web unchanged apart from the order form's vehicle list; browser journey passed. Data migration checked by hand on copies with an L1b service area. Materials adapter tests and its contract test against this build: passed (26). |
