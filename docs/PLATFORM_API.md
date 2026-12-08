# Platform API

For e-commerce sites and marketplaces that book transport through an install of this platform
(PRD §5.14) and for storefronts of any kind (PRD STF-1). Base URL: `https://<install domain>/api/v1`. The same API
is described as an OpenAPI 3.1 document, with examples and every webhook, at `GET /api/v1/platform/openapi.json`
(no key needed): load it into Postman, Insomnia or a client generator. Status webhooks: see "Status webhooks" below
(task L33).

## Getting access

1. The operator's admin turns on **Orders through the platform API** (Admin → Settings → `channels.apiEnabled`).
2. The admin creates an **API client** tied to the customer account that will be billed
   (`POST /api-clients {name, customerId}`), then a **key** (`POST /api-clients/:id/keys {label}`).
3. The key (`lms_<8 characters>_<43 characters>`) is shown **once**. Store it as a secret. Only its hash is kept.
   A client can hold up to five live keys, so rotate by creating a new key, switching over, then revoking the old one
   (`POST /api-clients/:id/keys/:keyId/revoke`). Revocation takes effect on the next request.

Send the key on every call:

```
X-Api-Key: lms_AbCdEfGh_...
```

A staff login token does not work on these routes, and an API key does not work on any other route.

## Orders

| Call | What it does |
|---|---|
| `POST /platform/orders` | Create an order. `201` when created; `200` with `Idempotent-Replayed: true` when the same request was already accepted. |
| `GET /platform/orders?status=&page=&pageSize=` | Your orders, newest first: `{items, total}`. |
| `GET /platform/orders/:externalRef` | One order, with its trip status and tracking link once a vehicle is assigned. |
| `POST /platform/orders/:externalRef/cancel` | Cancel while no vehicle is assigned; `409 NOT_CANCELLABLE` afterwards. Cancelling an order already cancelled returns it again, so retries are safe. |
| `GET /platform/orders/:externalRef/events` | Status history, oldest first (see below). Poll it, or take status webhooks. |
| `GET /platform/orders/:externalRef/pod` | Proof of delivery once the driver submits it; `404 POD_NOT_AVAILABLE` before. |
| `GET /platform/orders/:externalRef/pod/files/:fileId` | A POD photo or scan listed in that proof of delivery. |
| `GET /platform/serviceability?pickupPincode=&dropPincode=` | `{serviceable, city, cityCode, transitDays}`, and `reason` when not serviceable. |
| `POST /platform/quotes` | A priced quote, kept for 10 minutes, to book on (see below). |
| `GET /platform/hubs` | Your stores, warehouses and hubs, by code (see "Hubs" below). |
| `GET /platform/hubs/lookup?pincode=&lat=&lng=` | Which of your hubs deliver to an address, in the order to use them. |
| `GET /platform/slots?hubCode=&pincode=&lat=&lng=&days=` | Delivery slots to offer at checkout (see "Delivery slots" below). |
| `POST /platform/slots/holds` | Hold a place in a slot during checkout: `{slotId}`. |
| `DELETE /platform/slots/holds/:holdId` | Let a hold go. |
| `POST /platform/orders/:externalRef/slot` | Move an order to another slot of its hub before the cut-off. |

### Create body

