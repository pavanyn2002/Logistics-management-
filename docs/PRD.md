# Product Requirements Document — Logistics Management Platform

| | |
|---|---|
| Version | 0.1 (draft for review) |
| Date | 30 Nov 2026 |
| Status | Draft — assumptions in section 2 need confirmation |
| Related | [TRD](TRD.md) · [Compliance](COMPLIANCE.md) · [Plan](PLAN.md) |

## 1. Summary

We run transport without owning most of the vehicles. Customers give us loads; we
fulfil them with trucks and drivers that come from three places:

1. **Direct** — individual owner-drivers we onboard ourselves.
2. **Agency** — fleet owners, transporters and driver/vehicle agencies who supply
   trucks, drivers, or both.
3. **Own or leased** — vehicles on our books with salaried drivers (optional, later).

Today this kind of business runs on phone calls, WhatsApp groups, paper bilties and
Excel. The platform replaces that with one system that knows every vehicle, driver,
document, trip and rupee — and that refuses to dispatch a trip that is not legally
compliant.

The first release covers **intercity full-truck-load (FTL) goods movement**. Part-load
(PTL), city distribution and passenger vehicles (cabs, cars) follow in later phases
because they bring different regulations and different operating models.

## 2. Assumptions to confirm

These shape the whole product. Each is the choice we have designed around.

| # | Assumption | Why it matters |
|---|---|---|
| A1 | **We are the transporter of record**: we contract with the customer, issue the consignment note (LR/bilty) in our name, and pay vehicle suppliers ourselves. We are not a pure marketplace that only introduces the two sides. | Makes us a Goods Transport Agency (GTA) under GST and a common carrier under the Carriage by Road Act. Drives billing, liability and tax design. |
| A2 | Goods first, passengers later. | Passenger aggregation needs a state aggregator licence and follows the Motor Vehicle Aggregator Guidelines 2025 — a separate regulatory track. |
| A3 | Intercity, multi-state from day one. | E-way bills, state permits, tolls and interstate tax all become mandatory features rather than nice-to-haves. |
| A4 | Customers are businesses (B2B), on contract rates or spot quotes. | No consumer checkout in release 1. |
| A5 | Drivers use low-end Android phones with patchy data, and many prefer Hindi or a regional language to English. | Offline-first app, voice and icon-led UI, WhatsApp fallback. |
| A6 | Starting scale: 50–500 trips a month, growing to 5,000+. | Sizing for architecture and team. |

## 3. What existing software does

We looked at the main products in this space to decide what is table stakes. They fall
into five groups; no single product covers a business that mixes direct drivers,
agencies and (later) passenger vehicles.

| Group | Examples | What they do | Gap for us |
|---|---|---|---|
| Fleet management / telematics | LocoNav, Fleetx, Samsara, Intangles | GPS tracking, geofences, driver behaviour, fuel monitoring, maintenance schedules, document reminders, FASTag, video telematics | Built for people who own the trucks. Weak on sourcing vehicles and paying third parties. |
| Shipper TMS | Fretron, FreightTiger, Shipsy | Indent to transporters, freight procurement and bidding, dispatch planning, in-plant gate/yard, tracking, ePOD, freight audit and accounting | Built for manufacturers who hire transporters. We are the transporter. |
| Transporter ERP | Fleetx Transporter ERP, Webxpress, Fretron | LR/bilty, trip sheets, trip-level profit and loss, driver advances, billing, branch accounts | Closest fit, but supplier onboarding and compliance gating are thin. |
| Freight marketplaces | BlackBuck, WheelsEye, Vahak, Porter | Load–truck matching, driver apps, payments, fuel cards, FASTag, financing | They own the supply relationship; we want to own ours. |
| Route optimisation | Locus, LogiNext, Mappls | Multi-stop planning, ETA, dispatch automation | Point solutions; needed from phase 3. |
| Local delivery management | Scrollengine | Delivery and pickup scheduling for online stores, route optimisation across many drops, driver management with a driver app, live order tracking, customer notifications, workflow automation | Built for last-mile store deliveries, not intercity trucking. Its scheduling, driver app, tracking link and notification ideas carry over; its multi-drop optimisation maps to our phase 3. |

