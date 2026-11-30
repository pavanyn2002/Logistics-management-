# Regulatory and Compliance Reference — India

| | |
|---|---|
| Version | 0.1 |
| Researched | 30 Nov 2026 |
| Related | [PRD](PRD.md) · [TRD](TRD.md) · [Plan](PLAN.md) |

**Read this first.** This is a working map for product and engineering, not legal
advice. Transport is regulated by the Centre and by every state, and rates, thresholds
and deadlines change often. Before go-live, a transport lawyer and a chartered
accountant must confirm every row. Rows marked **⚠ verify** are ones where sources
disagreed, the rule is state-specific, or we could not confirm the current position
from a primary source.

Each section lists the rule, what it means for us, and what the product must do.

## 1. Vehicle and driver — Motor Vehicles Act, 1988 and Central Motor Vehicles Rules, 1989

| Rule | What it requires | Product behaviour |
|---|---|---|
| Registration certificate (RC) | Vehicle registered as a transport vehicle (yellow plate) for commercial use. Private (white-plate) vehicles cannot carry goods or passengers for hire. | Fetch from Vahan at onboarding; block non-transport registrations. |
| Fitness certificate | Mandatory for transport vehicles; renewed every 2 years while the vehicle is under 8 years old, then every year. Testing is moving to automated testing stations. ⚠ verify current schedule | Store expiry; block dispatch if it lapses before trip end. |
| Permit | Goods carriage permit; **National Permit** for interstate goods movement. Some categories are exempt (light goods vehicles under 3,000 kg gross weight; battery-electric and some alternative-fuel vehicles). ⚠ verify exemptions | Store permit type, states covered and expiry; check the route's states against the permit. |
| Insurance | Third-party cover is mandatory. | Store policy and expiry; block if expired. |
| Pollution certificate (PUC) | Valid certificate must be held. | Store expiry; block if expired. |
| Road tax | State tax paid and current. | Store validity; warn or block by state rule. |
| Driving licence | Class must match the vehicle. A light-motor-vehicle licence covers transport vehicles up to 7,500 kg gross weight (Supreme Court, 2024); heavier vehicles need the heavy transport class. Hazardous goods need a specific endorsement. | Fetch from Sarathi; match class to vehicle weight and cargo type. |
| Load limits | No loading beyond registered gross weight and axle limits; heavy penalties for overloading. Over-dimensional cargo needs special permission. | Compare order weight to vehicle limits; block overload; flag over-dimensional cargo. |
| Speed governor | Transport vehicles must have speed-limiting devices (80 km/h for most). ⚠ verify by category | Record at onboarding; over-speed alerts. |
| Driving hours | Limits on driving time for transport drivers — historically 8 hours a day and 48 a week with a rest break after 5 hours, under the Motor Transport Workers Act, now folded into the Occupational Safety, Health and Working Conditions Code, 2020. ⚠ verify current limits and rules | Configurable limits; warnings and audit record (PRD RTE-8). |
| Digital documents | Documents shown through DigiLocker or mParivahan are legally valid. | Accept DigiLocker pulls as verified. |
| Hazardous goods | Extra rules on vehicle marking, emergency information, driver training and tracking. | Cargo flag switches on these checks (PRD ORD-5). |

### 1.1 Vehicle tracking — AIS-140

Certified tracking devices with an emergency button are mandatory for public service
(passenger) vehicles and, by later notifications, for certain goods vehicles such as
national-permit and hazardous-goods carriers. States enforce this differently and
link it to fitness renewal. Sources we found gave conflicting deadlines for goods
vehicles. **⚠ verify per state and vehicle category.**

Product behaviour: record whether each vehicle has an AIS-140 device and its
activation status; the rules table decides where that is mandatory.

### 1.2 Newer heavy-vehicle safety mandates

Air-conditioned cabins for medium and heavy trucks (from late 2025) and phased
requirements for driver-drowsiness warning, stability control and emergency braking
on new heavy vehicles (announced February 2026). These bind manufacturers, not us, but
they affect which vehicles suppliers can register. No product action beyond storing
the vehicle's manufacture date.

