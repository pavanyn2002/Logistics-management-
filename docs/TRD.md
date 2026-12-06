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
| Maker–checker | Payouts, compliance overrides, rate changes, bank-detail changes and rule edits need a second approver (rates, bank details, compliance rules and named settings since L45, §16.27) |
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
- **Hubs (task L27, 5 Dec 2026; PRD HUB-1 to HUB-4).** `Hub` is a store, warehouse or hub owned by a customer party
  (the client's own store is a customer too), with the merchant's own `code` (unique per owner), address, map point,
  opening hours (JSON by weekday), holidays, loadable vehicle types, a priority, and its area: serviceable zones of
  its city (`_HubToZone`) and PIN codes. The point decides the city. A hub serves a place its city serves (excluded
  zones apply) and that is in its own area; a hub set up with no zones and no PIN codes serves its whole city, and one
  whose zones were all switched off serves nothing (`src/domain/hubs.ts`). The lookup ranks serving hubs by priority,
  then straight-line distance, then code. Orders name a hub by `hubCode` and copy its address into the pickup at
  creation, so later edits to the hub do not change orders; platform quotes take `hubCode` the same way, so the quote's
  pickup point is the order's. Only an edit that changes the point recomputes the city, so a hub whose zone was
  switched off can still be edited and closed. Stock stays in the storefront (PRD A10).
- **Delivery slots (task L28, 5 Dec 2026; PRD SLT-1 to SLT-4).** `SlotTemplate` is a hub's weekly window (weekday,
  start and end in minutes after local midnight, capacity in orders, cut-off in minutes), effective-dated with
  `validFrom`/`validTo`; the window never changes, capacity and cut-off may. A template on a date is one slot,
  `slotId` = `<templateId>@<YYYY-MM-DD>`, worked out by `src/domain/slots.ts` (IST, holidays, dates in force); slots
  are not stored. `SlotBooking` is a place in a slot: `HELD` with `holdExpiresAt` during a checkout, `CONFIRMED` with
  the order, `RELEASED` when let go or moved from. A slot's places taken are its unexpired holds and its confirmed
  bookings whose order is not cancelled, so lapsed holds and cancelled orders free their place without a job. Every
  write that takes a place (a hold, an order without a hold, a move) counts and writes under
  the slot's advisory lock in one transaction, judging expiry and cut-off by the database clock (`clock_timestamp()`)
  so API processes whose clocks differ agree; an order confirms its hold with a guarded update under the same lock in
  the order's own transaction. A hold ends at the cut-off at the latest; slot ids beyond the horizon are not found. A
  move takes the order's slot lock first, re-checks that the order is not yet picked up, releases the old booking and takes the new place
  in one transaction. Storefronts are held to the cut-offs; staff are not, but never above capacity. Settings
  `slots.holdMinutes` (10) and `slots.horizonDays` (14).
- **Routes and stops (task L29, 5 Dec 2026; PRD RTS-1, RTS-2, RTS-6).** `Route` is one vehicle and driver working a
  hub's orders on a local date and shift (`startsAt`/`endsAt`), numbered `RUT/<fy>/<n>`; `RouteStop` is a pickup or a
  drop of one order, in `seq` order. The trip model is kept: assigning a route calls `SourcingService.assign` for each
  order in one transaction (compliance, vehicle type, cash limit, hire), so each order has its own trip (`Trip.routeId`)
  with its own proof of delivery, arrival check and failed delivery. A stop's status is read from its order's trip and
  the route's progress from its stops (`src/domain/routes.ts`); only `PLANNED`, `ASSIGNED` and `CANCELLED` are stored.
  `Order.routeId` marks an order on a planned or assigned route: single assignment, offers, auto-dispatch and carrier
  booking refuse it (`ORDER_ON_ROUTE`), and cancelling its trip or the order takes it off. Route changes run under the
  route's advisory lock (7201), each order under `lockOrder`; the busy check leaves out the route's own trips. A route
  hire is split over its orders' trips in whole paise; without one, each trip is paid by the earning rule. The driver gets
  one `ROUTE_ASSIGNED` message. Drivers and suppliers read their own routes only, without prices or receivers' numbers.
  **L29b, as fleets run routes:** a route's trips hold its vehicle and driver only during its shift while they are
  `ASSIGNED` (`busyIn` in `sourcing.ts`), and at any hour once any of its stops has started; set against a route, a
  single trip not started holds them in its planned time only. A route takes any vehicle type whose
  `payloadKg` carries its peak load (`peakLoadKg`: weight on at pickup, off at drop, in stop order), checked on assign,
  on adding orders and listed by `GET /routes/:id/vehicles` (smallest first, with drivers free in the shift). Orders
  from the hub are loaded at the start (their pickups join the leading pickup block); others get a pickup and drop at
  the end. Orders can be added to an assigned or running route until its shift ends: each gets its trip with the route's
  crew at once, with an optional hire split over them that is added to `Route.hirePricePaise`. A fixed route hire
  (`Route.hirePricePaise`) stays whole when an order leaves: `shareLeavingHire` (`route-hire.ts`) shares the leaving
  trip's hire out over the unsettled trips left (`shareOutPaise`), each keeping its own, with a guarded update, the
  earning rule cleared, and a trip note without amounts. Reordering an assigned route checks the payload. Cancelling a
  route's trip takes the route's advisory lock (`lockRoute`) before the trip moves, like every route change.
- **Route planning (task L30, 5 Dec 2026; PRD RTS-4, RTS-5, RTS-7).** The problem is pure (`src/domain/route-plan.ts`):
  times in seconds from the shift start, point 0 the hub, a travel matrix estimated from straight-line distance ×
  `routing.roadFactorBp` (13,000 = 1.3) at `fares.citySpeedKmph`, each stop taking `routing.serviceMinutes`. Orders
  from the hub are loaded at the start; an order's drop must fall in its window (its slot, else the shift) and a
  vehicle's load (weight, and parcels when it has a limit) is checked over the whole sequence. Solvers sit behind
  `RouteSolver` (`src/modules/route-planner.ts`): **VROOM** (vroom-express, BSD licence, image
  `ghcr.io/vroom-project/vroom-docker:v1.14.0`, given our own `matrices.car` so it needs no road engine) when
  `ROUTE_PLANNER_URL` is set, as shipments with capacity `[kg, parcels]` and time windows; otherwise the **built-in**
  cheapest-insertion planner (orders by latest drop window, ties within 0.5 % or 50 m broken by earlier drops; an order
  away from the hub tries the 4 pickup places with the least detour; a route is driven only from where the new stops go
  in, and places whose distance cannot win are skipped). Each vehicle carries at most 80 orders (VROOM `max_tasks`); a
  shift under way is planned from now. A VROOM
  error, refusal or timeout (30 s) falls back to the built-in planner with a note on the plan. Orders no vehicle of the
  fleet could carry are left out first with `TOO_HEAVY` or `TOO_MANY_PARCELS`; others the solver could not fit are
  `NO_FIT`. `POST /route-planning/plan` (ADMIN, OPS; at most 200 orders and 30 vehicles) saves nothing and answers the
  routes with planned arrivals, distance and peak load, the orders left out with a reason (`NOT_AVAILABLE`,
  `NO_LOCATION`, `OUTSIDE_SHIFT` too) and the hub for the map. `POST /route-planning/apply` (at most 200 orders) creates the planned
  routes in one transaction, each order under `lockOrder` in sorted order and claimed with the same guarded update as adding
  an order by hand, so an order taken since refuses the whole apply. `POST /routes/:id/replan` re-orders a route's
  stops: stops already reached stay first with their planned times, locked stops (`RouteStop.locked`,
  `PUT /routes/:id/stops/:stopId/lock`) keep their order, the rest are inserted around them and timed from the last stop
  reached (from now, on a route under way); an assigned route keeps its payload check. Every step of a route's trip takes
  the route's lock first, so a driver reaching a stop waits for a re-plan or reorder in progress. `POST /routes/:id/move-order` moves an order between two planned routes of one hub, both under
  `lockRoute` in id order. `GET /route-planning/board` (staff) gives each route's drops, delivered, failed, late stops
  (past `plannedAt` plus `routing.lateGraceMinutes`), minutes behind, next stop and the driver's last position time.
