# Technical Requirements Document — Logistics Management Platform

| | |
|---|---|
| Version | 0.3 |
| Date | 2 Dec 2026 |
| Change | 0.3: section 16, the platform design for PRD 0.2 (one install per client, order channels, dispatch, carriers, Bengaluru first). 0.2: hosting changed to a self-managed VM; section 15 records what the first build actually uses |
| Related | [PRD](PRD.md) · [Compliance](COMPLIANCE.md) · [Plan](PLAN.md) |

## 1. Goals and constraints

- Deliver PRD release 1 (intercity FTL goods) with a small team in about three months,
  without closing the door on part-load and passenger lines later.
- Drivers are on low-end Android phones with unreliable data. The app must work
  offline and never lose a document or a POD.
- Money and compliance records must be exact and auditable.
- Rules and tax rates change often, so they live in data, not in code.
- All production data stays in India.
- It runs on **one VM that we manage ourselves**, with Docker Compose — no managed cloud services required.

## 2. Architecture

A **modular monolith** for the core, with two things split out because they scale and
fail differently: telemetry ingestion and background jobs. One codebase, one
deployment for the API, clear module boundaries so a module can be extracted later
if it needs to be.

```
 Driver app (Android)   Ops console (web)   Supplier portal   Customer portal / tracking link
        |                      |                   |                      |
        +----------------------+---------+---------+----------------------+
                                         |
                                  API gateway (HTTPS, auth, rate limits)
                                         |
        +--------------------------------+--------------------------------+
        |                        Core API (modular monolith)              |
        |  identity · supply · customers · orders · sourcing · trips      |
        |  documents · compliance rules · finance ledger · notifications  |
        +----+----------------------+---------------------+---------------+
             |                      |                     |
        PostgreSQL + PostGIS     Redis               Object storage
        (system of record)   (cache, queues,        (documents, photos,
                              live positions)         PDFs)
             ^                      ^
             |                      |
        Job workers  <------  Queue  <------  Telemetry ingest service
        (verification, alerts,                 (GPS vendor webhooks, device
         settlements, reports,                  TCP/MQTT, app location batches)
         integrations)
             |
        External: ULIP · e-way bill GSP · KYC provider · maps · payouts ·
                  FASTag · fuel cards · WhatsApp/SMS/IVR · accounting
```

Why not microservices: the team is small, the domain is still being discovered, and
almost every operation (assign, dispatch, settle) touches several modules in one
transaction. A monolith keeps those transactions simple and correct.

## 3. Technology choices