**Table-stakes features** found in almost all of them, which our release 1 must match:
live tracking with ETA, digital trip sheet, document expiry alerts, driver app with
ePOD, FASTag and fuel expense capture, and trip-level profit and loss.

**Where we differentiate:** one supply pool across direct drivers and agencies; a
compliance engine that blocks non-compliant dispatch; and settlement that handles
advances, deductions, TDS and GST correctly for each supplier type.

## 4. Users

| Persona | Who | Main jobs | Surface |
|---|---|---|---|
| Operations executive | Our dispatcher / traffic desk | Take orders, find vehicles, dispatch, chase exceptions | Web console |
| Control tower | Our 24×7 monitoring desk | Watch live trips, respond to alerts and SOS | Web console |
| Supply manager | Our onboarding team | Onboard and verify drivers, vehicles, agencies | Web console + field app |
| Finance executive | Our accounts team | Advances, settlements, invoices, GST and TDS | Web console |
| Compliance officer | Ours | Document validity, licences, audits, grievances | Web console |
| Driver | Owner-driver or agency driver | Accept trip, navigate, upload documents and POD, see earnings | Android app, WhatsApp |
| Agency / fleet owner | Supplier of vehicles and drivers | Receive indents, assign vehicle and driver, track payments | Web portal + app |
| Customer | Shipper's logistics team | Book, track, download POD and invoices | Web portal, tracking link |
| Consignee | Receiver at destination | Confirm delivery | Tracking link + OTP |
| Admin | Ours | Users, roles, rate cards, configuration | Web console |

## 5. Functional requirements

Priority: **P0** = release 1 (MVP), **P1** = release 2, **P2** = release 3 or later.

### 5.1 Supply onboarding and verification

| ID | Requirement | Pri |
|---|---|---|
| ONB-1 | Onboard a **driver**: mobile OTP, photo, driving licence, Aadhaar (offline/DigiLocker, masked), PAN, bank account or UPI, emergency contact, language. | P0 |
| ONB-2 | Verify the licence against the Sarathi database: validity, vehicle classes, transport and hazardous endorsements. | P0 |
| ONB-3 | Onboard a **vehicle**: registration number, then auto-fetch from Vahan — owner, class, gross weight, body type, fuel, emission norm, fitness, permit, insurance, PUC, road tax, blacklist and challan status. | P0 |
| ONB-4 | Onboard an **agency / fleet owner**: legal name, PAN, GSTIN (verified), bank account (penny-drop), signed agreement, contact persons, list of vehicles and drivers, TDS declaration, MSME (Udyam) status. | P0 |
| ONB-5 | Link driver ↔ vehicle ↔ owner. A driver may work for several owners; a vehicle may have several drivers. | P0 |
| ONB-6 | Every document has an expiry date, a verification status (unverified / auto-verified / manually verified / rejected) and an audit trail of who verified it. | P0 |
| ONB-7 | Field-agent mode: our staff can onboard a driver on the driver's behalf at a truck stand, with driver consent captured by OTP. | P1 |
| ONB-8 | Background and police verification through a vendor; court-record check. Required for passenger drivers. | P1 |
| ONB-9 | Supplier scorecard: on-time rate, damage claims, document hygiene, cancellations. Feeds assignment ranking. | P1 |
| ONB-10 | Bulk onboarding by spreadsheet for agencies with large fleets. | P1 |

### 5.2 Customers, contracts and rates

| ID | Requirement | Pri |
|---|---|---|
| CUS-1 | Customer master: legal entity, GSTINs by state, billing and consignor/consignee addresses, credit limit and terms. | P0 |
| CUS-2 | Lane rate cards: origin, destination, vehicle type, rate basis (per trip / per tonne / per km), validity dates. | P0 |
| CUS-3 | Accessorial charges: loading, unloading, detention per day after free hours, multi-point, toll (included or at actuals). | P0 |
| CUS-4 | Diesel-linked price escalation formula on contract rates. | P1 |
| CUS-5 | Spot quote workflow with margin check and approval. | P1 |
| CUS-6 | GST treatment per customer: reverse charge or forward charge (see Compliance §2). | P0 |

