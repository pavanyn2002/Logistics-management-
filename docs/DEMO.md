# Demo mode

Simulated drivers for showing the platform, training staff and trying settings without a fleet (PRD ADM-5; TRD 16.26;
task L26). Admin → Demo in the console; `GET /demo`, `POST /demo/start`, `POST /demo/stop` (admins only).

**Only on an install with no real customers.** Demo mode is off unless the API runs with `DEMO_MODE=true` (in
`deploy/.env` for the Docker stack; `deploy/gen-env.sh` writes `DEMO_MODE=false`). Off, the page says so and every call
is refused (`DEMO_NOT_ALLOWED`, 403). It does not depend on `NODE_ENV` or on `OTP_DEV_ECHO`: a demo install runs the
normal production stack with codes not echoed, and only the simulated drivers are handed their codes (below).

## What it does

- **Start** makes (or reuses) up to 20 demo drivers (default 5), in one database transaction each. Each has a driver
  login with no password (its phone number cannot sign in: no Indian mobile starts with 5), a driving licence and a
  vehicle of the chosen type (default two-wheeler) with every document recorded as verified **by the admin who started
  the demo**: the documents stand for a review, they are not one. Mobile numbers are `555` followed by seven digits,
  vehicles `KA00DM####` (plus two letters for the type when not a two-wheeler, the next free number when one is taken),
  PANs `DMOPD####Z`, one per driver; the parties are marked `isDemo`. A driver's vehicle of a type is found by owner and
  type, so a demo restarted with another type never uses the wrong vehicle. The drivers go online spread around the
  chosen city's centre point (the first active city with one, if none is chosen); one still on a trip from an earlier
  demo carries on from where that trip was last seen. A driver who cannot go online (suspended by staff, a start point
  outside the service zones) is left out and named in the answer; the rest start. Starting again with fewer drivers
  takes the rest offline.
- **Each beat** (every 5 seconds) every demo driver online:
  - with an offer at least 6 seconds old, accepts it through dispatch, as a phone would;
  - with a trip, drives 400 m a beat towards the pickup or the drop, sending its position (the trip's tracking shows it),
    and reports each step with that position, so the arrival check passes (with no point for the site, it reports
    arriving where it is, with its position); it gives the sender's pickup code at loading; at the proof of delivery it
    asks for the receiver's code once, which is **sent to the receiver's number on the order as for any trip**, and is
    handed to the simulation (only with `DEMO_MODE`, never over the API), then submits it;
  - otherwise wanders a little near where it is.
  One driver's refusal or error does not stop the others; it is tried again next beat.
- **Stop** takes the demo drivers offline. Trips they hold stay as they are, for staff to finish or cancel.
- Start, stop and the beat run one at a time: a stop waits for a beat under way, and two starts at once make each
  driver once.

The trip safeguards are not bypassed: offers, the compliance gate, the arrival check, the pickup code and the delivery
code run as for a real driver, so the demo also shows those settings working. Onboarding is not exercised: the drivers'
documents are recorded as verified, not reviewed. Staff verify the proof of delivery and invoice as usual.

## Trying it

1. Set `DEMO_MODE=true` and restart the API.
2. Add a city with its centre point and a zone (Admin → Cities), and an earning rule for the vehicle type.
3. Switch on same-city on-demand bookings and auto-dispatch (Settings → `serviceTypes`, `dispatch`).
4. Admin → Demo → Start.
5. Book an order in the city (staff console or the booking app) with a receiver's number you control or none that
   reaches anyone. A demo driver takes it within a few seconds; watch it on Operations → Live map and on the order's
   tracking link.

## Known limits

- Demo drivers are ordinary drivers to every report, list and payout, and staff can assign them by hand (the
  simulation then drives that trip too). Nothing in the console marks them as demo drivers but their names and numbers.
- Whether the demo is running is held in the API process: after a restart it shows as stopped while the drivers stay
  online until their spell lapses (the page offers Stop whenever one is online). One API process per install is assumed.
- Messages go out as for real trips (the receiver's delivery code, tracking links), through whatever messaging provider
  is set up.
- Demo drivers drive in straight lines, not along roads.
