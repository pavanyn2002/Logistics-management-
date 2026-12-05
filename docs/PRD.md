# Product Requirements Document — Logistics Management Platform

| | |
|---|---|
| Version | 0.4 |
| Date | 5 Dec 2026 (0.4: merchant delivery from stores and hubs, owner, 5 Dec 2026: sections 5.23–5.27, assumptions A8–A10, rows marked "(0.4)"). 3 Dec 2026 (0.3: release 1 additions from a comparison with similar products and a review of consumer, gig-worker and carriage rules; rows marked "(0.3)") |
| Status | Direction set by the owner on 2 Dec 2026 (section 2). Release 0 (intercity back office) is built; release 1 is the Bengaluru same-city pilot. |
| Change | 0.2: one install per client company; orders from configurable channels (platforms, customer booking, staff); own drivers, agencies and third-party carriers; Bengaluru same-city goods first. New sections 5.14–5.21. |
| Related | [TRD](TRD.md) · [Compliance](COMPLIANCE.md) · [Plan](PLAN.md) · [Progress](PROGRESS.md) |

## 1. Summary

A logistics platform that a goods-transport operator runs to move goods for its customers. It is
sold to companies and **installed separately for each one**: one install per company, no shared
tenancy. The company that runs an install is the operator and the transporter of record; the
software vendor supplies and implements the software and carries no transport liability.

Orders arrive through **channels the operator switches on in admin**:

1. **Platforms** — e-commerce and marketplace systems (first: the construction-materials marketplace,
   `materials-commerce-platform`; later any Flipkart-style platform) call the platform API and receive
   status webhooks.
2. **Customer booking** — businesses and individuals book a vehicle themselves, Porter-style: pickup,
   drop, vehicle type, fare, pay, track.
3. **Staff** — the operator's desk enters orders in the console (built in release 0), or uploads a sheet.

Each order is fulfilled by one of three kinds of supply, chosen by an admin-set dispatch policy:

1. **Own drivers** — owner-drivers (and later salaried drivers) onboarded and verified on the platform,
   who receive orders in the driver app.
2. **Agencies** — fleet owners and transporters who accept requests and name a vehicle and driver
   (built in release 0).
3. **Third-party carriers by API** — Porter, Shiprocket and similar, each behind an adapter the
   operator enables with its own business account.

Three service types share one order model: **same-city on demand** (book now, nearest driver),
**same-city scheduled** (slots, multi-drop routes, as in Scrollengine), and **intercity full truck
load** (release 0).

(0.4, owner, 5 Dec 2026) One install serves **both delivery models**: it moves other people's goods, Porter-style
(customer booking, platforms, business customers), and it delivers **a merchant's own store orders** (the client's
own, or a merchant the client contracts with) from the merchant's stores, warehouses and hubs in several locations:
the customer's location decides which hub serves the order, the customer picks a delivery slot at checkout, and the
day's orders leave each hub on optimised multi-stop routes driven by the client's own drivers, gig drivers, agencies
or carriers. Any storefront can connect: a custom-built store through the storefront API, Shopify and WooCommerce
through ready adapters, or a sheet upload (sections 5.23–5.27).

The first market is **Bengaluru**: same-city goods by mini-truck, pickup and truck, for the materials
marketplace and the operator's own customers. Other cities and intercity lanes follow, then all of India.
Passenger transport is out of scope (section 2, A2).

Today this kind of business runs on phone calls, WhatsApp groups, paper bilties and Excel. The platform
replaces that with one system that knows every vehicle, driver, document, trip and rupee, and that
refuses to dispatch a trip that is not legally compliant.

## 2. Assumptions (confirmed by the owner, 2 Dec 2026)