- **Route planning, as fleets plan (task L30b).** *Road times:* `MapsService.matrix(points, profile)` asks the maps
  provider's distance matrix (Mappls `route/dm/distance_matrix/{driving|biking|trucking}`, at most 50×50 a request, 4
  at a time) for the cells it does not have, caches each cell 30 minutes, and leaves a cell the provider cannot answer to
  the straight-line estimate; plans report `travel` (ROAD, MIXED or ESTIMATE) and a `travelNote`. Applying or re-planning
  fetches the matrix before its transaction and reads only the cache inside it (`cachedOnly`), so no provider call is
  made while rows are locked. The profile comes from the vehicle type (`routeProfile`: TRUCK, CAR, TWO_WHEELER).
  *Capacity:* weight, parcels and litres (`Order.volumeL`, the vehicle type's or fleet row's `volumeL`); VROOM gets
  `[kg, parcels, litres]`. A vehicle goes back to the hub for another load only when no vehicle takes the order on the
  load it has. *Entry rules (CTY-1):* `EntryRule` (city, optional zone, weekdays, `fromMinute`-`toMinute`, `minGvwKg`,
  `validFrom`/`validTo`, `source`, `verify`) are pure in `src/domain/entry.ts`; a rule binds a vehicle of at least its
  weight, and one of unknown weight always (fails closed). A stop's drop or pickup may not fall in a ban binding the
  vehicle (`allowedWindows` cuts the windows); VROOM is used only when all vehicles share one entry class. Rules are
  ended (`POST /entry-rules/:id/end`), never edited; `POST /cities/:id/entry-rules` and the Bengaluru pack need ADMIN or
  COMPLIANCE, the list is staff-only. An assigned route's stops carry `entryBan` when planned inside one. *On the road:*
  `POST /routes/:id/move-order` moves an order onto or off an assigned route (its trip made or cancelled, `note` needed
  leaving an assigned route, `hirePricePaise` for the target); re-planning a running route starts from the driver's
  last position when fresher than `STALE_SIGNAL_MIN`, else from the last stop reached, with the reached stops' load
  still counted. The board's `etaAt` per stop and `expectedLate` per route come from the same start (`etaFrom`).
- **The receiver's day (task L36).** `ReceiverService` ticks each minute (not in tests, which call `tick(now)`): from
  `receiver.noticeFromMinute` (India time) on a route's day it sends `DELIVERY_WINDOW` (the slot, else
  `receiver.windowMinutes` around the planned arrival) to each delivery from a hub on an assigned route, and
  `DELIVERY_NEXT` to the next drop's receiver once `RoutePlanningService.progress` estimates it; `Trip.windowNoticeAt`
  and `nextNoticeAt` are claimed by a guarded update so each goes once. Since L41 the window told is kept
  (`Trip.windowFrom`, `windowTo`); a re-plan of an `ASSIGNED` route stamps `windowRecheckAt` on its trips not yet at the
  drop, and the next tick sends `DELIVERY_WINDOW_CHANGED` when `windowMoved` (either end `receiver.windowMoveMinutes` or more,
  15 by default), or `DELIVERY_WINDOW` to a receiver whose window was unknown at the day's message. Both the day's
  message and a correction claim the trip against the stamp read and the window told, so a re-plan during a check
  fails the claim and is checked again by the next tick. A slot the route is now planned to miss (planned arrival after its end)
  is not told as the window: `deliveryWindow` gives the window around the planned arrival. The tracking link adds
  `GET public/track/:token/delivery` (window, drops before, estimate, note, what may change), `POST .../instructions`
  (`Order.receiverNote`, 2 to 300 plain characters), `GET .../slots` and `POST .../slot`: before the route leaves and the
  slot's cut-off the trip is cancelled off the route and the order moved (`SlotsService.rebookIn`); a held delivery is
  booked again. Writes are limited per link token (`RateLimit` `by: 'param'`) and per address. A held trip moves to
  `REBOOKED` (system only) by the link or `POST trips/:id/rebook` (ADMIN, OPS): the order is open again with
  `attempts` + 1, its parcels are scanned afresh, the old stop stays as failed (`claimOrder` refuses the same route), a
  fixed route hire is shared over the route's other trips and the attempt's hire set to 0. Since L42 a REBOOKED trip
  with hire of its own is settled through `FinanceService.buildSettlement` like a verified POD (`NO_HIRE_ON_ATTEMPT`
  when its hire was shared); paying it leaves the trip REBOOKED (no move to SETTLED). `ENDED_TRIP_STATUSES`
  (cancelled, rebooked) are left out wherever the order's live trip is looked up. `DELIVERY_MISSED` asks the receiver to
  choose a slot after a hold while attempts are left (`receiver.maxAttempts`, default 3). Since L43 the notices
  cover reverse pickups too: `noticeWhere` takes a delivery in its drop statuses and a `toHub` order while `ASSIGNED`,
  the window is the pickup stop's, the next visit is `nextVisitIndex` (a drop, or a reverse pickup's pickup, from the
  board's `detail[].toHub`), and the texts are `PICKUP_WINDOW`, `PICKUP_WINDOW_CHANGED` and `PICKUP_NEXT`. Reverse pickups:
  `Order.toHub` with a hub code swaps the ends (collected at the address sent, dropped at the hub), refuses COD and
  fare at the drop, and `loadsAtHub` keeps it out of the hub's loading at the route's start.