| Field | Required | Notes |
|---|---|---|
| `externalRef` | yes | Your order or shipment id. 1–100 characters: letters, digits, `.` `_` `:` `-`. Unique per API client. |
| `hubCode` | no | Your code of the hub the order ships from (task L27). The pickup is then the hub's: send no pickup fields with it (`400 HUB_OR_PICKUP`). |
| `slotId` | no | A delivery slot of that hub, from `GET /platform/slots` (task L28). Needs `hubCode`. |
| `slotHoldId` | no | The hold you made on that slot during checkout. Without one, the order takes a place if the slot has room. |
| `pickupName`, `pickupAddress`, `pickupCity`, `pickupState` | yes, unless `hubCode` | State is the two-digit GST state code (Karnataka `29`). |
| `dropName`, `dropAddress`, `dropCity`, `dropState` | yes | |
| `pickupPincode`, `dropPincode` | no | Six-digit PIN codes. |
| `pickupLat`, `pickupLng`, `dropLat`, `dropLng` | no | Decimal degrees. Used to estimate distance when `distanceKm` is absent. |
| `consigneePhone` | no | Receiver's mobile; gets the delivery code. |
| `material`, `weightKg`, `vehicleType` | yes | `vehicleType` is a code from the operator's catalogue. |
| `packages`, `declaredValueRupees`, `isHazmat`, `isOdc` | no | Declared value drives the e-way bill check. |
| `reportingAt` | yes | When the vehicle should reach the pickup (ISO 8601). |
| `expectedDeliveryAt`, `distanceKm`, `notes` | no | |
| `serviceType` | yes | `INTERCITY_FTL`, `CITY_ON_DEMAND`, `CITY_SCHEDULED` — only those the install sells. |
| `quoteId` | no | A quote from `POST /platform/quotes`. The order keeps the quoted price if the quote is yours, unused, unexpired and for the same trip. |
| `helpers` | no | Loading or unloading helpers, 0–6; priced by the operator's fare. |
| `codPaise` | no | Cash on delivery (task L35): the goods' value, in paise, the driver takes at the drop and the operator pays on to you. At most the operator's limit (`422 COD_TOO_LARGE`). |
| `fareAtDrop` | no | `true` when the receiver pays the fare at the drop, in cash or by UPI (task L35). |

You cannot set the customer or the price. The customer is the account your API client is tied to. The price is the
quote's when you send `quoteId`; otherwise it is worked out when the order is created, from your rate card or the
operator's fares as the operator has set the API channel (below).

### Idempotency

Retry freely with the same `externalRef` and the same body: you get the original order back, never a second one, even
when retries arrive at the same moment. Reusing an `externalRef` with **different** details returns
`409 IDEMPOTENCY_CONFLICT`, so a bug that reuses references cannot silently drop an order.

### What you see

Order id and number, your reference, status, service type, your price with `pricing` (`RATE_CARD`, `FARE_ENGINE` or
`MANUAL`), its `fareLines` and the `quoteId` it was booked on, `helpers`, pickup and drop, goods, times, and — once a
vehicle is assigned — the trip number, trip status, consignment note number and a tracking link that stops working
when the trip closes. The hire price, supplier, driver and vehicle details are never returned. On a same-city trip the
trip also carries `pickupCode` while the vehicle is on its way to or at the pickup: show it to whoever hands over the
goods, who gives it to the driver (the driver cannot mark the goods loaded without it). It is null at other times.
With cash on delivery the order shows `codPaise`, `fareAtDrop` and `cod`: null until the driver takes the money, then
`{amountPaise, mode, collectedAt, remittanceNo}` (`mode` `CASH` or `UPI`; `remittanceNo` once it is on a statement).

## Cities, zones and quotes

The operator sets up the cities it serves and their zones (task L3). A zone is a map shape, a list of PIN codes (or
3 to 5 digit prefixes such as `560`), or both; an excluded zone cuts places out of a city (an airport, a cantonment)
and always lists its PIN codes, so a request that sends only PIN codes is kept out as well.
A place is matched by its coordinates against zone shapes when you send them (`pickupLat`, `pickupLng`, …), and by
its PIN code otherwise. A same-city trip is served when both ends are in one city's serviceable zones and in none of
its excluded zones.

**`serviceType` is required** on serviceability, quotes and orders (since task L3, 3 Dec 2026; before, each
endpoint had its own default, so a quote and its booking could be for different services). Serviceability and quotes
answer for trips inside one city; `CITY_ON_DEMAND` quotes `transitDays: 0`. Both take optional coordinates for each
end, and both return `403 CHANNEL_CLOSED` while the API channel is off, like order creation.

### Quotes (task L4, 3 Dec 2026)