| # | Assumption | Why it matters |
|---|---|---|
| A1 | **The client company running each install is the transporter of record**: it contracts with customers, issues the consignment note (LR/bilty) where one is issued, collects payment and pays suppliers. The software vendor carries no transport liability. | Makes the operator a Goods Transport Agency (GTA) under GST where it issues consignment notes, and a common carrier under the Carriage by Road Act. Tax and legal settings are per install. |
| A2 | **Goods only.** Passenger transport (cabs, bike taxis) is not built. | Passenger aggregation needs a state aggregator licence and follows the Motor Vehicle Aggregator Guidelines 2025 (Compliance §3). The data model leaves room for it. |
| A3 | **Bengaluru same-city first**, then other cities and intercity lanes, then all of India. Intercity full-truck-load support (release 0) stays. | City rules (entry windows, zones), Karnataka state law, and multi-city configuration as data. |
| A4 | Customers are **businesses and individuals**; orders also arrive from **platforms through the API**. Which channels are open is an admin setting. | Consumer booking, online payment and cash collection are in scope from release 1. |
| A5 | Drivers use low-end Android phones with patchy data, and many prefer Kannada, Hindi or another regional language to English. | Offline-first app, voice and icon-led UI, WhatsApp fallback. |
| A6 | Scale per install: a pilot of 50–500 bookings a day and 50–300 drivers, designed to reach 50,000 bookings a day and 10,000 drivers online at once across cities. | Real-time dispatch and tracking must scale horizontally (TRD §16). |
| A7 | **One install per client company, one codebase for all clients.** Clients differ by admin settings, branding and enabled adapters, never by forked code. (0.4, owner, 5 Dec 2026) The vendor hosts and runs each install as a managed service under a contract with the client, who gets the link; no multi-tenancy. | Upgrades must run safely across many installs; every client-specific need becomes a setting or an adapter. |
| A8 | (0.4, owner, 5 Dec 2026) **A client may run several stores, warehouses or hubs in several locations**, and so may the merchants it delivers for. Which hub serves an order depends on where the customer is. | Hubs are first-class records with the area they serve, opening hours, cut-offs and slot capacity; routes start and end at a hub. |
| A9 | (0.4, owner, 5 Dec 2026) **Storefronts are many and often custom-built**; some use Shopify or similar. The platform works with any of them through one storefront API, with adapters for the common ones. | No storefront-specific logic in the core; each storefront is an adapter over the same API. |
| A10 | (0.4, proposed, to confirm) **Stock stays in the storefront.** The platform says which hubs and slots can serve an address; the storefront checks its own stock at that hub and sends the order with the hub chosen. | Keeps warehouse management out of scope (section 9) while letting the store pick a hub that has the goods. |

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

"Operator" is the client company that runs the install.

| Persona | Who | Main jobs | Surface |
|---|---|---|---|
| Operations executive | Operator's dispatcher / traffic desk | Take orders, watch auto-dispatch, assign by hand, hand orders to carriers, chase exceptions | Web console |
| Control tower | Operator's 24×7 monitoring desk | Watch live trips, respond to alerts and SOS | Web console |
| Supply manager | Operator's onboarding team | Onboard and verify drivers, vehicles, agencies | Web console + field app |
| Finance executive | Operator's accounts team | Advances, settlements, cash collected by drivers, invoices, GST and TDS | Web console |
| Compliance officer | Operator's | Document validity, licences, city rules, audits, grievances | Web console |
| Driver | Owner-driver, salaried or agency driver | Go online, accept orders, navigate, collect cash, upload documents and POD, see earnings | Android app, WhatsApp |
| Agency / fleet owner | Supplier of vehicles and drivers | Receive requests, assign vehicle and driver, track payments | Web portal + app |
| Business customer | Shipper's logistics team | Book, track, download POD and invoices, pay on credit | Booking app, web portal, tracking link |
| Individual customer | A person moving goods (shifting, purchases) | Book a vehicle, pay, track, rate | Booking app (web first) |
| Platform | An e-commerce or marketplace system (first: the materials marketplace) | Get quotes, create and cancel orders, receive status webhooks | Platform API |
| Consignee | Receiver at destination | Confirm delivery | Tracking link + OTP |
| Admin | Operator's | Users, roles, channels, fares, dispatch policy, zones, carriers, branding | Web console |
| Implementer | The software vendor | Install, configure and upgrade a client's install | Install kit, admin |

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
| ONB-11 | (0.3) Selfie check when a driver goes online and at random, with a person reviewing before any block; duplicate driver accounts found by licence, bank account or face. | P1 |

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
| TRP-11 | (0.3) **Pickup handover code**: the sender gives the driver a code at pickup; loading cannot be marked without it except by a logged staff override. | P0 |
| TRP-12 | (0.3) **Arrival check** (extends TRP-5): arrival is accepted only within a set distance of the site (default 200 m) and with a position under 90 seconds old; otherwise refused unless staff override it. Positions from mock-location or tampered devices are flagged and not trusted. | P0 |
| TRP-13 | (0.3) Preset messages between the driver and the customer or consignee on a live trip ("I'm outside", "Gate 2"), in each person's language; no phone numbers exchanged. | P0 |
| TRP-14 | (0.3) Failed delivery: receiver not available after the waiting time, so the goods are held or returned to the pickup, with a return charge from the fare rules and the customer told. | P1 |
| TRP-15 | (0.3) Change the drop after booking: the fare is recalculated and shown for acceptance, and the driver is told. | P1 |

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
| RTE-8 | Driving-hours monitor: warn when continuous or daily driving passes the configured limit; suggest rest; record for audit. The Karnataka gig-worker Act 2025 (s.16) asks for adequate rest; this becomes P0 once the State prescribes the standard. | P1 |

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
| CMP-9 | (0.3) DPDP extras: an age declaration for individual customers and verifiable parental consent for minors (Rule 10), nomination of another person (s.14), and a published grievance response time. ⚠ verify; core duties apply from May 2027. | P1 |