| Layer | Choice | Reason |
|---|---|---|
| Backend | TypeScript on Node.js with NestJS | One language across backend, web and mobile; strong typing for money and state machines; easy hiring in India |
| Database | PostgreSQL 16 with PostGIS | Relational integrity for finance; geospatial queries for geofences and nearby vehicles |
| Location history | TimescaleDB extension (or partitioned tables) in the same Postgres | Time-series compression without a second database to run |
| Cache and queues | Redis with BullMQ | Live vehicle positions, job queues, rate limiting |
| Object storage | S3-compatible, India region | Documents, photos, generated PDFs |
| Web apps | React with Next.js | Ops console, supplier and customer portals from one component library |
| Driver app | React Native (Expo), Android first | Shared TypeScript types; offline storage with SQLite; background location |
| Maps and routing | Mappls (MapmyIndia) as primary; Google Maps as fallback | Truck-specific routing, toll plaza data and Indian address coverage. Decide after a two-week comparison on our lanes (§14) |
| Optimisation (phase 3) | Google OR-Tools | Open source, proven for vehicle routing |
| Hosting | One Linux VM in an Indian data centre, Docker Compose, nginx in front | Owner's choice: full control, low cost, data residency. Off-site backups are the recovery path |
| Edge | nginx: TLS (Let's Encrypt), per-address rate limits, static web app, reverse proxy | See `docs/DEPLOY.md` |
| Observability | OpenTelemetry, Grafana stack, Sentry | Traces, metrics, logs, crash reports |

Equivalent stacks (for example Python/FastAPI or Java/Spring) would also work; the
choice above optimises for one language and a small team. This is a recommendation,
to be confirmed with whoever leads engineering.

## 4. Domain model

Core entities and their relationships. Every table carries `created_at`,
`updated_at`, `created_by` and soft-delete fields; money is stored as integer paise.

```
Party (person or organisation)
 ├─ roles: customer | supplier_agency | owner | driver | staff
 ├─ KycRecord (type, masked_ref, status, verified_by, source)
 ├─ BankAccount (verified flag)
 └─ TaxProfile (PAN, GSTIN[], gst_mode, tds_category, declaration validity, udyam)

Vehicle ── owned_by → Party
 ├─ type, GVW, axle config, body, fuel, emission norm, manufacture date
 ├─ TrackingDevice (vendor, IMEI, AIS-140 flag, last_seen)
 └─ FastagAccount

Document (polymorphic: belongs to Party or Vehicle)
 └─ type, number, issue/expiry dates, file, verification status, source, history

DriverVehicleLink (driver, vehicle, owner, from, to)

Customer ── Contract ── LaneRate (origin, destination, vehicle type, basis, rate, validity)
                     └─ AccessorialRule

Order ── OrderStop (pickup/drop, sequence, window, geofence)
      └─ Cargo (material, weight, volume, value, flags: hazmat/ODC/reefer)

SourcingRequest (order → offers to drivers / indents to agencies / bids)
 └─ Offer (supplier, price, status, vehicle, driver)

Trip (order, vehicle, driver, supplier, customer price, hire price, state)
 ├─ TripEvent (state changes, geofence events, alerts — append-only)
 ├─ ConsignmentNote (LR number, series, PDF)
 ├─ EwayBill (number, valid_until, part_b history)
 ├─ Pod (otp/signature, photos, exceptions, physical status)
 ├─ RoutePlan (polyline, distance, tolls, states, ETA)
 └─ Incident

LocationPoint (vehicle, trip, time, lat/lng, speed, source)   ← time-series

LedgerAccount / LedgerEntry (double-entry, append-only)
 ├─ Advance, Expense, Deduction, Claim
 ├─ Settlement (trip, supplier, lines, TDS, net, status)
 ├─ Payout (provider ref, status)
 └─ Invoice (customer, lines, tax, series, PDF) ── Receipt

ComplianceRule (code, scope filters, severity, effective dates, parameters)
ComplianceCheck (subject, rule, result, evidence, override)

Consent (party, purpose, text version, language, given/withdrawn)
AuditLog (actor, action, entity, before/after, time, IP)
```

Design points:

- **Party model.** One person can be an owner and a driver; one company can be a
  customer and a supplier. Roles sit on the party, not in separate tables.
- **Customer price and hire price are both on the trip**, so margin is always one
  subtraction away.
- **Trip events are append-only.** The current state is derived and cached; history is
  never overwritten.
- **Passenger line later** reuses Party, Vehicle, Document, Trip, Ledger and
  Compliance; it adds Booking, Fare and Rider entities. Nothing in the goods model
  blocks that.

## 5. Key designs

### 5.1 Trip state machine

States as in PRD TRP-1. Transitions are defined in one table: from-state, to-state,
who may trigger it, guard conditions, side effects.

| Transition | Guard | Side effects |
|---|---|---|
| planned → vehicle_assigned | Compliance gate passes or approved override; hire price set | Notify driver and customer; create route plan |
| vehicle_assigned → at_pickup | Geofence entry or driver action with location | Start detention clock |
| at_pickup → loaded | Loading checklist complete; e-way bill present if required | Generate LR; enable advance |
| loaded → in_transit | Geofence exit | Start tracking alerts; send tracking link |
| in_transit → at_drop | Geofence entry | Start unloading detention clock |
| at_drop → unloaded | Driver action | — |
| unloaded → pod_submitted | OTP or signature plus photos | Notify ops |
| pod_submitted → pod_verified | Ops review | Create settlement draft; enable invoicing |
| pod_verified → settled | Payout confirmed | Post ledger entries |
| settled → closed | Invoice raised | Expire tracking link |

Side effects run through a transactional outbox: the state change and an outbox row
commit together; workers deliver notifications and integrations afterwards, with
retries. This prevents "trip dispatched but nobody was told" failures.

### 5.2 Compliance rules engine

- A rule is data: `code`, `subject` (vehicle, driver, trip, supplier), `scope`
  (vehicle classes, cargo flags, states, business line), `check` (a named function
  with parameters, for example `document_valid_through(type=FITNESS, until=trip_end)`),
  `severity` (block or warn) and `effective_from/to`.
- Check functions are code; which checks apply where, and how strictly, is
  configuration editable by the compliance officer with maker–checker.
- Every evaluation writes a `ComplianceCheck` row with the evidence used, so we can
  show later why a trip was allowed.
- Tax rates, e-way bill thresholds and validity rules, cash caps, driving-hour limits
  and surge caps are all parameter tables with effective dates.

### 5.3 Document verification pipeline

Upload → virus scan → image quality check → OCR to prefill → government database
lookup (Vahan, Sarathi, GSTIN, PAN, bank penny-drop) → auto-verify on match, or queue
for manual review on mismatch → schedule re-verification before expiry. Each step is
an idempotent job.

### 5.4 Finance ledger

- Double-entry, append-only. Corrections are reversing entries, never edits.
- Accounts per party (customer receivable, supplier payable, advance outstanding) and
  per head (freight revenue, hire cost, detention, TDS payable, GST).
- A settlement is a set of ledger lines that must balance before it can be approved.
- Payouts use idempotency keys and are reconciled against provider webhooks and a
  daily statement pull. A payout is "paid" only on confirmed success.
- Invoice and LR numbers come from gap-free series per branch and financial year,
  allocated inside the database transaction.

### 5.5 Offline-first driver app

- Local SQLite holds the active trip, its tasks and pending uploads.
- Every driver action is a command with a client-generated ID and timestamp, queued
  locally and replayed in order on reconnect; the server treats repeats as no-ops.
- Photos are compressed on the device, uploaded in resumable chunks, and kept locally
  until the server confirms receipt.
- Location is collected in the background only during an active trip, batched, and
  sent when data is available. Sampling slows when the vehicle is stationary to save
  battery.
- Fallbacks for no smartphone or no app: WhatsApp flows for accept, reached and POD
  photo; IVR for status; ops can act on the driver's behalf with a logged reason.

## 6. Telemetry pipeline

Sources: GPS vendor webhooks or pull APIs, direct device connections for AIS-140
units (later), driver-app batches, and SIM-based location pings.

```
source adapters → normalise (vehicle, time, lat/lng, speed, heading, source, accuracy)
   → dedupe and order → Redis (latest position per vehicle)
   → time-series table (history)
   → stream processor: geofence enter/exit, stoppage, deviation from route corridor,
     over-speed, ETA refresh → TripEvent + alert queue
```

- One adapter per vendor behind a common interface; adding a vendor does not touch
  the rest of the system.
- When several sources report for one vehicle, prefer fitted device, then app, then
  SIM, judged by recency and accuracy.
- Raw points kept 90 days at full resolution, then down-sampled; trip polylines kept
  for the life of the trip record. Retention is configurable to meet legal limits.
- Sizing: 2,000 active vehicles at one point every 30 seconds is about 5.8 million
  points a day — comfortably within a single Postgres instance with compression.

## 7. Routing and ETA

- Release 1: call the maps provider for a truck route by vehicle dimensions and
  weight; store the polyline, distance, toll plazas and state crossings on the trip.
  Toll cost from the provider or from a toll-rate table by axle class.
- Corridor check: a deviation alert fires when the vehicle is more than a set distance
  from the planned polyline for more than a set time.
- ETA: provider estimate adjusted by a per-lane factor from our own trip history, plus
  planned rest time from the driving-hours rule.
- Phase 3: multi-stop sequencing and load consolidation with OR-Tools, using a
  distance matrix from the provider or a self-hosted routing engine if call volume
  makes that cheaper.

## 8. Integrations

| Need | Provider type | Notes | Phase |
|---|---|---|---|
| Vehicle and licence verification | ULIP directly, or a KYC API aggregator | Aggregator first for speed; move to ULIP when approved | 1 |
| Aadhaar, PAN, GSTIN, bank verification | KYC API aggregator, DigiLocker | Store masked identifiers and results only | 1 |
| E-way bill | GST Suvidha Provider API or ULIP | Validate, Part B update, extend; follow the August 2026 API version | 1 capture, 2 API |
| Maps, routing, tolls | Mappls or Google | Abstract behind our own routing interface | 1 |
| GPS devices | Vendor APIs (one at launch) | Adapter per vendor | 1 |
| SIM-based location | Telecom-consent location aggregator | Consent flow required | 2 |
| Payouts and collections | Licensed payment aggregator with payouts | Bank transfer and UPI; webhooks plus reconciliation | 1 |
| FASTag transactions | Issuing bank or FASTag aggregator API | Per-vehicle toll feed | 2 |
| Fuel | Oil-company fleet card programme or fuel aggregator | Transaction feed | 2 |
| Messaging | WhatsApp Business provider, SMS with DLT templates, IVR | Templates per language | 1 (IVR in 2) |
| Accounting | Tally and Zoho Books export | Voucher export first; API later | 2 |
| E-invoice | Invoice registration portal through a GSP | Only if required for our income lines | 2 |
| e-Shram | Government API | Platform-worker reporting | 2 |
| Customer systems | Our REST API and webhooks | Order in, status out | 2 |

Rules for all integrations: every provider sits behind an internal interface; calls
are made from workers with timeouts, retries and circuit breakers; requests and
responses are logged with personal data redacted; each has a manual fallback in the
ops console so a provider outage never stops dispatch.

## 9. Security and privacy

| Area | Requirement |
|---|---|
| Authentication | Mobile OTP for drivers and suppliers; email plus password with mandatory two-factor for staff; short-lived access tokens with refresh rotation; device binding for the driver app |
| Authorisation | Role-based with scope (branch, customer, supplier). Suppliers see only their own vehicles, drivers and trips; customers only their own orders. Enforced in the API layer and tested |
| Maker–checker | Payouts, compliance overrides, rate changes, bank-detail changes and rule edits need a second approver |
| Encryption | TLS 1.2+ in transit; encryption at rest for database, backups and object storage; field-level encryption for PAN, bank account and identity references with keys in a managed key service |
| Aadhaar | Never stored in full. Keep masked number, verification reference and result |
| Documents | Private bucket; access by short-lived signed URLs only; downloads logged |
| Consent and notice | Versioned notice and consent text per language; consent recorded per purpose (onboarding, trip tracking, payments, marketing); withdrawal honoured by purpose |
| Location privacy | Collection only between trip start and end; visible indicator in the app; tracking links expire at trip close |
| Data-subject requests | Access, correction, erasure and grievance workflows with time limits; grievance officer contact in the app |
| Retention | Schedule per data class (location, KYC, finance, logs) balancing privacy limits against tax and transport record-keeping periods; automated purge jobs |
| Breach response | Runbook covering the CERT-In 6-hour report and notices to the Data Protection Board and affected people |
| Logging | Central logs retained at least 180 days in India; clocks synchronised to approved time sources; audit log is append-only |
| Application security | Input validation, rate limiting, dependency and container scanning in CI, secrets in a secrets manager, annual third-party penetration test |
| Vendors | Data-processing agreements with every provider that touches personal data; India storage confirmed |

## 10. Non-functional targets

| Measure | Release 1 | At scale |
|---|---|---|
| API availability | 99.5% | 99.9% |
| API latency (95th percentile, reads) | Under 300 ms | Under 300 ms |
| Telemetry ingest to map | Under 10 seconds | Under 10 seconds |
| Recovery point | 15 minutes | 5 minutes |
| Recovery time | 4 hours | 1 hour |
| Active trips supported | 500 concurrent | 5,000 concurrent |
| Driver app cold start on a 2 GB phone | Under 4 seconds | Under 4 seconds |
| Offline tolerance | 72 hours of queued actions and photos | Same |

## 11. Environments, delivery and operations

- Environments: local (containers), staging (with provider sandboxes), production.
  Infrastructure defined in Terraform.
- CI on every pull request: type check, lint, unit and integration tests, security
  scans. Merges to main deploy to staging; production deploys are tagged and approved.
- Database migrations are forward-only and backward-compatible for one release, so
  deploys need no downtime.
- Backups: continuous Postgres backup with point-in-time recovery, cross-region copy,
  and a restore drill every quarter.
- Mobile releases: staged rollout through Play Store; over-the-air updates for
  JavaScript-only fixes; minimum-supported-version check on app start.
- Alerts to on-call for API errors, queue backlog, telemetry lag, payout failures and
  integration outages. The control tower gets a banner when tracking or an
  integration is degraded.

## 12. Testing

| Layer | What |
|---|---|
| Unit | State-machine transitions, rule checks, tax and settlement arithmetic (property-based tests for money) |
| Integration | API against a real Postgres and Redis; provider adapters against recorded sandbox responses |
| Contract | Shared API types between backend, web and app; webhook payload schemas |
| End to end | Order-to-cash journey in staging on every release; app flows on low-end devices under throttled and dropped network |
| Replay | Recorded GPS traces replayed through the telemetry pipeline to tune alerts |
| Field | Two-week pilot on real lanes before each release is opened to everyone |

## 13. Repository layout (proposed)

```
apps/
  api/            core API (NestJS modules per domain)
  workers/        job processors
  telemetry/      ingest service
  console/        ops web app
  portal/         supplier and customer web app
  driver/         React Native app
packages/
  domain/         shared types, state machine, money utilities
  rules/          compliance check functions
  integrations/   provider adapters behind interfaces
  ui/             shared components
infra/            Terraform
docs/             this folder
```

## 14. Open technical decisions

| # | Decision | How we decide | By |
|---|---|---|---|
| T1 | Mappls or Google for routing and tolls | Compare ten real lanes for route legality, toll accuracy and price | Phase 0 |
| T2 | KYC aggregator versus direct ULIP at launch | ULIP approval lead time | Phase 0 |
| T3 | First GPS vendor | What our current suppliers already use | Phase 0 |
| T4 | Payouts provider | Fees, UPI limits, reconciliation APIs, settlement times | Phase 0 |
| T5 | Confirm backend stack | Engineering lead's call, against §3 | Phase 0 |
| T6 | Self-hosted routing engine | Only if provider cost passes a set monthly threshold | Phase 3 |

## 15. What the first build uses (and where it differs from the sections above)

The sections above describe the target design. The code in this repository today is the first
slice of it. Differences are deliberate simplifications, each reversible:

| Area | Target (above) | Built now | Why |
|---|---|---|---|
| Backend | NestJS, modular monolith | Same. NestJS 11, one Nest module, one file per domain area in `src/modules`, pure rules in `src/domain` | Small codebase; split into Nest modules when files grow |
| ORM | — | Prisma 6 with SQL migrations | Typed queries and reviewed migrations |
| Geospatial | PostGIS, TimescaleDB | Plain PostgreSQL 16; latitude/longitude columns; location points in an ordinary table | No geofences or heavy telemetry yet |
| Queues / workers | BullMQ workers, transactional outbox | In-process scheduled jobs (`@nestjs/schedule`) for alerts and clean-up; messages are rows in `Message`, sent inline and retried by a 15-second worker in each replica (§16.12) | The message table is the queue for now; BullMQ when volumes need it |
| Telemetry service | Separate ingest service | `POST /trips/:id/locations` on the API | Phone GPS only so far |
| Web | Next.js | Vite + React single-page app served as static files by nginx | No server rendering needed; simpler to self-host |
| Driver app | React Native, offline-first | Mobile web view inside the same web app, with a retrying location buffer | Fastest path to a usable pilot; native app is a later task |
| Object storage | S3-compatible | Local Docker volume, included in backups | One VM |
| Auth | Two-factor for staff | Password + rotating refresh tokens + lockouts; no second factor yet | Planned hardening task |
| Rate limiting | "API gateway" | nginx per-address limits at the edge + Redis counters in the API (per user, per phone, per route) | See `docs/DEPLOY.md` §4 |
| Integrations (§8) | Many | None connected. Messages go through a generic HTTPS gateway (§16.12); document verification is manual | All need business accounts |
| Observability | OpenTelemetry, Grafana, Sentry | Container logs (rotated), `/health` endpoint, audit log table | Add when there is traffic to observe |
| Versions | — | TypeScript 5.9, NestJS 11, Prisma 6 pinned (newer majors exist) | Stability first; upgrade as a separate tested task |

Current status of every requirement is in `docs/PROGRESS.md`.

## 16. Platform design for release 1 (2 Dec 2026)

PRD 0.2 widens the product from an intercity back office to a delivery platform: one install per
client company, orders from configurable channels, own drivers plus agencies plus carriers, Bengaluru
same-city first. This section is the design for that; sections 1–15 still hold where not replaced.

### 16.1 Deployment model

- **One install per client company** (PRD A7). No `tenant_id`, no row-level tenancy. Each install has its
  own database, Redis, object storage, domain and provider credentials. Client data never shares a
  database with another client's.
- **One codebase and release line for every install.** Client differences live in the `Setting` table,
  in enabled adapters and in branding assets, never in forked code. A client-specific need becomes a
  setting, a rule row or an adapter.
- **Two hosting shapes from the same images:** the single-VM Docker Compose stack (pilot, small clients)
  and a scaled shape (section 16.8) for clients past roughly 2,000 bookings a day.
- Releases are versioned (semver tags). Upgrading an install = backup, apply migrations, roll the
  containers. Migrations stay backward-compatible for one release so a rollback of the code is safe.

### 16.2 Order model

`Order` stays the unit a customer or platform asks for; `Trip` stays the unit a vehicle runs. Added:

| Field / entity | Purpose |
|---|---|
| `Order.channel` | `CONSOLE`, `API`, `BOOKING`, `UPLOAD` (PRD CHN-2) |
| `Order.serviceType` | `INTERCITY_FTL` (release 0 default), `CITY_ON_DEMAND`, `CITY_SCHEDULED` (SVC-1) |
| `Order.apiClientId`, `Order.externalRef` | The platform and its own reference; unique together, so a repeat create is idempotent |
| `Order.paymentMode` | `CREDIT` (billed to account, release 0 behaviour), `CASH`, `ONLINE` |
| `ApiClient`, `ApiKey` | An integrating platform, tied to a customer `Party`; keys stored as SHA-256 hashes with a visible prefix; scopes; revocation; last use |
| `WebhookEndpoint` | Per API client: URL, signing secret (encrypted at rest), subscribed event types, active flag |
| `OutboxEvent` | Domain events written in the same transaction as the change that caused them |
| `WebhookDelivery` | One row per event × endpoint: attempts, next attempt, last status, response code |
| `City`, `Zone` | Cities and serviceable polygons (16.5) |
| `FareRule` | Per city × vehicle type, effective-dated (16.6) |
| `DriverPresence` | Online/offline history; the live position lives in Redis (16.4) |
| `DispatchAttempt` | Each offer made by auto-dispatch: driver, distance, sent, expires, outcome |
| `CarrierAccount`, `CarrierBooking`, `CarrierEvent` | Enabled carriers per install, bookings against orders, normalised status events (16.7) |
| `Payment`, `CashCollection` | Online payments via the provider, and cash a driver collected (PRD PAY-1, PAY-2) |

**As built (L5, 3 Dec 2026).** `Order.paymentMode` is `CREDIT` or `CASH` (`ONLINE` comes with payments, L16).
`CashCollection` is one per trip (amount, and what the driver still holds of it); `CashDeposit` records cash handed
over. The ledger account `DRIVER_CASH` (by driver) is debited on collection against `CUSTOMER_RECEIVABLE`, and credited
by deposits and by settlement netting. Netting and deposits run under an advisory lock per driver
(`driver-cash:<id>`), taken after the trip row and the `tds:` lock, so the lock order is always trip, payee, driver.
Customers are `User` rows with the role `CUSTOMER`, tied to a `Party` with the `CUSTOMER` role (an individual created
at sign-up, or a company staff linked them to); `@AnyUser` excludes them, so they reach only `/booking` routes.

Same-city orders reuse the trip state machine with the same states; a same-city trip simply passes
through them in minutes. Consignment-note issue becomes a per-service-type setting, because an
operator may sell same-city vehicle hire without a consignment note (Compliance §2.2).

### 16.3 Events, outbox and webhooks

- Every state change that the outside world cares about writes an `OutboxEvent` row **inside the same
  database transaction** (`order.created`, `order.cancelled`, `trip.assigned`, `trip.status_changed`,
  `trip.delivered`, `trip.location` is *not* an event — positions go over the real-time channel).
- A worker claims due rows with `SELECT … FOR UPDATE SKIP LOCKED`, fans each event out to subscribed
  `WebhookEndpoint`s as `WebhookDelivery` rows, and sends them. Retries back off exponentially
  (about 30 s to 24 h, 12 attempts); after that the delivery is marked failed and an alert is raised.
  Staff can redeliver from the console.
- Signing follows the **Standard Webhooks** specification (`webhook-id`, `webhook-timestamp`,
  `webhook-signature: v1,<base64 HMAC-SHA256>`), the same format the Ecom app already verifies for
  carrier tracking, so the materials marketplace and Ecom can consume us without new verification code.
- Payloads carry IDs and the platform's `externalRef`, never customer price to a party that should not
  see it, and never personal data beyond what the receiving platform supplied.
- Release 1 runs the worker in-process on a short interval, guarded by a database lock so that several
  API replicas do not double-send. It moves to a BullMQ worker container in the scaled shape.

### 16.4 Live positions and real-time updates

- Online drivers post positions every 5–10 s (configurable). The latest position per driver goes to a
  Redis geo set per city and vehicle type (`GEOADD`); `GEOSEARCH` by radius answers "nearest free
  drivers" in milliseconds. A driver whose position is older than the presence timeout drops out.
- Positions during a trip are also batched into `LocationPoint` (history, already built). PostGIS is
  added for zones and corridor checks (16.5); TimescaleDB or partitioning comes when history passes
  tens of millions of rows.
- Real-time to browsers and apps uses **Server-Sent Events** for customer tracking and the console
  (one-way, works through nginx and corporate proxies) and **WebSocket** for the driver app (offers need
  a quick round trip). Fan-out between API replicas goes through Redis pub/sub, so any replica can serve
  any connection.
- The driver app must report location in the background with the screen off. The current web driver
  view cannot (browser limit), so a native Android app (React Native/Expo, background location,
  offline queue) is a release 1 task, not a later one.

**As built (L6, 3 Dec 2026).** `DriverPresence` keeps each online spell (driver, vehicle, type, online and offline
times, reason); positions are not stored there. Redis holds `presence:driver:<id>` (spell, vehicle, type, city,
position, time), the set `presence:online`, and `geo:<cityId>:<vehicleType>` with **free** drivers only: a driver on an
active trip, or in a vehicle on one, stays online but leaves the geo set. The Redis side changes only through Lua
scripts; going online and every offline run under an advisory lock per driver (`presence:<id>`, and per vehicle when
going online) and write Redis inside it, and a ping writes only while the spell it read is still the live one. A sweep
every minute takes drivers silent past `presence.timeoutSec` offline and repairs a crash between the two stores (a live
entry on a closed spell; an open spell with no live entry). The city comes from the zones drawn as shapes. While the
driver drives a trip's vehicle, a ping also becomes the trip's tracking (at most one stored point every 30 s), from
one hour before the planned start.

**As built (L8, 3 Dec 2026).** One mechanism for every client: **Server-Sent Events**, the driver app included.
The WebSocket planned for drivers was dropped: an offer needs a quick push, which SSE gives, and the answer is an HTTP
call (`POST /dispatch/offers/:id/accept`) that is already atomic, rate-limited and authorised like every other call; a
second protocol would add its own authentication, proxying and reconnection for no gain. A signed-in client asks
`POST /stream/tickets` for a one-time ticket (Redis, 60 s, redeemed with `GETDEL`; the role on record decides) and
opens `GET /stream?ticket=`; a tracking link opens `GET /stream/track/:token`. Topics are `staff`, `party:<id>` and
`trip:<id>`; each connection is sent a fixed set of fields per event for its audience (staff, driver, customer,
public), so no customer price, internal id or other account's data can slip through. Positions, offers and searches
are published through one Redis pub/sub channel per environment after their transaction commits. Trip status is read
back by every replica from committed `TripEvent` rows every second (two minutes back on the database's clock, each
change sent once), so a change that rolls back is never announced. Every message is a hint: clients reload on
`ready`, on each event and on reconnect. Limits: five streams per login, ten per link, 2,000 per replica; a
heartbeat every 20 s; 30 minutes per signed-in stream; access re-checked every minute; a client with over 1 MB unread
is cut off. nginx passes `/api/v1/stream` unbuffered with an hour's read timeout and its own connection limit.

### 16.5 Cities and zones

- `City` holds the city code, name (the lane name rates use), GST state code, timezone, map centre and
  scheduled transit days. `Zone` holds a name, a kind (`SERVICEABLE` or `EXCLUDED`), a GeoJSON Polygon or
  MultiPolygon and/or a list of PIN codes and prefixes. Built in task L3 (3 Dec 2026).
- Serviceability = pickup and drop each inside a serviceable zone of the same city and outside its excluded zones.
  A place with coordinates is matched against shapes; without them (platforms that send only PIN codes, until
  geocoding, L17) or against a zone without a shape, by PIN code. Every channel's same-city orders are checked.
- **Changed from the first design (3 Dec 2026): no PostGIS yet.** Shapes are stored as GeoJSON (`jsonb`) and tested
  with a pure point-in-polygon function (`src/domain/zones.ts`, unit tested like the money code), cached per process
  for 10 seconds. A city has tens of zones, so a check is microseconds; installs, the compose stack and the regression
  gate stay on stock PostgreSQL 16, and a client's managed database needs no extension. Revisit when route-against-zone
  checks (entry windows on the path, CTY-1) or thousands of zones arrive: the GeoJSON moves into a PostGIS column
  without changing the API.
- Entry restrictions by zone (CTY-1) are task L14; L3 has no "restricted" kind yet.
- City entry restrictions (PRD CTY-1) are compliance rules with parameters (vehicle weight band, time
  windows, zone), evaluated by the existing rules engine at dispatch time.

### 16.6 Fares

- A pure function `quoteFare(rule, distanceKm, durationMin, helpers, at)` returns lines and a total in
  paise; it lives in `src/domain` with unit tests like the rest of the money code.
- Distance and duration come from the routing adapter (16.9); until a provider is connected, the
  existing straight-line × 1.3 estimate is used and the quote is marked "estimated".
- A quote is stored with an expiry (default 10 minutes); an order created with a valid quote ID keeps
  that price. Waiting and tolls are added as trip charges at the end, as today.
- Driver earnings come from a per-vehicle-type earning rule; the operator's commission is the
  difference, posted to the ledger at settlement.

**As built (task L4, 3 Dec 2026).** `src/domain/fares.ts` (`quoteFare`, `waitingCharge`, `driverEarning`),
`src/domain/tax.ts`, `src/modules/fares.ts`.
- A fare rule is per city × vehicle type × same-city service type, with amounts in paise, and is never edited: a
  rule from a later date takes over, and ending one sets `validTo` (exclusive). Intercity orders stay on rate cards.
- Line order: base (covering the included km) + distance beyond it + trip time = the ride; topped up to the minimum;
  night surcharge as basis points of the ride after the top-up, by the pickup time in India time (the window may
  cross midnight); helpers last. Distance is rounded to the metre and priced to the paisa; part minutes count whole.
- Trip time is always an estimate today (distance at `fares.citySpeedKmph`, default 18 km/h), so every fare quote
  is marked estimated until the routing adapter (L17) gives road distance and time.
- The channel rule (`channelPricing` setting) gives the order in which sources are tried: rate card, fare engine,
  or rate card then fare engine. One `price()` serves quotes and orders, so a quote and an unquoted order on the
  same trip price alike.
- A quote stores the trip details its price depends on (`terms`); an order using it must match them and fall on the
  same side of the night window. The claim is a guarded update (`orderId IS NULL AND expiresAt > now`), so one
  quote books one order. Unbooked quotes are deleted two days after they expire.
- TDS is fixed at settlement approval, under an advisory lock per payee, against the settlements already approved
  in the financial year; earlier amounts left untaxed under the thresholds are caught up on the payment that takes
  the year over the annual threshold, and stored as `tdsCatchUpPaise`.
- The tax mode is fixed on the order. Only GTA orders get a consignment note, because issuing one is what makes the
  service GTA service in law.

### 16.7 Dispatch engine and carriers

- **Auto-dispatch** is a state machine per order: `SEARCHING → OFFERED(driver, expiresAt) → ACCEPTED`
  or back to `SEARCHING` on decline or timeout, with radius steps and an attempt limit from settings;
  on exhaustion, the fallback (staff queue or carrier) runs. Offer timeouts are driven by a delayed job,
  not by a client timer.
- Candidate filter: online, not on an active trip, right vehicle type, vehicle and driver pass the
  compliance gate (same pure functions as release 0), cash-in-hand under the limit for cash orders,
  inside the city entry rules for the planned time. Rank by distance first; ETA, rating and acceptance
  rate are added in P1.
- **Accepting is a guarded update** (`UPDATE … WHERE status = 'OFFERED' AND driver = $me`), so exactly one
  acceptance wins, with a concurrency test like the existing ones.
- **Carrier adapters** implement `serviceability`, `quote`, `book`, `cancel`, `track`, `verifyWebhook`,
  `parseWebhook`, `proofOfDelivery`. Each carrier's status vocabulary maps onto the trip states. An
  inbound carrier webhook is verified, stored as a `CarrierEvent`, and moved through `TripsService.move`
  like any other status change, so customers and platforms see one consistent stream.

**As built (L7, 3 Dec 2026).** `Dispatch` is one row per order (status `SEARCHING`, `OFFERED`, `ASSIGNED`, `FAILED`,
`STOPPED`; radius step, offers made, start, next run, outcome) and `DriverOffer` one row per driver asked (vehicle,
distance, earning and its rule, expiry, status). The engine is a two-second timer reading the database: it expires
offers, ends searches whose order closed, starts searches for open orders of the service types switched on (from
`leadMinutes` before pickup, and again when a dispatched trip is cancelled), and advances due searches. An advance
finds candidates without locks (`PresenceService.nearby`, leaving out drivers already asked or holding an offer, then
the same vehicle, cash-limit and compliance checks as a manual assignment), then under the order's advisory lock
(`dispatch:<orderId>`) checks the search has not moved and writes the offer to the first candidate whose
`driver-offer:<id>` try-lock it gets and who holds no open offer. Accepting takes the order lock, flips the offer from
`OFFERED` only while unexpired, and calls `SourcingService.assign` in the same transaction; a refusal there marks the
offer `FAILED` with the reason and moves on. The fallback is the staff queue (`FAILED`); carriers join it with L9.

**As built (L9, 3 Dec 2026).** `CarrierAccount` (one per adapter code: name, its supplier `Party` with role
`CARRIER`, enabled, config and webhook secret encrypted with the data key), `CarrierBooking` (order, account, trip,
status `PENDING`/`BOOKED`/`DELIVERED`/`CANCELLED`/`FAILED`, the carrier's reference, cost, last carrier state, courier,
tracking and proof links, source `MANUAL`/`AUTO`) and `CarrierEvent` (unique per booking and `dedupeKey`, so a repeated
callback or poll is applied once). A carrier trip has no vehicle or driver (`Trip.vehicleId` and `driverId` are
nullable together, enforced by a CHECK constraint); the carrier's party is the supplier and its price the hire, so
settlement, TDS, invoice and P&L are unchanged. Booking is three steps so no transaction waits on the carrier: under
the order lock (`lockOrder`, shared with dispatch) claim `OPEN → ASSIGNED`, stop the driver search (outcome `CARRIER`)
and write a `PENDING` booking whose `liveOrderId` is unique (one live booking per order); call the adapter; then create
the trip and mark the booking `BOOKED`. A refusal or failure releases the hold (an unclear answer raises an alert); a
`PENDING` booking older than five minutes is released the same way. Callbacks are verified on the raw body
(`rawBody: true` in Nest) and, like the 30-second poll of live bookings, walk the trip forward through
`TripsService.step` (the same LR, tracking and order-status rules as `transition`), never backwards. The adapter
interface has no separate `serviceability` or `proofOfDelivery`: `unservedReason` answers serviceability without a
call, and the proof link comes in the delivered update. The dispatch fallback runs beside the engine (one per order
at a time), books only quotes above `carrierMinMarginPaise`, and stops at the first unclear answer. The test carrier
is refused in production. Borzo (Business API 1.6) is built against its published documentation; see
`docs/CARRIERS.md` for the items to confirm on a live account.

### 16.8 Scaling path (Bengaluru, then India)

| Stage | Load per install | Shape |
|---|---|---|
| Pilot | up to ~2,000 bookings/day, ~300 online drivers | One VM, Docker Compose (today's stack), API with in-process jobs |
| City scale | up to ~20,000 bookings/day, ~3,000 online drivers | Managed Postgres with PostGIS and point-in-time recovery; Redis; object storage; 2+ API replicas behind a load balancer; separate worker and real-time containers |
| Multi-city | 50,000+ bookings/day, 10,000+ online drivers | Kubernetes or a managed container service; location ingest as its own service writing to Redis and a queue; read replica for reports; Redis geo sets partitioned by city |

What makes that path cheap: stateless API containers (sessions in tokens and Redis), every background
job idempotent and lock-guarded, real-time fan-out through Redis, no in-memory state that a second
replica would not see, and cities as data.

### 16.9 Maps and routing

- Behind a `RoutingProvider` interface: `route(points, vehicle)`, `matrix(origins, destinations)`,
  `geocode`, `autocomplete`.
- Checked 2 Dec 2026: **Mappls is the only provider with confirmed truck routing in India**; Google's
  truck routing is not offered for India; Ola Maps has no truck profile. Default: Mappls for routing,
  with Google or Ola as optional geocoding and autocomplete. Final choice after the lane comparison (T1).
- Self-hosted OSRM or Valhalla on OpenStreetMap data becomes worthwhile when matrix calls for dispatch
  ranking get expensive.

### 16.10 Integration with the materials marketplace and Ecom

- The materials marketplace already defines a `LogisticsProvider` port (serviceability, rate, book,
  cancel, track, verify/parse webhook, proof of delivery). Release 1 ships an adapter for it in that
  repository that calls this platform's API, so the marketplace books us like any carrier.
- The Ecom app's `DeliveryProvider` port and its signed carrier-tracking endpoint can take the same
  approach later.
- Neither app needs our internals: they see the public API, the webhook events and the tracking link.

### 16.11 Security additions

- API keys: random 32 bytes, shown once, stored hashed; prefix kept for identification; per-key rate
  limits; revocation takes effect immediately.
- Webhook signing secrets and carrier credentials are encrypted at rest with the existing data key.
- Customers (role `CUSTOMER`) see only their own orders and trips; platform clients see only orders
  they created. Both are enforced in the query layer with tests, as for drivers and suppliers today.
- Location data: collected only while a driver is online or on a trip; DPDP Rule 8(3) one-year log
  retention and the CERT-In 180-day in-India log rule shape the retention jobs (Compliance §5).

### 16.12 Messaging and push (L15)

**As built (L15, 3 Dec 2026).** `MessagingAccount` (one per adapter code, one enabled at a time: name, sealed
config, sealed callback secret) and `Message` (kind, channel `SMS`/`WHATSAPP`/`PUSH`, the number or the login,
sealed parameters, status `QUEUED` → `SENDING` → `SENT` → `DELIVERED` → `READ`, or `FAILED`; attempts, next try,
expiry for one-time codes, provider id unique per provider, `fallbackOfId` unique so a WhatsApp message falls back
to SMS once, the related trip, document or code). A CHECK constraint ties the recipient to the channel.
`PushSubscription` keeps each browser (endpoint unique, keys) per login, ten at most.

Adapters implement `MessagingProvider` (`src/messaging/types.ts`): `checkConfig`, `send` (a permanent or temporary
`MessagingError`), `verifyWebhook`, `parseWebhook`. This build carries the test provider (`mock`, refused in
production) and `webhook`, a generic HTTPS gateway for any vendor (`docs/MESSAGING.md` §2). Wording lives in
`src/messaging/templates.ts`, one entry per kind with its parameters; the text matches what the call sites sent
before.

`Notifier.send(kind, phone, params, related)` never throws: it writes the row already claimed and sends once; a
temporary failure re-queues on `retryMinutes`, a permanent one or the last attempt fails (WhatsApp then falls back).
`runDue` (every 15 s, each replica) claims due rows with a conditional update, frees rows stuck in `SENDING` for
over 2 minutes (push ones are closed as failed), and purges rows past `retentionDays`. Delivery reports move status
forward only. Web push goes through `web-push` with the install's VAPID keys, only to the browser push services'
hosts; a gone browser (404/410) is forgotten. Settings group `messaging`; routes and contracts in
`docs/MESSAGING.md`.

### 16.13 Masked calling (L15b)

**As built (L15b, 3 Dec 2026).** `VoiceAccount` (one per adapter code, one enabled: sealed config with the virtual
number, sealed callback secret) and `Call` (trip, direction `BRIDGE` or `INBOUND`, who called whom as
`DRIVER`/`CUSTOMER`/`CONSIGNEE`, both numbers, status `REQUESTED` → `RINGING` → `IN_PROGRESS` → `COMPLETED`,
`NO_ANSWER`, `BUSY`, `FAILED`, or `REFUSED` for an inbound caller not on a live trip; provider id unique per
provider, recorded flag, recording link, length, answered and ended times). CHECK constraints: a recording link
only on a recorded call, no negative length, and a trip on every call but a refused one.

Rules are pure functions in `src/domain/calls.ts`: calls from `ASSIGNED` to `UNLOADED`; an inbound driver reaches
the customer until loading and the consignee after, everyone else reaches the driver; reports move forward only.
Adapters implement `VoiceProvider` (`src/voice/types.ts`): the test provider (refused in production) and `webhook`,
a generic HTTPS voice gateway (`docs/VOICE.md` §3). Inbound callers are matched by number against the live trips'
driver, consignee, customer and active booking logins, most recently updated trip first. The tracking page shows the
virtual number while the trip is in progress. Settings group `voice`; the call log is purged hourly past
`retentionDays`.


### 16.14 Languages (L20)

**As built (L20, 4 Dec 2026).** The languages are a list in `src/domain/languages.ts` (`en`, `hi`, `kn`). `User.language`
(nullable) is a login's own choice, set by any role through `PUT /auth/me/language`; for a login whose party is a
person it also sets `Party.preferredLanguage`, which is now nullable with no default (null means the install's
`messaging.defaultLanguage`, default `en`). `Message.language` records what each message was written in.

English wording stays with each kind in `src/messaging/templates.ts`; Hindi and Kannada are in
`src/messaging/locales.ts`, keyed by kind (every kind but the staff-only SOS). `renderMessage(kind, params, lang)`
and `messageTitle(kind, lang)` fall back to English. Providers declare their template languages
(`MessagingProvider.languages`): the gateway takes a `languages` list and `KIND.<lang>` template ids, refuses a
set-up that lists a language without the `KIND.<lang>` entry of every kind it has an English entry for, and never
sends a text with another language's template. `Notifier.send` chooses the language (named, else the login's, else
its party's; for a number with no login, the earliest party with that number that has one; else the default), keeps
English when the provider lacks it, and stores it on the row; each attempt renders again in the row's language if
the provider still has it. `localParams` gives the parameters as they read in the language (document names from
`DOCUMENT_NAMES`, tracking links with `?lang=`), for the text and for the provider. Push picks the language per login
the same way. The migration cleared every existing `Party.preferredLanguage` (the old `'hi'` default was never used).

Consent texts are a versioned catalogue per purpose in all three languages (`src/domain/consent-texts.ts`), served
without login at `GET /public/consent-texts/:purpose?lang=`. Staff can record a consent only against the current
version and a known language (`422 UNKNOWN_CONSENT_TEXT`), and not `BOOKING_TERMS`, which the customer accepts at
sign-up; sign-up with an older terms version is refused the same way without using up the code.

The web app's texts are one file per language (`apps/web/src/lib/i18n/{en,hi,kn}.ts`, typed against the English
keys). The driver app saves the choice to the login and opens in it at sign-in; the public tracking page takes
`?lang=` or the device's last choice and has a language menu. The staff console stays in English. Completeness tests
(API `languages.spec`, web `i18n.test`) fail on a missing key, a lost placeholder or number, or untranslated text.

### 16.15 Trip safeguards (L21)

**As built (L21, 4 Dec 2026).** Settings group `safeguards` (`src/domain/settings.ts`): `pickupCodeCity` (on),
`pickupCodeIntercity` (off), `codeAttempts` (5), `arrivalCheck` (on), `arrivalRadiusM` (200), `positionMaxAgeSec`
(90), `failedDeliveryWaitMin` (20), `dropChangeMinutes` (10). Pure rules are in `src/domain/safeguards.ts` and
`src/domain/trip-messages.ts`; the routes are in `src/modules/trips.ts` and `src/modules/trip-safeguards.ts`.

- **Pickup code (TRP-11).** A four-digit code (`randomInt`) is made with the trip when the setting covers its service
  type, and kept in its own table (`PickupCode`: code, wrong tries), so no trip query returns it by accident. It goes
  to the customer by SMS and push when the trip is assigned (whatever the milestone settings), and is shown in the
  booking order view only while the trip is ASSIGNED or AT_PICKUP; the driver never sees it. Marking LOADED needs
  it: the driver sends `code`; every try first takes one through a guarded update (`fails < attempts`), so
  a burst of guesses gets no more comparisons than the limit; at the limit the trip is locked (`PICKUP_CODE_LOCKED`) and staff are
  alerted. Staff mark loading with the code or with `override` and a note, written as a `PICKUP_CODE_OVERRIDE` trip
  event. Staff can resend it (`POST /trips/:id/pickup-code/resend`, 5 per 10 minutes).
- **Arrival check (TRP-12).** AT_PICKUP, AT_DROP and RETURNED (back at the pickup) need a position from the driver's
  phone with the time it was taken (`positionAt`), at most `positionMaxAgeSec` old (or 60 s ahead), within
  `arrivalRadiusM` of the site when the site has coordinates (intercity sites without coordinates check freshness
  only). A refusal says how far the phone is and writes an `ARRIVAL_REFUSED` event. Staff override with a note
  (`ARRIVAL_OVERRIDE` event). A position the phone reports as mock is refused at arrival, stored as `MOCK` and kept
  out of the last position when sent as a location point, refused by presence (going online and pings), and
  raises one alert per trip per day.
- **Preset messages (TRP-13).** Each side has a fixed list of presets (no free text, no digits), named in English,
  Hindi and Kannada. The driver writes to the sender until the goods are loaded and then to the consignee if there is
  one (by SMS through the messaging gateway and by push to the customer's logins); the customer writes from the
  booking login, the consignee from the tracking link (only while the goods are on the way). Each reader gets the
  thread in their own language; no phone numbers are shown. The receiver's card is on the tracking page and stays
  open while goods are held. Rate limits: 20 per 10 minutes for the driver, 10 for a
  tracking link. Every message is also sent on the live stream as `trip-message`.
- **Failed delivery (TRP-14).** New statuses HELD, RETURNING and RETURNED (order RETURNED). At AT_DROP the driver can
  report the receiver absent after `failedDeliveryWaitMin`; staff can at any time with a reason, and can return held
  goods or send them out again (HELD → IN_TRANSIT). A return sets `returnToSender`, adds the fare rule's
  `returnChargeBps` share of the fare as a RETURN charge to the customer and the same share of the hire to the
  supplier (once per trip), and tells the customer. The proof at the pickup is a code sent to the customer's phone;
  verifying it closes the order as RETURNED with no "delivered" message. The status change and the charges are one
  transaction; a side whose invoice or settlement is already fixed is skipped with a `RETURN_CHARGE_NOT_ADDED` alert.
  The tracking link carries `returned` and its page never reads "delivered"; platforms get the milestones `held`,
  `returning` and `returned`. Detention: the pickup wait ends at the first departure after arrival, and each wait at
  the drop (ended by unloading, HELD or RETURNING) is added up.
- **Drop change (TRP-15).** Same-city orders only, while the trip is ASSIGNED to IN_TRANSIT and not with a carrier.
  A proposal prices the new drop with the order's fare rule (and the hire with the trip's earning rule), supersedes
  older proposals and expires after `dropChangeMinutes`. Accepting it (the customer, or staff with a note) updates the
  order, its fare lines and the trip's price and hire in one transaction, refuses an expired, superseded or stale
  proposal, writes a `DROP_CHANGED` event and tells the driver. It runs under the order's dispatch lock; with no
  trip yet, open driver offers (priced on the old fare) are withdrawn and the search runs again. A drop that had
  coordinates must keep them (the arrival check measures against them), and a change after the fare was collected in
  cash is refused. Platform orders show the pickup code in their order view until loading.

### 16.16 Booking rules (L22)

**As built (L22, 4 Dec 2026).** Settings group `bookingRules` (`src/domain/settings.ts`): `cancelFeeAssignedPaise`
and `cancelFeeArrivedPaise` (0 until the client sets them; the arrival fee is at least the assigned fee),
`cancelGraceMinutes` (3), `liabilityFreightMultiple` (10), `riskRateBps` (0), `restrictedWords` (up to 200 words of
the install's own), `duplicateWindowHours` (24), `passThroughMaxPaise` (₹1,000). The `company` group gains the legal
name, customer-care phone and email, and the grievance officer. Pure rules are in `src/domain/booking-rules.ts`; the
service and routes in `src/modules/booking-rules.ts`.

- **Cancellation (FARE-5, BKG-6).** The stage comes from the live trip: none or within the grace minutes of the
  assignment is free, ASSIGNED and AT_PICKUP have their fees, anything later is locked; a trip with a courier
  partner is refused. The customer's cancel runs under the order lock, works the stage out again, needs the fee they
  were shown, cancels the trip through `TripsService.step` (which reopens the order), closes the order (offers,
  driver offers and the search withdrawn) and records an `AccountAdjustment` (`CANCELLATION_FEE`). Staff cancelling
  an app booking after its trip was cancelled record a `CANCELLATION_CREDIT` of the stage's fee (worked out from the
  trip's events), or a fee when the customer asked (`customerAsked`) and the trip was cancelled in the last 30
  minutes. Open adjustments are claimed by the customer's next booking in its own transaction (a guarded update; a
  clash answers `TRY_AGAIN`) and become a fare line; a credit takes the price to zero at most and the rest is a new
  `CARRIED` credit. When a booking that settled them is cancelled, their net comes back as a `RESTORED` adjustment.
  The quote shows the whole price (`bookingPricePaise`, taxed), and a booking whose price came out different from
  the `expectedPricePaise` sent is refused (`PRICE_CHANGED`). The driver's earning (`hireFromEarningRule`) is worked
  out on the fare alone (`fareOnlyPaise`: the price less the booking's own lines).
- **Duplicates (BKG-9).** A live order (OPEN, ASSIGNED, IN_PROGRESS) by the same account in the window whose two ends
  are within 150 m (or, without coordinates, the same PIN codes) answers `POSSIBLE_DUPLICATE` unless confirmed. A
  booking on a quote already used answers `QUOTE_USED` first.
- **Terms and restricted goods (BKG-10, BKG-11).** `GET /public/booking-terms` gives the business details, fees,
  liability terms and the restricted list (seven categories, named in English, Hindi and Kannada, version `v1`).
  A booking must carry the accepted version (`goodsTermsVersion` on the order) and its goods description is matched
  against the list's words and the install's own, as whole words in any script, a hyphen joining words (so "gunny
  bags", "cashew", "cattle feed", "glue gun" and "acid-free paper" pass). Staff can still book any goods from the
  console.
- **Liability (BKG-12).** The cap is `liabilityFreightMultiple` times the fare, kept on the order
  (`liabilityCapPaise`); carrier's risk on a higher declared value lifts it to that value and adds a `CARRIER_RISK`
  line at `riskRateBps`; with no rate set carrier's risk is not offered. The declared value is at most ₹2 crore, so
  the cap fits the database. A drop change keeps the booking's own lines (carrier's risk, cancellation fee or
  credit) on the new price, gives back credit a cheaper fare cannot use (a `CARRIED` credit at acceptance) and moves
  the cap with the fare. Goods cover is not offered (no insurer partner).
- **Pass-through charges (FARE-8).** The driver adds parking, a toll or another fee on an app booking with an image
  file of the trip, from AT_PICKUP to UNLOADED and before the fare is collected in cash, up to `passThroughMaxPaise`
  (staff without a limit, on any order); each receipt once, checked under the trip's lock. It becomes a
  customer ADD and a supplier ADD charge (`TripCharge.fileId`), so it reaches the invoice, the cash to collect and the
  settlement, and a `PASS_THROUGH` trip event. The customer lists the charges and opens the receipts of their own
  booking.

### 16.17 Help desk and claims (L23)

- **Tickets (CTL-6).** `Ticket` (number `TKT/<FY>/<n>`), `TicketMessage` (internal notes for staff only) and
  `DamageClaim`. The acknowledgement and resolution clocks are fixed at receipt from settings `helpdesk` (at most 48
  hours and 30 days, the Consumer Protection (E-Commerce) Rules 2020, r.4(5)); reopening keeps the resolve date. A staff
  reply or acknowledgement acknowledges an open ticket; an internal note does not. The alert scan raises
  `TICKET_ACK_OVERDUE` and `TICKET_RESOLVE_OVERDUE` once per ticket. Staff take complaints by phone or email
  (`POST /tickets` with `channel`), assign them to an admin, operations or finance login, and filter by status,
  category, overdue clock, customer or order. Status changes run under a row lock on the ticket.
- **Claims (SAF-6).** A `DAMAGE` or `LOSS` ticket carries the claimed amount; the claim copies the cap
  (`Order.liabilityCapPaise`, or the freight multiple for orders without one), the declared value and the carrier's
  risk choice when it is made, so later changes to the order cannot move them. Finance or an admin decides it
  (`APPROVED`, `PART_APPROVED`, `REJECTED`); above the cap needs an admin's `aboveCap`. Someone other than the decider
  pays it (`MAKER_CHECKER`); cash stays within `cash.dailyCapPaise` per customer per day. Settling posts claims expense
  against the bank or cash and can take part back from the supplier: a `DAMAGE_RECOVERY` deduction on the trip's draft
  settlement, up to hire plus additions less deductions (`BAD_RECOVERY` with `maxPaise`), or, once that settlement is
  approved or the trip closed, a `SUPPLIER_RECOVERABLE` debit on the supplier against claims expense. One open claim
  per booking is checked under an advisory lock on the booking. The claim window runs from the POD, unloading or
  return; goods never delivered keep it open. A ticket with an undecided claim cannot be resolved. The certificate of
  facts is built from the order, trip, POD, the trip's photos and the customer's own.
- **Attachments.** Customers and drivers attach their own uploads; staff attach their own, the ticket customer's, or
  the booking's trip files. A ticket staff enter from a call or email starts acknowledged.
- **Messages.** `TICKET_RECEIVED`, `TICKET_ACKNOWLEDGED`, `TICKET_REPLY`, `TICKET_RESOLVED` in English, Hindi and
  Kannada, by SMS and push, best effort (a failed message never undoes the ticket).