- **Reports, slot fees and transfers (task L37).** `SlotTemplate.feePaise` (0 to Rs 2,000, `slotFeeProblem`) rides on
  each `Slot`; `OrdersService.create` adds it with `withSlotFee` as a `SLOT_FEE` fare line (a manual price becomes a
  `FREIGHT` line), and `SLOT_FEE` is one of `BOOKING_EXTRA_LINES`, so the driver's earning, the liability cap and a
  re-priced trip leave it as it was. A changed fee applies to orders booked after it. `SlotsService.rebookIn` refuses a
  receiver's move into a slot whose fee is above the order's `paidSlotFee` (`SLOT_COSTS_MORE`), and `openAt` filters the
  link's list the same way. `Order.transferToHubId` (relation `HubTransfersIn`) marks a transfer: `transferToHubCode`
  with `hubCode` goes through `OrdersService.asTransfer`, which copies the receiving hub's address into the drop and its
  contact phone into `consigneePhone` (so the POD code goes there) and refuses `TRANSFER_NEEDS_HUB`, `TRANSFER_OR_DROP`,
  `SAME_HUB`, `TRANSFER_NO_SLOT`, `TRANSFER_OR_RETURN` and, in `doorTerms`, `TRANSFER_NO_DOOR_PAYMENT`. It loads at the
  sending hub like any hub order (`loadsAtHub`); the receiver's notices, slot changes and rebooking leave transfers out.
  `GET route-planning/board` adds `transfers` (the day's by `reportingAt`, with `direction` IN or OUT for the hub
  asked). `DeliveryReportsService.report` reads up to 1,000 routes of a range of at most 31 days (`reportRangeProblem`),
  turns each into drops (`reportRoute`: outcome by `stopStatus`, done time by `stopDoneAt`, promise = the slot's end or
  `expectedDeliveryAt`, cost = the non-cancelled trips' hire plus `RouteCost`) and adds them up with the pure
  `deliveryReport` (rows per hub and day, `bySlot`, totals; averages in whole paise by `perUnitPaise`). Staff call
  `GET reports/deliveries` (ADMIN, OPS, FINANCE; `hubId` or `ownerId`), storefronts `GET platform/reports/deliveries`
  (their customer's hubs; `hubCode`).
- **Webhook sequence, secret overlap and platform endpoints (task L38).** `WebhookEvent.sequence` (BIGSERIAL, unique)
  is taken with `nextval` in `recordEvent`, after the change it reports was written in the same transaction, and put in
  the body as `sequence`; a later change to the same order that waits on the first one's row locks gets a higher
  number. `rotateSecret` locks the endpoint row, moves the current `secretEnc` to `previousSecretEnc` with
  `previousSecretUntil = now + keepOldSecretHours` (`overlapUntil`: 0 to 72 whole hours, 24 by default; 0 clears it),
  and the sender signs with `signWebhookAll([current, previous while it lasts])`, which writes two space-separated
  `v1,` signatures. `PlatformWebhooksController` (`/platform/webhooks`) gives an API client the same endpoint, test,
  delivery-log and redeliver actions as admins, scoped by `client.clientId` (`redeliver(id, clientId)` matches only
  deliveries to the client's own endpoints); `WebhookEndpoint.createdById` is null for an endpoint a platform added,
  and `offByOperator` (set when staff switch it off) keeps the platform from switching it on. The worker sends a batch
  in `sequence` order. Outside production `postJson` allows only loopback among private addresses (`allowLoopback`).
  The connectors keep the highest trip-event sequence written back per store order (`Shop.sequences`, bounded like `booked`) and
  skip a `trip.*` event below it.
- **Receiver pays and stranded bookings (task L39).** The booking app's pay choice sends `receiverPays`; the booking
  API's `payerCheck` (before the duplicate question) refuses it with `paymentMode: ONLINE`, without `consigneePhone`
  (`RECEIVER_PHONE_NEEDED`) or while the customer owes cancellation fees (`RECEIVER_PAYS_FEES_OWED`), and the booking
  view carries `fareAtDrop`. `SlotsService.stranded(hubId)` reads the `CONFIRMED` bookings of the hub still ahead on
  orders not yet picked up that can be stranded (all of a closed hub's; else those on a holiday or in a template with
  an end), up to 2,000 (`truncated` beyond), and keeps those `strandedReason` names (`HUB_CLOSED`, `HOLIDAY`, or `SLOT_ENDED` when
  `slotOn` no longer gives the slot); staff read them at `GET hubs/:id/stranded-bookings` and the console lists them on
  the hub's slot page.
- **Arrival changes pushed (task L40).** `RoutePlanningService.replan` keeps what `writeStops` wrote (each stop's new
  place and time); on an `ASSIGNED` route `tellEtaChanges` compares each drop stop (the stop trip events report; for a
  `toHub` order the hub) with `RouteStop.toldPlannedAt` (else its time before the re-plan) and, when `etaChanged`
  (`webhooks.etaChangeMinutes` or more, 15 by default) or no time was known (an order added on the road), records `order.eta_changed` in
  the same transaction and moves `toldPlannedAt`; otherwise it fixes `toldPlannedAt` at the time already known, in one
  statement, so small moves that add up are told. `TripsService.recordTripEvent` also sets `toldPlannedAt` to the
  arrival it sends.
- **Cash on delivery (task L35).** `Order.codPaise` (the goods' value, capped by `cash.codMaxPaise`) and
  `Order.fareAtDrop` (forces `paymentMode` CASH). `CodCollection` (one per order and trip: amount, `mode` CASH or UPI,
  `reference`, `outstandingPaise` still on the driver, `remittanceId`) and `CashCollection.mode`/`reference` for fares.
  `CodService.collect` locks the trip, needs `AT_THE_DROP` and the exact amount, and posts driver cash (or bank for UPI)
  against `COD_PAYABLE` for the merchant; `CashService.collect` does the same for a fare at the drop.
  `TripsService.submitPod` calls `requireDoorPayments` (unless returning to the sender). The route's cash-up
  (`CashDeposit.routeId`, unique; `expectedPaise`, `shortPaise`, `note`) runs under the driver's cash lock, takes the
  count off the route's open collections oldest first with guarded `updateMany`, and posts cash against driver cash;
  `CashService.deposit` allocates over fare and COD collections the same way. Remittances (`CodRemittance`, numbered
  `COD/<FY>/<n>` from `nextCounter`) are drafted under an advisory lock per merchant from collections with nothing
  outstanding and no statement; paying moves DRAFT to PAID with a guarded update and posts `COD_PAYABLE` against bank;
  withdrawing releases the collections. Netting (task L44): `nettingOn(Party.codNetting, cash.codNetFreight)` decides;
  `pickNetting` takes whole open invoices of the merchant (status ISSUED, no statement, oldest first, at most 500 looked
  at) while they fit in the COD; each is held with a guarded `updateMany` (`Invoice.remittanceId`, `nettedPaise` = total
  less cash and online received), the statement keeps `codPaise`, `nettedPaise` and `totalPaise` (paid). `payInvoice`
  refuses an invoice on a statement (`ON_REMITTANCE`); paying the statement posts `COD_PAYABLE` against bank for the
  total and `COD_PAYABLE` against `CUSTOMER_RECEIVABLE` per invoice on its trip, and marks the invoices PAID (count
  checked); withdrawing releases them. A UPI collection is ready only once finance confirms it (`upiConfirmedAt`); a
  rejected one becomes CASH owed by the driver (driver cash against bank). References are unique on both collection
  tables and checked across them. A door payment is refunded (`/cod/refund`, `/cash/refund`, reversing entries, a
  `COD_REFUNDED` or `FARE_REFUNDED` event) before `deliveryFailed`, which refuses while one stands; the cash-up needs the
  route COMPLETED. `PlatformCodController` shows a client its own merchant's statements. The
  driver web and native apps show a door payments card; the connectors map Shopify and WooCommerce COD orders.
- **Checkout slot picker and store connectors (task L34).** `ApiClient.embedKey` (`pk_` + 18 random bytes, not secret)
  and `embedOrigins` (normalised origins, https only in production). `EmbedController` (public): `GET embed/slots`,
  `POST embed/holds`, `DELETE embed/holds/:id`, each with `key` and checked against the request's `Origin`; holds go
  through `SlotsService.hold` as the client's (`SlotBooking.viaPicker`), rate limited per address, and may take at most
  `pickerHoldCap(capacity)` (half, rounded up) of a slot's places, counted under the slot's lock. `GET embed/slot-picker.js` serves
  `SLOT_PICKER_JS` (ES5-level code, a shadow root, CSS custom properties, `lms-slot-held` and `lms-slot-released`
  events; writes the hold, slot and the slot's hub into the target inputs; lets the hold go on a new address) with
  `Cross-Origin-Resource-Policy: cross-origin`. CORS is a per-request delegate: any origin for `/api/v1/embed/`, the
  configured origins elsewhere. `apps/connectors` is a separate Node service that calls only the storefront API with
  each store's key: Shopify (OAuth install with a signed, shop-bound state; `orders/paid`, `orders/create` for cash on
  delivery, `orders/cancelled`,
  `app/uninstalled` and compliance webhooks checked by HMAC; fulfilment and fulfilment events through the Admin GraphQL
  API) and WooCommerce (order webhooks checked by HMAC; notes, meta and status through the REST API). The platform's
  events reach it at `/events/<shop id>` (Standard Webhooks). Deliveries are processed once (`firstSeen`, forgotten on
  failure so the retry runs); orders map purely from the store's order, so a retry sends the same request; booked
  references are kept per shop (bounded), `IDEMPOTENCY_CONFLICT` counts as booked, and `HOLD_EXPIRED` is retried once
  without the hold. Store secrets are sealed with AES-256-GCM under `CONNECTOR_DATA_KEY` in one JSON file, read again
  whenever it changed on disk (the add-shop command writes it too) and changed through `update`, on the shop as stored.
- **Status webhooks, the OpenAPI document and sheet upload (task L33).** `WebhookEndpoint` (per API client: `url`,
  `events` (empty = all), `secretEnc` (AES-GCM with the data key), `active`), `WebhookEvent` (the outbox: `type`,
  `orderId`, `payload` `{type, timestamp, data}`) and `WebhookDelivery` (per event and endpoint: `status` PENDING,
  SENDING, SUCCEEDED, FAILED; `attempts`, `nextAttemptAt`, `lastStatus`, `lastError`). `recordOrderEvent(tx, …)` writes
  the event and its deliveries in the caller's transaction: order create (`OrdersService.create`), cancel
  (`closeOpenOrder`, which the platform cancel now uses too), slot move (`SlotsService.move`), trip assigned
  (`SourcingService.assign`), every trip status change (`TripsService.move`) and POD verified. `WebhooksService.runDue`
  (every 5 s, not in tests) claims due deliveries with `FOR UPDATE SKIP LOCKED`, sends one order's events to one
  endpoint in order and others in parallel (10), signs them per Standard Webhooks (`domain/webhooks`), and retries on
  5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h; a delivery stuck in SENDING for 2 minutes is retried; events are dropped
  after 30 days. Sending (`postJson`) follows no redirect, times out after 10 s, and in production refuses any address
  on a private network, checked on the looked-up address used for the connection and on an IP in the URL. Admin routes:
  `GET/POST /api-clients/:id/webhooks`, `PATCH …/:wid`, `POST …/:wid/rotate-secret`, `POST …/:wid/test`,
  `GET …/:wid/deliveries`, `POST /webhook-deliveries/:id/redeliver`. `GET /platform/openapi.json` (public) serves the
  OpenAPI 3.1 document built in `modules/platform-openapi.ts`; a unit test keeps its paths equal to the platform
  routes. `POST /orders/upload` (ADMIN, OPS; `{customerId, csv, dryRun?}`, at most 500 rows) reads the sheet
  (`domain/sheet`), resolves `hubCode` + `slotDate` + `slotStart` to a slot, checks each row with the order form's DTO,
  and creates each row through `OrdersService.create` (channel UPLOAD, `externalRef` = the row's reference); a row
  already uploaded for the customer is reported, not made again, and two uploads racing are kept to one order by an
  advisory lock taken in the order's own transaction. `GET /orders/upload/template.csv` gives a blank sheet.
- **The own fleet (task L32).** `Party.employment` (GIG, EMPLOYED), `employerId` (a customer; null for the client's own
  staff), `homeHubId`; `PUT /parties/:id/employment` (ADMIN, OPS, SUPPLY) cancels future shifts when a driver becomes gig; it refuses a suspended driver or one under a deactivation (the notice
  cannot be skipped), an agency's driver (`AGENCY_DRIVER`) and, when the employment or employer changes, a driver with a
  live own-fleet trip (`HAS_LIVE_TRIPS`); made employed, the driver's open offers are withdrawn (and `accept` refuses
  them) and shifts at hubs not the employer's are cancelled.
  `DriverShift` (driver, hub, `startsAt`/`endsAt`, `cancelledAt`): `POST /shifts` adds one per day of a range and
  weekdays under `pg_advisory_xact_lock(hashtext(driverId))` (the lock every assignment takes), refusing overlaps and
  shifts longer than `routing.maxShiftMinutes`; `POST /shifts/:id/cancel` refuses while an own-fleet trip falls in it;
  `GET /shifts` (staff), `GET /me/shifts` (driver). `SourcingService.assign`, through which every assignment passes
  (single, route, added to a running route, moved), applies `crewProblem` (employer's orders only, no hire) and, for an
  employed driver, a shift covering the whole trip (at the route's hub); the trip gets `ownFleet` and hire 0.
  Dispatch's `canTake` skips employed drivers. The gig report and the late-payout alert leave out `ownFleet` trips; the
  deactivation-notice rule in `setStatusByStaff` binds gig drivers only. `Party.ownStore` (`PUT /parties/:id/own-store`,
  ADMIN) is copied to `Order.ownGoods` when an order is taken, and the trip keeps `ownFleetEmployerId` from assignment;
  from those `transportInvoiceDue` decides whether `createInvoice` runs (`NO_TRANSPORT_INVOICE`); a trip needing none
  closes when its settlement is paid. `RouteCost` (DRIVER, VEHICLE, FUEL, TOLL, OTHER; negative with a note, total per
  kind never below zero, under the route lock, only on an ASSIGNED route; the report counts cancelled routes with costs
  and shows routes with no orders left as `unallocatedPaise`): `GET/POST /routes/:id/costs` and `GET /reports/delivery-cost` (ADMIN,
  OPS, FINANCE) share each route's hire plus entries over its live trips' orders (`costPerOrder`). Planning returns
  `onShift` and `shiftNote`.
- **The driver's route (task L31).** `Parcel` (order, `seq`, unique `code` = order number + `-seq`, `loadedAt`/`droppedAt`
  and who) is made by `POST /orders/:id/labels` (ADMIN, OPS; under the order's lock; one per package, at most
  `MAX_PARCELS`, added later without renumbering). `POST /trips/:id/scans` (driver or supplier of the trip, scoped as
  every trip route) takes `{code, stage}`: LOAD only at `AT_PICKUP`, DROP at `AT_DROP` or `UNLOADED`; a guarded
  `updateMany` makes a repeat harmless. `LOADED` with parcels not loaded needs `note`, and POD with parcels not dropped
  needs `shortageNote` (not for a return to sender); either raises a `PARCELS_MISSING` trip event and alert with the codes.
  `Trip.failReason` (`FailReason`) is set by the failed-delivery step; only RECEIVER_ABSENT and PREMISES_CLOSED wait out
  `safeguards.failedDeliveryWaitMin`; the others need a note. A failed drop clears the order's drop scans and a cancelled
  trip all its scans. `Pod.signatureFileId` must be an image uploaded for the same trip and counts as proof. A route's stops carry `parcels` progress and the trip's `failReason`. The web Code 128 encoder (set B, checksum
  mod 103) is in `apps/web/src/lib/barcode.ts`; the native app scans with expo-camera and queues scans offline.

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

### 16.18 Platform drivers' rights (L24)

- **Terms (s.12).** `DriverTerms` versions with the text in three languages; after the first, a version takes effect
  at least `gig.termsNoticeDays` (14 by default) after it is published, and versions are published in date order. Acceptance is a `Consent` with
  purpose `DRIVER_TERMS`, one per driver and version under an advisory lock.
- **Automated decisions (s.13).** `automatedDecisions` builds the explanation from the dispatch settings, the earning
  rules in force and `gig.payoutDays`, so it cannot drift from what the system does; it names the one dispatch
  exception (cash bookings skip drivers over the cash limit).
- **Deactivation (s.14).** `Deactivation` rows: `NOTICE` → `IN_EFFECT` (on its date, unless an appeal waits; the cron
  query and the update both check that) → `WITHDRAWN` or `REVERSED`. Only an active, unerased driver is deactivated,
  one open notice at a time (advisory lock per driver). The party's status follows the rows: `syncStatus` reads them
  under an advisory lock per driver and suspends while one is in effect or reinstates when none is, never an erased
  party (`Party.erasedAt`, set by the erasure). The cron also repairs a driver whose status drifted (a failed status
  change). The appeal is decided by someone other than the issuer; staff can record an appeal made by phone.
  `setStatusByStaff` and `PATCH /users` refuse the other ways to suspend or reinstate a driver, and no erased party
  is made active again (`409 ERASED`).
- **Payouts (s.15).** The statement lists each delivered trip's due date and every supplier-side charge with its
  reason (the note, or the standard reason of its kind); a deduction without either is refused. `PAYOUT_LATE` alerts.
- **Grievances (ss.17, 18, 22).** Driver tickets are help-desk tickets with `forDriver`, their own categories, the
  resolve clock from `gig.disputeReportDays` (14 by default), pushes to the driver's logins, and the support contact, committee and Board.
- **State report (s.21).** Paid settlements of drivers in a range, with the worker IDs, as JSON or CSV (text cells
  that start with a formula character are neutralised; numbers are not).

### 16.19 The native driver app (L12)

- **Where.** `apps/driver`: Expo SDK 58, React Native, TypeScript; outside the npm workspaces (own lock file), with
  its own typecheck and tests in the gate (skipped when its packages are not installed).
- **Session.** The partner OTP; the refresh token in the phone's keystore (SecureStore), written before anything else
  after each renewal, since the old one is spent. The user is kept on the phone, so the app opens with no signal and
  renews the session when the signal is back; only a refused refresh token signs the driver out. A session that ends
  by itself stops location sharing and returns to the sign-in.
- **Position.** A background location task (an Android foreground service with a lasting notification while online)
  pings at the server's interval. Taken offline (a timeout in a tunnel) during a trip, it goes online again at once
  with the same vehicle; the server refuses a suspended driver, so this never undoes a deactivation. Arrivals and the
  emergency button take a fresh fix within a few seconds or the last known one; the server judges freshness.
- **No signal.** Loading, starting, unloading and preset messages wait in an ordered queue on the phone (at most 200;
  a full queue drops its oldest message, never a step). A step whose earlier send arrived with the answer lost is
  counted as sent when the trip is already at or past it. A new step queues behind waiting ones; an arrival waits for
  them to be sent. Arrivals are never queued.
- **Push.** Expo push tokens (`DeviceToken`, one row per phone, five per login) beside the browsers' subscriptions;
  `PushService.send` reaches both and forgets a phone the push service reports as gone.
- **Release build.** Refuses to start with the placeholder API host or plain http; no Android backup, no storage
  permissions; the camera for proof photos and receipts only.

### 16.20 Console screens (L11)

- **Where.** `apps/web/src/staff`, one file per area; the rules each form checks before sending are pure functions in
  `apps/web/src/lib` (`settingsInput`, `fares`, `zones`, `dispatch`, `gig`, `helpdesk`, `console`) with unit tests.
  The API checks everything again; the screens give the message early.
- **Who sees what.** `lib/perm.ts` copies the `@Roles` of each route; a route guard hides a page from a role the API
  would refuse, and the nav hides its link. Routes without `@Roles` are open to all staff, so their pages are too.
- **Settings.** One editor for every group: the input follows the stored value and the setting (rates shown in per
  cent and sent in basis points, money in rupees and sent in paise, lists of words or of whole numbers); a group saves
  as a whole and the API refuses a bad value with the field named.
- **Rules that are never edited.** Fare and earning rules, driver terms and zones keep their history: a new rule or
  version is added and the old one withdrawn or replaced. A rule withdrawn before it starts reads as ended.
- **Masked values.** Carrier credentials and API keys come back masked or not at all; the carrier form leaves masked
  values out and refuses a masked value typed back, so a save never overwrites a credential with its mask. A new API
  key is shown once and kept only in the screen's state.
- **Order page.** For an open order, each carrier's price with the margin left and booking; the carrier bookings with
  cancel (an admin can force it); drop changes for same-city orders: priced first, accepted with a note of how the
  customer agreed, history.
- **Times.** Dates of the State report are India dates (midnight IST), whatever the browser's zone.

### 16.21 The customer booking web app (L10)

- **Where.** `apps/web/src/book`, served at `/book` from the same build as the console and the driver web app; a
  customer token is refused everywhere else (BKG-1). Texts in English, Hindi and Kannada (`strings.*.ts`, all keys
  and placeholders checked by a test); the language picker also saves the choice for messages.
- **Branding.** `GET /public/branding` (name, colour, logo path, customer care) before sign-in; the colour is checked
  on the server and again in the app before it is used. The logo is one stored file an admin uploaded on its own,
  served at `/public/branding/logo` with `nosniff`, a short cache and a JSON 404 when the file is gone; no trip's,
  document's, proof's or ticket's file can become the logo, nor the logo any of those.
- **Booking.** Points from the phone's position or a pasted map link (no map pin or address search until L17); times
  are read and shown as India time. The price card lists the fare lines, carrier's risk, earlier cancellations and
  GST, which add up to the total; the cancellation fees and the operator's details are shown before booking. The
  booking is made on the quote with the price shown; a price that moved sends the customer back to the new one, and
  the server alone decides whether a quote has expired.
- **After booking.** Live status and position over the booking stream (L8), the pickup code, preset messages and the
  masked call while the trip is live, cancel with the fee for the stage, the drop change (price first, then accept),
  charges with their receipts, the receipt page, and help requests and claims with photos uploaded once per form.


### 16.22 Install kit and releases (L19)

As built (4 Dec 2026). PRD INS-1 and INS-2; the procedures are in `docs/INSTALL.md` and `docs/RELEASES.md`.

- **The install profile** (`deploy/install.example.json`, `apps/api/src/install/profile.ts`). One JSON file holds the
  settings groups, vehicle types, cities with their zones and fare rules, earning rules and carriers. `parseProfile`
  checks only the file's shape: unknown top-level keys, required codes and names, ISO times with an offset, and
  repeats within the file. Every error names its place, e.g. `cities[1].fareRules[0].validFrom`. Keys starting with
  `_` are notes and are removed before anything is sent. `applyProfile` then goes through the public API, signed in
  as an admin, so the values pass the same DTOs and domain checks as the console. The order is: settings, vehicle
  types (by code), cities (by code), each city's zones (by trimmed name) and fare rules, earning rules, carriers, and
  last the `channels` settings group, so a refused fare never leaves the booking app open. Each item is compared with
  what `GET` returns and only the differing keys are sent, named in the step label (`update city bengaluru
  (centreLat)`). The file wins for the values it lists; keys it leaves out are not touched. Carriers are saved every
  time, because their credentials come back masked. A fare or earning rule that already exists for the same vehicle
  type, service type or kind and the same `validFrom` instant (looked up filtered, not from a capped list) is
  reported unchanged and never edited. A new vehicle type listed as inactive is added, then withdrawn. The first
  refusal stops the run, and its message is prefixed with the step's label. A dry run reads what exists and lists the
  differing steps without sending them, so values are checked only on the real run.
- **The CLI** (`dist/install/cli.js`, wrapped by `deploy/configure.sh`). It runs inside the API container against
  `http://127.0.0.1:3000/api/v1`. The password reaches it through the container's environment, not its command
  line. It reads the profile from stdin. Exit codes: 0 applied; 1 the API refused a step; 2 a bad file, a bad login
  or a login that is not an admin.
- **Carrier credentials on saving.** A carrier saved again keeps its stored credentials when a credential key
  (token, secret, key or password) is left out, or is sent back in its masked form (`…1234`, or a URL ending `?…`).
  A masked value with nothing stored behind it is refused with `MASKED_VALUE`, never saved as the credential
  (`keepStoredCredentials` in `common/mask.ts`). This lets a profile or the console switch a carrier off without the
  token.
- **Release in /health.** `/health` adds `version` (the API's `package.json`) and `commit`. The commit is
  `GIT_COMMIT` when it is 7–40 hex characters, otherwise `unknown`. The Dockerfile takes it as a build argument, and
  compose passes `${GIT_COMMIT:-unknown}`.
- **Upgrade and rollback** (`deploy/upgrade.sh <tag>`, `deploy/rollback.sh <stamp> <commit>`, helpers in
  `release-lib.sh`). Both run as the checkout's owner. Under `sudo`, git refuses the checkout and the scripts stop.
  - **Upgrade.** It refuses a dirty tree or an unknown tag, and says "already on" only when both the checkout and
    `/health` are on the tag's commit. It takes a backup (the stamp is read from the backup's output), checks out the
    tag, builds, then starts. It waits up to `HEALTH_WAIT_SECONDS` (default 300) for `/health` to answer `ok` or
    `degraded` from that commit, read inside the API container.
  - **When an upgrade fails.** An EXIT trap prints a recovery step for the stage reached. Before start: check out
    the previous commit, with no data lost. After start: read the logs, re-run, or roll back to the backup. A re-run
    after a failure takes no second backup, because the data may already be migrated.
  - **Rollback.** It checks the dump with `pg_restore --list` inside the backup container (backups are root's
    0600), then asks for `ROLLBACK` unless `--yes` is given. It builds the previous commit, checking out back if the
    build fails. It stops the API, then in one `psql --single-transaction` drops and recreates `public` and replays
    the dump, so a failed restore changes nothing. The file archive is given to uid 1000 before the API image
    extracts it. It starts everything and waits for the previous commit; a pre-L19 release counts once it answers.
  - **Running both safely.** Both scripts run inside a `main` function, called on the same line as `exit`, so a
    checkout that replaces the running script cannot change what runs.

### 16.23 Online payments (L16)

As built (4 Dec 2026). PRD PAY-2 and PAY-3; the operator's guide is `docs/PAYMENTS.md`.

- **Adapters** (`src/payments/types.ts`): `checkConfig`, `createPayment` (returns the aggregator's order reference and a
  checkout: `REDIRECT {url}` or `SCRIPT`), `fetchPayment` (the aggregator's view, for reconciliation), `refund`,
  `verifyWebhook` (raw body and headers against the gateway's secret) and `parseWebhook` (to `PaymentNotice`s with a
  dedupe key each). `PaymentError(message, refused)` tells a refusal from an unreachable aggregator. The test
  aggregator `MockPayments` keeps its payments in memory, signs with HMAC-SHA256 in `X-Mock-Signature`, and is
  `testOnly`: listed, used and accepted by webhooks only outside production.
- **Data.** `PaymentGateway` (code, encrypted settings and webhook secret, one enabled at a time), `Payment` (unique
  per gateway and aggregator order; `CREATED`, `PAID`, `FAILED`, `EXPIRED`; the checkout kept to hand back),
  `Refund` (`PENDING`, `PROCESSED`, `FAILED`, with the error), `PaymentEvent` (unique per gateway and dedupe key: each
  notice is applied once, whether it came by webhook or reconciliation) and `PaymentReconciliation`. `Order` gains
  `paymentMode ONLINE`, `paymentStatus` (`NOT_DUE`, `AWAITING`, `PAID`) and `payBy`.
- **Booking.** The quote lists `paymentModes`; ONLINE needs the setting `payments.onlineBooking` and an enabled
  gateway. An ONLINE order starts `AWAITING` with `payBy`. Dispatch's due filter, staff assignment, carrier hand-off and
  the drop change refuse it while unpaid (the drop change always, `PREPAID_DROP_LOCKED`); so do a search started by
  hand and an offer to an agency or owner. Only the booking app creates ONLINE orders (the console's and the API
  channel's order forms accept CREDIT or CASH), and only an order still `AWAITING` can be paid. The amount is the
  invoice total for the order as it would be raised at that moment (`invoiceTaxFor`): it equals the quote's
  `totalPayablePaise` unless the tax settings changed in between, and it is what the invoice will charge. An attempt
  for the same amount under 10 minutes old is returned again; the attempt carries `payBy` to the aggregator as its
  expiry.
- **Applying a notice** runs in one transaction: store the event (skip a duplicate), then apply. Paid: lock the order,
  check the amount (a mismatch raises an alert and applies nothing), mark the payment with a conditional update (two
  notices of one payment under different keys mark and post it once), post Dr `PAYMENT_GATEWAY` / Cr
  `CUSTOMER_RECEIVABLE`, and move the order from `AWAITING` to `PAID`. A payment for an order no longer awaiting
  (cancelled, or paid by another attempt) has its refund recorded in the same transaction and sent after it. Refund
  processed: post the reverse; refund failed: alert `REFUND_FAILED`. A refund webhook naming an aggregator refund id
  not saved yet, while a refund of that payment waits for its id, rolls back and answers `503 TRY_AGAIN`, so the
  aggregator sends it again. Webhooks are accepted from any configured gateway with a secret, switched on or not:
  switching a gateway off stops new payments only.
- **Refunds** are recorded first (`recordRefund`: lock the payment row `FOR UPDATE`, check what is left with
  `refundDue`, `refundedSoFar` ignoring failed ones), so concurrent refunds cannot exceed the payment, then sent
  (`sendRefund`) with the refund's id as the reference, which adapters must pass as the aggregator's idempotency key.
  A refusal (`PaymentError.refused`), or an aggregator answer of FAILED, fails the refund and raises `REFUND_FAILED`.
  Anything else (unreachable, a timeout, an answer not saved) leaves it `PENDING` with no aggregator id and the reason
  in `error`. A job each minute sends again the refunds without an aggregator id recorded 2 minutes to a day ago; after
  a day it stops and raises `REFUND_UNCONFIRMED`. A cancelled booking (by the customer or staff) has its refunds
  recorded in the cancellation's transaction (`recordCancelledRefunds`) and sent after it; the cancellation fee goes
  to the next booking as for cash.
- **Unpaid bookings** are cancelled each minute once `payBy` passes. `closeOpenOrder` (in `order-close.ts`, so booking
  rules and payments do not import each other) expires the order's open attempts on every cancellation.
- **Invoices.** `onlineReceivedPaise` (paid, less refunds not failed) counts like cash collected: the invoice is raised
  `PAID` when the two cover it, and marking it paid posts only the rest. Paid online more than the invoice (the price
  lowered after paying) raises `ORDER_OVERPAID`. The booking receipt shows `paidOnlinePaise`.
- **Reconciliation** (`@Cron 04:30 Asia/Kolkata` for the India day before, or by hand) fetches each payment started on
  the day or refunded on it, every payment with a refund still pending, and payments still open from the three days
  before; it compares them with `compareWithProvider`. A refund without an aggregator id is first matched to the
  aggregator's by its reference. A paid payment or finished refund the platform missed is applied through the same
  notice path (dedupe key `reconcile:…`); other mismatches are stored for a person. A refund refused before it reached
  the aggregator is not compared.
- **Web.** The booking app offers the choice when the quote does, goes to the checkout after booking (or from "Pay
  now" on the booking), polls the payments every 5 seconds while awaiting, and shows refunds. Checkout addresses are
  followed only to the app's own pages or https (`checkoutTarget`); the test checkout returns to the path of its back
  address only (`safeBack`). The console has Admin → Payment gateways, Finance → Online payments with reconciliation,
  and an Online payment card with refunds on the order page.

### 16.24 Maps, routing and the live view (L17)

As built (4 Dec 2026). PRD RTE-1, CTL-1 and BKG-2; the operator's guide is `docs/MAPS.md`.

- **Adapters** (`src/maps/types.ts`): `checkConfig`, `route(points, profile)` (metres and seconds, or null for no
  road), `search(query, near, limit)` and `reverse(point)`. `MapsError(message, refused)`. `MapplsMaps` calls Mappls'
  `route_adv` (profiles `trucking`, `driving`, `biking`; longitude first), `geocode` and `rev-geocode` with the static
  key, a 6-second timeout, 204/404 as nothing found, 400/401/403/412 as refused and anything else as unreachable; the
  geocoder takes no location bias, so answers are sorted nearest first here. Answers outside India's box are dropped.
  `TestMaps` (`testOnly`): roads are the straight line × 1.4 at 20 km/h, seven Bengaluru places, `unreachable` and
  `noRoute` switches.
- **Data.** `MapProvider` (code, name, enabled, encrypted settings); one enabled at a time; test adapters are neither
  listed nor used in production. Settings group `maps` (`tileUrl`, an https address with `{z}`, `{x}`, `{y}`;
  `tileAttribution`).
- **Profiles** (`domain/maps.ts` `routeProfile`): up to 50 kg payload or `TWO_WHEELER` a two-wheeler, from 1,500 kg a
  truck, else a car.
- **Quotes.** `FaresService` asks `MapsService.roadFor` when a price needs a distance that was not given: a fare rule
  takes the road's metres and `ceil(seconds / 60)` minutes; a per-km rate card takes `ceil(metres / 1000)` km. Either
  is then `estimated: false`. `road()` never throws: no provider, no road or a failure gives null and the estimate is
  used, and so do settings that cannot be read; a failure also stops asking for 60 seconds. Roads are cached for an hour (2,000 entries, oldest out first) by
  `roadKey` (points to 4 decimals and the profile); saving a provider empties the cache. Saving takes an advisory lock
  (`maps-provider`), so two providers switched on at once leave one on. Place queries are trimmed before checking.
- **Places.** `GET /places`, `/places/reverse` (admin, operations) and `GET /booking/places`, `/booking/places/reverse`,
  `/booking/places/available` (customers, rate-limited). No provider is `503 MAPS_OFF`; a provider failure is `503
  MAPS_UNAVAILABLE`, and the app falls back to sharing a point.
- **Live view.** `GET /trips/live` (admin, operations; registered before `TripsController` so `/trips/live` is not
  taken for a trip id) lists up to 200 trips in `ASSIGNED` to `RETURNING` (not POD or later) with the last position,
  pickup and drop, due times, open trip alerts and `delayRisk`: `LATE_TO_PICKUP` (still assigned 15 minutes after
  reporting), `PAST_DELIVERY` (past the order's expected delivery or the trip's planned end), `WILL_BE_LATE` (loaded or
  in transit and the road time from the last position passes it; `UNLOADED` is not carrying), `STALE_SIGNAL` / `NO_SIGNAL` (no position for 10
  minutes). The first two are HIGH, the rest MEDIUM; sorted by level, then the earliest due. The road time left is
  cached per trip for two minutes, asked for at most 8 trips at once, and not asked while the provider is backing off
  (the view then shows no road time, never an error).
- **Web.** The booking app's `LocationField` searches addresses (after a 400 ms pause, three letters at least) when
  `/booking/places/available` says so, and looks up the address when a point is shared; a chosen place fills the PIN
  code and starts the details step's address, and never replaces an address the customer wrote (`suggestAddress`,
  `refill`: a field is refilled only while it holds what was filled). A moved pin's address lookup waits 600 ms and
  only the latest answer is used.
  The console has Admin → Maps and Operations → Live map (Leaflet 1.9.4, loaded only on that page; tiles only from an
  https tile address, `usableTiles`; tooltips are text nodes and the attribution is escaped), refreshed every 15
  seconds. nginx's CSP allows images from `MAP_TILE_ORIGIN` only (templated at start).

### 16.25 Porter adapter (L18)

As built (4 Dec 2026). PRD CAR-2; operator's guide `docs/CARRIERS.md` § Porter.

- `PorterCarrier` (`src/carriers/porter.ts`) implements `CarrierAdapter` against Porter's business API v1: `POST
  /v1/get_quote`, `POST /v1/orders/create`, `GET /v1[.1]/orders/:id`, `POST /v1/orders/:id/cancel`, header `x-api-key`,
  money as `{currency, minor_amount}` in paise (`porterPaise`: whole, non-negative, rupees only).
- `unservedReason` keeps to what Porter's API serves: a mapped vehicle type (two-wheelers), up to `maxKg` (20), both map
  points, both mobiles, and a reporting time at most `PORTER_ADVANCE_MIN` (30) minutes ahead.
- `book` quotes first, then creates with `request_id` = order number (non-alphanumerics as `-`, 22 characters at most) +
  `-` + the time in base 36; the cost is the create answer's estimate when above 0, else the quote. A failure while
  quoting inside `book` is rethrown as a refusal ("nothing was placed"). 401/403 and other 4xx answers are refusals
  except 408, 429 and anything mentioning "duplicate"; 5xx, timeouts, a body cut off mid-read and non-JSON are
  failures. A 2xx whose body has a numeric `code` outside 200-299 is read as that code. `CarriersService.book` releases
  a booking that failed with an unforeseen error as uncertain (staff check the carrier).
- Webhooks: the adapter interface's `verifyWebhook` now also receives the account's settings, so Porter checks the secret
  in the configured header (`Bearer` accepted; SHA-256 digests compared; an empty secret accepts nothing).
  `parseWebhook` reads `order_id` (or `order_details.order_id`) and `event` / `event_type` / `status`, keyed
  `webhook:<event>:<event_ts | timestamp | updated_at>`, or a hash of the body when there is no time. Polls are keyed
  `poll:<status>:<rider's vehicle or name>`, so a second rider's acceptance after a reopen is applied.
- `CarrierStop` gained `city` and `state`; the state is the name from the GST code (`src/domain/states.ts`).
- Tests: `porter.spec.ts` (fake server: settings, what is served, quote, book, refusal against failure, cancel, track,
  statuses, money, webhook secret and parsing); `test/porter.e2e.ts` (set-up, quotes, booking to delivered on callbacks,
  catch-up by asking, a reopen and a second rider, a cancel refused inside a 200, cancel, a refusal).

### 16.26 Demo mode (L26)

As built (4 Dec 2026). PRD ADM-5; operator's guide `docs/DEMO.md`.

- `DemoService` and `DemoController` (`src/modules/demo.ts`): `GET /demo`, `POST /demo/start` (`drivers` 1-20, default
  5; `vehicleType`, default `TWO_WHEELER`; `cityId`, default the first active city with a centre), `POST /demo/stop`;
  admins only. Without `DEMO_MODE=true` (`config.demoMode`, independent of `NODE_ENV`) start and stop are
  `403 DEMO_NOT_ALLOWED` and status says `allowed: false`. Start, stop and each beat run one at a time (a promise queue
  in the service). A start answers the status with `skipped: [{name, reason}]` for drivers that could not go online
  (a domain refusal from `goOnline`); `409 DEMO_NO_DRIVER_ONLINE` when none could.
- `Party.isDemo` (migration `20261207030000_demo_parties`) marks the demo drivers. A driver `i` is made in one
  transaction: the party with phone `demoPhone(i)` (`555` + 7 digits) and PAN `demoPan(i)`, a driving licence, a
  `DRIVER` user with no password, and its vehicle of the type (found by owner and type; new ones numbered `demoRegNo(i)`
  + `demoTypeTag(type)` unless a two-wheeler, the next free suffix when taken) with every document `VERIFIED` and
  `verifiedById` the starting admin; all reused on a later start. Drivers beyond the count are taken offline.
- The beat (`@Interval`, skipped under `NODE_ENV=test`, where tests call `tick(now)`), one at a time: each demo driver
  online with no trip accepts an offer at least `DEMO_ACCEPT_AFTER_MS` (6 s) old through `DispatchService.accept`, or
  wanders; with a trip it follows `demoStep(status)`: drive `DEMO_STEP_M` (400 m) a beat towards the site through
  `PresenceService.ping`, then `TripsService.transition` with that position (the arrival check sees it; a site with no
  point is reported with the current position); `LOADED` with the trip's pickup code; `UNLOADED` →
  `requestPodOtp(id, user, {reveal: true})` and `submitPod`. `OtpService.issue` returns the code when `OTP_DEV_ECHO`,
  or when `reveal` and `DEMO_MODE`; the HTTP route never passes `reveal`. Any error for one driver is logged and retried
  next beat, the others carry on. Whether the demo runs is held in memory.
- Web: Admin → Demo (`staff/Demo.tsx`, permission `demo.manage`), refreshed every 5 seconds.
- Tests: `domain/demo.spec.ts`, `modules/demo.spec.ts`, `modules/otp.spec.ts`, `test/demo.e2e.ts` (with codes not
  echoed; a site without a point; a restart with another type; two starts at once; a suspended driver left out; a stop
  during a beat), web `lib/demo.test.ts`.

### 16.27 Maker-checker for money and legal changes (L45)

- What: bank details (`Party` account, IFSC, UPI id), lane rates (add, remove), fare and earning rules (add, end),
  compliance rule edits and the settings groups named in `approvals.settingKeys` (default `gst`, `tds`, `taxModes`,
  `taxModesUnregistered`) change only when a second person approves. Each check is a setting (`approvals.bankDetails`,
  `rateCards`, `complianceRules`, all on by default), and so are the roles that approve (`approverRoles`, default ADMIN
  and FINANCE). The approvals group itself needs approval while any check is on, so one admin cannot switch them off.
- Who can approve (`USER_ACCESS`, L45 review): while any check is on, making a user with an approver role, changing a
  role into or out of one, and deactivating, reactivating or resetting the password of an approver wait too
  (`touchesApproverAccess`); else one admin makes a second approver, or takes one over with a new password, or
  deactivates the others so their change applies at once. The new password's hash waits in `secretEnc`. Other user
  edits apply at once (`src/modules/user-access.ts` writes both ways).
- Settings changes keep only the fields that differ from the group as it stands (`changedSettingFields`, read past the
  cache), so approving an older request never puts back a field a newer one changed; saving a group unchanged asks
  nothing.
- How: callers describe a change and call `ApprovalsService.submit` (`src/modules/approvals.ts`). Not needed: applied
  at once. Needed: the change is tried inside a savepoint and rolled back (the person asking hears at once what would be
  refused), then kept as a `ChangeRequest` (`PENDING`, the payload without secrets, a new account number encrypted in
  `secretEnc`). A later bank change for the same party replaces a waiting one (advisory lock per party). With no other
  active user holding an approver role, the change is applied at once and recorded `APPROVED` with the note "No other
  approver" (a one-admin install still works; add a finance user to get a second person).
- Deciding: `POST /approvals/:id/approve` checks `decisionProblem` (an approver role, not the person who asked, still
  pending: `NOT_AN_APPROVER`, `SELF_APPROVAL` 403, `NOT_PENDING` 409), claims the row with a guarded `updateMany` (two
  approvers at once: one wins) and applies it in the same transaction with the maker as author (rules keep
  `createdById`); the kind's rules are checked again, so a change that no longer fits (a rule ended meanwhile) is refused
  and stays pending. Reject needs a reason; the maker or an admin withdraws. `secretEnc` is cleared once decided; erasing a
  party withdraws its waiting bank changes and clears their details, and its lane rate requests lose its name; the
  data export lists bank changes. The install kit skips a rule or setting already waiting, so a re-run asks once.
- Responses: a change kept for approval answers the endpoint's usual status with `{pendingApproval: true,
  changeRequest}`; a party create or edit answers the party with `pendingChange`. Nest overwrites a status set on a
  passthrough response, so the status does not change. The console shows "Sent for approval" for both (`useAction`).
- Module layout: the rule and settings endpoints live in `rule-controllers.ts` and `settings-controller.ts`, so
  `fares.ts` and `settings.ts`, which ApprovalsService uses, never import it (a circular import left a dependency of
  TripsService undefined at start-up).
- Web: Admin → Approvals (`staff/Approvals.tsx`), a waiting bank change under the party's bank details, the approvals
  settings group on Admin → Settings.
- Tests: `domain/approvals.spec.ts`, `test/approvals.e2e.ts`, web `lib/approvals.test.ts`. Other suites start with the
  checks off (`test/helpers.ts`), as with the trip safeguards.

### 16.28 Laws and thresholds as settings (L46)

- Rule: a number that comes from a law or a business decision lives in a settings group or a rule row, never in code
  (owner, 6 Dec 2026: "any of the govt laws or rates or anything else can be customised without need of changing the
  code"). What stays in code: technical limits (cache sizes, batch sizes, page and upload caps, a field's sanity cap),
  physical constants and the signature replay window.
- Legal periods: `gig.payoutDays`, `noticeDays`, `termsNoticeDays`, `disputeReportDays` (Karnataka gig-worker Act ss.12,
  14, 15, 22) and `helpdesk.ackHours`, `resolveDays` (Consumer Protection (E-Commerce) Rules r.4(5)) default to the law
  as it reads today; the code no longer clamps them to it. Their ranges are sanity ranges, and `gig` and `helpdesk` are
  in the default `approvals.settingKeys`, so a change needs a second person.
- Thresholds moved out of code: `fares.maxHelpers` (checked when priced, `TOO_MANY_HELPERS`), `fares.pastPickupGraceMinutes`,
  `receiver.windowMoveMinutes`, `routing.twoWheelerMaxPayloadKg` and `truckMinPayloadKg` (how a vehicle is routed),
  `dispatch.staleOrderMinutes`, `tracking.pickupGraceMinutes` and `staleSignalMinutes` (the live view and the route
  board), `bookingRules.duplicateRadiusM` and `staffFeeWindowMinutes`, the new `webhooks.etaChangeMinutes` and
  `retentionDays`. The straight-line estimate of road distance uses `routing.roadFactorBp` (it was a separate 1.3).
- Already rows or settings: tax rates and thresholds (`gst`, `tds`, `eway`, `cash`), compliance checks
  (`ComplianceRule`), city entry rules, fare, earning and lane rates, and vehicle types.
- Tests: `domain/settings.spec.ts`; `gig.e2e` "takes the notice for a change to the terms from the settings";
  `booking.e2e` "allows as many helpers as the settings say"; `helpdesk.e2e` "sets the clocks from the settings".