### 1.3 Tolls — FASTag

FASTag is mandatory on national highways; vehicles without a working tag pay double.
Tags must have completed vehicle KYC.

Product behaviour: check an active tag before dispatch; pull toll transactions for
reconciliation (PRD FIN-3).

## 2. Carrying goods for hire

### 2.1 Carriage by Road Act, 2007 and Rules, 2011

| Rule | What it requires | Product behaviour |
|---|---|---|
| Registration | Anyone in the business of collecting, forwarding or distributing goods by road for hire — including booking companies, contractors, agents and brokers — must register as a **common carrier** with the state transport authority. | Company-level registration (Plan §3). Store the registration number; print it on the LR. |
| Goods forwarding note and goods receipt | Consignor gives a forwarding note; the carrier issues a goods receipt (the LR or bilty) in the prescribed form. | LR generator follows the prescribed fields (PRD TRP-2). |
| Liability | Carrier's liability for loss or damage is capped at a multiple of the freight (ten times, under the Rules) unless the consignor declares a higher value and pays a higher risk rate. ⚠ verify | Capture declared value and risk terms on every order; print terms on the LR. |
| Claims | Time limits apply for notice of loss or damage. | Claims workflow with dates (PRD SAF-2). |

### 2.2 GST on transport

| Topic | Position | Product behaviour |
|---|---|---|
| Who is a GTA | A person who transports goods by road **and issues a consignment note**. Under assumption A1 that is us. An owner-driver who hires a truck to us without issuing a consignment note is not a GTA. | Mark each supplier's GST profile. |
| Rate | From 22 September 2025: **5% without input tax credit**, or **18% with input tax credit** (the earlier 12% option was withdrawn). ⚠ verify against CBIC notification | Configurable tax table with effective dates — never hard-code rates. |
| Who pays | For many business recipients the customer pays the 5% under **reverse charge**; the GTA can instead opt for forward charge by annual declaration and charge GST itself. | Per-customer and per-year setting; invoice wording changes accordingly (PRD CUS-6). |
| Hiring vehicles to a GTA | Hiring a goods vehicle to a GTA is exempt, so most payments to owner-drivers and fleet owners carry no GST. ⚠ verify | Supplier bills default to exempt; override where the supplier charges GST. |
| E-invoicing | Mandatory above ₹5 crore turnover for most businesses, but GTAs and passenger-transport suppliers have been exempt for those services. ⚠ verify; other income lines (for example platform or warehousing fees) may not be exempt | Invoice module can plug into an e-invoice provider when needed. |
| Passenger services | For cab rides booked through an electronic platform, the platform operator is the one liable for GST. ⚠ verify rate and scope | Phase 3 fare engine. |

### 2.3 E-way bill

| Rule | Position | Product behaviour |
|---|---|---|
| When needed | Movement of goods with consignment value over **₹50,000** (interstate; states set their own intrastate limits). Usually generated by the consignor; the transporter must ensure one exists and update the vehicle details. | Mandatory field at loading when value exceeds the threshold; state-wise thresholds in the rules table. |
| Transporter enrolment | Transporters need a transporter ID on the e-way bill portal (GSTIN-based if registered). | Company-level registration. |
| Part B | Vehicle number must be entered before movement and updated on every vehicle change or transshipment. | API update through a GSP or ULIP (PRD TRP-3, TRP-8). |
| Validity | One day for every 200 km (one day per 20 km for over-dimensional cargo). Extension is possible within a short window around expiry. | Compute expiry from distance; alert well before expiry; prompt extension. |
| 2026 changes | Ship-to GSTIN mandatory on bill-to/ship-to transactions from 15 June 2026; a voluntary closure facility; API changes from 1 August 2026. | Use the current API version; validate ship-to GSTIN. |
| Penalty | Goods and vehicle can be detained, with penalties up to 200% of the tax. | Dispatch blocked without a valid e-way bill where required. |