### 5.3 Orders and load planning

| ID | Requirement | Pri |
|---|---|---|
| ORD-1 | Create an order (indent): customer, pickup and drop points, material, weight, volume, packages, declared value, vehicle type, reporting time. | P0 |
| ORD-2 | Order intake by web form, spreadsheet upload and API. | P0 (form), P1 (rest) |
| ORD-3 | Suggest vehicle type from weight and volume; warn if the load would breach the vehicle's registered gross weight or axle limit. | P0 |
| ORD-4 | Multi-pickup and multi-drop orders. | P1 |
| ORD-5 | Flag special cargo: hazardous, over-dimensional, temperature-controlled, high-value. Each switches on extra compliance checks. | P1 |
| ORD-6 | PTL: consolidate several orders into one vehicle, with hub-to-hub movement. | P2 |

### 5.4 Vehicle sourcing and assignment

This is the core of the "direct or agency" model.

| ID | Requirement | Pri |
|---|---|---|
| SRC-1 | For each order, show eligible supply: vehicles of the right type, near the pickup, free at the right time, with all documents valid for the whole trip and with the permits needed for the states on the route. | P0 |
| SRC-2 | **Direct assignment**: offer the trip to a chosen driver with price and terms; driver accepts in app or by WhatsApp. | P0 |
| SRC-3 | **Agency indent**: send the requirement to one or more agencies; the agency accepts and names the vehicle and driver. | P0 |
| SRC-4 | Reverse bidding: several suppliers quote for a load; ops picks on price and score. | P1 |
| SRC-5 | Compliance gate: a vehicle–driver pair cannot be confirmed if any mandatory document is missing, expired or expiring before the planned trip end. Override needs a named approver and a reason, and is logged. | P0 |
| SRC-6 | Record the hire price agreed with the supplier, separately from the customer price, so margin is visible before dispatch. | P0 |
| SRC-7 | Return-load suggestions to cut empty running. | P2 |
| SRC-8 | Auto-ranked recommendations by price, score, distance to pickup and return-load fit. | P2 |

### 5.5 Trip execution

| ID | Requirement | Pri |
|---|---|---|
| TRP-1 | Trip lifecycle with explicit states: planned → vehicle assigned → reported at pickup → loaded → in transit → reported at drop → unloaded → POD submitted → POD verified → settled → closed. Cancel and breakdown paths at every stage. | P0 |
| TRP-2 | Generate the **consignment note (LR/bilty)** digitally with a unique number, consignor, consignee, goods, value, freight terms, vehicle and driver, and the liability terms required by the Carriage by Road Act. Printable PDF with QR code. | P0 |
| TRP-3 | **E-way bill**: capture the e-way bill number from the consignor; validate it; update Part B (vehicle number) through the API; track validity against ETA and alert before expiry; extend when eligible; update on vehicle change or transshipment. | P0 (capture and alerts), P1 (API update) |
| TRP-4 | Loading checklist with photos: goods, seal number, weighbridge slip, invoice copy. | P0 |
| TRP-5 | Geofenced arrival and departure at pickup and drop, time-stamped, to compute detention automatically. | P0 |
| TRP-6 | **ePOD**: consignee OTP or signature on glass, photos of the stamped paper POD, shortage and damage notes. | P0 |
| TRP-7 | Physical POD tracking: courier docket and receipt at branch, since many customers still pay only against the original. | P1 |
| TRP-8 | Breakdown, accident and transshipment workflow: replace vehicle, new LR annexure, e-way bill Part B update, customer notice. | P1 |
| TRP-9 | In-trip expense claims from the driver with photo proof: loading labour, repairs, police and RTO, parking. | P1 |
| TRP-10 | Shareable tracking link for customer and consignee, no login needed, expiring at trip close. | P0 |

### 5.6 Routes and tracking

