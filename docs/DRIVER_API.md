# Driver API

The calls the driver app makes beyond the trip flow (PRD DSP-1 to DSP-4; tasks L6 and L7, 3 Dec 2026). The app itself is task L12.
All paths are under `/api/v1`. Errors use the usual body `{code, message, details?}`.

Drivers sign in with the partner OTP (`POST /auth/otp/request`, `POST /auth/otp/verify`). An owner-driver's login has
the supplier role; an agency's own login (no driver role) cannot go online.

## Language (task L20)

| Call | Body | Answer |
|---|---|---|
| `PUT /auth/me/language` | `{language}`: `en`, `hi`, `kn`, or `null` for the install's default | the login (`GET /auth/me` shape), with `language` |

The driver's messages, push notifications and app screens follow it. `POST /auth/otp/request` takes an optional
`language` too, so the sign-in code comes in the language the app is in. For an individual (an owner-driver, a driver)
it also becomes the language on their party record; an agency's own login changes only itself. The app opens in
the saved language at sign-in.

## Presence

| Call | Body | Answer |
|---|---|---|
| `POST /presence/online` | `{vehicleId, lat, lng}` | `{online: true, presenceId, cityId, vehicleType, pingIntervalSec}` |
| `POST /presence/ping` | `{lat, lng, speedKmph?}` | `{online: true, cityId, inServiceArea, tripId}` |
| `POST /presence/offline` | | `{online: false}` |
| `GET /presence/me` | | `{online: false}`, or `{online: true, vehicleId, vehicleType, cityId, lat, lng, at}` |

