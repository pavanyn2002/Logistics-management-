# Regulatory and Compliance Reference — India

| | |
|---|---|
| Version | 0.2 |
| Researched | 30 Nov 2026; status check for release 1 on 2 Dec 2026 (section 0) |
| Related | [PRD](PRD.md) · [TRD](TRD.md) · [Plan](PLAN.md) |

**Read this first.** This is a working map for product and engineering, not legal
advice. Transport is regulated by the Centre and by every state, and rates, thresholds
and deadlines change often. Before go-live, a transport lawyer and a chartered
accountant must confirm every row. Rows marked **⚠ verify** are ones where sources
disagreed, the rule is state-specific, or we could not confirm the current position
from a primary source.

Each section lists the rule, what it means for us, and what the product must do.

**Every number here is a setting or a rule row (6 Dec 2026, task L46).** Tax rates and thresholds, e-way bill
validity, cash caps, the gig-worker periods (payout, deactivation and terms notice, the dispute report) and the help
desk's acknowledgement and resolution periods default to the values below and are changed in Admin → Settings (a second
person approves changes to the tax, gig-worker and help desk groups); dispatch compliance checks and city entry rules
are rows. When a law or its reading changes, change the setting; no code change is needed. The application no longer
holds a legal limit of its own: confirm each default with the lawyer or CA before go-live.

## 0. Status check for release 1 — 2 Dec 2026

Checked on the web on 2 Dec 2026 for PRD 0.2 (Bengaluru same-city goods, own drivers, customer and
platform bookings, carriers). **Where this section and sections 1–8 disagree, this section is newer.**
Status words: **Live** = in force today; **Notified, not yet effective** = law made, start date ahead;
**On hold / Draft / Proposed** = not binding; **Unknown** = could not confirm. "(news)" or
"(commentary)" means the source was not the notification itself; those rows need a lawyer or chartered
accountant to confirm against the Gazette before go-live. None of this is legal advice.

### 0.1 Labour and gig workers

