# Third-party carriers

How an install hands orders to outside carriers such as Borzo (PRD CAR-1 to CAR-4, DSP-3; TRD 16.7; task L9).
All routes are under `/api/v1` and need a staff login unless marked public. Money is in paise.

## What a carrier booking is

A carrier takes an open order instead of one of our drivers. Booking it:

1. holds the order (`ASSIGNED`), withdraws any driver offers and stops the driver search (outcome `CARRIER`);
2. places the job with the carrier, outside any database transaction;
3. makes a normal trip with the carrier as the **supplier** and the carrier's price as the **hire price**, and no
   vehicle or driver of ours. Margin, settlement (with TDS), invoice and P&L work as for any trip.

If the carrier says no, the order goes back to `OPEN`. If the carrier does not answer clearly (timeout, server error),
the order also goes back to `OPEN` and a `CARRIER_BOOKING_UNCERTAIN` alert asks staff to check the carrier's own
dashboard, because the job may have been placed. A booking interrupted while being placed (a crash) is released the
same way after 5 minutes.

The carrier's updates walk the trip forward through the usual steps (assigned → at pickup → loaded → in transit → at
drop → unloaded → proof submitted). A delivered update records a proof of delivery "Reported by <carrier>" with the
carrier's photo link in the remarks; staff verify it as usual before the order counts as delivered. An update never
moves a trip back. Customers and platforms see the same status stream as for our own drivers.

Only credit, non-e-way-bill orders go to carriers: cash orders (`CASH_NOT_FOR_CARRIERS`) and goods needing an e-way
bill (`EWAY_NOT_FOR_CARRIERS`) are refused.

## Setting up a carrier (admin)

`PUT /carriers/:code` (admin only)

```json
{
  "enabled": true,
  "name": "Borzo",
  "pan": "AABCB1234C",
  "config": { "authToken": "…", "environment": "test", "vehicleTypes": { "TWO_WHEELER": 8 } },
  "webhookSecret": "the callback secret from the carrier's dashboard"
}
```

- The first call creates the carrier's supplier record (an organisation with role `CARRIER`).
- **A PAN is required before a carrier is switched on** (`PAN_REQUIRED`): it is paid with TDS, and without a PAN the
  no-PAN rate would be withheld. Once stored it need not be sent again.
- `config` is checked by the adapter (`BAD_CARRIER_CONFIG`) and stored encrypted; send the whole config each time.
  `webhookSecret`, left out, keeps the stored one.
- `GET /carriers` (admin, ops) lists every adapter this build carries with its account, credentials masked to the
  last four characters.
- The test carrier (`mock`) is refused in production (`TEST_CARRIER`) and is not listed there.

## Staff: quote, book, cancel (admin, ops)

| Route | What |
|---|---|
| `GET /orders/:id/carrier-quotes` | Each switched-on carrier's price and the margin left (`marginPaise` = order price − carrier price), cheapest first. A carrier that cannot quote shows `available: false` with the reason. |
| `POST /orders/:id/carrier-bookings` `{ "carrier": "borzo" }` | Books it. 201 with the booking and its trip. `ORDER_NOT_OPEN` (409) if a driver, staff or another booking got it first; `CARRIER_CANNOT_SERVE` (422) for weight, vehicle or contact limits; `CARRIER_REFUSED` (422); `CARRIER_UNAVAILABLE` (502). 30 a minute per login. |
| `GET /orders/:id/carrier-bookings` | Every booking of the order, with its events. |
| `POST /carrier-bookings/:id/cancel` `{ "reason": "…" }` | Cancels with the carrier first, then cancels the trip and reopens the order. Only before the courier has the goods (`TOO_LATE` after pickup). |
| `POST /carrier-bookings/:id/cancel` `{ "reason": "…", "force": true }` | **Admin only.** If the carrier refuses or cannot be reached, cancels here anyway and raises a `CARRIER_NOT_TOLD` alert: cancel on the carrier's side too, or a courier may still come and charge. |

A carrier trip cannot be cancelled through the trip's own status route (`USE_CARRIER_CANCEL`).

## Carrier callbacks (public)

`POST /carriers/:code/webhook` takes the carrier's status callbacks, signed with the account's webhook secret over the
raw body. Each event is stored once (`CarrierEvent`, keyed per booking), so a repeat changes nothing. The answer is
`{ "received": n, "applied": m }`.

