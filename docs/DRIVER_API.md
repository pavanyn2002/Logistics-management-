# Driver API

The calls the driver app makes beyond the trip flow (PRD DSP-1; task L6, 3 Dec 2026). The app itself is task L12.
All paths are under `/api/v1`. Errors use the usual body `{code, message, details?}`.

Drivers sign in with the partner OTP (`POST /auth/otp/request`, `POST /auth/otp/verify`). An owner-driver's login has
the supplier role; an agency's own login (no driver role) cannot go online.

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

## For staff

| Call | Who | What |
|---|---|---|
| `GET /presence/drivers?cityId=&vehicleType=` | admin, operations, supply | Online drivers with name, position, `ageSec`, `stale`. |
| `GET /presence/nearby?lat=&lng=&vehicleType=&radiusM=` | admin, operations | Free, fresh drivers of the type within the radius (100–50,000 m, default 5,000), nearest first, with `distanceM`. |
| `POST /presence/drivers/:id/offline` | admin, operations | Takes a driver offline. |

Suspending a driver takes them offline; suspending an agency takes its drivers offline and keeps them out of its
vehicles; erasing a driver removes their live position. The online history (times only) is in the party export.

Settings (`PUT /settings/presence`): `pingIntervalSec` 3–300, `timeoutSec` 15–3600, and the timeout must be at least
twice the interval.