`POST /platform/quotes` takes `{serviceType, pickupPincode, dropPincode, weightKg}` (or `hubCode` in place of the pickup, see Hubs) and optionally `vehicleType`,
`distanceKm`, `helpers`, `pickupAt` (when the trip starts; defaults to now, and at most 15 minutes in the past) and
coordinates for each end. Quotes are for same-city service types; an intercity order is booked directly and priced
from your rate card. It returns:

| Field | Meaning |
|---|---|
| `quoteId`, `expiresAt` | Book with `quoteId` before `expiresAt` (10 minutes by default) to keep the price. |
| `vehicleType`, `vehicleName` | The type quoted. Without `vehicleType` in the request, the smallest type offered for the service type that can carry the weight **and** has a price. |
| `pricePaise`, `currency` | The total, in paise. |
| `pricing` | `RATE_CARD` (your contract rate) or `FARE_ENGINE` (the operator's fare for the city and vehicle type). |
| `lines` | `[{code, label, amountPaise}]` adding up to the total: `FREIGHT` for a rate card price; `BASE`, `DISTANCE`, `TIME`, `MINIMUM`, `NIGHT`, `HELPERS` for a fare. |
| `estimated` | `true` when the distance or trip time behind the price is an estimate (straight line × 1.3, and an average city speed) rather than a road route. |
| `distanceKm`, `durationMin` | What the price was worked out on, when it depends on them. |
| `city`, `cityCode`, `transitDays`, `serviceType` | As before. |

Which price you get is the operator's choice per channel: your rate card, their fares, or your rate card where it has
a rate and their fares otherwise (the default). A fare needs the distance: send coordinates for both ends or
`distanceKm`, or the quote is refused with `DISTANCE_REQUIRED`. Waiting beyond the free minutes and tolls are added to
the invoice at trip end; they are not in the quote.

Refusals: `422 NOT_SERVICEABLE` (outside the zones, or the two ends in different cities; the message says which),
`NO_RATE`, `DISTANCE_REQUIRED`, `DISTANCE_TOO_SHORT` (a `distanceKm` shorter than the straight line between the
coordinates you sent; orders are checked the same way), `PICKUP_IN_PAST`, `SAME_CITY_ONLY` (an intercity quote),
`OVER_CAPACITY`, `BAD_VEHICLE_TYPE`, `VEHICLE_NOT_OFFERED` (not offered for that service type, or withdrawn).

**Booking on a quote.** Send its `quoteId` with the order, with the same service type, vehicle type, PIN codes,
coordinates, weight, helpers and distance as the quote, and a `reportingAt` within two hours of the quoted pickup time
(the operator can change this) and on the same side of the night-surcharge window. Refusals: `404 NOT_FOUND` (not your quote), `409 QUOTE_USED` (already booked; one quote books one order, even
when two requests race), `422 QUOTE_EXPIRED`, `422 QUOTE_MISMATCH` (the message and `details.fields` list what
differs). A replayed create (same `externalRef`, same body) returns the original order as usual. Orders sent without a
`quoteId` still work and are priced when created.

A same-city order (`serviceType` `CITY_ON_DEMAND` or `CITY_SCHEDULED`) needs each end's PIN code or coordinates and
is checked the same way: `422 PLACE_REQUIRED`, `NOT_SERVICEABLE` or `CROSS_CITY` otherwise. Its pickup and drop city
become the city's name whatever the address calls the locality, so it is priced like its quote; the address's own
city text is kept at the end of the address. Intercity orders are not checked against zones.

## Hubs (task L27, 5 Dec 2026)

The operator sets up your stores, warehouses and hubs, each under **your own code** for it (a Shopify location id,
`WH-01`): its address and map point, opening hours, holidays, the vehicle types that can load there, and the area it
delivers to (zones of its city and PIN codes; neither means the whole city). Your stock stays in your store: ask which
hubs can serve the customer's address, check your own stock at them, and send the order with the hub you chose.

`GET /platform/hubs/lookup` takes the customer's `pincode`, or `lat` and `lng`, or all three (a point is matched
against zone shapes first). It returns `{items: [{hub, distanceKm}]}`, the hubs that are open and deliver there: the
lowest `priority` number first, then the nearest (`distanceKm` is straight-line, null when you sent only a PIN code).
An empty list means none of your hubs delivers there. Like serviceability, it answers `403 CHANNEL_CLOSED` while the
API channel is off. `GET /platform/hubs` lists all your hubs, closed ones included (`active: false`); it stays open
while the channel is off, so you can still map your locations.

