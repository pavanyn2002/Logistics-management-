# Delivery Plan — Logistics Management Platform

| | |
|---|---|
| Version | 0.2 |
| Date | 2 Dec 2026 (section 0); 30 Nov 2026 (sections 1–9) |
| Related | [PRD](PRD.md) · [TRD](TRD.md) · [Compliance](COMPLIANCE.md) · [Progress](PROGRESS.md) |

## 0. Re-plan for release 1 — Bengaluru same-city pilot (2 Dec 2026)

The owner set the direction on 2 Dec 2026 (PRD 0.2 §2): one install per client company, orders from
configurable channels, own drivers plus agencies plus carriers, Bengaluru same-city goods first, the
materials marketplace as the first platform. **Release 0** — the intercity back office in phases 1–2
below — is built (see `PROGRESS.md`). The original phases (sections 1–9) stay as the plan for the
intercity line; this section is the plan for release 1 and takes priority.

### 0.1 Release 1 tasks, in build order

Each task is one run of the ship-task skill. "Account" means it needs a business account that only the
client can open; the code is built and tested against a mock until then.

| # | Task | PRD IDs | Needs |
|---|---|---|---|
| L1 | Order channels and service types; platform API clients with hashed keys; idempotent order intake by external reference; channel rules | CHN-1, CHN-2, CHN-3, CHN-5, SVC-1 | — |
| L1b | What a marketplace adapter needs from the platform API: PIN codes on orders, an interim single-city service area, serviceability and quotes by PIN code, status events, proof of delivery and its files, safe repeated cancel; two- and three-wheeler vehicle types | CHN-3, SVC-1 (interim for SVC-2) | — |
| L2 | Transactional outbox and signed status webhooks (Standard Webhooks) with retries, delivery log, redeliver | CHN-4 | — |
| L3 | Cities, serviceable zones (shapes and PIN codes; PostGIS deferred, TRD 16.5), vehicle catalogue (body size, photo, service types, withdrawal); replaces L1b's interim service area (built 3 Dec 2026) | SVC-2, SVC-3 | — |
| L4 | Fare engine, stored quotes with expiry, driver earning rules, tax mode per service type, TDS thresholds (built 3 Dec 2026) | FARE-1 to FARE-4, TAX-1, TAX-2 | Accountant picks the tax mode per client (configurable) |
| L5 | Customer accounts (OTP) and booking API: quote, book, cancel, history; cash orders and driver cash-in-hand (built 3 Dec 2026; `docs/BOOKING_API.md`) | BKG-1, BKG-2, BKG-5, BKG-6, PAY-1 | — |
| L6 | Driver presence and live positions in Redis geo sets (built 3 Dec 2026; `docs/DRIVER_API.md`) | DSP-1 | — |
| L7 | Auto-dispatch with offers, timeouts, radius steps, fallback; atomic driver acceptance (built 3 Dec 2026; fallback to staff, carriers with L9; `docs/DRIVER_API.md`) | DSP-2, DSP-3, DSP-4 | — |
| L8 | Real-time channel: Server-Sent Events for the console, customers, tracking links and drivers (not WebSocket: TRD 16.4), Redis pub/sub fan-out (built 3 Dec 2026; `docs/DRIVER_API.md`, `docs/BOOKING_API.md`) | DSP-5, BKG-4 | — |
| L9 | Carrier adapter framework, mock adapter, Borzo adapter, staff and policy hand-off (built 3 Dec 2026; Borzo built against its published API, live check pending; `docs/CARRIERS.md`) | CAR-1, CAR-3, CAR-4, CAR-2 (Borzo) | Borzo test account for the live check |
| L10 | Customer booking web app with per-install branding (built 4 Dec 2026: `/book` in three languages, price in full with the fees and the operator's details, cancel with the fee, help and claims, drop change, tracking; branding and logo; no map pin until L17, cash only until L16) | BKG-1 to BKG-7, BKG-10 | — |
| L11 | Console screens: channels, API clients, webhook log, fares, zones, dispatch board (built 4 Dec 2026: settings editor, API clients, fare and earning rules, cities and zones, dispatch board, deactivations, driver terms, State report, worker IDs, help desk, vehicle catalogue, carriers, drop changes, a customer's fees and credits; the webhook log waits for L2) | CHN, FARE, SVC, DSP, CAR-4, CTL-6, GIG-2 | — |
| L12 | Native Android driver app (React Native/Expo): background location, offers, trip flow, offline queue, push (owner, 3 Dec 2026: build now, after L24; only publishing waits for the account) (built 4 Dec 2026: `apps/driver`, Expo; server push to phones, the vehicle picker, devices forgotten when sessions end) | DSP-1, DSP-4, RTE-3 | Play Console account (to publish) |
| L13 | Adapter for the materials marketplace's `LogisticsProvider` port, in a fork of that repository (built 2 Dec 2026: `materials-commerce-platform-logistics`) (owner, 2 Dec 2026: fork so the three products sell alone or bundled; see `docs/BUNDLE.md`). Polls events until webhooks (L2) are wired | CHN-3, CHN-4 | — (go-ahead given 2 Dec 2026) |
| L14 | Bengaluru and Karnataka rule pack: entry windows, gig-worker welfare fee per payout, state thresholds, platform-worker register | CTY-1 to CTY-3, GIG-1 | Lawyer's confirmation of the rule values |
| L15 | SMS and WhatsApp provider adapter (drivers cannot log in on a production install without it), and push notifications; built and tested against a test provider first (built 3 Dec 2026: test provider and generic HTTPS gateway; `docs/MESSAGING.md`) | CTL-3 | Vendor account, DLT registration (for a named vendor adapter and the live check) |
| L15b | (3 Dec 2026) Masked calling through a voice provider's virtual numbers, built and tested against a test provider (built 3 Dec 2026: test provider and generic HTTPS voice gateway; `docs/VOICE.md`) | CTL-5, BKG-4 | Voice provider account and virtual number (for a named adapter and the live check) |
| L16 | Online payments adapter with webhooks, refunds and daily reconciliation (built 4 Dec 2026 against the test aggregator: pay online in the booking app, webhooks, refunds, expiry of unpaid bookings, nightly reconciliation, console screens, `docs/PAYMENTS.md`; a real aggregator's adapter waits for the client's choice and account) | PAY-2, PAY-3 | Payment aggregator account |
| L17 | Mappls routing and geocoding adapter; live map in console and booking app (built 4 Dec 2026: Mappls and test adapters, road distance in quotes with fallback, address search in the booking app, Operations → Live map with delay risk; tolls and the live check with a key wait for the account) | RTE-1, CTL-1 | Account |
| L18 | Porter adapter (two-wheeler only, enterprise account) (built 4 Dec 2026 against a fake Porter server; the live check on Porter's UAT host waits for the account) | CAR-2 | Account |
| L19 | Install kit, versioned releases, upgrade and rollback procedure (built 4 Dec 2026: `docs/INSTALL.md`, a profile file applied through the API by `deploy/configure.sh`, `upgrade.sh` and `rollback.sh`, the release in `/health`; a VM rehearsal and the first tag are left) | INS-1, INS-2 | — |
| L20 | (3 Dec 2026) Languages: English, Hindi and Kannada for messages, consent text and every screen; translation files per language (built 4 Dec 2026: messages, push, consent texts, driver app and tracking page; the staff console stays in English) | CTL-7, CMP-7 | Translations checked by a native speaker |
| L21 | (3 Dec 2026) Trip safeguards: pickup handover code, arrival check that refuses (distance and position age, mock-location flag), preset driver–customer messages, failed delivery and return, drop change (built 4 Dec 2026: server, driver web app and staff trip page; the customer screens come with L10) | TRP-11 to TRP-15 | — |
| L22 | (3 Dec 2026) Booking rules: cancellation fee by stage with the matching credit when the operator cancels, duplicate-booking guard, restricted goods, declared value and liability cap, business and grievance-officer details, no pre-ticked add-ons, parking and pass-through charges (built 4 Dec 2026: server, driver web app's charge form and the staff cancel options; the customer screens come with L10) | FARE-5, FARE-8, BKG-6, BKG-9 to BKG-12 | Client's terms and liability wording (lawyer) |
| L23 | (3 Dec 2026) Customer help desk: tickets per booking with the 48-hour and one-month clocks, damage and loss claims (built 4 Dec 2026: server; the screens come with L10 and L11) | CTL-6, SAF-6 | — |
| L24 | (3 Dec 2026) Karnataka gig-worker duties: versioned driver terms and acceptance, automated-decision notice, deactivation grounds and appeal, payout cycle and deduction reasons, dispute committee tickets, State transaction report (pairs with L14) (built 4 Dec 2026: server, with placeholder wording; the driver screens come with L12, the console's with L11) | GIG-2, RTE-8 | Lawyer's wording; built with placeholder text until then |
| L25 | (3 Dec 2026) Queued next job in dispatch (deferred 4 Dec 2026: it needs a driver to hold two trips at once across dispatch, sourcing, presence and the driver app, and the pilot's trip data to set how near and how soon a next job must be; built after the pilot) | DSP-9 | Pilot data first |
| L26 | (3 Dec 2026) Demo mode with simulated drivers (built 4 Dec 2026: Admin → Demo, simulated drivers that take offers and drive trips through the same safeguards as a phone, refused in production; `docs/DEMO.md`) | ADM-5 | — |

**Build order from 3 Dec 2026** (owner, 3 Dec 2026): L15, L15b, L20, L21, L22, L23, L24, then L12 (the native driver
app, owner, 3 Dec 2026), L11 (screens for all of the above), L10, L19, then L16, L17 and L18 against test providers, then L25 and L26. L2 stays on hold (owner,
2 Dec 2026). After the pilot: BKG-13 and BKG-14 (cash on delivery, receiver pays), ONB-11 (selfie and duplicate
checks), CMP-9 (DPDP extras, before May 2027), TAX-3, instant payouts with PAY-4, and SVC-5 (multi-stop).

L1–L11, L19 and L20–L26 need no outside account. L15, L15b and L16–L18 are built against test providers first and
switched to the real provider when its account arrives; L12 is built now and published when the Play Console
account arrives; L14 waits for the lawyer.

### 0.1a Release 2 — merchant delivery from stores and hubs (owner, 5 Dec 2026)

PRD 0.4 sections 5.23–5.27: one install delivers both other people's goods (release 1) and a merchant's own store
orders from several hubs, with slots, optimised multi-stop routes, own-fleet drivers and any storefront. The client
is hosted by the vendor (A7); stock stays in the storefront (A10, owner, 5 Dec 2026). Built while release 1 waits for its
accounts. Each task is one run of the ship-task skill, in this order:

| # | Task | PRD IDs | Needs |
|---|---|---|---|
| L27 | Hubs: stores, warehouses and hubs owned by the client or a business customer, the area each serves (zones, PIN codes, priority), opening hours and holidays; hub lookup for an address; orders name their hub by the merchant's code; console screens | HUB-1 to HUB-4 | — |
| L28 | Delivery slots: templates per hub and weekday with capacity and cut-off, available slots for an address, holds during checkout that expire, confirmed by the order (guarded count), slot change; console screens | SLT-1 to SLT-4 | — |
| L29 | Routes and stops: route (hub, shift, vehicle, driver), stops tied to orders with windows and their own status, proof of delivery and arrival check per stop, a stop failing on its own; manual route building in the console; the trip model kept for single trips | RTS-1, RTS-2, RTS-6 (assignment) | — |
| L29b | Routes as fleets run them (owner, 5 Dec 2026): a route holds its vehicle and driver only in its shift until it is under way; any vehicle type whose payload carries the peak load; orders added to an assigned or running route, given to its driver at once; a fixed route hire kept whole when an order leaves | RTS-5 (adding on the road), RTS-6 | L29 |
| L30 | Route planning behind an adapter, with a self-hosted open-source solver (VROOM, BSD licence, with road times from the maps adapter or straight-line estimates) and a test adapter: time windows, capacity, shifts, entry windows; re-plan, move and lock stops; route board | RTS-4, RTS-5, RTS-7 | — (a Mappls key improves road times). Built 5 Dec 2026; L30b the same day: road times from the maps matrix, volume, vehicle types, city entry rules (dispatch refusal stays with L14), moving orders on and off assigned routes, re-timing from the driver's live position |
| L31 | Driver app route mode (native and web): the day's stops in order, navigation, proof of delivery per stop, failed-stop reasons, offline queue; parcel labels and scanning at loading and drops | RTS-2, RTS-3 | — . Built 6 Dec 2026: the route on the web (My route) and in the native app, Code 128 labels, scanning at loading and drops with missing parcels flagged, failure reasons, a signature on the web |
| L32 | Own fleet: employment type, shifts and hub assignment, routes assigned rather than offered, gig duties for gig drivers only; own-goods orders without a transport invoice and the route's cost per order | FLT-1 to FLT-3 | Lawyer (employment line), CA (own-goods tax). Built 6 Dec 2026: employment on drivers, shifts at hubs checked on every assignment, no offers or hire for employed drivers, gig duties for gig drivers only, own store and own-driver goods without a transport invoice, route costs and the delivery-cost report |
| L33 | Storefront API and webhooks: the storefront API with OpenAPI and examples, storefronts as API clients of a merchant, signed status webhooks for orders, stops and routes (brings L2 forward), sheet upload with hub and slot columns; the materials marketplace adapter updated to send its location as the hub | STF-1, STF-2, STF-6, STF-7, CHN-4, CHN-7 | Built 6 Dec 2026 (webhooks, OpenAPI, sheet upload); the adapter change in the bundle fork follows. (owner, 5 Dec 2026: build webhooks now; L2 is done here) |
| L34 | Embeddable checkout slot picker, Shopify app and WooCommerce plugin, each over the storefront API and tested against fakes. Built 6 Dec 2026: the picker (publishable key, allowed sites, served script), `apps/connectors` (Shopify app and WooCommerce webhooks over the platform API, the WordPress plugin); publishing and deployment wait | STF-3 to STF-5 | Shopify Partner account and a development store (to publish) |
| L35 | Cash on delivery per stop, reconciled per route at the hub and remitted to the merchant; the receiver pays the fare at the drop. Built 6 Dec 2026: COD and receiver-pays on orders (console, API, sheet, connectors), door payments in cash or UPI before the proof of delivery (driver web and app), the route's cash-up, remittance statements | FLT-4, BKG-13, BKG-14 | — |
| L36 | The receiver's day: window message, "you are next" and arrival estimate from the route, instructions, slot change by link; failed drops offered the next slot or returned; reverse pickups. Built 6 Dec 2026: the day's messages, the tracking page's window, instructions and slot choice, rebooking by link or staff up to `receiver.maxAttempts`, reverse pickups (`toHub`) | RTS-8, RTS-9, SLT-4 | — |
| L37 | Merchant reports and slot fees; hub-to-hub transfers. Built 6 Dec 2026: the delivery report (staff page and storefront API), a fee per slot as a fare line, transfers between a merchant's hubs on both hubs' boards | FLT-5, SLT-5, HUB-5 | — |
| L38 | Webhooks as storefront platforms expect them (after Release 2, from the L33 known gaps). Built 6 Dec 2026: a rising `sequence` on every event, an overlap after a secret rotation, platforms managing their own endpoints and delivery log | CHN-4, STF-2 | — |
| L39 | Gaps from L28 and L35. Built 6 Dec 2026: "the receiver pays at the drop" in the booking app; orders booked in slots that a holiday, an ended slot or a closed hub no longer runs listed for staff | BKG-14, SLT-1 | — |
| L40 | Gap from L33. Built 6 Dec 2026: `order.eta_changed` webhooks when re-planning an assigned route moves an order's arrival by 15 minutes or more | CHN-4, STF-2 | — |
| L41 | Gap from L36. Built 6 Dec 2026: the receiver is sent a corrected delivery window when a re-plan on the road moves it 15 minutes or more, or the route will miss their slot | RTS-8 | — |
| L42 | Gap from L36. Built 6 Dec 2026: the supplier is paid for a failed attempt booked again, through a settlement with maker-checker, the trip left REBOOKED | FIN-4, RTS-9 | — |
| L43 | Gap from L36. Built 6 Dec 2026: the person handing a reverse pickup over is sent the pickup window, corrections and "you are next"; the tracking link shows the pickup window | RTS-8, RTS-9 | — |
| L44 | Gap from L35 (owner, 6 Dec 2026). Built 6 Dec 2026: COD statements take the merchant's unpaid delivery invoices off, whole ones oldest first, when `cash.codNetFreight` or the merchant's own choice says so | FLT-4 | — |
| L45 | Owner, 6 Dec 2026: "add an approver for bank detail or rate-card changes". Built 6 Dec 2026: bank details, lane rates, fare and earning rules, compliance rule edits and named settings wait for a second person with an approver role; every check and the approver roles are settings | ADM-1 | — |
| L46 | Owner, 6 Dec 2026: "fully customisable so that any of the govt laws or rates or anything else can be customised without need of changing the code". Built 6 Dec 2026: the gig-worker and help desk periods no longer clamped in code (defaults are the law, a second person approves a change); helpers, grace periods, the live view's thresholds, the duplicate radius, routing bands, the ETA move and webhook retention became settings | ADM-1, GIG-2, CTL-6 | L45 |
| L47 | Owner, 6 Dec 2026: "complete that delivery thing ... connect it with the materials store". Built 6 Dec 2026: trip webhooks carry `changedAt` (the state change's time, the same as the events poll); the materials marketplace fork verifies signed webhooks (secret rotation, 5-minute replay window) and turns them into the same tracking events as its poll, mapping held, returning and returned | CHN-3c | L33, L38 |

Release 1's own remaining items (live provider checks, L2 for platforms, L14, publishing L12, L25 after the pilot)
are unchanged.

### 0.2 Release 1 exit criteria

- 200 real same-city bookings in Bengaluru through at least two channels (materials marketplace API and
  customer booking), at least 70% auto-dispatched to own drivers without staff action.
- Median time from booking to driver accepted under 3 minutes in the pilot zones.
- Every trip has background tracking for over 90% of its duration.
- Cash collected reconciles to the rupee at each driver's settlement.
- No dispatch that breaks a city entry window or the compliance gate without a logged override.

### 0.3 What each client must arrange before go-live (Bengaluru)

Checked 2 Dec 2026; details and sources in `COMPLIANCE.md`.

| Item | Why | Lead time (estimate) |
|---|---|---|
| GST registration; decide GTA (consignment note) or plain vehicle hire for same-city trips | Tax on every booking | 1–3 weeks |
| Goods carriage permits for vehicles over 3,000 kg GVW that are not battery-electric | Motor Vehicles Act s.66 | Per vehicle |
| Registration with the Karnataka Platform-based Gig Workers Welfare Board; worker database upload within 45 days | Karnataka Gig Workers Act 2025, fee live from 13 Feb 2026 (under challenge) | 2–6 weeks |
| Trade licence (Greater Bengaluru Authority); shops and establishments registration | Local law | 1–3 weeks |
| Common-carrier registration if consignment notes are issued | Carriage by Road Act 2007 | 2–6 weeks |
| Payment aggregator merchant account | Online payments (PAY-2) | 2–4 weeks |
| SMS DLT registration (sender ID, templates, URL whitelisting); WhatsApp Business with INR billing set up before 31 Dec 2026 | OTP and notifications | 2–4 weeks |
| Mappls account | Truck routing (only confirmed India truck-routing provider) | 1–2 weeks |
| Carrier accounts: Borzo (self-serve), Porter (enterprise, two-wheeler only), others as needed | Carrier fallback | 1–4 weeks |
| Google Play Console account under the client's name | Driver app | Days |
| Privacy notice, consent text, grievance officer, vendor data agreements | DPDP Rules core duties from 13 May 2027 | 3–4 weeks |
| Driver agreements covering the Gig Workers Act duties (14-day notice, grievance committee) | Karnataka Act | 2–3 weeks |

## 1. Approach

Build the smallest thing that can run a real trip end to end, use it on a few real
lanes, and widen from there. Three tracks run in parallel from week one, because the
slowest items are not code:

- **Product and engineering** — the software.
- **Registrations and vendors** — government access, licences and provider contracts,
  some of which take four to eight weeks.
- **Operations rollout** — lanes, suppliers, training, and measuring the manual
  baseline we will compare against.

Durations below are estimates for the team in section 5. They are planning numbers,
not commitments, and should be re-cut at the end of phase 0.

## 2. Phases

| Phase | Weeks | Outcome |
|---|---|---|
| 0. Discovery and setup | 1–4 | Decisions made, applications filed, design and skeleton ready |
| 1. MVP — run a trip | 5–16 | Intercity FTL trips run fully on the platform on 3–5 pilot lanes |
| 2. Money and compliance automation | 17–28 | Finance closes on the platform; e-way bill, FASTag and fuel automated; agencies self-serve |
| 3. Optimise and extend | 29–42 | Route optimisation, part-load, analytics; passenger pilot if approved |
| 4. Scale | 43+ | More states, more vendors, hardening, new lines |

### Phase 0 — Discovery and setup (weeks 1–4)

| Track | Work |
|---|---|
| Product | Confirm PRD assumptions A1–A6 and questions Q1–Q5. Shadow dispatch and accounts for a week. Record baseline metrics (PRD §8). Pick pilot lanes, customers and 20–30 suppliers. Clickable prototypes of the driver app and dispatch console, tested with five drivers and two dispatchers. |
| Engineering | Confirm stack (TRD T5). Repository, CI, environments, infrastructure as code. Data model first cut. Provider comparisons (TRD T1–T4). |
| Registrations | Start every item in section 3 marked "phase 0". Engage a transport lawyer and a chartered accountant to review [COMPLIANCE.md](COMPLIANCE.md) and clear the ⚠ verify items. |
| Exit criteria | Assumptions signed off; providers chosen; applications filed; backlog for phase 1 estimated. |

### Phase 1 — MVP (weeks 5–16)

Scope: all PRD **P0** requirements.

| Weeks | Milestone | Contents |
|---|---|---|
| 5–7 | M1: People and vehicles | Identity and roles; party model; driver, vehicle and agency onboarding with Vahan and Sarathi checks; document store with expiry; console and driver-app shells |
| 8–10 | M2: Order to dispatch | Customers and lane rates; order entry; eligible-vehicle search; direct offer and agency indent; compliance gate with rules table; LR generation; route plan |
| 11–13 | M3: Trip on the road | Trip state machine; driver-app trip flow offline; geofences; tracking from app and one GPS vendor; alerts; control tower; tracking link; ePOD; notifications by push, WhatsApp and SMS |
| 14–15 | M4: Money basics | Advances; settlement with deductions and TDS; payouts with maker–checker; customer invoice with GST treatment; trip profit and loss; driver ledger in app |
| 16 | Pilot hardening | Security review, load test, restore drill, training, go-live on pilot lanes |

Exit criteria: 50 real trips completed end to end on the platform; at least 80% with
ePOD; settlements and invoices for those trips produced by the system and accepted by
accounts; no trip dispatched without passing the compliance gate or a logged override.

### Phase 2 — Money and compliance automation (weeks 17–28)

Scope: PRD **P1** requirements.

- E-way bill API: validate, Part B update, extension, transshipment
- FASTag toll feed and reconciliation; fuel card integration and mileage checks
- SIM-based tracking and a second and third GPS vendor
- Supplier portal: self-onboarding, bulk upload, indent response, statements
- Customer portal and API: booking, tracking, POD and invoice download
- Reverse bidding; supplier scorecards; spot-quote approvals
- Receivables, credit limits, TDS and GST reports, accounting export
- Breakdown and transshipment flow; incident management; physical POD tracking
- Driving-hours monitor; scheduled re-verification; statutory registers
- Privacy tooling complete: request handling, retention purges, breach runbook —
  finished **before the DPDP core obligations begin around 13 May 2027**
- Social-security and e-Shram reporting data
- More languages; IVR

Exit criteria: all pilot-lane volume on the platform; month-end close done from
platform data; privacy and security checklist signed by counsel; override rate under
2%.

### Phase 3 — Optimise and extend (weeks 29–42)

- Multi-stop route optimisation, return-load matching, auto-ranked vehicle suggestions
- Part-load consolidation and hub movements
- Learned ETAs; driver scoring and incentives; full analytics dashboards
- Challan lookup; planned halts
- **Passenger pilot** (intercity cabs for corporate customers) in one state — only if
  the go/no-go in section 4 is yes and the licence is granted

### Phase 4 — Scale (week 43 onward)

State-by-state expansion with rule packs, direct AIS-140 device integration, ONDC
channel, data warehouse, availability and recovery upgrades (TRD §10), financing and
insurance partnerships.

## 3. Registrations and vendor track

| Item | Needed for | Start | Typical lead time | Owner |
|---|---|---|---|---|
| Confirm operating entity, GST registrations, forward or reverse charge choice | Invoicing | Phase 0 | 1–3 weeks | Finance |
| Common-carrier registration (Carriage by Road Act) | Issuing LRs | Phase 0 | 2–6 weeks | Compliance |
| E-way bill transporter ID | Part B updates | Phase 0 | Days | Finance |
| ULIP registration and use-case approval | Vahan, Sarathi, FASTag data | Phase 0 | 4–8 weeks | Engineering lead |
| KYC API aggregator contract | Verification at launch | Phase 0 | 1–2 weeks | Engineering lead |
| GSP or API provider for e-way bill | Phase 2 automation | Phase 1 | 2–4 weeks | Finance |
| Payment aggregator and payouts account | Advances and settlements | Phase 0 | 2–4 weeks | Finance |
| Maps provider contract | Routing | Phase 0 | 1–2 weeks | Engineering lead |
| GPS vendor partnership | Tracking | Phase 0 | 2–3 weeks | Operations |
| WhatsApp Business account and templates; SMS DLT registration | Notifications | Phase 0 | 2–4 weeks | Product |
| Fuel card and FASTag partners | Phase 2 | Phase 1 | 4–6 weeks | Operations |
| Transit and carrier's liability insurance | Risk cover | Phase 0 | 2–3 weeks | Finance |
| Privacy notice, consent text, grievance officer, vendor data agreements | Launch | Phase 0–1 | 3–4 weeks | Compliance with counsel |
| Supplier and driver agreements (templates) | Onboarding | Phase 0 | 2–3 weeks | Compliance with counsel |
| State aggregator licence, driver insurance, control room | Passenger pilot | End of phase 2 | 2–6 months, varies by state | Compliance |

Lead times are rough estimates, not quoted figures; confirm each when filing.

## 4. Decision points

| When | Decision | Inputs |
|---|---|---|
| End of phase 0 | Operating model (PRD Q1), pilot lanes, providers, stack | Discovery findings |
| End of M3 (week 13) | Is the driver app usable in the field, or do we lean harder on WhatsApp and field agents? | Pilot driver feedback, completion rates |
| End of phase 1 | Go wider or fix first | Exit criteria, metrics against baseline |
| End of phase 2 | Passenger line go/no-go and first state | State rules, licence cost and time, demand, unit economics |
| End of phase 3 | Build versus buy for optimisation and telematics at scale | Provider costs, volumes |

## 5. Team

| Role | Phase 0–1 | Phase 2+ |
|---|---|---|
| Product manager (with logistics operations knowledge) | 1 | 1 |
| Designer | 1 (part-time after prototypes) | 1 |
| Engineering lead / architect | 1 | 1 |
| Backend engineers | 2 | 3–4 |
| Web engineer | 1 | 2 |
| Mobile engineer | 1 | 2 |
| QA engineer | 1 | 1–2 |
| DevOps | Part-time | 1 |
| Data analyst | — | 1 |
| Compliance officer | Part-time | 1 |
| Operations champion (senior dispatcher on the pilot) | 1 | 1 per region |
| Field onboarding agents | 2 | By lane |
| External: transport lawyer, chartered accountant, security tester | As needed | As needed |

## 6. Rollout and adoption

1. **Pilot lanes** — 3–5 lanes with steady volume and cooperative customers; one
   branch; hand-picked suppliers.
2. **Parallel run** — two weeks with the old process as back-up, then platform only.
3. **Driver adoption** — field agents onboard at truck stands; first-trip hand-holding
   by phone; faster balance payment for app-submitted PODs; WhatsApp path for those
   who will not install the app.
4. **Agency adoption** — onboard their fleets in bulk for them; show payment status
   transparently; scorecards drive who gets indents first.
5. **Staff training** — dispatch, control tower, accounts; a short guide per role;
   daily stand-up during pilot to collect problems.
6. **Expand** — add lanes and branches each fortnight once exit criteria hold.

## 7. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Government API approvals slip | Medium | High | Aggregator at launch; manual verification queue as fallback |
| Low driver app use | High | High | WhatsApp, IVR, field agents, payment incentive; decision point at week 13 |
| Tracking gaps | Medium | Medium | Three sources; coverage-linked incentive |
| Regulatory change mid-build (GST, e-way bill API, labour codes, state rules) | High | Medium | Rules and rates as data; named compliance owner; quarterly review |
| Scope creep into part-load and passenger before FTL works | Medium | High | Phase gates; out-of-scope list in the PRD |
| Payout or advance fraud | Medium | High | Maker–checker, caps, bank verification, reconciliation |
| Privacy deadline (May 2027) missed | Low | High | Privacy work scheduled inside phase 2 with counsel sign-off |
| Key-person dependency in a small team | Medium | Medium | Documentation, code review, shared on-call |

## 8. Cost drivers

No figures yet — these depend on provider quotes gathered in phase 0. The lines to
budget for:

- Team (largest cost)
- Hosting: one self-managed VM in India to start (see `docs/DEPLOY.md`), plus off-site backup storage
- Per-call charges: KYC and government lookups, maps and routing, e-way bill API,
  SMS, WhatsApp, IVR
- Payout transaction fees
- GPS devices or rental if we supply them to direct drivers
- Legal, tax and security testing
- Insurance; licence fees and deposits for the passenger line
- Statutory contributions for platform workers, if applicable to our model

## 9. Next steps (this week and next)

1. Review these four documents; confirm or correct assumptions A1–A6 in the PRD.
2. Name the pilot lanes, customers and the operations champion.
3. Appoint the lawyer and the chartered accountant; hand them COMPLIANCE.md.
4. File the ULIP, common-carrier and payment-provider applications.
5. Confirm the engineering lead and the stack; set up the repository skeleton.
6. Start the one-week shadowing of dispatch and accounts to capture baselines.