| Item | Position | Date | Status | Source | Product action |
|---|---|---|---|---|---|
| Code on Social Security, 2020 | All four labour codes in force; gig and platform worker sections (ss.113–114) in force; "Logistic services" is entry 3 of the Seventh Schedule, so a goods-delivery operator with platform drivers is an aggregator | 21 Nov 2025 (S.O. 5319(E)) | Live | [labour.gov.in](https://labour.gov.in/sites/default/files/e-_noti-ss_0.pdf), [Act text](https://www.indiacode.nic.in/bitstream/123456789/16823/1/aA2020-36.pdf) | Worker register per driver |
| Social Security (Central) Rules, 2026 | Aggregators register on aggregator.eshram.gov.in; existing workers' data by API within 45 days (fell due about 21 Jun 2026); new joiners and exits daily; engagement details monthly; UAN for each worker | 8 May 2026 (G.S.R. 344(E)) | Live | [PRS copy](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf), [news on deadline](https://www.scconline.com/blog/post/2026/06/02/eshram-deadline-aggregators-june-21-gig-workers/) | Store e-Shram UAN per driver; daily joiner/exit export; monthly engagement export (CTY-2 task) |
| Central aggregator contribution (1–2% of turnover, capped at 5% of payouts) | Band is in the Code; **no rate or start date notified** yet; return forms exist (Form XX by 30 Jun, Form XXI by 31 Oct) | — | Notified, not yet effective (commentary) | [TaxGuru](https://taxguru.in/corporate-law/gig-worker-levy-unanswered-tax-questions-section-114-kicks.html) | Keep as a disabled setting until notified |
| Karnataka Platform-based Gig Workers (Social Security and Welfare) Act, 2025 | Act 72 of 2025; rules 19 Nov 2025; Board 27 Jan 2026. **Welfare fee 1% of each payout to the worker, paid by the aggregator, not deducted from the worker**; tips and incentives excluded; logistics caps per payout: two-wheeler ₹0.50, three-wheeler ₹0.75, LCV ₹1.00, HCV ₹1.50; paid quarterly; offset for fees paid to the Centre. Also: register with the Board, upload worker database within 45 days, unique worker ID, weekly pay, 14 days' notice before deactivation or contract change, internal dispute committee, Kannada/English human support, panic button | Act in force 30 May 2025; fee from 13 Feb 2026 | **Live, under challenge**: Karnataka High Court refused a stay on 3 Jul 2026 (petitioners deposit the fee with the court); outcome after the 14 Aug 2026 hearing Unknown | [Act](https://www.indiacode.nic.in/bitstream/123456789/22201/1/72_of_2025_%28e%29.pdf), [fee (commentary)](https://www.scconline.com/blog/post/2026/02/18/karnataka-government-notifies-gig-workers-welfare-fee-mandatory/), [court (news)](https://www.barandbench.com/news/gig-workers-act-karnataka-hc-grants-interim-protection-to-iamai-swiggy-zomato-others-but-orders-deposit-of-welfare-fee) | Fee per payout by vehicle class with caps, quarterly register; 14-day deactivation notice; grievance tickets; SOS already built (CTY-2) |
| OSH Code, 2020 and Central Rules, 2026 | Motor Transport Workers Act 1961 repealed; general limits 8 h/day, 48 h/week for covered undertakings (10+ workers); **no driver-specific driving or rest limits found** | 21 Nov 2025; rules 8 May 2026 | Live (driver limits Unknown) | [labour.gov.in](https://labour.gov.in/sites/default/files/e-noti-osh-1.pdf) | Driving-hours limits stay configurable (RTE-8), defaults unchanged |

### 0.2 Motor vehicles, permits and city rules

| Item | Position | Date | Status | Source | Product action |
|---|---|---|---|---|---|
| Permit exemption by weight | MV Act s.66(3)(i): no permit for goods vehicles up to **3,000 kg** gross weight (not 3,500) | Long-standing | Live | MV Act | Permit rule skips vehicles ≤ 3,000 kg GVW |
| Permit exemption for clean fuels | Battery, methanol, ethanol and hydrogen goods and passenger transport vehicles exempt from permits for 7 years **if fitted with AIS-140 tracking**; replaces S.O. 5333(E) of 2018 | Gazette 7 Jul 2026 (S.O. 3679(E), number per commentary) | Live | [eGazette](https://egazette.gov.in/WriteReadData/2026/274252.pdf) | Permit rule skips these fuels only when `gpsAis140` is true |
| Motor Vehicle Aggregator Guidelines, 2025 | Framed for passengers (aggregator = connects passenger and driver); adoption by states patchy; Karnataka's KODTTA Rules 2016 are passenger-only | 1 Jul 2025 | Live as guidance; **does not reach goods** (Medium confidence) | [MoRTH PDF](https://morth.gov.in/sites/default/files/circulars_document/MV-Aggregators-Guidelines-2025%20-%20English%20and%20Hindi.pdf) | None for goods; no goods-aggregator licence found in Karnataka |
| Carriage by Road Act 2007 / Rules 2011 | Common-carrier registration mandatory (Form 1; net worth ₹5 lakh, ₹20 lakh higher-risk); liability 10× freight for total loss, not above declared value (Rule 12(1)); Jan Vishwas Act 2026 amended the Act from 15 Jul 2026 (content unconfirmed) | Rules 28 Feb 2011; amendment 15 Jul 2026 | Live | [Rules text (secondary)](https://www.legitquest.com/act/carriage-by-road-rules-2011/8E26) | Declared value and liability terms on orders where consignment notes are issued |
| Fitness at automated testing stations | Transport vehicles tested at ATS from 1 Apr 2025, phased by state (276 ATS in 20 states, Jul 2026) | 1 Apr 2025 (G.S.R. 709(E)) | Live, phased | [Lok Sabha answer](https://sansad.in/getFile/lsapps/loksabhaquestions/annex/188/AU818_yTcotQ.pdf) | No change; fitness expiry already gated |
| AIS-140 tracking | Mandatory for hazardous-goods vehicles (CMVR r.129); national-permit carriers through permit conditions; haulage tractors from 1 Oct 2026 is only a draft | 2022; draft 18 Jul 2025 | Live (hazardous) / Draft (tractors) | [MoRTH G.S.R. 617(E)](https://morth.gov.in/sites/default/files/notifications_document/6GSR%20617(E)%203rd%20august%202022%20VLT%20for%20dangerous%20hazardous%20goods%20vehicle.pdf) | Existing rule-table approach holds |
| FASTag | Annual pass (from 15 Aug 2025) is for non-commercial vehicles only; goods vehicles excluded | 15 Aug 2025 | Live | [NHAI](https://nhai.gov.in/nhai/sites/default/files/2026-01/NHAI_Press_Release-01-01-2026-Eng.pdf) | None |
| LMV licence up to 7,500 kg | Supreme Court, Bajaj Allianz v. Rambha Devi; no later legislative change found | 6 Nov 2024 | Live (case law) | [Judgment](https://api.sci.gov.in/supremecourt/2017/29686/29686_2017_1_1501_57018_Judgement_06-Nov-2024.pdf) | Licence-class check unchanged |
| Bengaluru goods-vehicle entry | Heavy goods vehicles barred city-wide Mon–Fri and Sun 7–11 am and 4–10 pm; Saturdays 10 am–2:30 pm and 4:30–9 pm (from 3 Aug 2024). Trial from 4 Sep 2026: **all goods vehicles, light ones included,** barred 6 am–10 pm on the Electronic City and Airport Road elevated corridors; peak-hour bans on BGS flyover (goods autos) and Peenya (heavy and medium); heavy vehicles barred all day on the Silk Board double-decker. A 7 am–10 pm heavy-vehicle ban was proposed in Sep 2026. **Weight thresholds and any LCV exemption: Unknown** | 2014; 3 Aug 2024; 4 Sep 2026 | Live (news); 7–10 pm ban Proposed | [Business Today (news)](https://www.businesstoday.in/india/story/bengaluru-traffic-restrictions-from-september-4-two-wheelers-autos-and-goods-vehicles-face-curbs-on-key-flyovers-552360-2026-08-31) | City rule pack with editable windows, weight bands and corridors; ship values marked "verify" (CTY-1). Built (L30b): the console's "Add Bengaluru's heavy-vehicle ban" adds the four 2024 windows for vehicles above 12,000 kg (the Act's heavy goods vehicle, as the threshold is not published), each marked to verify; the corridor bans bind roads and are not modelled |
| Two-wheeler goods delivery on private plates | Karnataka High Court (23 Jan 2026) allowed bike taxis with transport registration and permits; Supreme Court dismissed the State's appeal (about 20 Nov 2026). **No ruling allows hire-or-reward goods delivery on white-plate bikes** | 2026 | Unknown for goods | [Business Standard (news)](https://www.business-standard.com/india-news/sc-upholds-karnataka-hc-ruling-allowing-bike-taxis-dismisses-appeal-126112000924_1.html) | Default rule requires a transport (yellow/black plate) registration for every vehicle, two-wheelers included |
| Karnataka EV road tax | 100% EV road-tax exemption ended by the Karnataka Motor Vehicles Taxation (Amendment) Act 2026; electric two-wheelers stay exempt; electric goods vehicles Unknown | 10 Apr 2026 | Live (news) | [StudyCafe (news)](https://studycafe.in/karnataka-govt-ends-100-tax-exemption-on-evs-in-state-effective-april-2026-read-notification-416437.html) | Road-tax document required unless a rule exempts the class |
| Local registrations | Trade licence through the Greater Bengaluru Authority (renewals from 1 Feb each year); shops and establishments registration; Karnataka Labour Welfare Fund ₹50 + ₹100 per employee per year (due 15 Jan) | Various | Live (commentary) | [K S & K](https://ksandk.com/newsletter/karnataka-labour-welfare-fund-amendment-act-2025/) | Company-level; in the go-live checklist (Plan §0.3) |

### 0.3 GST, e-way bill and income tax

| Item | Position | Date | Status | Source | Product action |
|---|---|---|---|---|---|
| GST on GTA | 5% without input tax credit or 18% with it (12% withdrawn). Reverse charge by default for registered and corporate recipients; forward charge only by Annexure V (window 1 Jan–31 Mar before the year; rolls over until Annexure VI) | 22 Sep 2025 (15/2025-CT(R)) | Live | [CBIC 06/2026-CT(R) copy](https://cdn.taxo.online/wp-content/uploads/2026/10/notfctn_06_CTR_En-1.pdf) | Already a setting; add the 18% option |
| **GST definitions changed from 1 Nov 2026** | GTA = "provides service in relation to transport of goods by road and issues a consignment note". GTA service to an unregistered person stays exempt **except** for goods supplied through an e-commerce operator. Road transport without a consignment note stays exempt, but the carve-out for local delivery was removed. **"Delivery services" supplied through an e-commerce operator are taxed at 5% without credit, and the operator pays under section 9(5) when the driver is not required to register** (09/2026-CT(R)); commentary says 9(5) does not cover GTA services | 1 Nov 2026 (06, 07, 09/2026-CT(R), dated 27 Oct 2026) | Live | [06/2026](https://cdn.taxo.online/wp-content/uploads/2026/10/notfctn_06_CTR_En-1.pdf), [07/2026](https://cdn.taxo.online/wp-content/uploads/2026/10/notfctn_07_CTR_En-1.pdf), [09/2026](https://cdn.taxo.online/wp-content/uploads/2026/10/notfctn_09_CTR_En-1.pdf) | **Tax mode per install and service type**: GTA (reverse or forward charge), e-commerce-operator delivery service (5%, 9(5)), or plain vehicle hire (exempt). Chartered accountant picks per client |
| GST TCS on e-commerce operators (s.52) | 0.5% on net supplies through the operator, not on supplies the operator itself pays under 9(5) | 10 Jul 2024 (15/2024-CT) | Live | — | Only if a client runs as a marketplace for third-party suppliers |
| Hiring a goods vehicle to a GTA | Still exempt (entry 22(b) of 12/2017); renting an EV for goods with charging included: 5% (restricted credit) or 18% | 1 Nov 2026 for the EV entry | Live | as above | Supplier GST default stays exempt |
| E-invoicing | Above ₹5 crore turnover; **GTA services exempt**; 30-day reporting limit for turnover ≥ ₹10 crore; extended to reverse-charge purchases from unregistered persons from 1 Jan 2027 (04/2026-CT) | 1 Aug 2023; 1 Jan 2027 | Live; 04/2026 notified, not yet effective | [GSTN advisories](https://www.mahagst.gov.in/public/uploads/gstnadvisory/) | E-invoice adapter only for non-GTA income lines (P1) |
| E-way bill | ₹50,000 threshold; 200 km per day; source document at most 180 days old; extensions end 360 days after generation; two-factor login mandatory. **Ship-to GSTIN mandate, voluntary closure and API changes were put on hold** (GSTN Advisory 668, 29 Jul 2026; no new date). Karnataka intra-state e-way bills above ₹50,000 since 1 Apr 2018; no intra-city exemption found | 1 Jan 2025; 1 Apr 2025; on hold since 29 Jul 2026 | Live; ship-to On hold | [EY alert](https://www.ey.com/en_in/technical/alerts-hub/2026/07/gstn-keeps-proposed-e-way-bill-enhancements-on-hold-until-further-notice), [Karnataka (commentary)](https://taxheal.com/karnataka-intra-state-eway-bill-from-01-04-2018-notification.html) | Karnataka threshold ₹50,000 in state settings; same-city trips also need the e-way bill check |
| Income-tax Act, 2025 | In force 1 Apr 2026. TDS on contractors now s.393(1) Table Sl.6(i): 1% individual/HUF, 2% others, **no TDS up to ₹30,000 per payment and ₹1 lakh a year**; nil for a transporter with ≤ 10 goods carriages giving PAN and declaration (s.393(4) Sl.8); e-commerce operator TDS 0.1% (s.393(1) Sl.8(v)); MSME payment rule s.37(2)(g); no-PAN rate s.397 (20% reported); cash disallowance successor reported as s.35 with ₹35,000 for goods carriages (clause Unknown) | 1 Apr 2026 | Live | [Taxmann](https://www.taxmann.com/post/blog/section-393-income-tax-act-2025-tds) | Add per-payment and annual TDS thresholds (closes a Known gap); section numbers in settlement statements |
| Cancellation charges | Same rate as the main supply; exempt when the main supply is exempt (Circular 178/10/2022) | 3 Aug 2022 | Live | — | Cancellation fee takes the order's tax mode |

### 0.4 Data, messaging and payments

| Item | Position | Date | Status | Source | Product action |
|---|---|---|---|---|---|
| DPDP Rules, 2025 | Board provisions immediately; consent-manager registration from 13 Nov 2026; **core duties from 13 May 2027**. Breach: tell the Board and affected people without delay, full report within 72 hours. **Rule 8(3): keep personal data, traffic data and processing logs for at least one year** (all data fiduciaries). A Jan 2026 proposal to shorten the timeline has **not** been gazetted | 13 Nov 2025; 13 Nov 2026; 13 May 2027 | Board and consent managers Live; core duties Notified, not yet effective | [Bar & Bench](https://www.barandbench.com/view-point/meity-notifies-final-digital-personal-data-protection-rules-2025), [Khaitan](https://www.khaitanco.com/sites/default/files/2025-11/ERGO%20-%20Digital%20Personal%20%20Data%20Protection%20Rules%20-%2015%20November%202025.pdf) | Consent per purpose (built); retention jobs keep logs ≥ 1 year; breach runbook |
| Regional-language SMS and consent (task L20) | DLT matches each SMS against its registered template, so every language's wording is its own template; Hindi and Kannada go as Unicode (70 characters a part, 67 when split). DPDP notice and consent must be available in English or any Eighth Schedule language the person chooses (s.5(3)) ⚠ verify | — | Built | DPDP Act s.5(3) | Messages per person's language with English fallback when no template is registered; consent texts versioned per purpose in en, hi, kn (⚠ wording for the lawyer, translations for a native speaker) |
| CERT-In Directions, 2022 | 6-hour incident report; 180 days of logs in India; clock sync | 28 Apr 2022 | Live | [cert-in.org.in](https://www.cert-in.org.in) | Unchanged |
| TRAI commercial SMS | URLs, APKs and call-back numbers must be whitelisted; TCCCPR Third Amendment 2026 notified 18 Sep 2026 (sender categories, AI spam detection, tougher penalties; OTP clauses unread) | 1 Oct 2024; about 18 Oct 2026 | Live | [TRAI](https://www.trai.gov.in/sites/default/files/2026-09/Regulation_18092026.pdf) | Tracking-link domain must be whitelisted with the SMS vendor |
| WhatsApp Business pricing | Per-message since 1 Jul 2025; utility messages inside the service window charged again from 1 Oct 2026; **INR billing must be set up by 31 Dec 2026 or messages stop on 1 Jan 2027** | 1 Jul 2025; 1 Oct 2026 | Live | [Meta](https://developers.facebook.com/docs/whatsapp/pricing) | Client action in the go-live checklist |
| RBI Payment Aggregator Directions | A payment aggregator collects for merchants; a business collecting its own revenue is the aggregator's merchant. **Cash on delivery is exempt.** A payment aggregator may not run a marketplace in the same entity | 15 Sep 2025 (updated 11 Nov 2026) | Live | [RBI](https://rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896) | Use a licensed aggregator; never pool customer money; driver balance stays a ledger, not a wallet |
| ULIP / Vahan / Sarathi | Access by approved use case at goulip.in; MoRTH audit of ULIP users in 2026 after misuse; NIC says direct sharing of transport records with private entities ended 1 Oct 2026 | Aug 2025 policy; 1 Oct 2026 | **Restricted** for new private users (Unknown for ULIP itself) | [goulip.in](https://goulip.in), [MoRTH policy](https://morth.nic.in/sites/default/files/circulars_document/Data-Sharing-policy-20082025-merged.pdf) | Manual verification stays the default; DigiLocker pulls and a KYC aggregator as the automated route |

### 0.5 Carriers and maps (availability, not law)

| Provider | Position on 2 Dec 2026 | Product action |
|---|---|---|
| Porter | Business API exists for **two-wheelers only**; enterprise account | Adapter L18, two-wheeler only |
| Borzo | Public self-serve API (quote, create, callbacks; cash on delivery offered) | First carrier adapter (L9) |
| Shadowfax hyperlocal | API under contract | P1 |
| Shiprocket | Courier API public; Shiprocket Quick endpoints not published | P1 for parcels |
| Delhivery same-city | No public API found | — |
| Dunzo | Shut down (offline Jan 2025, insolvency Aug 2025) | — |
| Uber Direct | Live in Bengaluru since Dec 2025 **through ONDC only** | Via ONDC (CHN-8) |
| ONDC logistics | Live; 50+ same-city logistics providers | P2 channel |
| Mappls | Truck routing profile available | Default routing provider (L17) |
| Google Maps Platform | Truck routing not offered for India | Geocoding/autocomplete only |
| Ola Maps | No truck profile; 100k free calls per API per month from 1 Sep 2026 | Optional geocoding |

### 0.5a Added 3 Dec 2026: consumer rules, gig-worker duties and carriage

Research on 3 Dec 2026, read against PRD 0.3. ⚠ Each item is for the client's lawyer before go-live.

| Item | What it requires | Source | Product action |
|---|---|---|---|
| Consumer Protection (E-Commerce) Rules, 2020, r.4 | Legal name, address and customer-care contact shown; a grievance officer named with contact; complaints acknowledged within 48 hours and resolved within a month; **no cancellation charge on consumers unless the entity bears a similar charge when it cancels** (r.4(8)); no pre-ticked consent for add-ons; refunds in reasonable time | [Rule text (secondary copy)](https://www.legitquest.com/act/consumer-protection-e-commerce-rules-2020/91C8) | BKG-10, CTL-6, FARE-5 |
| Guidelines for Prevention and Regulation of Dark Patterns, 2023 | 13 banned patterns (false urgency, basket sneaking, drip pricing, forced action and others); the consumer authority's 5 Jun 2025 advisory asked platforms, ride-hailing included, to self-audit and declare; notices issued over "advance tip" prompts | [Business Standard](https://www.business-standard.com/industry/news/ccpa-dark-patterns-advisory-online-platforms-125060800474_1.html), [Deccan Herald](https://www.deccanherald.com/business/companies/ccpa-issues-notice-to-uber-over-advance-tips-for-faster-service-3551391) (news) | BKG-10 release check; any tip or surge (FARE-6) feature reviewed first |
| Karnataka Platform-based Gig Workers Act, 2025 — duties beyond the fee | s.12 contract states the right to refuse tasks, 14 days' notice of changes; s.13 information on automated parameters in Kannada or English, guarded against discrimination; s.14 listed deactivation grounds, written reasons, natural justice; s.15 pay at least weekly with reasons for deductions; s.16 adequate rest; ss.17–18 grievance information and a human contact; s.21 transaction reports to the State system; s.22 internal dispute committee, action report within 14 days, then the Board | [Act text (PRS)](https://prsindia.org/files/bills_acts/acts_states/karnataka/2025/Act72of2025KA.pdf) | GIG-2, RTE-8; DSP-6 acceptance-rate ranking held back until the lawyer confirms |
| Carriage by Road Act, 2007 — consignor's choice of risk | Liability capped (ten times the freight) unless a higher value is declared at a higher risk rate; the consignor should see the cap before booking (see §2.1) | [Porter's insurance FAQ](https://porter.in/insurance-faq) (an operator's statement, not the Rules) | BKG-12, SAF-6 |
| DPDP Rules, 2025 — further duties | Verifiable parental consent for children (Rule 10); nomination (s.14); a published grievance response time | [Rule 10 text](https://www.dpdpa.com/dpdparules/rule10.html); ⚠ the rest unverified | CMP-9 |
| Income-tax Act, 2025 — e-commerce operator TDS | 0.1% TDS by an e-commerce operator, relevant when the client delivers in that tax mode | ⚠ for the CA | TAX-3 |

### 0.6 Questions for the client's lawyer and chartered accountant

1. Tax mode for same-city bookings: GTA with consignment notes, e-commerce-operator delivery service under s.9(5), or plain vehicle hire — and for platform orders of goods sold through an e-commerce operator (07/2026 change).
2. Is the client an "aggregator" under the Code on Social Security and the Karnataka Act for its owner-drivers, and did the June 2026 e-Shram deadline already bind it? How do the Karnataka fee and a future central levy offset?
3. Karnataka welfare fee while the High Court case is pending: pay the State or deposit? Outcome of the 14 Aug 2026 hearing.
4. The actual Bengaluru Traffic Police orders with weight thresholds and any LCV exemption.
5. Whether handing loads to other carriers makes the client an agent needing a licence under MV Act s.93.
6. Whether goods delivery on private-plate two-wheelers is allowed at all.
7. Annexure V choice (5% or 18%) for FY 2027-28, due by 31 Mar 2027.
8. (3 Dec 2026) Wording of the driver terms, deactivation grounds and the automated-decision notice under the Karnataka Act (ss.12–14), and whether acceptance rate may affect dispatch ranking at all.
9. (3 Dec 2026) Cancellation fee and the matching credit under r.4(8), the liability cap and declared-value wording, and the restricted-goods list.

## 1. Vehicle and driver — Motor Vehicles Act, 1988 and Central Motor Vehicles Rules, 1989

| Rule | What it requires | Product behaviour |
|---|---|---|
| Registration certificate (RC) | Vehicle registered as a transport vehicle (yellow plate) for commercial use. Private (white-plate) vehicles cannot carry goods or passengers for hire. | Fetch from Vahan at onboarding; block non-transport registrations. |
| Fitness certificate | Mandatory for transport vehicles; renewed every 2 years while the vehicle is under 8 years old, then every year. Testing is moving to automated testing stations. ⚠ verify current schedule | Store expiry; block dispatch if it lapses before trip end. |
| Permit | Goods carriage permit; **National Permit** for interstate goods movement. Exempt: goods vehicles up to 3,000 kg gross weight (s.66(3)(i)); battery, methanol, ethanol and hydrogen vehicles for 7 years from Jul 2026 if fitted with AIS-140 (see §0.2) | Store permit type, states covered and expiry; check the route's states against the permit. |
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
| Own goods (PRD FLT-3) | A business delivering its own goods with its own vehicles and staff supplies no transport service, so no transport invoice: the delivery charge is part of the sale of the goods. ⚠ verify with the CA per client, especially where the client runs both a store and a transport business, or a merchant's own drivers are hosted on the client's platform | A customer marked as the client's own store, and a merchant's goods carried by that merchant's own driver, raise no transport invoice, decided when the order is taken and the trip assigned (marking a store later does not change orders already taken); the route's cost is still recorded per order (task L32). |
| Passenger services | For cab rides booked through an electronic platform, the platform operator is the one liable for GST. ⚠ verify rate and scope | Phase 3 fare engine. |

### 2.3 E-way bill

| Rule | Position | Product behaviour |
|---|---|---|
| When needed | Movement of goods with consignment value over **₹50,000** (interstate; states set their own intrastate limits). Usually generated by the consignor; the transporter must ensure one exists and update the vehicle details. | Mandatory field at loading when value exceeds the threshold; state-wise thresholds in the rules table. |
| Transporter enrolment | Transporters need a transporter ID on the e-way bill portal (GSTIN-based if registered). | Company-level registration. |
| Part B | Vehicle number must be entered before movement and updated on every vehicle change or transshipment. | API update through a GSP or ULIP (PRD TRP-3, TRP-8). |
| Validity | One day for every 200 km (one day per 20 km for over-dimensional cargo). Extension is possible within a short window around expiry. | Compute expiry from distance; alert well before expiry; prompt extension. |
| 2026 changes | Ship-to GSTIN mandate, voluntary closure and API changes were announced for 15 June then 1 August 2026, then **put on hold** (GSTN Advisory 668, 29 Jul 2026; see §0.3). | Track the advisory; validate ship-to GSTIN when it returns. |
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
| Salaried drivers | If we employ drivers, provident fund, state insurance, wage and working-hour laws apply. | Out of platform scope; payroll system. The platform marks each driver gig or employed (PRD FLT-1, task L32): employed drivers get shifts at a hub and routes, no job offers and no hire on their trips; the gig-worker duties (the State transaction report, the late-payout alert, deactivation notices) apply to gig drivers only. ⚠ verify with the lawyer where the line falls for drivers who do both, and that a merchant's own drivers are outside the gig law. A shift is at most `routing.maxShiftMinutes` from start to end (default 600, a setting) — ⚠ verify the daily hours and spread-over limits for drivers under the State's shops and motor-transport-worker laws before relying on it. |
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
| Cash on delivery for merchants (L35) | RBI's Payment Aggregator Directions exempt cash on delivery (row above). Receiving ₹2 lakh or more in cash from one person in one transaction (or one day, or for one event) is barred: Income-tax Act 1961 s.269ST; ⚠ verify the section in the 2025 Act. UPI collected at the door goes to the operator's own account and is paid on to the merchant, which is the same model as cash on delivery. ⚠ verify whether UPI cash on delivery needs a payment aggregator. | `cash.codMaxPaise` (default ₹50,000, never above ₹1,99,999) caps an order's cash on delivery; the driver takes the exact amount, cash or UPI to the operator's account; a remittance statement per merchant, paid by bank with its reference. Netting freight invoices against the COD (L44) is off by default (`cash.codNetFreight`, per merchant `Party.codNetting`); ⚠ verify with a CA: the tax invoice is unchanged and netting is settlement only, recorded as the invoice paid from the COD held, and any TDS the merchant deducts on freight is not handled by netting. |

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