| ID | Requirement | Pri |
|---|---|---|
| RTE-1 | Truck-legal route for each trip: distance, drive time, toll plazas and toll cost for the vehicle's axle class, state borders crossed, fuel estimate. | P0 |
| RTE-2 | Respect vehicle restrictions: height, weight, city no-entry windows for heavy vehicles, hazardous-goods routing. | P1 |
| RTE-3 | Live tracking from three sources, in order of preference: fitted GPS device, driver-app GPS, consent-based SIM (telecom) location. | P0 (app + one GPS vendor), P1 (SIM, more vendors) |
| RTE-4 | ETA that updates with progress and learns from past trips on the lane. | P0 basic, P2 learned |
| RTE-5 | Alerts: route deviation, long stoppage, night halt in a risky zone, over-speed, harsh events, device tamper, e-way bill about to expire, likely late delivery. | P0 core set |
| RTE-6 | Planned halts: suggest fuel stations, rest stops and safe parking on the route. | P2 |
| RTE-7 | Multi-stop sequence optimisation with time windows and capacity. | P2 |
| RTE-8 | Driving-hours monitor: warn when continuous or daily driving passes the configured limit; suggest rest; record for audit. | P1 |

### 5.7 Trip finance

| ID | Requirement | Pri |
|---|---|---|
| FIN-1 | **Trip advance** to the driver or owner on loading: cash, bank transfer, UPI, fuel card and FASTag top-up, each recorded against the trip. | P0 |
| FIN-2 | Fuel: issue through fuel cards or partner pumps; capture litres, rate and odometer; flag mileage outliers. | P1 |
| FIN-3 | FASTag: pull toll transactions per vehicle and reconcile them to the trip route. | P1 |
| FIN-4 | **Supplier settlement**: hire price − advances − agreed deductions (shortage, damage, late delivery) + approved claims (detention, extra expenses) − TDS = balance payable. Statement shared with the supplier. | P0 |
| FIN-5 | Balance payout on POD verification through a payouts provider, with maker–checker approval. | P0 |
| FIN-6 | **Customer invoice**: freight plus accessorials, correct GST treatment, LR and POD attached, state-wise GSTIN and invoice series. | P0 |
| FIN-7 | Receivables: ageing, credit-limit blocks on new orders, payment matching. | P1 |
| FIN-8 | Trip profit and loss: revenue − hire − expenses, by trip, lane, customer, vehicle type and supplier. | P0 |
| FIN-9 | TDS computation, certificates and return data; GST return data (GSTR-1, reverse-charge register). | P1 |
| FIN-10 | Export to accounting (Tally and Zoho Books). | P1 |
| FIN-11 | Flag supplier payments that are approaching the MSME 45-day limit. | P1 |
| FIN-12 | Driver and owner ledger visible in the app: trips, advances, deductions, balance. | P0 |

### 5.8 Compliance engine

Detailed rules are in [COMPLIANCE.md](COMPLIANCE.md). The product requirements:

| ID | Requirement | Pri |
|---|---|---|
| CMP-1 | A rules table, not hard-coded logic: each rule names what it checks, which vehicle classes, cargo types and states it applies to, whether it blocks or warns, and from which date. Compliance staff can edit rules without a code release. | P0 |
| CMP-2 | Pre-dispatch gate (see SRC-5) covering RC, fitness, permit, insurance, PUC, road tax, driving licence class and validity, FASTag active, GPS device working where required. | P0 |
| CMP-3 | Expiry calendar with reminders at 30, 15, 7 and 1 days to the owner, driver and our supply team. | P0 |
| CMP-4 | Scheduled re-verification of vehicles and licences against government databases. | P1 |
| CMP-5 | Statutory registers and reports on demand: LR register, e-way bill register, trip register, driver hours, incident log, consent log. | P1 |
| CMP-6 | Traffic challan lookup per vehicle, with attribution to the trip and driver. | P2 |
| CMP-7 | Privacy: consent capture in the driver's language, purpose-wise; location tracking only during an active trip unless separately consented; data-subject requests (access, correction, erasure, grievance). | P0 |
| CMP-8 | Gig and platform worker records needed for social-security contribution returns and e-Shram reporting. | P1 |

### 5.9 Safety and driver welfare