- A bad or missing signature, an unknown carrier and a switched-off carrier all answer 401 `BAD_SIGNATURE`.
- An unreadable body answers 400 `BAD_EVENT`; an event for a reference we do not know is acknowledged and ignored.
- 600 callbacks a minute per address.
- Lost callbacks are caught up: every 30 seconds the API asks the carrier for each live booking not checked in the
  last minute (50 at a time).

What the carrier's own updates do beyond walking the trip:

| Carrier says | What happens |
|---|---|
| Cancelled, before pickup | Trip cancelled, order reopened, `CARRIER_CANCELLED` alert. |
| Cancelled, after pickup | Booking ends; the trip stays where it is for staff to resolve, `CARRIER_CANCELLED` alert. |
| Returned | `CARRIER_RETURN` alert: tell the customer. |
| Delivered | Booking `DELIVERED`, proof of delivery recorded for staff to verify. |

## Dispatch policy (settings `dispatch`)

| Setting | Default | What |
|---|---|---|
| `carrierFallback` | `false` | When the driver search ends with no driver, book a carrier. |
| `driversFirst` | `true` | Off sends orders straight to carriers without searching drivers (allowed only with `carrierFallback` on). |
| `carrierCode` | `''` | The carrier to try first; empty tries carriers cheapest first. |
| `carrierMinMarginPaise` | `0` | The fallback books only quotes leaving at least this margin; the default never books at a loss. |

The fallback tries carriers in turn when one says no, and stops at the first one that gives no clear answer (so two
couriers are never sent). If none takes the order, a `NO_CARRIER` alert asks staff to assign it by hand.

## Borzo

Built against Borzo's published Business API 1.6 (India): test host `robotapitest-in.borzodelivery.com`, production
`robot-in.borzodelivery.com`, header `X-DV-Auth-Token`, 15-second timeout.

| Config | Default | What |
|---|---|---|
| `authToken` | required | From the Borzo business dashboard (API section). |
| `environment` | `test` | `test` or `production`. |
| `vehicleTypes` | `TWO_WHEELER: 8, THREE_WHEELER: 1, TATA_ACE: 3, PICKUP_8FT: 2` | Our vehicle type → Borzo `vehicle_type_id`; types not listed are not offered to Borzo. |
| `paymentMethod` | `balance` | `balance` (prepaid wallet) or `bank_card`. |
| `apiVersion` | `1.6` | |

A price with warnings is a refusal. A pickup time in the past or within the next minute is left out, so Borzo collects
as soon as it can. Callbacks: set the callback URL in Borzo's dashboard to
`https://<install>/api/v1/carriers/borzo/webhook` and store its callback token as `webhookSecret`.

⚠ **To confirm on a live Borzo test account before going live:** the callback signature encoding (both hex and base64
HMAC-SHA256 are accepted), the cancel and order-lookup calls, the vehicle ids and weight limits for Bengaluru, and
`payment_method` values.

## Adding a carrier

1. Write an adapter in `apps/api/src/carriers/` implementing `CarrierAdapter` (`types.ts`): `checkConfig`,
   `unservedReason`, `quote`, `book`, `cancel`, `track`, `verifyWebhook`, `parseWebhook`. Throw `CarrierError(message,
   refused)`: `refused = true` only when the carrier clearly said no, so the order is reopened without an alert.
2. Map the carrier's statuses onto `CarrierState`, and give every update a `dedupeKey` that is the same for a repeat.
3. Add it to `CARRIER_ADAPTERS` in `src/modules/carriers.ts`, with unit tests against a fake HTTP server like
   `carriers.spec.ts` does for Borzo.

## Known limits

- Carrier proof-of-delivery links are stored as links, not copied as files; they may expire on the carrier's side.
- A crash between a search failing and the carrier fallback starting leaves the order open with no alert.
- If staff cancel at the moment the courier picks up, the carrier may refuse; staff then resolve it by hand.
- The consignment note of a carrier trip shows the courier's vehicle number only once the carrier reports it.
- ⚠ Accounting for a prepaid carrier wallet, and the TDS and GST treatment of carrier charges, are for the CA.
- No console screens yet (L11): staff use the API.