A hub whose area is given as PIN codes only matches an address that carries its PIN code: send the `pincode` with
`lat` and `lng` on lookups, and `dropPincode` with the drop's point on quotes and orders.

An order with `hubCode` takes its pickup from the hub; send no pickup fields with it (`400 HUB_OR_PICKUP`). A same-city
order whose drop is outside the hub's area is refused with `422 HUB_DOES_NOT_SERVE`; an intercity order may leave from
any of your hubs. Orders show `hubCode`. A quote (`POST /platform/quotes`) takes `hubCode` the same way, in place of
`pickupPincode`, `pickupLat` and `pickupLng`, so an order from the hub books it with the same terms. If the vehicle
type, yours or the one the quote picks, cannot load at the hub, it answers `422 VEHICLE_CANNOT_LOAD`: name one it takes.
Another merchant's hub codes are never visible to you: an unknown code and someone else's both answer
`422 HUB_NOT_FOUND`.

## Delivery slots (task L28, 5 Dec 2026)

The operator sets up each hub's weekly slots: a weekday, a window (`10:00`–`12:00`, local time), the orders it takes
and a cut-off before it starts. A hub holiday closes that day's slots. A slot is named by its `slotId`; treat it as
an opaque string.

`GET /platform/slots` lists the slots you may offer: those with room whose cut-off has not passed, over the next
`days` (default and most: the install's horizon, 14 days unless changed). With `hubCode`, the slots of that hub; add
the customer's address (`pincode`, `lat` and `lng`) to have it checked (`422 HUB_DOES_NOT_SERVE`). Without `hubCode`,
send the address: the answer is the best hub for it that has a slot free (as the hub lookup ranks them), or
`{hub: null, slots: []}`. Each slot is `{slotId, date, from, to, startsAt, endsAt, cutoffAt}`; `to` may be `24:00`.
How many places are left is not shown: offer a slot or not, without "only 2 left".

During checkout, `POST /platform/slots/holds` with `{slotId}` keeps a place for 10 minutes (the install's
`slots.holdMinutes`), never past the slot's cut-off: `{holdId, slotId, expiresAt}`. A slot id is good only while the
slot is listed: one beyond the horizon answers `422 SLOT_NOT_FOUND`. A hold lapses on its own; let it go sooner with
`DELETE /platform/slots/holds/:holdId`. Send the order with `hubCode`, `slotId` and `slotHoldId` to take the held
place (`409 HOLD_EXPIRED` once it has lapsed, was let go, or was made by another API key). Without a hold the order
takes a place if one is free (`409 SLOT_FULL`, `409 SLOT_CLOSED` past the cut-off). Two checkouts racing for the last
place: exactly one gets it. The order is then expected by the slot's end, unless you send `expectedDeliveryAt`, and
its `reportingAt` must be before the slot ends (`422 SLOT_BEFORE_PICKUP`). Orders show `slot`; a cancelled order
frees its place.

`POST /platform/orders/:externalRef/slot` with `{slotId}` (and `slotHoldId` if you held the new slot) moves the order
to another slot of its hub, or books one for an order from a hub that has none; the old place is freed and
`expectedDeliveryAt` becomes the new slot's end. Only before the cut-off of the order's slot
(`409 SLOT_CUTOFF_PASSED`; the operator can still move it), and while no vehicle has picked it up (`409 SLOT_LOCKED`).

## Events and proof of delivery

`GET …/events` returns `{items: [{at, kind, milestone, tripNo, tripStatus}]}`. `kind` is `ORDER_CREATED`,
`TRIP_STATUS` or `ORDER_CANCELLED`. `milestone` is carrier-neutral: `created`, `assigned`, `at_pickup`, `picked_up`,
`in_transit`, `at_drop`, `delivered`, `held` (receiver not available, goods kept for another attempt), `returning`,
`returned` (back with the sender; the proof steps that follow are `info`, never `delivered`), `cancelled`, or `info`
for internal steps (settlement, closing). If a trip is
cancelled and the order reassigned, the events of both trips appear, each with its trip number. At most 500 trip
events are returned, oldest first; if the order has more, the answer carries the header `X-List-Cut: 500`.

`GET …/pod` returns `{tripNo, status, receiverName, otpVerified, shortageNote, submittedAt, verifiedAt, files}`, where
`status` is `SUBMITTED`, `VERIFIED` (checked by the operator's staff) or `REJECTED` (the driver must resubmit), and
each file has `{id, mime, size, path}`: the photos or scans, and the receiver's signature when one was drawn on the
driver's phone (it may be the only file). Fetch a file with the same key at its `path`.

## Status webhooks (task L33, 6 Dec 2026)

You add your webhook addresses yourself with your API key (`POST /platform/webhooks {url, events?}`, up to five;
task L38), or the operator's admin adds them on your API client (`POST /api-clients/:id/webhooks`). The answer
carries the address's **signing secret** (`whsec_…`), shown once. Each event is a `POST` of JSON
`{type, timestamp, sequence, data}` to your address. `data.order` carries `orderNo`, your `externalRef` and `hubCode` (and
`status` on `order.*` events); `data.eventId` names the event.

| Event | When | Also in `data` |
|---|---|---|
| `order.created` | An order was created on your account through the API | |
| `order.cancelled` | Cancelled, by you or the operator | |
| `order.slot_changed` | Moved to another delivery slot | `slot` |
| `order.eta_changed` | The operator re-planned the order's route on the road and the expected arrival moved by 15 minutes or more from what you last heard (task L40) | `route` (`routeNo`, `date`, `stopSeq`, `plannedArrivalAt`, `previousPlannedArrivalAt`); at the drop, the stop `trip.*` events report (for a reverse pickup, the arrival back at the hub); `previousPlannedArrivalAt` is null when no time had been sent (an order added on the road) |
| `trip.assigned` | A vehicle was given the order | `trip` (`tripNo`, `status`, `changedAt`, `milestone`, `trackingUrl`), `route` when it is a stop of a route (`routeNo`, `date`, `startsAt`, `endsAt`, `stopSeq`, `plannedArrivalAt`) |
| `trip.status_changed` | The trip moved on (at the pickup, loaded, at the drop, held after a failed attempt, returning, …) | `trip` with `previousStatus`, `changedAt` (when it reached this status: the `at` of the same step in the events list, so a webhook and a poll can be matched; the message's `timestamp` is when it was written), `milestone` (as in the events list below), `failReason`, `returnToSender`; `route` |
| `order.delivered` / `order.returned` | The operator checked the proof of delivery (or of the return) | `trip.tripNo`, `pod` (`receiverName`, `otpVerified`, `verifiedAt`) |

Driver, vehicle and hire details are never sent. An address takes every event unless the admin ticks some.

**Checking a message** (the [Standard Webhooks](https://www.standardwebhooks.com) format, so its libraries work as
they are): the headers are `webhook-id` (`msg_<event id>`, the same on every try: drop a repeat), `webhook-timestamp`
(Unix seconds) and `webhook-signature` (`v1,<signature>`, possibly several separated by spaces). The signature is the
base64 HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<raw body>`, keyed by the base64-decoded part of the secret
after `whsec_`. Refuse a message whose signature does not match or whose timestamp is more than five minutes from
your clock. In Node:

```js
const { createHmac, timingSafeEqual } = require('node:crypto');
function verify(secret, headers, rawBody) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signed = `${headers['webhook-id']}.${headers['webhook-timestamp']}.${rawBody}`;
  const expected = createHmac('sha256', key).update(signed).digest();
  const fresh = Math.abs(Date.now() / 1000 - Number(headers['webhook-timestamp'])) <= 300;
  return fresh && headers['webhook-signature'].split(' ').some((s) => {
    const got = Buffer.from(s.replace(/^v1,/, ''), 'base64');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}
```

**Answer with any 2xx within 10 seconds.** Anything else (redirects included) or no answer is tried again after 5 s,
5 min, 30 min, 2 h, 5 h, 10 h and 10 h; then the delivery is marked failed and the operator can send it again from
the delivery log. One order's events to one address are sent one after another, oldest first, but a retried event can
arrive after a later one. **`sequence`** (task L38) rises with every event: of two trip events about one order, the
higher is the later change, so keep the highest trip-event sequence you applied per order and skip a trip event below
it (the Shopify and WooCommerce connectors do this). Compare trip events with trip events only: an order event (a slot
change, say) made at the same moment as a trip move touches different rows and may be numbered either way. Numbers
are shared by all platforms, so they are not consecutive. Use `GET /platform/orders/:ref` for
the order as it is now. Events are written in the same database transaction as the change they report, so none is
sent for a change that did not happen and none is lost when your address is down. Events and their log are kept 30
days.

**Managing your addresses** (task L38): `GET /platform/webhooks` lists them (never the secrets);
`PATCH /platform/webhooks/:wid {url?, events?, active?}` changes one or switches it off (deliveries waiting for it are
then marked failed; one the operator switched off, `offByOperator`, only the operator can switch on again:
`ENDPOINT_OFF_BY_OPERATOR`); `POST /platform/webhooks/:wid/test` sends a `webhook.test` event to that address only;
`GET /platform/webhooks/:wid/deliveries?status=&page=&pageSize=` is the delivery log, with each delivery's tries and
the last answer; `POST /platform/webhooks/deliveries/:id/redeliver` sends a finished delivery again from its first try
(same `webhook-id`). `POST /platform/webhooks/:wid/rotate-secret {keepOldSecretHours?}` returns a new secret once;
the old one keeps signing beside it (two signatures in `webhook-signature`, so a receiver with either accepts the
message) for `keepOldSecretHours`, 24 by default and at most 72, shown as `previousSecretUntil`. Send `0` when the old
secret leaked: from then only the new one signs (`null`, decimals and strings are refused). Rotations are limited to 20
and tests to 30 an hour. Addresses on private networks are never sent to. The operator can do the same from the console.

## Checkout slot picker (task L34, 6 Dec 2026)

For a store's own checkout page, without your secret key in the browser. The operator issues a picker key (`pk_…`,
not secret) and lists your site's address (`https://shop.example.in`); the picker works only on the listed sites.
Paste the code from Admin → API clients → *Checkout slot picker* where the checkout asks for delivery:

```html
<div data-lms-slot-picker data-key="pk_…" data-pincode-input="#shipping-pincode"
     data-target="#delivery-hold" data-slot-target="#delivery-slot" data-hub-target="#delivery-hub"></div>
<input type="hidden" id="delivery-hold" name="delivery_hold">
<input type="hidden" id="delivery-slot" name="delivery_slot">
<input type="hidden" id="delivery-hub" name="delivery_hub">
<script src="https://<install>/api/v1/embed/slot-picker.js" async></script>
```

It lists the slots for the shopper's PIN code (or `data-hub-code`), holds the one chosen (letting go the one chosen
before), fills the three inputs, and fires `lms-slot-held` on the element with `{holdId, slotId, expiresAt, date, from,
to, hubCode}`. Your server then sends `slotId`, `slotHoldId` and `hubCode` with the order (`POST /platform/orders`): a
slot is booked only at its own hub. A new PIN code (`setAddress`) lets the hold go, empties the inputs and fires
`lms-slot-released`. A Shopify store uses the console's *Shopify cart page* code instead: it has its own PIN code box and
saves the three values as cart attributes, which the Shopify connector reads from the order. Style it with
CSS custom properties on the element: `--lms-accent`, `--lms-accent-text`, `--lms-border`, `--lms-radius`, `--lms-font`,
`--lms-bg`, `--lms-muted`; or `::part(slot)`. From script: `LmsSlotPicker.mount(el, {key, pincode, hubCode})` returns
`{setAddress({pincode}), reload(), hold()}`.

The calls it makes are public and can be made from your own code too, from a listed site: `GET /embed/slots?key=&pincode=`
(or `lat`, `lng`, `hubCode`, `days` up to 14), `POST /embed/holds {key, slotId}`, `DELETE /embed/holds/:id?key=`. Holds
are limited per shopper address and lapse after the operator's hold time. Since the key is public, picker holds may take
at most half of a slot's places (rounded up) at once: past that `POST /embed/holds` answers 409 `SLOT_FULL`, while your
server, with its secret key, can still hold or book the remaining places.

Shopify and WooCommerce stores can use the store connectors instead of calling the API themselves
(`apps/connectors/README.md`).

## Cash on delivery remittances (task L35, 6 Dec 2026)

What the drivers take at the door for your goods is paid on to you by statement. Cash counts once the driver's route
has been counted in at the hub; UPI at once. The operator drafts a statement of the collections ready, pays it by bank
transfer and marks it paid with the transfer reference.

| Call | What it does |
|---|---|
| `GET /platform/cod/remittances` | Your latest 200 statements (the header `X-List-Cut: 200` is set when there are more), newest first: `{items: [{id, remittanceNo, status, codPaise, nettedPaise, totalPaise, reference, createdAt, paidAt}]}`: `codPaise` collected, `nettedPaise` your unpaid delivery invoices taken off it when that is agreed with you (task L44; 0 otherwise), `totalPaise` paid (when the invoices take the whole COD it is 0 and `reference` stays null). `status` is `DRAFT`, `PAID` or `CANCELLED` (withdrawn; its collections go on the next one). |
| `GET /platform/cod/remittances/:id` | One statement with its lines (order, your reference, when and how it was taken, amount) and `invoices` taken off it (`invoiceNo`, `issuedAt`, `nettedPaise`, `trip.tripNo`); those invoices are paid by the statement. `404` for another account's. |
| `GET /platform/cod/remittances/:id/csv` | The same as CSV, to reconcile against your orders: a total, then a "Less invoice" row for each invoice taken off and a "Paid" row. |

## Errors

Every error is JSON: `{code, message, details?}`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `BAD_REQUEST` / validation | Body or parameters invalid; unknown fields are rejected. |
| 401 | `API_KEY_INVALID` | Missing, malformed, unknown or revoked key, or the client is deactivated. |
| 403 | `CHANNEL_CLOSED` | The operator has switched the API channel off. |
| 404 | `NOT_FOUND`, `POD_NOT_AVAILABLE` | No order or quote with that reference for your client, or no proof of delivery yet. |
| 409 | `IDEMPOTENCY_CONFLICT`, `NOT_CANCELLABLE`, `QUOTE_USED`, `SLOT_FULL`, `SLOT_CLOSED`, `HOLD_EXPIRED`, `SLOT_CUTOFF_PASSED`, `SLOT_LOCKED` | See above. |
| 422 | `SLOT_NOT_FOUND`, `SLOT_NOT_AT_HUB`, `SLOT_BEFORE_PICKUP`, `HUB_NOT_FOUND`, `HUB_CLOSED`, `HUB_DOES_NOT_SERVE`, `VEHICLE_CANNOT_LOAD`, `SERVICE_TYPE_DISABLED`, `NOT_SERVICEABLE`, `CROSS_CITY`, `PLACE_REQUIRED`, `VEHICLE_NOT_OFFERED`, `NO_RATE`, `DISTANCE_REQUIRED`, `OVER_CAPACITY`, `QUOTE_EXPIRED`, `QUOTE_MISMATCH`, … | A business rule refused the order; the message says which. |
| 429 | `RATE_LIMITED` | 300 requests a minute per key (the operator can change `RATE_LIMIT_PLATFORM_PER_MIN`), and the install's per-address limit on top; `Retry-After` says when to try again. |

Settings are cached for up to 15 seconds in each API process, so switching the API channel off (or on) takes effect
within 15 seconds. A key stops working at once when it is revoked, when its client is deactivated, or when the
customer account it bills is suspended or erased.

## Returns, missed deliveries and the receiver's link (task L36, 6 Dec 2026)

- **Reverse pickups.** Send `toHub: true` with `hubCode` to have the goods collected at the address you send in the drop
  fields (a return or an exchange) and brought to the hub; the order then shows that address as its pickup and the hub
  as its drop. The slot is when the goods are collected. `codPaise` and `fareAtDrop` are refused with 400
  `REVERSE_PICKUP_NO_DOOR_PAYMENT`; without `hubCode`, 400 `REVERSE_PICKUP_NEEDS_HUB`.
- **The receiver's day.** A receiver whose order ships from your hub on a planned route is messaged the window on the
  day and again when they are next, with the tracking link. From the link they can leave instructions for the driver,
  move the delivery to another of the hub's slots before the route leaves and the slot's cut-off, and after a missed
  delivery choose another slot. Each change reaches you as `order.slot_changed`.
- **Missed deliveries.** A delivery booked again ends its trip with the status `REBOOKED` (a `trip.status_changed`
  event); the order is open again and `attempts` (on the order) counts the attempts made or booked. A new trip follows
  when the order is put on a route in the new slot. After the operator's limit of attempts (three by default) the goods
  go back to you.

## Slot fees, transfers between hubs and the delivery report (task L37, 6 Dec 2026)

- **Slot fees.** Each slot from `GET platform/slots` carries `feePaise`, the delivery fee a place in it adds to the
  order's fare (0 is free). Show it to the shopper with the slot. An order placed in the slot gets a fare line
  `{ "code": "SLOT_FEE", "label": "Delivery slot fee" }` on top of its price; a price you send becomes a `FREIGHT` line
  so the lines still add up. The fee is fixed when the order is placed: a later change of fee or of slot keeps the price.
  Neither you (`POST platform/orders/{ref}/slot`) nor the receiver (by the tracking link) may move the order into a slot
  with a higher fee than was paid: 409 `SLOT_COSTS_MORE`.
- **Transfers between your hubs.** Send `transferToHubCode` with `hubCode` to move stock from one of your hubs to
  another: leave out the drop address (it is the receiving hub's), `slotId`, `codPaise` and `fareAtDrop`. The receiving
  hub's contact phone gets the delivery code. Orders show `transferToHubCode`. Refusals (400): `TRANSFER_NEEDS_HUB`,
  `TRANSFER_OR_DROP`, `SAME_HUB`, `TRANSFER_NO_SLOT`, `TRANSFER_OR_RETURN`, `TRANSFER_NO_DOOR_PAYMENT`; a code that is
  not one of your hubs, 422 `HUB_NOT_FOUND`.
- **The delivery report.** `GET platform/reports/deliveries?from=YYYY-MM-DD&to=YYYY-MM-DD[&hubCode=]` (at most 31 days)
  gives, per hub and day, the routes, drops delivered, failed and open, the on-time rate (`onTimeBps`: delivered by the
  slot's end, or the expected delivery time without a slot; a failed drop is not on time), drops per route and per hour,
  why drops failed, and the cost per delivered drop; then the same on-time figures per slot window, and the totals.
  Only your own orders count when a route carries others' too. The cost figures (your equal share per order of the
  routes' hire and costs) are given only if you deliver your own goods (`costShown`); otherwise they are null.