### 5.9 Safety and driver welfare

| ID | Requirement | Pri |
|---|---|---|
| SAF-1 | SOS button in the driver app (and wired to the vehicle panic button where fitted); alerts the control tower with location. | P0 |
| SAF-2 | Incident management: accident, theft, breakdown, detention by authorities — with checklists, insurer and police intimation records, and photos. | P1 |
| SAF-3 | Driver score from over-speeding, harsh braking, night driving and rest compliance; used for coaching and incentives. | P2 |
| SAF-4 | Insurance tracking for driver and goods (transit insurance by customer or by us). | P1 |
| SAF-5 | Grievance channel for drivers with ticket tracking and resolution time limits. | P1 |
| SAF-6 | (0.3) Customer damage and loss claims: intake with photos and POD notes, the liability cap from the declared value and risk chosen (BKG-12), settlement, and a certificate of facts for the customer's insurer. | P1 |

### 5.10 Control tower and notifications

| ID | Requirement | Pri |
|---|---|---|
| CTL-1 | Live map and list of all active trips with status, delay risk and open alerts. | P0 |
| CTL-2 | Exception queue with owner, due time and escalation. | P0 |
| CTL-3 | Notifications by push, WhatsApp, SMS and IVR call, in the recipient's language. | P0 (push, WhatsApp, SMS), P1 (IVR) |
| CTL-4 | Customer milestone notifications: vehicle placed, dispatched, delayed, delivered. | P0 |
| CTL-5 | (0.3) **Masked calling**: customer or consignee and driver call each other through a voice provider's virtual number, only while the trip is live; calls are logged (who, when, how long), not recorded unless the client switches recording on with notice. | P0 |
| CTL-6 | (0.3) **Customer help per booking**: tickets for fare disputes, damage, driver misconduct and lost items, acknowledged within 48 hours and resolved within a month, with the grievance officer shown (Consumer Protection (E-Commerce) Rules 2020, r.4). | P0 |
| CTL-7 | (0.3) **Languages**: English, Hindi and Kannada for customer and driver messages, the booking app, the driver app and consent text; each person's preferred language is kept. More languages are added as translation files. | P0 |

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
| ADM-5 | (0.3) Demo mode on a non-production install: simulated drivers go online, accept offers and move, for sales demos and staff training. Refused in production. | P1 |

### 5.14 Order channels