| ID | Requirement | Pri |
|---|---|---|
| SAF-1 | SOS button in the driver app (and wired to the vehicle panic button where fitted); alerts the control tower with location. | P0 |
| SAF-2 | Incident management: accident, theft, breakdown, detention by authorities — with checklists, insurer and police intimation records, and photos. | P1 |
| SAF-3 | Driver score from over-speeding, harsh braking, night driving and rest compliance; used for coaching and incentives. | P2 |
| SAF-4 | Insurance tracking for driver and goods (transit insurance by customer or by us). | P1 |
| SAF-5 | Grievance channel for drivers with ticket tracking and resolution time limits. | P1 |

### 5.10 Control tower and notifications

| ID | Requirement | Pri |
|---|---|---|
| CTL-1 | Live map and list of all active trips with status, delay risk and open alerts. | P0 |
| CTL-2 | Exception queue with owner, due time and escalation. | P0 |
| CTL-3 | Notifications by push, WhatsApp, SMS and IVR call, in the recipient's language. | P0 (push, WhatsApp, SMS), P1 (IVR) |
| CTL-4 | Customer milestone notifications: vehicle placed, dispatched, delayed, delivered. | P0 |

### 5.11 Analytics

| ID | Requirement | Pri |
|---|---|---|
| ANL-1 | Operational dashboard: trips by status, on-time pickup and delivery, placement failures, detention hours. | P0 |
| ANL-2 | Commercial dashboard: revenue, margin per trip and per km, by lane, customer and supplier. | P1 |
| ANL-3 | Supply dashboard: active vehicles, utilisation, empty km, supplier scores, document health. | P1 |
| ANL-4 | Finance dashboard: receivables ageing, payables, advance exposure, unbilled trips, POD pending days. | P1 |

### 5.12 Passenger vehicles (cabs and cars) — phase 3+

Only after assumption A2 is revisited and licences are in hand.

| ID | Requirement | Pri |
|---|---|---|
| PAX-1 | Intercity one-way and round-trip cab booking for corporate customers, then consumers. | P2 |
| PAX-2 | Commercially registered vehicles only, with the right permit (contract carriage or All India Tourist Permit). | P2 |
| PAX-3 | Fare engine that follows state base fares and the surge cap and floor in the aggregator guidelines. | P2 |
| PAX-4 | Passenger safety: fitted tracker and panic button, trip sharing, driver identity display, 24×7 control room. | P2 |
| PAX-5 | Driver obligations under the guidelines: induction training record, fare share, health and term insurance, working-hour limits. | P2 |

### 5.13 Administration

| ID | Requirement | Pri |
|---|---|---|
| ADM-1 | Role-based access with branch and customer scoping; maker–checker on payments, overrides and master-data changes. | P0 |
| ADM-2 | Full audit log of who did what and when, exportable. | P0 |
| ADM-3 | Masters: vehicle types, materials, locations and geofences, branches, charge heads, deduction reasons. | P0 |
| ADM-4 | Multi-branch operations with branch-wise LR and invoice series. | P1 |

## 6. Key journeys

**J1 — Order to cash (happy path)**
1. Ops creates an order for a contract customer; rate fills from the lane rate card.
2. System lists eligible vehicles. Ops offers the trip to a direct driver (or sends an
   indent to two agencies).
3. Supplier accepts; compliance gate passes; hire price recorded; margin shown.
4. Driver reports at pickup (geofence). Loading photos, weighbridge slip, e-way bill
   number captured. LR generated. Advance paid.
5. Trip runs: live tracking, alerts, customer tracking link.
6. Driver reaches drop; consignee confirms by OTP; POD photos uploaded.
7. Ops verifies POD. Settlement statement generated; balance paid after approval.
8. Customer invoice raised with LR and POD attached; receivable tracked to payment.

**J2 — Onboard a direct driver at a truck stand**
Field agent enters the driver's mobile → OTP consent → scans licence and RC → system
fetches Sarathi and Vahan data → bank account verified by penny-drop → driver is
"active" in under 15 minutes if everything is valid, or sees exactly what is missing.

