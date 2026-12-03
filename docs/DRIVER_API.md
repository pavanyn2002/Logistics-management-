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