| ID | Requirement | Pri |
|---|---|---|
| CHN-1 | Admin switches each channel on or off: staff console, platform API, customer booking, sheet upload. A closed channel refuses new orders with a clear message; existing orders carry on. | P0 |
| CHN-2 | Every order records its channel; an API order also records the platform and the platform's own reference. Sending the same reference again returns the original order instead of creating a second one. | P0 |
| CHN-3 | Platform API: quote, create, get, list and cancel orders. Each integrating platform has its own client with API keys (shown once, stored hashed, revocable, last use recorded) and is tied to the customer account that is billed. | P0 |
| CHN-4 | Status webhooks to each platform: order and trip events, signed in the Standard Webhooks format, retried with back-off, with a delivery log and a manual redeliver action. | P0 |
| CHN-5 | Per-channel rules: which service types and vehicle types may be booked, whether the price comes from the fare engine or the customer's contract rate card, and which payment modes are allowed. | P0 |
| CHN-6 | Booking-form configuration: optional fields (helpers, floor number, goods photos), labels and help text. | P1 |
| CHN-7 | Sheet (CSV) upload of many orders with row-level errors. | P1 |
| CHN-8 | ONDC logistics as a channel, both inbound (orders from ONDC buyer apps) and outbound (booking ONDC logistics providers). | P2 |

### 5.15 Service types and zones

| ID | Requirement | Pri |
|---|---|---|
| SVC-1 | Each order has a service type: same-city on demand, same-city scheduled, intercity full truck load. Admin enables the types the operator sells. | P0 |
| SVC-2 | Cities and serviceable zones (polygons). A same-city order whose pickup or drop is outside the zones is refused with a clear message. Adding a city is configuration, not code. | P0 |
| SVC-3 | Vehicle catalogue: vehicle types offered (two-wheeler, three-wheeler, mini-truck, pickup, light and heavy trucks), photo, payload and body size, and the service types that use them. | P0 |
| SVC-4 | Scheduled bookings with time slots and slot capacity per zone and vehicle type. Replaced by SLT-1 to SLT-5 (0.4). | P1 |
| SVC-5 | Multi-stop orders (one pickup, several drops) with a delivery code per stop (extends ORD-4). Replaced by RTS-1 to RTS-9 (0.4). | P1 |

### 5.16 Fares and driver earnings

| ID | Requirement | Pri |
|---|---|---|
| FARE-1 | Fare rules per city and vehicle type: base fare (with included km), per km, per minute of trip time, minimum fare, loading or unloading per helper, waiting per minute after free minutes, night surcharge window, tolls at actuals. All amounts in paise, effective-dated. | P0 |
| FARE-2 | Quote with a line-by-line breakdown and an expiry; a booking made inside the expiry keeps the quoted fare. Waiting and tolls are added at trip end. | P0 |
| FARE-3 | Contract customers keep lane rate cards (CUS-2); the channel rule (CHN-5) decides which pricing applies. | P0 |
| FARE-4 | Driver earning rule per vehicle type: share of fare, or fixed plus per km; the operator's commission is recorded and flows into settlement. | P0 |
| FARE-5 | Cancellation fee by stage (after a driver is assigned, after the driver has arrived). (0.3) A fee may be charged only if the customer gets a matching credit when the operator or its driver cancels after confirmation (Consumer Protection (E-Commerce) Rules 2020, r.4(8)). Raised to P0 because BKG-6 needs it. | P0 |
| FARE-6 | Demand multiplier with an admin cap, off by default. | P1 |
| FARE-7 | Coupons and discounts. | P2 |
| FARE-8 | (0.3) Parking and other pass-through charges paid by the driver, added to the fare with a receipt photo and shown to the customer. | P1 |

### 5.17 Dispatch to own drivers

| ID | Requirement | Pri |
|---|---|---|
| DSP-1 | A driver goes online or offline in the app. While online, the app sends its position every few seconds; the latest position of every online driver is held in fast storage. | P0 |
| DSP-2 | Auto-dispatch: find online, free, compliant drivers with the right vehicle type within a radius of the pickup; rank by distance (later road ETA, rating and acceptance rate); offer to one driver at a time with a timeout; on decline or timeout offer to the next; widen the radius in steps; when attempts run out, apply the fallback (DSP-3). | P0 |
| DSP-3 | Dispatch policy in admin: automatic or manual; own drivers first then carriers, or carriers only; radius steps; offer timeout; maximum attempts; fallback (hand to staff, or book an enabled carrier). | P0 |
| DSP-4 | The driver accepts or declines in the app. Accepting is atomic: when two drivers accept at once, exactly one gets the order. Closes SRC-2 for direct offers. | P0 |
| DSP-5 | Live updates (driver position, status, offers) pushed to the customer, the console and the driver app without polling. | P0 |
| DSP-6 | Customer rates the driver; acceptance and cancellation rates per driver; both feed ranking. (0.3) ⚠ The Karnataka gig-worker Act 2025 gives drivers the right to refuse tasks (s.12) and guards automated decisions against unfair treatment (s.13): declines must not lower ranking until the client's lawyer confirms how acceptance rate may be used. | P1 |
| DSP-7 | Scheduled orders grouped into routes with optimisation for time windows and capacity (extends RTE-7). | P1 |
| DSP-8 | Driver shifts and incentive schemes. | P2 |
| DSP-9 | (0.3) Queued next job: a driver finishing a drop is offered a nearby next job before becoming free, so the empty run back is shorter. | P1 |

