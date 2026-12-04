# Maps

PRD RTE-1, CTL-1 and BKG-2; task L17. A maps provider gives the platform three things:

- **Road distance and time for quotes.** Without a provider, a quote estimates the road from the straight line between
  pickup and drop, and says so (`estimated: true`).
- **Address search** in the booking app (and for staff), and the address at a point the customer shares.
- **Road time left** for trips carrying goods on the console's live map.

This build carries two adapters:

| Code | Provider | Use |
|---|---|---|
| `mappls` | Mappls (MapmyIndia) REST APIs | Production. The only provider with confirmed truck routing in India (TRD 16.9). |
| `test` | Test maps | Tests, demonstrations, training. Roads are the straight line × 1.4 at 20 km/h; it knows seven Bengaluru places. Never offered in production. |

## Switching it on

**Admin → Maps**: set the provider up and switch it on. Switching one on switches the others off. Credentials are
stored encrypted and shown masked, so type them again each time you save.

### Mappls

1. In the Mappls console (developer.mappls.com), create a project and take its **static key**.
   - Restrict the key to the server's public IP address.
   - Make sure the plan includes the Routing API (the `trucking` profile for goods vehicles), Geocoding and Reverse
     Geocoding.
2. Settings:
   - `{"accessToken": "<static key>"}` is all that is needed.
   - `truckProfile` (default `true`) routes vehicles carrying 1,500 kg or more with heavy-vehicle restrictions. Set it
     to `false` if the plan does not include trucking; they are then routed as cars.
3. ⚠ Check with a real key (task L17 live check):
   - The geocode answer's field names (`copResults`, `latitude`, `longitude`, `formattedAddress`), which the
     documentation read did not show verbatim.
   - Whether the plan includes the trucking profile.

### The test provider (`test`)

- Settings: `{}`.
- To try the failure paths: `{"unreachable": true}` (quotes fall back to the estimate, search answers 503) or
  `{"noRoute": true}` (no road found, quotes fall back).
- Places it knows: Peenya 2nd Stage, Malleswaram 8th Cross, Jayanagar 4th Block, Whitefield ITPL, Electronic City Phase
  1, Yeshwanthpur APMC Yard, KR Market. Search matches every word typed, against name, address and PIN code.

## How vehicles are routed

| Vehicle type payload | Routed as |
|---|---|
| Up to 50 kg, or the code `TWO_WHEELER` | Two-wheeler (`biking`) |
| 51 to 1,499 kg | Car (`driving`) |
| 1,500 kg and more | Truck (`trucking`), unless `truckProfile` is off |

## Quotes

- A same-city fare rule takes the road's metres and its minutes (rounded up), and the quote says `estimated: false`.
- A per-km rate card takes the road's kilometres, rounded up.
- A distance staff type (`distanceKm`) always wins over the provider.
- **Failures never stop a quote.** When the provider cannot be reached, refuses, or finds no road, the quote uses the
  estimate. After a failure the provider is left alone for a minute, so quotes do not wait on it again.
- Roads are cached for an hour by their points (rounded to about 11 m) and the vehicle's profile. Saving the provider's
  settings empties the cache.

## Address search (booking app)

- With a provider switched on, each end of a booking has **Search an address**. Choosing an answer sets the point, fills
  the PIN code, and starts the details step with that address. The customer adds the shop number or landmark.
- Sharing the phone's position or pasting a map link also looks up the address at that point.
- An address the customer typed is never replaced by a later answer.
- With no provider, or when it fails, the customer shares a point as before (L10).

## Live map (console)

**Operations → Live map** (admin and operations) lists every trip on the road. It refreshes every 15 seconds and
shows the most at risk first.

| Shown | When |
|---|---|
| **Late** (red): late to the pickup | Still assigned more than 15 minutes after the reporting time |
| **Late** (red): past the delivery time | Not delivered by the order's expected delivery time (or the trip's planned end) |
| **At risk** (amber): will be late | Carrying the goods, and the road time left from its last position passes the delivery time |
| **At risk** (amber): no position | No position for over 10 minutes, or none at all 10 minutes after it was assigned |

The road time left is asked for at most every two minutes per trip.

The map itself needs tiles:

- **Admin → Settings → maps**: `tileUrl`, an https address with `{z}/{x}/{y}` (for example the tile service your maps
  plan includes), and `tileAttribution`, the credit the tile provider requires.
- **The server must allow the tile server as an image source.** The console's Content-Security-Policy allows images
  only from itself. Set `MAP_TILE_ORIGIN` in `deploy/.env` to the tile address's origin (`https://tiles.example.com`, or
  `https://*.tiles.example.com` for servers on numbered subdomains), then `docker compose up -d web`. A value that is
  not an https origin is ignored with a warning in the web container's log, and the map stays blank.
- Without tiles, the page lists the trips only.
- Do not point it at OpenStreetMap's own tile servers for regular use: their usage policy forbids it.

## API

| Call | Who | What |
|---|---|---|
| `GET /maps/providers` | admin | Each adapter, set up or not, with its settings masked. |
| `PUT /maps/providers/:code {name?, enabled, config}` | admin | `400 BAD_MAPS_CONFIG`, `400 MASKED_VALUE`. |
| `GET /places?q=&lat=&lng=` | admin, operations | Up to 8 places, nearest the point first. `503 MAPS_OFF`, `503 MAPS_UNAVAILABLE`. |
| `GET /places/reverse?lat=&lng=` | admin, operations | The address at a point, or null. |
| `GET /trips/live?vehicleType=` | admin, operations | `{at, tiles, trips[]}`: each trip's position, pickup, drop, due times, `etaAt`, `risk {level, reasons}` and open alerts. |
| `GET /booking/places/available` | customer | `{search}`: whether address search is offered. |
| `GET /booking/places?q=&lat=&lng=`, `GET /booking/places/reverse?lat=&lng=` | customer | As the staff routes. Limited to 60 and 30 a minute per customer. |
