# Dark Patterns check of the booking flow

A record, kept for every release that changes how a customer books, quotes or cancels (PRD BKG-10). The check
follows the 13 patterns of the Guidelines for Prevention and Regulation of Dark Patterns, 2023 (Central Consumer
Protection Authority, 30 Nov 2023). It covers the booking API and what it lets an app do; the customer app (L10) is
checked against it again when its screens are built. This is a working record, not legal advice.

## 5 Dec 2026 — task L28 (delivery slots)

Slots are offered by merchants' storefronts at their checkout, through the platform API; the storefront's own screens
are the merchant's. What the API lets them do:

| Pattern | How slots stand |
|---|---|
| False urgency | The API does not say how many places a slot has left, so a storefront has no count to show as "only 2 left": a slot is offered or not. A hold's expiry is real (`slots.holdMinutes`) and given as a time, not a countdown. |
| Basket sneaking, drip pricing | Slots add no charge in this release; a slot fee (SLT-5) will be a fare line priced before booking. |
| Bait and switch | A held place is the customer's until the hold lapses: the order takes it, and no other checkout can. An order is moved to another slot only by the storefront (the customer's request) before the cut-off, or by the operator. |

Nothing else in the table below changes.

## 4 Dec 2026 — task L22 (booking rules)

| Pattern | How the booking flow stands |
|---|---|
| False urgency | No countdowns or "only N vehicles left". A quote's expiry is real (the price is held for `quoteTtlMinutes`) and stated as a time. |
| Basket sneaking | Nothing is added that the customer did not choose. Carrier's risk is off unless the customer sets `carrierRisk`; goods cover is not offered. Earlier cancellation fees and credits appear as their own fare lines, and the customer's balance is in `GET /booking/me`. |
| Confirm shaming | No wording that shames a customer for declining; the API returns plain refusals. Recheck the app's copy at L10. |
| Forced action | Booking needs only the trip details and acceptance of the list of goods not carried, which the carriage needs. No sign-up for other services or sharing of contacts. |
| Subscription trap | No subscriptions. |
| Interface interference | For the app (L10): the cancel button and the "keep booking" button must be equally visible. |
| Bait and switch | The booking is made on the quote: the trip cannot differ from what was priced, and the price changes only by lines the customer sees (carrier's risk they chose, earlier fees or credits, a drop change they accept, charges the driver paid with a receipt). |
| Drip pricing | The quote shows the whole price before booking: the fare, carrier's risk if chosen, fees or credit from earlier cancellations, the GST and the total payable (`bookingPricePaise`, `totalPayablePaise`); a booking whose price changed meanwhile is refused (`PRICE_CHANGED`). Cancellation fees are published before booking (`GET /public/booking-terms`) and shown again, as an amount, before a cancellation is confirmed; a fee that changed meanwhile must be confirmed again. Pass-through charges (parking, tolls) are added only with a receipt the customer can open. |
| Disguised advertisement | None. |
| Nagging | No repeated prompts; messages are the trip's own (status, pickup code, cancellations). |
| Trick question | No double negatives; `confirmDuplicate` asks plainly whether a second vehicle is wanted. |
| SaaS billing | Not applicable. |
| Rogue malware | Not applicable. |

Also checked (Consumer Protection (E-Commerce) Rules 2020, r.4): the legal name, address, customer care and grievance
officer are in `GET /public/booking-terms` once the client fills the `company` settings; a cancellation fee is
charged only with the matching credit when the operator cancels (r.4(8)), both from the same settings.

Open for the client: the wording of the terms, the restricted-goods list and the liability terms (lawyer); the fee
amounts.