### 5.18 Third-party carriers

Checked 2 Dec 2026 (Compliance §0.5): Porter's business API covers **two-wheelers only**; Borzo has a
public self-serve API; Shadowfax hyperlocal needs a contract; Shiprocket's courier API is public;
Delhivery's same-city service has no public API; Dunzo has shut down; Uber Direct in Bengaluru is
reachable only through ONDC. For mini-trucks and trucks — most construction-materials loads — **own
drivers and agencies are the main supply**; carriers mainly cover small parcels and two-wheeler loads.

| ID | Requirement | Pri |
|---|---|---|
| CAR-1 | Carrier adapter interface: serviceability, quote, book, cancel, track, parse status webhook, proof of delivery. One adapter per carrier, enabled and configured (credentials, webhook secret) per install. The mock adapter used in tests is refused in production. | P0 |
| CAR-2 | Adapters, each subject to the operator holding a business account with the carrier: Borzo and Porter (two-wheeler) first; then Shiprocket (parcels) and Shadowfax; ONDC logistics as CHN-8. | P0 Borzo and Porter, P1 others |
| CAR-3 | A carrier booking is stored against the order with the carrier's reference or AWB, its cost and its status events. The carrier's cost is the hire price, so margin is visible. | P0 |
| CAR-4 | Staff can hand any open order to a carrier; dispatch policy can do it automatically (DSP-3). | P0 |

### 5.19 Customer booking

| ID | Requirement | Pri |
|---|---|---|
| BKG-1 | A customer signs in with mobile OTP; a new number creates an individual customer record. Business customers are linked by staff to their company account. | P0 |
| BKG-2 | Book: pickup and drop by map pin or address search, vehicle type (photo, capacity), goods type, helpers, now or later, fare shown, confirm. | P0 |
| BKG-3 | Pay: cash to the driver; online (UPI and cards) through the operator's payment provider; credit for approved business customers. | P0 |
| BKG-4 | Live tracking with driver name and photo, vehicle number and ETA; share the tracking link. Calling the driver through a masked number is CTL-5 (0.3: raised to P0). | P0 |
| BKG-5 | Booking history and receipt or invoice download. | P0 |
| BKG-6 | Cancel, with the fee from FARE-5 shown before confirming. | P0 |
| BKG-7 | Branding per install: name, logo, colours, support phone, terms and privacy notice. | P0 |
| BKG-8 | Native customer apps (Android, iOS); until then the booking web app is installable. | P2 |
| BKG-9 | (0.3) Duplicate-booking guard: a warning before a second live booking by the same customer for the same pickup and drop. | P0 |
| BKG-10 | (0.3) **Consumer rules in the booking app**: the operator's legal name, address, customer-care contact and grievance officer shown; cancellation, refund and fee terms shown before booking; no pre-ticked add-ons (goods cover, tips); a check against the Dark Patterns Guidelines 2023 on every release that changes the booking flow, kept as a record (Consumer Protection (E-Commerce) Rules 2020, r.4). | P0 |
| BKG-11 | (0.3) Restricted goods: the customer accepts the list of goods the operator does not carry, and the goods type is checked against it at booking. | P0 |
| BKG-12 | (0.3) Declared value and risk: the customer declares the goods value, sees the carrier's liability cap (Carriage by Road Act: ten times the freight unless a higher value is declared at a higher risk rate, ⚠ verify) and may buy optional goods cover through an insurer partner, never pre-selected. | P0 in GTA mode, P1 otherwise |
| BKG-13 | (0.3) Cash on delivery of the goods' value for sellers: the driver collects it at the drop and it is paid on to the sender, with reconciliation. | P1 |
| BKG-14 | (0.3) The receiver pays the fare at the drop, in cash or by UPI. | P1 |

