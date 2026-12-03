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
| SRC-2 | Direct assignment | Done | Staff assign directly and the driver is messaged (`notifications.e2e`). Auto-dispatch (L7) asks the driver to accept; staff assignment stays direct. |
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
| CHN-1 | Channels switched on or off in admin | Partial | `platform.e2e` "refuses orders while the API channel is closed", "marks staff orders as console orders and can be switched off"; `channels.spec`. Console, API and booking (L5) work; the upload switch exists but that channel is not built yet (CHN-7). No admin screen yet (L11). |
| CHN-2 | Channel, platform and external reference on every order; idempotent create | Done | `platform.e2e` "returns the same order when a request is repeated", "refuses a different order that reuses a reference", "creates exactly one order when the same request arrives twice at once" |
| CHN-3 | Platform API with per-client hashed keys | Done | `platform.e2e` clients-and-keys and authentication groups (11 tests); `docs/PLATFORM_API.md`. No admin screen yet (L11). |
| CHN-5 | Per-channel rules | Partial | Pricing part done (L4): `channelPricing` setting per channel, rate card, fare engine, or rate card then fare engine; intercity always on the rate card (`channels.spec`, `fares.e2e` "follows the channel rule…"). The booking channel books same-city service types only, on its own quotes, in cash (L5, `booking.e2e`). Per-channel lists of vehicle types and payment modes are not built: no channel needs them yet. No admin screen (L11). |
| CHN-3c | Materials marketplace connected (task L13) | Done (in the fork) | `materials-commerce-platform-logistics` `logistics-platform.test.ts` (26) and `logistics-platform.contract.test.ts` (live run, 2 Dec 2026), and `scripts/smoke-logistics-platform.ts`: a marketplace order on the running materials stack quoted, booked, driven by an owner-driver with a POD photo and delivered by poll on this API (2 Dec 2026, 8/8 steps). Polling until webhooks (L2). |
| CHN-3b | What a marketplace adapter needs (task L1b): serviceability and quotes by PIN code, status events, proof of delivery, safe repeated cancel | Done | `platform.e2e` "adapter support" group (6 tests); `service-area.spec`; `docs/PLATFORM_API.md`. Serviceability and quotes now answer from cities and zones (L3). |
| SVC-1 | Service type on each order, enabled per install | Partial | `platform.e2e` "refuses a service type the install does not sell"; `channels.spec`. The type is recorded and gated, and same-city orders are checked against zones (L3); fares and dispatch are L4–L8. |
| SVC-2 | Cities and serviceable zones; same-city orders outside them refused with a clear message (task L3) | Done | `zones.spec` (20: shapes, holes, PIN codes, excluded zones, cross-city, overlap); `cities.e2e` "cities and zones" and "same-city orders" groups; `platform.e2e` serviceability and quote tests. Zones are shapes and/or PIN codes; PostGIS deferred (TRD 16.5). The console has no zone screens yet (L11): admins use the API. |
| SVC-3 | Vehicle catalogue: types, payload, body size, photo, service types (task L3) | Done | `cities.e2e` "vehicle catalogue" group: add, filter by service type, withdraw, refuse orders and quotes on a type not offered, public photo. Console catalogue screen is L11. |
| FARE-1 | Fare rules per city and vehicle type, effective-dated (task L4) | Done | `fares.spec` (lines, minimum, night window across midnight, rounding, totals); `fares.e2e` "fare rules" and "prices from the rule in force at the pickup time…". Rules are per city × vehicle type × same-city service type; ended, never edited. Tolls stay a trip charge at actuals. No console screen (L11). |
| FARE-2 | Quote with lines and expiry; booking inside the expiry keeps the price; waiting and tolls at trip end (task L4) | Done | `fares.e2e` "quotes a platform trip line by line…", "refuses a quote that was used, has expired…", "books exactly one order when two use the same quote at once", "charges waiting beyond the free minutes once…". Distance and time are estimates until a routing provider (L17), and quotes say so. |
| FARE-3 | Contract customers keep rate cards; the channel rule picks the pricing (task L4) | Done | as CHN-5 |
| FARE-4 | Driver earning rule per vehicle type; commission recorded and settled (task L4) | Done | `fares.spec` driverEarning; `fares.e2e` "pays the driver from the earning rule when staff leave the hire price empty": share or fixed plus per km fills the hire price, the trip records the rule, P&L margin is the commission, settlement posts the hire cost as before. |
| TAX-1 | Tax mode per service type, fixed on the order; invoices follow it (task L4) | Done | `tax.spec`; `tax.e2e` "fixes the mode on the order when it is created…": GTA (customer's reverse or forward charge, 5% or 18%), delivery service 5% forward, exempt hire. Only GTA orders get a consignment note. Customers without a GSTIN take their own setting, `taxModesUnregistered` (`channels.spec`, `tax.spec`, `booking.e2e` "taxes customers without a GSTIN by their own setting…"), at the pickup state as the place of supply. Cancellation fees (FARE-5, P1) will take the order's mode when built. ⚠ The CA must confirm each client's choice. |
| BKG-1 | Customer accounts by mobile OTP; staff link business customers' logins (task L5) | Done | `booking.e2e` "signing in" group: new number becomes an individual customer once the terms are accepted (consent kept), sign-in again, partner numbers refused with an SMS to their owner, partner and booking codes kept apart, customer tokens refused on every non-booking route; "lets staff give a company customer booking logins…". API in `docs/BOOKING_API.md`; the app is L10. |
| BKG-2 | Book: quote, then book on it (task L5) | Done | `booking.e2e` "quotes with the GST to pay, books on the quote in cash…": same-city only, outside zones refused, no distance from the app, the trip copied from the quote, quote used once, others' and console quotes refused, channel switch. |
| BKG-5 | Booking history and receipt (task L5) | Done | `booking.e2e` "shows a customer only their own bookings…" and the cash-order tests (provisional receipt, then the tax invoice with the cash paid). No PDF yet (release 0 gap). |
| BKG-6 | Cancel a booking (task L5) | Partial | Free while no vehicle is assigned; after that the customer is asked to call (`booking.e2e`). Cancellation fees are FARE-5 (P1). |
| PAY-1 | Cash orders and driver cash-in-hand (task L5) | Done | `domain.spec` "nets the cash a driver holds…" and the random settlement identity with cash; `booking.e2e` "cash orders" group: amount to collect, collection once and no more than due, netting at approval, invoice raised as paid, part-cash invoice, deposits never above what is held, cash limit refusing new cash orders, and approval racing two deposits (checked to fail without the deposit lock). |
| DSP-1 | Drivers go online and offline; the latest position of every online driver in fast storage (task L6) | Done | `presence.e2e` (10 tests): online only with an own or agency vehicle inside a served city, one open spell per driver and per vehicle (three at once leave one), a vehicle on another driver's trip refused; nearest free drivers by vehicle type with stale, busy (driver or vehicle) and other types left out, widening past unusable nearest drivers; the sweep for silent drivers and for spells Redis lost; vehicle switches, stray geo entries, and pings racing offline (each checked to fail without its fix); trip tracking only for the trip's vehicle and from an hour before pickup, a point at most every 30 s; offline by staff, suspension (also racing going online), agency suspension and erasure; history in the data export; settings cross-check. API in `docs/DRIVER_API.md`. The background-location app is L12; the web driver view has no presence screen yet. |
| DSP-2 | Auto-dispatch: nearest free compliant driver of the right type, one offer at a time with a timeout, next on decline or timeout, radius steps, fallback (task L7) | Done | `dispatch.e2e` (13 tests): offer to the nearest driver with the earning only (no customer price, names or numbers), the next driver at once on a decline with the radius widened, a timeout, the search time running out to staff (`FAILED`, order still open), staff restart and stop; drivers skipped when the compliance gate, the cash limit or another open offer would stop them; paging past any number of unusable nearer drivers; offers on the real clock after a late pass; several passes at once giving one offer per driver; one failing order not holding up the rest; a search again when the trip is cancelled. Each of the last group checked to fail without its fix. Distance is straight-line until a routing provider (L17); rating and acceptance rate are P1. |
| DSP-3 | Dispatch policy in admin (tasks L7, L9) | Partial | Settings `dispatch`: automatic per same-city service type (off by default), lead time, radius steps, offer timeout, maximum offers, search time, retry wait (`channels.spec`, `dispatch.e2e`); carrier fallback, carriers only (`driversFirst` off), preferred carrier and a minimum margin (`carriers.e2e` "dispatch policy" group, 5 tests). No console screen (L11). |
| CAR-1 | Carrier adapter interface, enabled and configured per install; the test carrier refused in production (task L9) | Done | `carriers.e2e` "accounts" (credentials masked in lists and the audit log, PAN required to switch on), "the carrier's updates" (signed callbacks applied once, unknown and switched-off carriers answer like a bad signature, a lost callback caught up by asking, polling stopped once the trip is past the carrier's part); `carriers.spec` production refusal for setup, booking and callbacks. `docs/CARRIERS.md`. |
| CAR-2 | Adapters: Borzo (task L9) | Partial | `BorzoCarrier` built against Borzo's published Business API 1.6 and tested against a fake server (`carriers.spec`, 11 tests: requests, money read exactly, refusal versus failure, status mapping, both signature encodings, a past pickup time left out). **Not yet run against a live Borzo test account** (needs the business's account); ⚠ items to confirm are listed in `docs/CARRIERS.md`. Porter is L18. |
| CAR-3 | Carrier booking stored against the order with reference, cost and status events; cost is the hire price (task L9) | Done | `carriers.e2e` "books an open order…" (carrier as supplier, its price as hire, no vehicle or driver), "walks the trip forward… then bills and pays as usual" (settlement with TDS at the PAN rate, invoice, P&L), "books once when two people book the same order at the same moment". |
| CAR-4 | Staff hand any open order to a carrier; policy can do it automatically (task L9) | Partial | `carriers.e2e`: quotes with margin, booking, refusals reopening the order with an alert when unclear, cancel with the carrier first, admin force cancel with a `CARRIER_NOT_TOLD` alert, carrier cancels before and after pickup, automatic booking that stops at an unclear answer. No console screens (L11). |
| DSP-4 | Driver accepts or declines; accepting is atomic (task L7) | Done | `dispatch.e2e` "accepting is atomic": three taps make one trip; a driver accepting while staff assign another vehicle makes one trip either way (the loser's offer fails with the reason, and the search ends); accepting and expiring never both happen. Late, withdrawn and declined offers answer `OFFER_CLOSED` (checked to fail without the guarded update). The trip is made through the compliance gate in the same transaction, priced by the offer's earning rule. Another driver's or an agency login's attempt answers 404. |
| DSP-5 | Live updates pushed to the console, the driver app and the customer without polling (task L8) | Done | `stream.e2e` (7 tests), Server-Sent Events: staff get driver positions (filtered by city), drivers going online and offline, searches and trip status; a driver gets only their own offers and trips (no customer price, other drivers hear nothing, an owner-driver hears each change once); a customer gets their own orders' status and vehicle position without internal ids (another customer hears nothing); a tracking link gets status and position only. One-time tickets, roles taken from the record (a demoted login is refused), streams ended within a minute when the login is deactivated, the account suspended, the booking login removed or the trip cancelled; five streams per login. Each guard checked to fail without its fix. `docs/DRIVER_API.md`, `docs/BOOKING_API.md`. The apps that listen are L10–L12. |
| BKG-4 | Live tracking with driver, vehicle and ETA; share the link (task L8 for the live part) | Partial | Status and vehicle position stream to the booking login and to the public tracking link (`stream.e2e`); the order shows the driver's name and vehicle number (L5). Not built: the driver's photo, an ETA (needs routing, L17) and the app (L10). Masked calling is P1 (L15). |
| TAX-2 | TDS thresholds and section numbers (task L4) | Done | `domain.spec` "TDS thresholds" (8 tests); `tax.e2e` "takes none up to ₹30,000 a payment, catches up the year…" (including two approvals at once; checked to fail without the lock) and "names the no-PAN and declaration sections…". Fixed at approval; ⚠ section numbers and thresholds are settings to confirm with a CA. |

Everything marked P1 or P2 in the PRD is **Not started** unless listed above.

## Next up

Release 1 (Bengaluru same-city pilot) is planned in `docs/PLAN.md` §0.1; the requirements are PRD 0.3 sections
5.14–5.22 plus the rows marked "(0.3)" (added 3 Dec 2026 after comparing similar products and reviewing consumer,
gig-worker and carriage rules; sources in `docs/COMPLIANCE.md` §0.5a). In this order; each is one task for the
ship-task skill (owner, 3 Dec 2026):

1. **L15 — SMS, WhatsApp and push**, against a test provider first (CTL-3); then **L15b — masked calling** against a
   test voice provider (CTL-5).
2. **L20 — Languages**: English, Hindi, Kannada (CTL-7, CMP-7).
3. **L21 — Trip safeguards**: pickup code, refusing arrival check, preset messages, failed delivery, drop change
   (TRP-11 to TRP-15).
4. **L22 — Booking rules**: cancellation fee with the matching operator-cancel credit, duplicate guard, restricted
   goods, declared value and liability cap, consumer-rule details (FARE-5, FARE-8, BKG-6, BKG-9 to BKG-12).
5. **L23 — Customer help desk and damage claims** (CTL-6, SAF-6).
6. **L24 — Karnataka gig-worker duties** (GIG-2), with placeholder wording until the lawyer confirms it.
7. **L11 — console screens** for all of the above, **L10 — customer booking web app**, **L19 — install kit**.
8. **L16 payments, L17 Mappls, L18 Porter** against test providers; then **L25 queued next job** and **L26 demo mode**.
9. **L13 — materials marketplace adapter**: built in the bundle fork `materials-commerce-platform-logistics`, branch
   `feat/logistics-platform-adapter` (2 Dec 2026). Left: switch it to webhooks once L2 is configured. See `docs/BUNDLE.md`.
10. Waiting for an account or decision: **L2** status webhooks (on hold until the client confirms them with the
    businesses, owner, 2 Dec 2026; platforms poll meanwhile), **L12** driver app (Play Console), **L14** Karnataka rule
    pack (lawyer), and the live checks of Borzo and the other providers.

The release 0 follow-ups (government verification, payouts, PDFs, languages) remain open below and in the PRD tables.

## Known gaps and risks

- **Zones and the vehicle catalogue have no console screens yet** (L11): admins manage them through the API.
- **Carriers have no console screens yet** (L11), and the Borzo adapter has not been run against a live Borzo account;
  the items to confirm are in `docs/CARRIERS.md`. Carrier proof-of-delivery links are kept as links and may expire on
  the carrier's side. A crash between a driver search failing and the carrier fallback starting leaves the order open
  with no alert. If staff cancel just as the courier picks up, the carrier may refuse and staff resolve it by hand.
  ⚠ Accounting for a prepaid carrier wallet and the TDS and GST treatment of carrier charges are for the CA.
- **No external integrations are connected.** Vahan/Sarathi, e-way bill portal, FASTag, maps, payouts, SMS and GPS devices all need accounts and credentials that only the business can obtain (see `docs/PLAN.md` §3).
- **Legal numbers are unconfirmed.** Defaults for GST (5% forward charge), TDS (1% / 2% / 20%), e-way bill (₹50,000, 200 km/day) and the cash cap (₹35,000) come from `docs/COMPLIANCE.md` and must be confirmed by a CA before real invoices are issued. All are editable in Admin → Settings.
- **Permit check covers origin and destination states only**, not states crossed in between (needs a route).
- **Detention free hours default to 12 at each end** — a placeholder; set them from your contracts in Admin → Settings.
- **No console screens for fare rules, earning rules, tax modes or channel pricing yet** (L11): admins use the API
  and settings.
- **Fares use estimated distance and time** (straight line × 1.3, average city speed) until a routing provider is
  connected (L17); quotes are marked `estimated`. A request with only PIN codes cannot be priced by a fare
  (`DISTANCE_REQUIRED`); the materials adapter sends only PIN codes, so it needs rate-card pricing on the API channel
  (the default) or coordinates added to it.
- **GST for customers without a GSTIN is a setting the CA must choose** (`taxModesUnregistered`, per service type;
  GTA by default, like registered customers), at the pickup state as the place of supply. Booking-app individuals are
  forward charge; staff set the charge on other unregistered customers (some, such as a body corporate, pay GTA tax
  under reverse charge). ⚠ Whether GTA services to unregistered individuals are taxable is for the CA; set `EXEMPT` if not.
- **A GPS position is placed only in zones drawn as shapes.** A city whose zones are PIN codes only cannot take
  drivers online (`NOT_IN_SERVICE_AREA`) until geocoding comes with the maps adapter (L17); draw at least one shape.
- **A vehicle suspended while its driver is online stays online** until the driver goes offline; dispatch (L7) must
  check the vehicle's status and compliance before offering, as manual assignment already does.
- **Live updates are hints, sent at most once and best effort.** A message lost while a client reconnects is not sent
  again: apps reload on `ready` (every connection) and on each event, and should also reload when they come back to
  the foreground. Trip status reaches streams within about a second (each API replica reads committed status changes
  from the database every second; the outbox, L2, can replace this).
- **Revoked access ends an open stream within a minute**, not at once (each stream re-checks its login or link every
  minute); a signed-in stream also ends after 30 minutes and the app reconnects with a new ticket.
- **Auto-dispatch checks each candidate's documents one by one** (about six queries a driver, at most 60 drivers a
  pass); fine for a city pilot, to be batched before many cities run on one install.
- **Live positions assume one Redis instance** (the scripts build the geo keys themselves); a Redis cluster would need
  hash tags first (TRD 16.8).
- **Booking customers see the driver's name and vehicle number, not the phone number.** Masked calling comes with
  SMS/voice (L15).
- **A booking login moved to a company keeps its old account for up to 15 minutes** (until its access token expires).
- **Booking addresses are free text**, not checked against the quoted map points; the price and the trip come from
  the points. Drivers should navigate by the points (the app, L10/L12, must show them).
- **Cash over what is due is refused, and a later tax-rate change could leave cash above the invoice**; the
  difference would stay as a customer credit on the receivable account, with no refund flow.
- **TDS on a draft settlement can change at approval**, when it is fixed against the payee's year so far; the
  approver sees the final figures in the approved settlement.
- **TDS catch-up uses settlements only.** Payments to the same payee outside settlements (none today) would not count
  towards the year.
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
| 19 | Review of L4 | A platform could quote with a past `pickupAt`, get the superseded (cheaper) fare or rate, and book it for tomorrow | The quote did not keep its pickup time, and the order was not held to it | `fares.e2e` "refuses a quote that was used…": `PICKUP_IN_PAST`, and `QUOTE_MISMATCH` on `reportingAt` more than the tolerance (2 h) from the quoted time |
| 20 | Review of L4 | Drivers and suppliers could read the customer's fare lines on `GET /trips/:id`, which add up to the customer price | The trip view removed only the price field from the order | `fares.e2e` "pays the driver from the earning rule…": the driver's view has no `pricePaise`, `fareLines`, `pricing`, `fareRuleId` or `quoteId` |
| 21 | Review of L4 | A client could send real coordinates with `distanceKm: 1` and pay only the base fare; a per-km driver was paid on the same 1 km | A sent distance was trusted ahead of the coordinates | `fares.e2e` "refuses a distance shorter than the straight line…" (`DISTANCE_TOO_SHORT`, quotes and orders) |
| 22 | Review of L4 | Waiting could be charged twice: once from the fare rule and once by hand | `WAITING` was also a manual charge kind | `fares.e2e` "charges waiting beyond the free minutes once…": a manual `WAITING` charge is refused (400) |
| 23 | Review of L4 | An intercity platform quote could never be booked (`QUOTE_MISMATCH` on the city every time) | Platform quotes are placed by city zones; intercity orders are not | `fares.e2e` "quotes only same-city trips to a platform…" (`SAME_CITY_ONLY`); the same test covers `PRICE_TOO_LARGE` on a quote (was a server error), and the console quote now respects the console channel switch |
| 24 | Review of L5 | Cash could be recorded at pickup, where the trip can still be cancelled; the reassigned trip's driver collected again and the first payment was stranded | Collection opened at `AT_PICKUP` | `booking.e2e` "has the driver collect the invoice amount…": refused at `AT_PICKUP` (`TRIP_NOT_COLLECTABLE`), allowed from `LOADED` |
| 25 | Review of L5 | An agency could read the customer's price (the amount its driver is to collect), and responses carried internal ids | Cash views let the trip's supplier in and returned the whole row | `booking.e2e` "shows the amount to collect to the driver, not to the driver's agency"; collection responses are amount and time only |
| 26 | Review of L5 | Anyone could tell whether a number had any login (staff and drivers included) from the booking sign-in | `TERMS_REQUIRED` was answered before the code was checked, only for unknown numbers | `booking.e2e` "keeps partner and booking logins apart": a wrong code is 401 for unknown, partner and customer numbers alike |
| 27 | Review of L5 | A booking login staff removed from a company could keep booking on its account until its access token ran out | Booking routes trusted the account in the token | `booking.e2e` "lets staff give a company customer booking logins…": a removed login gets 401 at once |
| 29 | Review of L6 | A ping arriving while the driver went offline (or the sweep, staff or a suspension took them offline) put them back in the geo set, where nothing removed them; with a later vehicle change, dispatch searches for the old type found them | The ping read the live entry and wrote in a separate step; searches did not check the vehicle type | `presence.e2e` "keeps the geo sets right…": pings racing offline, a stray entry under the old type (each checked to fail without its fix). Redis now changes only through atomic scripts, a ping writes only while its spell is the live one, and searches drop entries that disagree with the live record. |
| 30 | Review of L6 | A suspension or a staff offline racing the app's reconnect could leave a suspended driver online and dispatchable, with no open spell, so a second driver could also take the vehicle | Going online wrote Redis after its transaction, outside the lock, and checked the status before taking the lock | `presence.e2e` "takes a driver offline when … suspended…": suspension racing going online. Status is read and Redis written under the driver's lock; offline takes the same lock; the sweep closes live entries on closed spells. |
| 31 | Review of L6 | Nearest-driver search could answer "none" while free drivers were within the radius | It looked at three times the wanted number of entries, before leaving out stale and busy drivers | `presence.e2e` "looks past the nearest drivers when they cannot take work" (checked to fail without the widening); busy drivers also leave the geo set. |
| 32 | Review of L6 | A driver could go online in an agency vehicle already on a trip with another driver, be offered work for it, and that trip took the wrong driver's positions | Busy checks looked at the driver only | `presence.e2e` "keeps a vehicle on a trip with its trip driver" and the tracking test's other-vehicle case |
| 33 | Review of L6 | A trip assigned for tomorrow showed the owner-driver's position today on the public tracking link (home, errands) | Every ping during `ASSIGNED` fed the trip tracking | `presence.e2e` "feeds the trip tracking only … once the trip is close" (checked to fail without the window): from one hour before pickup. |
| 34 | Review of L6 | Suspending an agency left its drivers online in its vehicles | Only the suspended party itself was taken offline | `presence.e2e` suspension test: the agency's driver goes offline and is refused (`OWNER_INACTIVE`) |
| 35 | Review of L6 | A ping interval longer than the timeout could be saved, sweeping every driver offline between pings | Each setting was checked alone | `channels.spec` group check; `presence.e2e` "refuses a ping interval the timeout cannot cover" |
| 36 | Review of L6 | Coordinates sent as text passed validation and failed in the database with a 500; a 10-second ping filled the 2000-point track view in under six hours | Missing number check; a point stored per ping | `presence.e2e` text coordinates refused; track points at most every 30 s |
| 37 | Review of L7 | A search could never reach past the nearest 20 free drivers: if they all held other offers or failed the order's checks, widening the radius fetched the same 20, and the order went to staff with free drivers further out | Drivers were left out after the nearest-driver search, not before | `dispatch.e2e` "looks past drivers it cannot use…" (checked to fail without the fix): the search leaves out drivers already asked or holding an offer before it limits, and pages on while every driver fetched fails the checks. |
| 38 | Review of L7 | Under load, offers could be created already expired, never seen by any driver, and still count against the search | Offers were timed from the start of the engine's pass | `dispatch.e2e` "times offers from the real clock…" (checked to fail without the fix) |
| 39 | Review of L7 | Two searches could deadlock on drivers' offer locks, and a decline that went through could answer 500 | The per-driver lock was waited for and held while skipping; the next search ran inside the decline's request | Try-locks (a busy driver is skipped); the next search after a decline, a failed accept or a staff start never fails the request. `dispatch.e2e` "gives each driver one offer when several passes run at once…" |
| 40 | Review of L7 | One order that kept failing stopped the whole engine | No per-order error handling; the failed order stayed first in line | `dispatch.e2e` "…one failing order does not hold up the rest" (checked to fail without the fix): it is logged and looked at again after the retry wait. |
| 41 | Review of L7 | Each search held an order lock and a database connection while it fetched and checked up to 120 candidates through other services | All the work ran inside one transaction | Candidates are found and checked first; the locked step only re-checks the search and the driver and writes the offer. |
| 42 | Review of L7 | An order whose dispatched trip was cancelled was never searched again, and staff saw it as assigned | A search was started only for orders without one | `dispatch.e2e` "searches again when the trip a driver took is cancelled" (checked to fail without the fix) |
| 43 | Review of L7 | An agency driver's data export showed what the agency is paid; auto-dispatched trips lost the earning rule that priced them; staff could start a city search for an intercity order | The export copied every offer field; the hire price was passed without its rule; no service-type check | `dispatch.e2e` agency export, `trip.earningRuleId`, `SAME_CITY_ONLY` |
| 44 | Review of L8 | Drivers and offices behind one mobile-carrier or office address would have been locked out of live updates: 60 stream opens per 10 minutes per address, and open streams counted against nginx's 200 connections per address for the whole site | Per-address limits written as if each address were one person | Opening needs a ticket, which is limited per login, so the per-address limits are only a flood backstop (600 opens a minute; 300 tracking-link opens); streams have their own nginx connection limit (2,000 per address) and a larger burst for reconnects after a restart. nginx config checked with `nginx -t`. |
| 45 | Review of L8 | A stream outlived revoked access for up to 30 minutes: a removed booking login kept seeing the customer's orders and vehicle, a suspended driver their offers, a deactivated staff login every driver's position, a cancelled trip's link its updates | Access was checked only when the stream opened | Each stream re-checks its login (active, same role and account, account not suspended) or link (not expired; cancelling expires it) every minute. `stream.e2e` "ends a stream when its login, account or link stops being allowed" (checked to fail without the re-check and without the link check). |
| 46 | Review of L8 | A login demoted to a role with no live updates could still get a ticket while its old token lasted | The role was taken from the token | The role on record decides. `stream.e2e` (checked to fail without the fix). |
| 47 | Review of L8 | A client that stopped reading could fill the server's memory; a failure to listen after the answer had started left counters held and a broken response; a client leaving while the stream was getting ready left a listener behind; each failed Redis subscribe left a connection reconnecting forever | Headers were sent before listening; writes ignored what was waiting; the failed connection was not closed | Listen first, then answer (a failure is a plain `503 BUSY` with everything released); a client leaving meanwhile is noticed; a stream with over 1 MB waiting is cut off; a failed subscriber is disconnected. Not covered by a test (needs fault injection). |
| 48 | Review of L8 | Trip status changes could be missed: a writer's clock a little off, a transaction committing late, more than 1,000 changes at once, or the reader restarting while a read ran | The window was measured on the API's clock, the read stopped at 1,000 rows, and the reader stopped and restarted with the streams | The window (two minutes) is measured on the database's clock, reads page through, and the reader starts with the first stream, stays running and is ready before the stream says `ready`. |
| 49 | Review of L8 | An owner-driver heard of each trip status change twice | They are the trip's driver and its supplier | Each account is told once. `stream.e2e` (checked to fail without the fix). |
| 50 | Review of L8 | A refused accept on an offer that had just expired told the driver it failed and staff that the search was running | The message was sent whether or not the offer changed | Sent only when the offer was still open. |
| 51 | Review of L9 | A carrier could be switched on without a PAN, so its settlements would withhold TDS at the no-PAN rate (20%) | The carrier's supplier record was created without asking for one | `PAN_REQUIRED`; `carriers.e2e` "accounts" and the settlement's TDS reason (checked to fail without the fix) |
| 52 | Review of L9 | The automatic booking moved on to the next carrier after one that did not answer clearly, which could send two couriers | Every failure was treated as a refusal | Stops at `CARRIER_UNAVAILABLE`; `carriers.e2e` "automatic booking" (checked to fail without the fix) |
| 53 | Review of L9 | The fallback could book a carrier at a loss | Quotes were not compared with the order's price | Setting `carrierMinMarginPaise` (default 0); `carriers.e2e` "books no carrier below the minimum margin" (checked to fail without the fix) |
| 54 | Review of L9 | A carrier cancelling after pickup left the booking live and polled forever; a delivered update did not close the booking when the trip was already ahead; finished trips kept being polled | The booking was closed only on the trip's own path | Cancelled and delivered close the booking whatever the trip's state; only trips still with the carrier are polled. `carriers.e2e` (each checked to fail without the fix) |
| 55 | Review of L9 | Staff had no way to cancel a booking the carrier refused to cancel or could not be reached about | Cancelling required the carrier's agreement | Admin `force`, with a `CARRIER_NOT_TOLD` alert; `carriers.e2e` (checked to fail without the fix) |
| 56 | Review of L9 | The callback address told an outsider which carriers are set up (404 for unknown, 401 for a bad signature) | Different answers per case | All answer 401 `BAD_SIGNATURE`; `carriers.e2e` (checked to fail without the fix) |
| 57 | Review of L9 | One carrier's unexpected error failed every carrier's quote; the dispatch engine waited for carrier calls (up to 15 s each) inside its two-second pass | Unexpected errors were rethrown; the fallback was awaited in the pass | Each quote keeps its own error; the fallback runs beside the engine, one per order at a time. |
| 58 | Review of L9 | Borzo was sent a pickup time already past for orders handed over after a long search; customers were told "on its way" when a carrier's update jumped straight to delivered | The planned time was always sent; the notice followed every step walked | Past or imminent pickup times are left out (`carriers.spec`, checked to fail without the fix); the notice goes only when the trip stops in transit or at drop. |
| 59 | Gate run for L9 (21:30 IST) | Two quote tests in `fares.e2e` failed every evening from about 21:30 to 22:00 (and around 05:30 to 06:00) | They quoted for now and booked for now plus 30 minutes, which crossed into the night fare window, so the booking was rightly refused as differing from its quote | Both tests quote and book for tomorrow 11:00; passed when run at 21:33 |
| 28 | Review of L5 | Per-number code limits could be escaped by writing the number differently (`+91 …`, `0…`), letting someone flood a phone with SMS | The limit counted the raw text | `auth.e2e` "counts a number the same however it is written…" (applies to the partner and booking sign-ins) |

## Gate history

One line per run of `npm run verify` at the end of a task.

| Date | Commit | Result | Notes |
|---|---|---|---|
| 30 Nov 2026 | after `28528c3` | PASSED, 14 of 14 steps | API: 51 unit + 62 end-to-end tests. Web: 36 unit tests + browser journey (15 steps). Audit clean. Also run by hand: full container stack with the browser journey through nginx. |
| 2 Dec 2026 | L1 (on `80d9bbf`) | PASSED, 14 of 14 steps | API: 63 unit + 86 end-to-end tests (24 new: `platform.e2e`, `ratelimit.e2e`). Web: 36 unit tests + browser journey. Audit clean. Gate run on Windows with dev databases on ports 55432/56379 and Playwright from `NODE_PATH`; smoke-step cleanup fixed for Windows. |
| 2 Dec 2026 | L1b (on `2fa25ef`) | PASSED, 14 of 14 steps | API: 6 new unit tests (`service-area.spec`) and 6 new end-to-end tests (`platform.e2e` adapter-support group). Web unchanged; browser journey passed. Audit clean. |
| 2 Dec 2026 | L1b review fixes (on `b4edaf7`) | PASSED, 14 of 14 steps | Bug log rows 11–12; 1 new end-to-end test. Materials adapter contract test rerun against this build: passed. |
| 3 Dec 2026 | L3 (on `4ca7619`) | PASSED, 14 of 14 steps | API: 85 unit tests (20 new in `zones.spec`; the 4 interim service-area tests removed) and 110 end-to-end tests (16 new in `cities.e2e`, 3 new in `platform.e2e`). Run three times: after the build, after bug 13, after the review fixes (bugs 14–18). Web unchanged apart from the order form's vehicle list; browser journey passed. Data migration checked by hand on copies with an L1b service area. Materials adapter tests and its contract test against this build: passed (26). |
| 3 Dec 2026 | GST for customers without a GSTIN (on `4fc683a`) | PASSED, 14 of 14 steps | API: 124 unit tests (2 new in `channels.spec` and `tax.spec`) and 142 end-to-end tests (1 new in `booking.e2e`). Run twice: the first version forced forward charge on every unregistered customer; self-review found that some unregistered recipients (a body corporate, a factory, a firm) pay GTA tax under reverse charge, so the charge set on the customer is kept. |
| 3 Dec 2026 | L5 (on `5d22bfa`) | PASSED, 14 of 14 steps | API: 122 unit tests (2 new: cash netting in `domain.spec`, invoice tax from settings in `tax.spec`; settlement identity now includes cash) and 141 end-to-end tests (14 new in `booking.e2e`, 1 in `auth.e2e`). Run twice: after the build, and after the review fixes (bugs 24–28). The driver cash lock on deposits checked by removing it: the race test then fails. Web unchanged; browser journey passed. |
| 3 Dec 2026 | L4 (on `83cb14a`) | PASSED, 14 of 14 steps | API: 120 unit tests (35 new: `fares.spec`, `tax.spec`, TDS thresholds in `domain.spec`, channel pricing and setting values in `channels.spec`) and 126 end-to-end tests (12 new in `fares.e2e`, 4 in `tax.e2e`; `finance.e2e` recoverable-balance test updated: ₹14,000 is now under the TDS threshold). Run twice: after the build, and after the review fixes (bugs 19–23). The TDS approval lock checked by removing it: the concurrent-approval test then fails. Web: exempt invoices labelled; browser journey passed. |
| 3 Dec 2026 | L6 (on `3504c5f`) | PASSED, 14 of 14 steps | API: 125 unit tests (1 new in `zones.spec`; the settings group check added to `channels.spec`) and 152 end-to-end tests (10 new in `presence.e2e`). Run twice: the independent review found 8 defects (bug log 29–36: Redis and database drifting apart under races, a search returning too few drivers, busy vehicles, tracking privacy before a trip, agency suspension, settings and input checks); each fix has a test, and the race, stray-entry, widening, privacy-window and spell-lock tests were checked to fail without their fixes. |
| 3 Dec 2026 | L7 (on `68148f8`) | PASSED, 14 of 14 steps | API: 125 unit tests (the dispatch settings check added to `channels.spec`) and 165 end-to-end tests (13 new in `dispatch.e2e`). Run twice: the independent review found 9 defects (bug log 37–43: the search stuck behind the nearest 20 drivers, offers born expired under load, a possible deadlock between searches, one failing order stopping the engine, locks held through candidate checks, reopened orders not searched, agency pay in an export, the earning rule lost, intercity searches); each has a test, and the guarded accept, one-offer-per-driver, compliance skip, radius widening, exclusion, real-clock, per-order isolation and reopen tests were checked to fail without their fixes. |
| 3 Dec 2026 | L8 (on `fd19df3`) | PASSED, 14 of 14 steps | API: 125 unit tests and 172 end-to-end tests (7 new in `stream.e2e`). Run twice: the independent review found 13 issues, 7 of them defects (bug log 44–50: per-address limits that would lock out phones behind one carrier address, streams outliving revoked access, the role taken from the token, slow readers and listen failures, missed status changes, double messages to owner-drivers, a wrong message on a refused accept); the rest were test gaps, now covered. Guards mutation-checked. nginx config checked with `nginx -t` on the real site template. |
| 3 Dec 2026 | L9 (on `bce4008`) | PASSED, 14 of 14 steps | API: 140 unit tests (15 new in `carriers.spec`: Borzo against a fake server, the test carrier refused in production) and 191 end-to-end tests (19 new in `carriers.e2e`). Run three times: after the build, after the review fixes (bug log 51–58), and after fixing two quote tests that failed every evening (bug 59). Twelve guards checked by mutation, all caught (the poll filter only after a test was added for it). One earlier run froze in the end-to-end step and left processes holding the database toolkit's engine file; they were stopped before the passing run. Borzo not yet run against a live account. |