### 2.4 Income tax

| Topic | Position | Product behaviour |
|---|---|---|
| TDS on contractor payments | Tax is deducted on payments to transport contractors — 1% for individuals and HUFs, 2% for others — with **no deduction** for a transporter who owns ten or fewer goods vehicles and gives PAN and a declaration. Without PAN the rate is much higher. The Income-tax Act, 2025 replaced the 1961 Act from 1 April 2026, so section numbers changed (this was section 194C). ⚠ verify new section references and rates | Supplier tax profile; declaration capture with annual renewal; TDS computed at settlement (PRD FIN-4, FIN-9). |
| Cash payments | Cash payments above a daily limit per payee are disallowed as an expense; the limit is higher (₹35,000) for payments to goods-vehicle operators. ⚠ verify under the 2025 Act | Cash advance cap per payee per day; prefer bank, UPI, fuel card. |
| MSME payments | Payments to registered micro and small enterprises must be made within 45 days (15 if no written agreement), or the expense deduction is deferred. | Capture Udyam status; ageing alerts (PRD FIN-11). |
| Platform TDS | If we ever act as a marketplace collecting money for suppliers, e-commerce operator TDS may apply. | Only relevant if assumption A1 changes. |

## 3. Passenger transport (phase 3)

| Rule | What it requires | Product behaviour |
|---|---|---|
| Aggregator licence | Under section 93 of the Motor Vehicles Act, an app-based passenger aggregator needs a licence from each state it operates in. | Company-level; per-state launch gating. |
| Motor Vehicle Aggregator Guidelines, 2025 | Issued by the Centre on 1 July 2025 as a model for states; **not binding until a state adopts them**, and adoption has been slow — as of November 2026 the Centre was still urging states to adopt. Key points: surge capped at 2× the state-notified base fare and a floor of 50% below it; drivers who own their vehicle keep at least 80% of the fare; health insurance of at least ₹5 lakh and term insurance of at least ₹10 lakh per driver; induction training; a grievance officer; tracking device and panic button; data kept on servers in India; states may allow private motorcycles as bike taxis. ⚠ verify the state's own rules | Fare engine with state-wise base fare, cap and floor; driver payout floor; insurance and training records. |
| State rules | Several states have their own aggregator rules (for example Delhi's scheme also covers delivery and e-commerce fleets and sets electric-vehicle targets; Maharashtra and Karnataka have their own rules). ⚠ verify | State rule packs in the rules table. |
| Permits | Contract carriage permit for point-to-point hire; **All India Tourist Permit** for interstate cabs and buses. Aggregators cannot run stage-carriage (bus-route) services. | Permit check per trip, as for goods. |
| Driver | Commercial licence, police verification; some states require a public-service badge. | Extended onboarding (PRD ONB-8). |

## 4. Workers — drivers as employees, contractors or platform workers

| Rule | What it requires | Product behaviour |
|---|---|---|
| Code on Social Security, 2020 | In force from 21 November 2025; central rules notified 8 May 2026. It recognises **gig and platform workers** and requires aggregators (the schedule includes ride-sharing and logistics services) to contribute to a social-security fund — 1–2% of annual turnover, capped at 5% of the amount paid to such workers — and to report their workers to the **e-Shram** portal, electronically or by API. ⚠ verify the notified rate, whether our model counts as an "aggregator", and filing dates | Keep worker identity, engagement days and payout totals in a reportable form (PRD CMP-8). |
| State gig-worker laws | Rajasthan, Karnataka, Telangana, Jharkhand and Bihar have passed or are implementing their own laws with welfare fees per transaction and registration duties. ⚠ verify | State-wise fee configuration. |
| Salaried drivers | If we employ drivers, provident fund, state insurance, wage and working-hour laws apply. | Out of platform scope; payroll system. |
| Drivers supplied by agencies | We are the principal employer for contract labour and can be liable if the agency does not meet its obligations. | Collect agency compliance proofs at onboarding and periodically. |

## 5. Data, privacy and security

| Rule | What it requires | Product behaviour |
|---|---|---|
| Digital Personal Data Protection Act, 2023 and Rules, 2025 | Rules notified in mid-November 2025 with a phased start: Data Protection Board provisions immediately; consent-manager registration after 12 months (November 2026); **core duties after 18 months (about 13 May 2027)** — clear notice and consent, purpose limitation, security safeguards, breach notification to the Board and to affected people, retention limits and erasure, and rights of access, correction and grievance. | Build to the full standard from day one: itemised notice in the driver's language, consent records, purpose-wise data use, retention schedule, breach runbook, request handling (PRD CMP-7, TRD §9). |
| Location data | A driver's location is personal data. | Track only during an active trip unless separately consented; show tracking status in the app. |
| Aadhaar | Do not store Aadhaar numbers unless authorised; use offline or DigiLocker verification and keep only a masked number and the verification result. | Tokenised storage; masked display. |
| CERT-In Directions, 2022 | Report specified cyber incidents within 6 hours; keep system logs for 180 days in India; synchronise clocks to approved time servers. | Logging and incident process (TRD §9). |
| Telecom rules for messages | Commercial SMS needs registered sender IDs and templates on the telecom operators' DLT platform. | Vendor setup before launch. |
| SIM-based tracking | Requires the SIM holder's consent through the operator. | Consent step before enabling. |
| Aggregator guidelines (passenger) | Data on Indian servers, with minimum and maximum retention periods. | Retention schedule per data class. |

## 6. Payments

| Rule | What it requires | Product behaviour |
|---|---|---|
| Holding other people's money | Collecting from customers and paying out to third parties as a service is regulated payment aggregation. | Under assumption A1 we pay suppliers from our own account as a business expense. Use a licensed payment aggregator and payouts provider; do not build a stored-value wallet. |
| Wallets | A stored-value wallet is a regulated prepaid instrument. | Driver "balance" is a ledger of what we owe, paid out to bank or UPI; not a wallet. |
| Credit | Lending to drivers needs a licensed lender and follows digital-lending rules. | Trip advances only; any credit product through a licensed partner. |

## 7. Government and network integrations worth using

| System | What it gives us |
|---|---|
| ULIP (Unified Logistics Interface Platform) | A single government gateway to Vahan, Sarathi, FASTag, and other logistics databases, by registered use case |
| Vahan / Sarathi | Vehicle and licence verification |
| E-way bill system | Validation, Part B updates and extensions, through a GST Suvidha Provider or ULIP |
| DigiLocker | Consent-based document pulls |
| NETC FASTag | Toll transactions, through issuing banks or aggregators |
| e-Shram | Platform-worker reporting |
| ONDC | Optional later channel for receiving logistics orders |

## 8. Company-level registrations checklist

Not product features, but go-live depends on them. Owners and dates are in the Plan.

- GST registration in each state with a place of business; decision on forward or reverse charge
- Common-carrier registration under the Carriage by Road Act
- Transporter ID on the e-way bill portal
- PAN and TAN; TDS return process
- ULIP registration and use-case approvals
- GSP or API provider agreement for e-way bill
- DLT registration for SMS; WhatsApp Business account
- Payment aggregator and payouts provider onboarding
- Shops and establishments registration; Udyam if eligible
- Transit and carrier's liability insurance
- Privacy notice, consent text, grievance officer; data-processing agreements with vendors
- Passenger line only: state aggregator licences, driver insurance, control room

## 9. Sources

Research was done on 30 Nov 2026 from public sources. Many are commentary rather than
the notifications themselves, which is why confirmation is required.

- Motor Vehicle Aggregator Guidelines 2025 — [MoRTH PDF](https://morth.gov.in/sites/default/files/circulars_document/MV-Aggregators-Guidelines-2025%20-%20English%20and%20Hindi.pdf), [SCC Online](https://www.scconline.com/blog/?p=352371), [YourStory](https://yourstory.com/2025/07/uber-rapido-motor-vehicle-aggregator-guidelines-2025), [Deccan Chronicle](https://deccanchronicle.com/nation/new-cab-aggregator-rules-allow-fares-up-to-2x-during-peak-hours-1888879), [Inc42 on state adoption](https://inc42.com/buzz/nitin-gadkari-urges-states-to-adopt-aggregator-guidelines-amid-bike-taxi-crackdowns/), [NewKerala, Nov 2026](https://www.newkerala.com/news/a/gadkari-urges-states-adopt-motor-vehicle-aggregator-guidelines-806.htm)
- GST on GTA — [Binary Semantics 2026 guide](https://www.binarysemantics.com/blogs/goods-transport-agency-gta-under-gst/), [CAclubindia on the 22 Sep 2025 change](https://www.caclubindia.com/experts/gst-rate-on-gta-w-e-f-22-09-2025-2955079.asp), [Razorpay](https://razorpay.com/learn/goods-transport-agency-under-gst/), [FR8](https://www.fr8.in/blog/gst-for-goods-transport-agency-and-truck-owners/)
- E-way bill — [ClearTax, June 2026 changes](https://cleartax.in/s/e-way-bill-changes-june-2026), [Tally 2026 guide](https://tallysolutions.com/gst/e-way-bill-under-gst), [FreightFox](https://www.freightfox.ai/blog/e-way-bill-rules-and-limits-2026), [state-wise thresholds](https://busy.in/gst/state-wise-threshold-limits-for-e-way-bills.md)
- DPDP Rules 2025 — [PIB](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf), [Bar and Bench](https://www.barandbench.com/view-point/meity-notifies-final-digital-personal-data-protection-rules-2025), [AZB](https://www.azbpartners.com/bank/update-indias-digital-personal-data-protection-framework-comes-into-effect/), [Cyril Amarchand](https://www.cyrilshroff.com/wp-content/uploads/2025/11/Client-Alert-DPDP-Rules-Nov-2025.pdf)
- Social security for gig and platform workers — [PIB backgrounder](https://pib.gov.in/PressReleasePage.aspx?PRID=2200767), [DLA Piper on e-Shram onboarding](https://knowledge.dlapiper.com/dlapiperknowledge/globalemploymentlatestdevelopments/2026/india-mandates-aggregator-onboarding-to-eshram-portal-to-expand-social-security-coverage), [JSA, June 2026](https://www.jsalaw.com/wp-content/uploads/2026/06/JSA-Prism-Employment-June-2026-Aggregators-onboarding-to-eShram.FInal_.pdf), [Angel One](https://www.angelone.in/news/economy/labour-ministry-says-15-aggregators-including-zomato-and-swiggy-have-joined-e-shram-portal-others-asked-to-comply-by-june-21-2026)
- AIS-140 and heavy-vehicle safety — [Fleetx AIS-140 guide](https://blog.fleetx.io/blog-ais140-guide/), [Binary Semantics](https://www.binarysemantics.com/blogs/ais-140-compliance-guide-fleet-operators/), [Autocar Professional](https://www.autocarpro.in/news/government-mandates-advanced-safety-systems-for-heavy-commercial-vehicles-131176)
- Market benchmark — [Fleetx transport software guide](https://blog.fleetx.io/transport-software-the-complete-guide-for-logistics-operators-and-teams/), [Fleetx components](https://blog.fleetx.io/fleet-management-for-indian-transporters-key-components-of-a-fleet-management-software/), [Fretron vs Fleetx](https://fretron.com/vs/fleetx), [Fretron best TMS 2026](https://www.fretron.com/blog/best-tms-software-india-2026/), [LocoNav product note](https://loconav.com/static/LocoNavProductNote-FleetManagementSolutions-b2899e4612fe4bff2b2c418f504da208.pdf)

Items stated from general knowledge of the statutes rather than from a source fetched
in this research (Carriage by Road Act details, TDS rates, cash-payment limits,
fitness schedule, driving hours, e-invoicing exemption) carry the ⚠ verify mark.
