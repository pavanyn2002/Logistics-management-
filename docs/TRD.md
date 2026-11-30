# Technical Requirements Document — Logistics Management Platform

| | |
|---|---|
| Version | 0.2 |
| Date | 30 Nov 2026 |
| Change | 0.2: hosting changed to a self-managed VM; section 15 records what the first build actually uses |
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
| Queues / workers | BullMQ workers, transactional outbox | In-process scheduled jobs (`@nestjs/schedule`) for alerts and clean-up; notifications sent inline | No slow integrations yet. Add the outbox with the first provider integration |
| Telemetry service | Separate ingest service | `POST /trips/:id/locations` on the API | Phone GPS only so far |
| Web | Next.js | Vite + React single-page app served as static files by nginx | No server rendering needed; simpler to self-host |
| Driver app | React Native, offline-first | Mobile web view inside the same web app, with a retrying location buffer | Fastest path to a usable pilot; native app is a later task |
| Object storage | S3-compatible | Local Docker volume, included in backups | One VM |
| Auth | Two-factor for staff | Password + rotating refresh tokens + lockouts; no second factor yet | Planned hardening task |
| Rate limiting | "API gateway" | nginx per-address limits at the edge + Redis counters in the API (per user, per phone, per route) | See `docs/DEPLOY.md` §4 |
| Integrations (§8) | Many | None connected. Notifications go to a webhook; document verification is manual | All need business accounts |
| Observability | OpenTelemetry, Grafana, Sentry | Container logs (rotated), `/health` endpoint, audit log table | Add when there is traffic to observe |
| Versions | — | TypeScript 5.9, NestJS 11, Prisma 6 pinned (newer majors exist) | Stability first; upgrade as a separate tested task |

Current status of every requirement is in `docs/PROGRESS.md`.