**J3 — Agency supplies a vehicle**
Agency receives an indent by app and WhatsApp → accepts and picks one of its
registered vehicles and drivers (or adds a new one, which goes through verification) →
trip proceeds as J1 → settlement goes to the agency's account with TDS and GST handled
by its profile.

**J4 — Exception: breakdown mid-route**
Driver raises breakdown → control tower gets an alert → ops sources a replacement
nearby → goods transshipped with photos → e-way bill Part B updated → customer
notified with new ETA → costs split by policy at settlement.

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Driver app | Android 8+, works on 2 GB RAM phones, under 25 MB install, usable offline with sync on reconnect, battery-aware tracking |
| Languages | English and Hindi at launch; Marathi, Gujarati, Tamil, Telugu, Kannada, Bengali, Punjabi next; voice prompts and icons for low-literacy users |
| Availability | 99.5% for web and API in release 1; 99.9% target once trips exceed 2,000 a month |
| Tracking freshness | Position no older than 2 minutes for device-tracked vehicles, 5 minutes for app-tracked, while in coverage |
| Performance | Console pages load in under 2 seconds on a typical office connection; trip search under 1 second |
| Data residency | All production data stored in India |
| Security and privacy | See TRD §9; built to meet the DPDP Act and Rules ahead of the May 2027 deadline |
| Auditability | Every financial and compliance action is traceable to a person and time |
| Accessibility | Tracking link and customer portal usable on mobile browsers without an app |

## 8. Success metrics

| Metric | Baseline (manual) | Target, 6 months after launch |
|---|---|---|
| Vehicle placement time (order to confirmed vehicle) | Measure in phase 0 | −50% |
| Trips dispatched with a compliance override | n/a | Under 2% |
| On-time delivery | Measure in phase 0 | +10 points |
| POD received within 48 hours of delivery | Measure in phase 0 | Over 90% (ePOD) |
| Days from delivery to customer invoice | Measure in phase 0 | Under 3 |
| Days from POD to supplier balance payment | Measure in phase 0 | Under 2 |
| Trips with full tracking coverage (over 90% of route) | n/a | Over 85% |
| Driver app monthly active rate among active drivers | n/a | Over 70% |
| Repeat rate of direct drivers (2+ trips a month) | Measure in phase 0 | +20% |

## 9. Out of scope for release 1

- Passenger vehicles of any kind
- Part-load, hub operations and warehouse management
- Consumer (B2C) booking and online payment checkout
- Our own lending to drivers (advances against trips only; any credit product would go
  through a licensed partner)
- In-house GPS hardware; we integrate third-party devices
- International and multimodal (rail, air, sea) movement

## 10. Risks and open questions

| # | Risk or question | Proposed handling |
|---|---|---|
| R1 | Drivers do not adopt the app. | WhatsApp and IVR fallback for every driver action; field agents; pay faster to app users. |
| R2 | Government database access (Vahan, Sarathi, e-way bill, FASTag) takes weeks to approve. | Start ULIP and GSP applications in phase 0; use licensed KYC aggregators meanwhile. |
| R3 | Tracking gaps where there is no device and the driver's phone is off. | SIM-based location as third source; pay incentive tied to tracking coverage. |
| R4 | Regulations differ by state and change often. | Rules table (CMP-1) owned by a named compliance officer; quarterly legal review. |
| R5 | Advance and cash leakage. | Prefer fuel card and FASTag over cash; maker–checker; per-trip advance caps. |
| Q1 | Is assumption A1 right — do we issue the LR, or do we want a marketplace model for some loads? | Decide before phase 1; it changes tax and liability. |
| Q2 | Which lanes and vehicle types first? | Pick 3–5 lanes with existing volume for the pilot. |
| Q3 | Do we already have GST registration, a common-carrier registration and customer contracts in the operating entity's name? | Confirm in phase 0. |
| Q4 | Who supplies GPS devices for direct drivers — us, on rent, or the owner? | Commercial decision; affects RTE-3. |
| Q5 | When does the passenger line start, and in which states? | Decide by end of phase 2 so licensing can start. |