### 5.20 Cash and online payments

| ID | Requirement | Pri |
|---|---|---|
| PAY-1 | Cash collected by a driver is recorded against the trip and becomes an amount the driver owes the operator. It is netted in settlement or deposited, with a cash-in-hand limit per driver that blocks new cash orders once reached. | P0 |
| PAY-2 | Online payment through a licensed payment aggregator chosen by the operator (adapter); payment status from the provider's webhook, reconciled daily. The platform never holds customer money itself. | P0 |
| PAY-3 | Refunds for cancelled prepaid orders through the provider. | P0 |
| PAY-4 | Payouts to drivers and agencies through a payouts provider (with FIN-5 maker–checker). | P1 |

### 5.21 Install per client

| ID | Requirement | Pri |
|---|---|---|
| INS-1 | A new client's install is created with one documented procedure: domain, TLS, branding, first admin, provider credentials, city and fares. | P0 |
| INS-2 | Versioned releases; upgrades apply migrations in place, take a backup first and have a documented rollback. | P0 |
| INS-3 | A client's configuration (channels, fares, zones, dispatch policy, rules) can be exported and imported. | P1 |
| INS-4 | An install reports its version, last backup and error rate to the vendor without sharing client data. | P2 |

### 5.22 City and state rule packs

| ID | Requirement | Pri |
|---|---|---|
| CTY-1 | City goods-vehicle entry restrictions as rules: time windows by vehicle weight and zone; dispatch refuses or warns for a trip that would breach them. Bengaluru first. | P0 |
| CTY-2 | State gig-worker welfare fees computed per payout where a state law requires it, with the register the law asks for (Karnataka first; see Compliance §4). | P0 |
| CTY-3 | State thresholds (for example the intra-state e-way bill value) per state in settings. | P0 |
| TAX-1 | Tax mode per install and service type, chosen by the client's accountant: GTA with consignment note (reverse or forward charge, 5% or 18%), e-commerce-operator delivery service (5%, operator pays under s.9(5) for unregistered drivers), or plain vehicle hire (exempt). Invoices, receipts and cancellation fees follow the order's mode. GST definitions changed on 1 Nov 2026 (Compliance §0.3). | P0 |
| TAX-2 | TDS thresholds under the Income-tax Act 2025 (no TDS up to ₹30,000 per payment and ₹1 lakh a year per payee) and section numbers on statements. | P0 |
| TAX-3 | (0.3) TDS as an e-commerce operator (0.1%) when the client runs same-city delivery in that tax mode. ⚠ for the CA. | P1 |
| GIG-1 | Platform-worker register: e-Shram UAN and state worker ID per driver; daily joiner and exit export; monthly engagement export; 14-day notice before deactivation; grievance tickets (Compliance §0.1). | P0 |
| GIG-2 | (0.3) **Karnataka gig-worker Act 2025 duties** (Compliance §0.1, ⚠ wording for the client's lawyer): versioned driver terms that state the right to refuse tasks, with 14 days' notice of changes and each driver's acceptance kept (s.12); a published explanation, in Kannada and English, of the automated decisions on dispatch, fares, earnings and ratings (s.13); deactivation only on listed grounds, with written reasons and an appeal, immediate suspension only for harm to people (s.14); payouts at least weekly with every deduction explained (s.15); a named person drivers can reach, and an internal dispute committee with a written action report within 14 days and a link to the Board (ss.17, 18, 22); transaction reports to the State's verification system, or quarterly returns until it runs (s.21). | P0 |

### 5.23 Stores, warehouses and hubs (0.4)

| ID | Requirement | Pri |
|---|---|---|
| HUB-1 | Hubs (store, warehouse, dark store, hub) owned by the client or by a business customer it delivers for: address, map point, contact, city, opening hours per weekday, holidays, the vehicle types that can load there. Added and closed, never deleted. | P0 |
| HUB-2 | The area each hub serves: zones (SVC-2) and PIN codes, with a priority when areas overlap. | P0 |
| HUB-3 | Hub lookup: for a customer address (map point or PIN code) and a merchant, the hubs that can serve it, nearest or highest priority first, with the earliest slot each can offer. | P0 |
| HUB-4 | Every order can name the hub it ships from (by the merchant's own hub code); its pickup is then taken from the hub. An order without a hub is unchanged (free pickup address). | P0 |
| HUB-5 | Hub-to-hub transfers as ordinary trips between two hubs (stock replenishment), shown on both hubs' boards. | P1 |

### 5.24 Delivery slots (0.4; replaces SVC-4)

| ID | Requirement | Pri |
|---|---|---|
| SLT-1 | Slot templates per hub and weekday (for example 10:00–12:00), each with a capacity in orders (or stops) and a cut-off before its start; holidays close slots. Effective-dated like fare rules. | P0 |
| SLT-2 | Available slots for an address and a hub (or for the best hub, HUB-3), counting orders already booked; a slot full or past its cut-off is not offered. | P0 |
| SLT-3 | A slot is held for a few minutes during checkout and confirmed by the order; two checkouts racing for the last place get one each only if there is room (guarded count). Holds expire on their own. | P0 |
| SLT-4 | The customer or the storefront moves an order to another slot before its cut-off; staff can move it later. The old place is freed. | P1 |
| SLT-5 | Delivery fee per slot (for example express or evening slots) as a fare line, set by the merchant; zero by default. | P1 |

### 5.25 Routes and multi-stop delivery (0.4; replaces SVC-5, extends ORD-4, DSP-7, RTE-7)

| ID | Requirement | Pri |
|---|---|---|
| RTS-1 | A route: hub, date and shift, vehicle, driver, start and end point, and an ordered list of stops. A stop is a pickup, a drop or a return pickup tied to one order, with its time window, planned arrival, parcels and its own status. | P0 |
| RTS-2 | Each stop has its own proof of delivery (code, photo, signature or receiver name), its own arrival check (TRP-12), and fails on its own (receiver absent, refused, wrong address) without stopping the route; failed stops go back to their hub. | P0 |
| RTS-3 | Parcels per order with a label (barcode or QR); the driver scans them at loading and at each drop; a missing or wrong parcel is flagged. | P1 |
| RTS-4 | Route planning: the day's or a slot's orders at a hub grouped into routes and ordered, respecting time windows, vehicle capacity (weight, volume, count), drivers' shifts and the city's entry windows (CTY-1), minimising distance and late stops. Behind an adapter: a self-hosted open-source solver first; a commercial one may be added. | P0 |
| RTS-5 | Planners see the plan on a map and a list, move stops between routes, lock a stop, and re-plan the rest; a new or failed order can be added to a route already on the road. | P0 |
| RTS-6 | A route is assigned to an own-fleet driver, offered whole to a gig driver or an agency (accepting it is atomic, as DSP-4), or handed to a carrier stop by stop. | P0 |
| RTS-7 | Route board: routes by hub with planned against actual, late and failed stops, and drivers' progress through the day. | P0 |
| RTS-8 | The receiver is told the delivery window on the day, then "you are next" or "arriving in about N minutes" from the route's progress, with the tracking link; they can leave instructions or ask to move the slot. | P1 |
| RTS-9 | A failed drop is offered the next slot (the receiver chooses by link, or staff choose), or returned to the merchant; a reverse pickup is an order with a pickup stop. | P1 |

### 5.26 Storefront integration (0.4)

| ID | Requirement | Pri |
|---|---|---|
| STF-1 | One storefront API for any store (custom-built included): hub lookup (HUB-3), slots (SLT-2), slot hold (SLT-3), order with the hub, slot, items or parcels, the cash to collect and the receiver's details, cancel, slot change, status and proof of delivery. Idempotent by the store's order reference (CHN-2). Documented with an OpenAPI file and examples. | P0 |
| STF-2 | Status pushed to the storefront by signed webhook (CHN-4) for every order, stop and route event the store needs, with retries and a delivery log; polling stays available. | P0 |
| STF-3 | A checkout slot picker a store can embed in its own pages (a small script or an iframe) that shows the slots for the shopper's address and holds the chosen one, styled by the merchant. | P1 |
| STF-4 | Shopify adapter: an app the merchant installs that brings paid orders in, maps the merchant's locations to hubs, writes fulfilment and tracking back, and offers slots at checkout where the merchant's plan allows it. | P1 |
| STF-5 | WooCommerce adapter: a plugin with the same scope as STF-4. | P1 |
| STF-6 | Sheet upload of a day's orders with row-level errors (CHN-7), with hub and slot columns. | P0 |
| STF-7 | Each storefront is an API client (CHN-3) belonging to a merchant (the client itself or a business customer); it sees only its own hubs, orders and routes. | P0 |

### 5.27 Own fleet and merchant money (0.4)

| ID | Requirement | Pri |
|---|---|---|
| FLT-1 | Drivers employed by the client (or by a merchant) as well as gig drivers: an employment type on each driver; employed drivers work shifts at a hub and are assigned routes rather than offered jobs; gig-worker duties (GIG-2) apply to gig drivers only (⚠ lawyer to confirm the line). | P0 |
| FLT-2 | Driver shifts and hub assignment, used by route planning (replaces DSP-8 for own fleet). | P0 |
| FLT-3 | A merchant's own-goods deliveries raise no transport invoice: the delivery fee belongs to the store's sale; the platform records the route's cost (driver, vehicle, fuel, carrier) per order and per merchant for reports. Deliveries for other merchants are billed as today (TAX-1). ⚠ CA to confirm per client. | P0 |
| FLT-4 | Cash on delivery of the goods' value (BKG-13): collected per stop, reconciled per route at the hub, paid on to the merchant with a remittance statement. | P1 |
| FLT-5 | Merchant reports: on-time rate by slot, stops per route and per hour, failed-delivery reasons, cost per drop, by hub and day. | P1 |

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

**J5 — Platform order, same city (materials marketplace)**
1. A seller's order is ready on the marketplace; the marketplace asks for a quote, then creates an
   order through the API with its own reference.
2. Auto-dispatch offers the order to the nearest free, compliant mini-truck driver; the driver accepts.
3. The marketplace receives signed webhooks (driver assigned, arrived, picked up, delivered) with the
   tracking link, and shows them to its buyer.
4. The buyer gives the delivery code at the drop; POD is recorded; the marketplace is billed on its account.

**J6 — Individual customer books a vehicle**
1. Customer signs in with OTP, sets pickup and drop, picks a mini-truck, sees the fare, chooses cash.
2. The nearest driver accepts; the customer sees driver, vehicle and live position.
3. Driver loads, drives, unloads; customer gives the delivery code; driver records the cash collected.
4. The cash sits on the driver's balance and is netted at settlement.

**J7 — No own driver free: carrier fallback**
1. Auto-dispatch runs out of attempts.
2. Policy says "book a carrier": an enabled carrier adapter quotes and books; the carrier's reference and
   cost are stored; status arrives by the carrier's webhook and reaches the customer as if the operator ran it.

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

## 9. Out of scope

- Passenger vehicles of any kind
- Part-load consolidation and warehouse management (stock, picking, packing, sorting at a hub). Hubs as places
  orders and routes start from are in scope (0.4, section 5.23); stock stays in the storefront (A10).
- Several client companies sharing one install (each client gets its own install, A7)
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
| Q1 | Answered 2 Dec 2026: the client operating each install is the transporter of record (A1). Open per client: whether it issues consignment notes on same-city trips (GTA) or sells plain vehicle hire, which changes GST (Compliance §2.2). | Decide per client at install. |
| Q2 | Answered 2 Dec 2026: Bengaluru same-city goods first, mini-truck to truck, for the materials marketplace. Open: pilot zones and vehicle mix. | Pick with the first client. |
| Q3 | Do we already have GST registration, a common-carrier registration and customer contracts in the operating entity's name? | Confirm in phase 0. |
| Q4 | Who supplies GPS devices for direct drivers — us, on rent, or the owner? | Commercial decision; affects RTE-3. |
| Q5 | Answered 2 Dec 2026: no passenger line (A2). | — |
