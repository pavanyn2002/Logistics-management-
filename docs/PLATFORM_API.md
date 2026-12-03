# Platform API

For e-commerce sites and marketplaces that book transport through an install of this platform
(PRD §5.14). Base URL: `https://<install domain>/api/v1`. Status webhooks arrive in task L2.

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
| `GET /platform/orders/:externalRef/events` | Status history, oldest first (see below). Poll it until status webhooks arrive. |
| `GET /platform/orders/:externalRef/pod` | Proof of delivery once the driver submits it; `404 POD_NOT_AVAILABLE` before. |
| `GET /platform/orders/:externalRef/pod/files/:fileId` | A POD photo or scan listed in that proof of delivery. |
| `GET /platform/serviceability?pickupPincode=&dropPincode=` | `{serviceable, city, cityCode, transitDays}`, and `reason` when not serviceable. |
| `POST /platform/quotes` | A price from your rate card before you book (see below). |

### Create body

| Field | Required | Notes |
|---|---|---|
| `externalRef` | yes | Your order or shipment id. 1–100 characters: letters, digits, `.` `_` `:` `-`. Unique per API client. |
| `pickupName`, `pickupAddress`, `pickupCity`, `pickupState` | yes | State is the two-digit GST state code (Karnataka `29`). |
| `dropName`, `dropAddress`, `dropCity`, `dropState` | yes | |
| `pickupPincode`, `dropPincode` | no | Six-digit PIN codes. |
| `pickupLat`, `pickupLng`, `dropLat`, `dropLng` | no | Decimal degrees. Used to estimate distance when `distanceKm` is absent. |
| `consigneePhone` | no | Receiver's mobile; gets the delivery code. |
| `material`, `weightKg`, `vehicleType` | yes | `vehicleType` is a code from the operator's catalogue. |
| `packages`, `declaredValueRupees`, `isHazmat`, `isOdc` | no | Declared value drives the e-way bill check. |
| `reportingAt` | yes | When the vehicle should reach the pickup (ISO 8601). |
| `expectedDeliveryAt`, `distanceKm`, `notes` | no | |
| `serviceType` | no | `INTERCITY_FTL` (default), `CITY_ON_DEMAND`, `CITY_SCHEDULED` — only those the install sells. |

You cannot set the customer or the price. The customer is the account your API client is tied to; the price comes
from that customer's rate card (the fare engine arrives in task L4).

### Idempotency

Retry freely with the same `externalRef` and the same body: you get the original order back, never a second one, even
when retries arrive at the same moment. Reusing an `externalRef` with **different** details returns
`409 IDEMPOTENCY_CONFLICT`, so a bug that reuses references cannot silently drop an order.

### What you see

Order id and number, your reference, status, service type, your price, pickup and drop, goods, times, and — once a
vehicle is assigned — the trip number, trip status, consignment note number and a tracking link that stops working
when the trip closes. The hire price, supplier, driver and vehicle details are never returned.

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

`POST /platform/quotes` takes `{pickupPincode, dropPincode, weightKg, vehicleType?, distanceKm?, serviceType?}` and
returns `{vehicleType, vehicleName, pricePaise, currency, city, cityCode, transitDays, serviceType}`. Without
`vehicleType`, the smallest vehicle type the catalogue offers for the service type that can carry the weight **and**
has a rate on your rate card is quoted. Refusals: `422 NOT_SERVICEABLE` (outside the zones, or the two ends in
different cities; the message says which), `NO_RATE`, `DISTANCE_REQUIRED` (the rate is per km), `OVER_CAPACITY`,
`BAD_VEHICLE_TYPE`, `VEHICLE_NOT_OFFERED` (not offered for that service type, or withdrawn). Book with the quoted
`vehicleType`; the order is priced from the same rate card.

A same-city order (`serviceType` `CITY_ON_DEMAND` or `CITY_SCHEDULED`) needs each end's PIN code or coordinates and
is checked the same way: `422 PLACE_REQUIRED`, `NOT_SERVICEABLE` or `CROSS_CITY` otherwise. Its pickup and drop city
become the city's name whatever the address calls the locality, so it is priced like its quote; the address's own
city text is kept at the end of the address. Intercity orders are not checked against zones.

## Events and proof of delivery

`GET …/events` returns `{items: [{at, kind, milestone, tripNo, tripStatus}]}`. `kind` is `ORDER_CREATED`,
`TRIP_STATUS` or `ORDER_CANCELLED`. `milestone` is carrier-neutral: `created`, `assigned`, `at_pickup`, `picked_up`,
`in_transit`, `at_drop`, `delivered`, `cancelled`, or `info` for internal steps (settlement, closing). If a trip is
cancelled and the order reassigned, the events of both trips appear, each with its trip number.

`GET …/pod` returns `{tripNo, status, receiverName, otpVerified, shortageNote, submittedAt, verifiedAt, files}`, where
`status` is `SUBMITTED`, `VERIFIED` (checked by the operator's staff) or `REJECTED` (the driver must resubmit), and
each file has `{id, mime, size, path}`. Fetch a file with the same key at its `path`.

## Errors

Every error is JSON: `{code, message, details?}`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `BAD_REQUEST` / validation | Body or parameters invalid; unknown fields are rejected. |
| 401 | `API_KEY_INVALID` | Missing, malformed, unknown or revoked key, or the client is deactivated. |
| 403 | `CHANNEL_CLOSED` | The operator has switched the API channel off. |
| 404 | `NOT_FOUND`, `POD_NOT_AVAILABLE` | No order with that reference for your client, or no proof of delivery yet. |
| 409 | `IDEMPOTENCY_CONFLICT`, `NOT_CANCELLABLE` | See above. |
| 422 | `SERVICE_TYPE_DISABLED`, `NOT_SERVICEABLE`, `CROSS_CITY`, `PLACE_REQUIRED`, `VEHICLE_NOT_OFFERED`, `NO_RATE`, `OVER_CAPACITY`, … | A business rule refused the order; the message says which. |
| 429 | `RATE_LIMITED` | 300 requests a minute per key (the operator can change `RATE_LIMIT_PLATFORM_PER_MIN`), and the install's per-address limit on top; `Retry-After` says when to try again. |

Settings are cached for up to 15 seconds in each API process, so switching the API channel off (or on) takes effect
within 15 seconds. A key stops working at once when it is revoked, when its client is deactivated, or when the
customer account it bills is suspended or erased.