- **Going online** needs an active driver account, a vehicle the driver owns or that belongs to their agency, an
  active vehicle and owner, and a position inside a served city. Refusals: `403 DRIVER_INACTIVE`,
  `403 NOT_YOUR_VEHICLE`, `422 VEHICLE_INACTIVE`, `403 OWNER_INACTIVE`, `422 NOT_IN_SERVICE_AREA`,
  `409 VEHICLE_IN_USE` (another driver is online in it), `409 VEHICLE_BUSY` (it is on another driver's trip).
  Calling it again with the same vehicle (a reconnect) keeps the same spell; another vehicle ends the old one.
- **Ping** every `pingIntervalSec` seconds (10 by default). `409 NOT_ONLINE` means the driver was taken offline (by
  the timeout, staff or a suspension): go online again. Outside every served city the driver stays online but gets no
  offers (`inServiceArea: false`). While the driver drives a trip's vehicle, from one hour before its planned start,
  the position is also the trip's tracking (`tripId`), which the customer sees.
- A driver silent for `presence.timeoutSec` seconds (60 by default) is taken offline. Coordinates must be numbers.
- Limits: going online 30 times per 10 minutes, pings 60 per minute, per login.
- A position the phone reports as simulated (`mock: true` on going online or a ping) is refused with
  `422 MOCK_LOCATION` and staff are alerted (task L21).

## Trip steps (task L21)

`POST /trips/:id/transition` takes `{to, lat?, lng?, positionAt?, mock?, code?, note?}`.

- **Arrivals** (`AT_PICKUP`, `AT_DROP`, and `RETURNED` back at the pickup) need `lat`, `lng` and `positionAt` (when
  the phone took the fix, ISO time), no older than `positionMaxAgeSec` (90 s) and within `arrivalRadiusM` (200 m)
  of the site. Refusals: `422 POSITION_REQUIRED`, `422 POSITION_STALE`, `422 TOO_FAR_FROM_SITE` (`details:
  {distanceM, allowedM}`), `422 MOCK_LOCATION`. Staff mark an arrival with `override: true` and a `note`.
- **Loading** (`LOADED`) on a trip whose `pickupCode.required` is true needs `code`, the four digits the sender
  received. `422 PICKUP_CODE_REQUIRED`, `422 BAD_PICKUP_CODE` (`details.attemptsLeft`), `409 PICKUP_CODE_LOCKED`
  after `codeAttempts` wrong tries (staff then mark it with `override` and a note). The trip shows
  `pickupCode: {required, attemptsLeft}`, never the code.
- **Location points** with `mock: true` are kept as `MOCK` and not used as the trip's position.

## Receiver not available (task L21)

`POST /trips/:id/delivery-failed {action: "RETURN" | "HOLD", note?}`. A driver can report it at `AT_DROP` once
`failedDeliveryWaitMin` (20) minutes have passed since arriving (`422 WAIT_NOT_OVER`, `details.minutesLeft`). Staff
need a `note` and can also return goods that are `HELD`. A return moves the trip to `RETURNING`, adds the fare
rule's return charge, and the driver marks `RETURNED` at the pickup (an arrival, checked as above), then confirms
with the code sent to the sender (`POST /trips/:id/pod/otp`, `POST /trips/:id/pod`). A hold moves it to `HELD`;
staff send it out again (`IN_TRANSIT`) or return it. The answer is `{trip, returnCharge}` (paise, customer side).

## Paid for the customer (task L22)

`POST /trips/:id/pass-through {kind: "PARKING" | "TOLL" | "OTHER_PAID", amountPaise, fileId, note?}` (the trip's
driver or supplier, staff; 20 an hour). First upload the receipt photo to the trip (`POST /files?tripId=`). Allowed
from `AT_PICKUP` to `UNLOADED` (`409 TRIP_NOT_ACTIVE`), on app bookings (`422 OFFICE_ADDS_CHARGES` for other orders;
staff add those). The amount goes on the customer's bill and back to the driver in their settlement, and the
customer sees it with the receipt. Refusals: `422 RECEIPT_REQUIRED` (no image of this trip), `422 OVER_LIMIT` above
`passThroughMaxPaise` (₹1,000; staff add larger ones), `409 RECEIPT_USED`, `409 CASH_COLLECTED` (the fare was
already collected in cash: the office adds it).

When the customer cancels, the driver gets a `TRIP_CANCELLED` push and the trip shows `CANCELLED`.

## Preset messages (task L21)

`GET /trips/:id/messages?lang=` gives `{presets: [{code, text}], items: [{id, side, preset, at, from, text, mine}]}`
in the reader's language. `POST /trips/:id/messages {preset}` (driver; 20 per 10 minutes) goes to the sender until
the goods are loaded and then to the consignee, if there is one. `400 UNKNOWN_PRESET`, `409 TRIP_NOT_LIVE`.
Driver presets: `ON_THE_WAY`, `OUTSIDE`, `AT_GATE`, `RUNNING_LATE`, `CANT_FIND`, `LOADING`, `UNLOADING`. Messages
also arrive on the live stream as `trip-message`.

## Offers (PRD DSP-2 to DSP-4; task L7)

When auto-dispatch is on, an online, free driver near a pickup is offered the order, one driver at a time.

| Call | Answer |
|---|---|
| `GET /dispatch/offers` | The driver's open offers: `{id, expiresAt, distanceM, vehicleId, vehicleRegNo, earningPaise, order: {orderNo, serviceType, vehicleType, reportingAt, paymentMode, material, weightKg, packages, pickupAddress, pickupPincode, pickupLat, pickupLng, dropAddress, dropPincode, dropLat, dropLng}}` |
| `POST /dispatch/offers/:id/accept` | `{tripId, tripNo}`: the trip is assigned to the driver and the offered vehicle. |
| `POST /dispatch/offers/:id/decline` | `{declined: true}`; the next driver is asked at once. |

- An offer lasts `dispatch.offerTimeoutSec` seconds (30 by default). Accepting after that, or after it was withdrawn
  (the order was cancelled, assigned by staff, or the search stopped), gives `409 OFFER_CLOSED`.
- Accepting runs the same checks as a staff assignment. If one fails (the driver is now on another trip, a document
  lapsed, staff assigned the order a moment earlier), the answer is `409 OFFER_FAILED` with `details.reason`, and the
  order goes to the next driver.
- `earningPaise` is what the trip pays (the driver earning rule). An agency's driver sees `null`: the pay goes to the
  agency. The customer's price, names and phone numbers are never in an offer.
- Another driver's offer answers `404`. Accept and decline are limited to 30 a minute per login.

## Live updates (PRD DSP-5; task L8)

New offers, withdrawn offers and trip changes are pushed, so the app need not poll.

1. `POST /stream/tickets` with the usual bearer token gives `{ticket, expiresInSec: 60}`, usable once.
2. Open `GET /api/v1/stream?ticket=<ticket>` as an event stream (`EventSource`, or any client reading
   `text/event-stream`).
3. Wait for `ready`, then reload offers and the current trip. Reload again on every event; messages say what changed,
   not the whole record.

| Event | Data | Means |
|---|---|---|
| `ready` | `{}` | Listening; reload now. |
| `offer` | `{offerId, status}` | An offer was made (`OFFERED`) or ended (`ACCEPTED`, `EXPIRED`, `WITHDRAWN`, `FAILED`, `DECLINED`): reload `GET /dispatch/offers`. |
| `trip` | `{tripId, status}` | A trip of yours changed status. |

- A stream ends after 30 minutes, when the login is deactivated or suspended (checked every minute), or when the
  server restarts. On any end or error, close the stream, ask for a new ticket and open again (an automatic
  `EventSource` retry reuses the spent ticket and gets `401 BAD_TICKET`). Back off if tickets are refused.
- A comment line (`: keep-alive`) arrives every 20 s. At most five streams per login (`429 TOO_MANY_STREAMS`).
- Agencies (supplier logins) get the trips of their vehicles the same way.

## For staff

| Call | Who | What |
|---|---|---|
| `GET /presence/drivers?cityId=&vehicleType=` | admin, operations, supply | Online drivers with name, position, `ageSec`, `stale`. |
| `GET /presence/nearby?lat=&lng=&vehicleType=&radiusM=` | admin, operations | Free, fresh drivers of the type within the radius (100–50,000 m, default 5,000), nearest first, with `distanceM`. |
| `POST /presence/drivers/:id/offline` | admin, operations | Takes a driver offline. |

The console's live stream (`POST /stream/tickets`, then `GET /stream?ticket=&cityId=`; admin, operations, supply)
sends `driver-position` `{driverId, vehicleType, cityId, lat, lng, at, tripId}` (only that city's drivers when
`cityId` is given), `driver-online` `{driverId, online}`, `dispatch` `{orderId, status}` and `trip`
`{tripId, orderId, status}`. Finance and compliance logins have no stream.

Suspending a driver takes them offline; suspending an agency takes its drivers offline and keeps them out of its
vehicles; erasing a driver removes their live position. The online history (times only) is in the party export.

Auto-dispatch:

| Call | Who | What |
|---|---|---|
| `GET /dispatch?status=` | admin, operations | Searches, newest first (`SEARCHING`, `OFFERED`, `ASSIGNED`, `FAILED`, `STOPPED`). |
| `GET /orders/:id/dispatch` | admin, operations | One order's search with every offer and the driver's name. |
| `POST /orders/:id/dispatch/start` | admin, operations | Starts a search for an open order with a pickup position, or restarts one that ended (`409 DISPATCH_RUNNING` while one runs). |
| `POST /orders/:id/dispatch/stop` | admin, operations | Stops a running search and withdraws its offer. |

A search ends `FAILED` with `outcome` `NO_DRIVER` (search time over), `MAX_OFFERS`, `NO_EARNING_RULE` or
`NO_PICKUP_POSITION`; the order stays open for staff to assign by hand. It ends `ASSIGNED` (`ACCEPTED` or
`ASSIGNED_BY_STAFF`) or `STOPPED` (`STOPPED`, `ORDER_CLOSED`).

Settings (`PUT /settings/dispatch`): `autoCityOnDemand`, `autoCityScheduled` (both off by default), `leadMinutes`
(search starts this long before pickup, 45), `radiusStepsM` (1–6 growing steps of 100–50,000 m; `[2000, 4000, 7000]`),
`offerTimeoutSec` (30), `maxOffers` (10), `searchMinutes` (10), `retrySec` (20, the wait before looking again when
nobody is free).

Settings (`PUT /settings/presence`): `pingIntervalSec` 3–300, `timeoutSec` 15–3600, and the timeout must be at least
twice the interval.
