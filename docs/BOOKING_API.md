# Customer booking API

The API behind the customer booking app (PRD BKG-1, BKG-2, BKG-5, BKG-6; task L5, 3 Dec 2026). The app itself is
at `/book` (task L10, 4 Dec 2026). All paths are under `/api/v1`. Money is in paise. Errors use the usual body `{code, message, details?}`.

The whole API is off until an admin turns on the booking channel (`PUT /settings/channels`
`{"value": {"bookingEnabled": true}}`); until then every call is refused with `403 CHANNEL_CLOSED`. Which same-city
service types it sells follows `serviceTypes`, and its prices follow `channelPricing.booking` (the fare engine by
default).

## Signing in

| Call | Body | Answer |
|---|---|---|
| `POST /booking/auth/otp/request` | `{phone, language?}` | `{sent: true}`. A six-digit code goes by SMS, valid 5 minutes, in `language` (`en`, `hi`, `kn`) when given. |
| `POST /booking/auth/otp/verify` | `{phone, code, name?, termsVersion?, language?}` | `{accessToken, refreshToken, expiresIn, user}` |
| `GET /public/consent-texts/BOOKING_TERMS?lang=kn` | | `{purpose, version, language, title, text, languages}`: the terms to show (no login) |
| `PUT /auth/me/language` | `{language}` (`en`, `hi`, `kn`, or `null` for the install's default) | the login, with `language` |

- A number the platform has not seen becomes an **individual customer account** on its first sign-in. It must send
  `termsVersion`, the version of the terms and privacy notice the person accepted in the app; without it the answer
  is `400 TERMS_REQUIRED` and the code is not used up, so the app can ask and send it again. `termsVersion` must be
  the current version from `GET /public/consent-texts/BOOKING_TERMS`; an older one gives `422 UNKNOWN_CONSENT_TEXT`,
  again without using up the code. The acceptance is kept as a consent record, with the language it was shown in.
- `language` (`en`, `hi`, `kn`) is the language the app was in: the new account's messages go in it. Without it they
  go in the install's default language. The person can change it later with `PUT /auth/me/language`;
  `GET /booking/me` shows it.
- The answer to a request is the same whether or not the number is known. A number that belongs to a driver,
  supplier or staff login cannot book; its owner gets an SMS saying so, and verifying fails.
- Wrong, expired or used codes give `401 INVALID_CREDENTIALS`; five wrong tries end the code. Requests are limited
  to 3 per number per 10 minutes, and per address.
- Sessions renew and end with the usual `POST /auth/refresh` and `POST /auth/logout`. The access token lasts 15
  minutes.
- A booking login reaches only the `/booking` routes; every other route answers `403`.

## Company accounts

Staff (admin, operations) give the people of a business customer their own booking logins:

| Call | Body |
|---|---|
| `POST /parties/:id/booking-users` | `{phone, name}` |
| `GET /parties/:id/booking-users` | |
| `POST /parties/:id/booking-users/:userId/remove` | |

A linked number signs in with a code like anyone else, with no terms step, and books on the company account at the
company's GST set-up (reverse charge where it is registered for it). A number that signed up on its own moves to the
company and is signed out; its earlier bookings stay with its own account. Staff and partner numbers are refused
(`409 PHONE_IN_USE`). Removing a login frees the number.

## Profile and catalogue

- `GET /booking/me`: `{id, name, phone, account: {id, name, kind, status}}`.
- `PATCH /booking/me` `{name}`: an individual's account takes the new name too; a company's keeps its own.
- `GET /booking/vehicle-types?serviceType=CITY_ON_DEMAND`: the types offered, with payload, body size and
  `photoPath` (public, e.g. `/vehicle-types/TATA_ACE/photo`).

## Address search (PRD BKG-2; task L17)

- `GET /booking/places/available`: `{search: true}` when a maps provider is switched on. Without one, ask for the
  point instead (the phone's position or a map link).
- `GET /booking/places?q=<2-120 letters, trimmed>&lat=&lng=`: up to 8 `{name, address, lat, lng, pincode}`, nearest
  the point first when one is given. 60 a minute per login.
- `GET /booking/places/reverse?lat=&lng=`: the address at a point, `{name, address, lat, lng, pincode}` or `null`.
  30 a minute per login.
- No provider: `503 MAPS_OFF`; the provider failing: `503 MAPS_UNAVAILABLE` (fall back to sharing a point). Fill the
  address only while the customer has not written their own.

## Quotes

`POST /booking/quotes`:

| Field | Required | Notes |
|---|---|---|
| `serviceType` | yes | `CITY_ON_DEMAND` or `CITY_SCHEDULED`; intercity is refused with `SAME_CITY_ONLY`. |
| `pickupLat`, `pickupLng`, `dropLat`, `dropLng` | yes | From the map. The fare is worked out from them; the app cannot send a distance. |
| `pickupPincode`, `dropPincode` | no | Used where a city's zones are PIN codes. |
| `weightKg` | yes | |
| `vehicleType` | no | Without it, the smallest type that can carry the weight and has a fare. |
| `helpers` | no | 0–6. |
| `pickupAt` | no | When the vehicle should arrive; defaults to now. |
| `declaredValueRupees`, `carrierRisk` | no | The goods' value (up to ₹2 crore) and whether to take carrier's risk on it (task L22), to see the liability before booking. |

The answer is the platform quote (`quoteId`, `expiresAt`, `vehicleType`, `pricePaise`, `lines`, `estimated`,
`distanceKm`, `durationMin`; see `docs/PLATFORM_API.md`) plus `city`, `taxPaise`, `totalPayablePaise` (what the
customer pays, GST included), `paymentMode: "CASH"` and `paymentModes`: `["CASH"]`, or `["CASH", "ONLINE"]` when
the install takes online payments (task L16). GST follows the install's settings: an individual (no GSTIN)
takes the tax mode in `taxModesUnregistered` for the service type, is charged forward, and the place of supply is the
pickup state; a company with a GSTIN takes `taxModes` and its own GST set-up. The tax is worked out on
`bookingPricePaise` (task L22): the fare (`pricePaise`) plus carrier's risk if chosen plus `earlierCancellationsPaise`
(fees owed from earlier cancellations, or credit taken off, down to zero), so `totalPayablePaise` is the whole price
before booking. `liability: {capPaise, riskChargePaise, standardCapPaise}` is what the operator answers for if the
goods are lost or damaged: `standardCapPaise` is `liabilityFreightMultiple` (10) times the fare; with `carrierRisk`, a
risk rate set (`carrierRiskOffered` in the terms) and a declared value above that, the cap is the declared value and
`riskChargePaise` (`riskRateBps` of it) is added. Refusals: `NOT_SERVICEABLE`, `NO_RATE`, `PICKUP_IN_PAST`,
`OVER_CAPACITY`, `VEHICLE_NOT_OFFERED`, `SERVICE_TYPE_DISABLED`, `CUSTOMER_INACTIVE`.

## Booking

`POST /booking/orders` books on a quote: the trip (service, vehicle, both ends, weight, helpers, time) is the
quote's, so it cannot differ from what was priced. The body adds the details:

`{quoteId, pickupName, pickupAddress, dropName, dropAddress, consigneePhone?, material, packages?, notes?,
goodsAccepted, declaredValueRupees?, carrierRisk?, confirmDuplicate?, expectedPricePaise?, paymentMode?}`

`consigneePhone` is who receives the goods; they get the delivery code. The booking is paid in cash to the driver,
or online with `paymentMode: "ONLINE"` when the quote offered it (`409 ONLINE_PAYMENT_OFF` otherwise; see Paying
online).
`goodsAccepted` is the version of the list of goods the operator does not carry that the customer was shown and
accepted (from `GET /public/booking-terms`); `carrierRisk` is never set for the customer (task L22). The price
includes, as fare lines, `CARRIER_RISK` when chosen and `CANCELLATION_FEE` / `CANCELLATION_CREDIT` for earlier
cancellations not yet settled (a credit takes the price down to zero at most, and the rest is kept for the next
booking). The order carries `declaredValueRupees`, `carrierRisk` and `liabilityCapPaise`. Send `expectedPricePaise`
(the quote's `bookingPricePaise`): if the price came out different, for example because a cancellation was settled
meanwhile, `409 PRICE_CHANGED` gives `details.pricePaise` to show, and nothing is booked.
Refusals: `404` (not your quote, or a quote asked for elsewhere), `409 QUOTE_USED`, `422 QUOTE_EXPIRED`,
`422 GOODS_TERMS_OUTDATED` (`details.version`: show the list again), `422 RESTRICTED_GOODS` (`details.word`: the word
in `material` that is on the list), `409 POSSIBLE_DUPLICATE` (`details: {orderId, orderNo}`: a booking for the same
trip, both ends within 150 m or the same PIN code, is still live from the last `duplicateWindowHours`; send again
with `confirmDuplicate: true` to book a second vehicle).

The booking as the customer sees it: id, number, status, service and vehicle type, `pricePaise` and its `lines`,
`paymentMode`, `paymentStatus` (`NOT_DUE`, `AWAITING` or `PAID`) and `payBy`, both ends, goods, times, and once a vehicle is assigned `trip: {tripNo, status, vehicleRegNo,
driverName, trackingUrl}`. It never carries the hire price, the supplier or the driver's number.

- `GET /booking/orders?status=&page=&pageSize=`: the account's bookings, newest first.
- `GET /booking/orders/:id`.
- `GET /booking/orders/:id/cancellation` (task L22): `{cancellable, stage, feePaise}`. Stages: `FREE` (no vehicle
  yet, or within `cancelGraceMinutes` of one being assigned), `ASSIGNED` (on its way: `cancelFeeAssignedPaise`),
  `ARRIVED` (at the pickup: `cancelFeeArrivedPaise`), `LOCKED` (goods loaded: call us), `CARRIER` (a courier partner
  has it: call us). Show the fee before the customer confirms.
- `POST /booking/orders/:id/cancel {feePaise?}`: cancels, the trip too if a vehicle was assigned (the driver is told
  by push). When there is a fee, `feePaise` must be the fee shown, or `409 FEE_NOT_CONFIRMED` gives
  `details: {feePaise, stage}` to show again. The answer is the booking with `cancellationFeePaise`. The fee is added
  to the customer's next booking. `409 NOT_CANCELLABLE` once the goods are loaded, for a courier booking, or for an
  order not booked in the app. Cancelling twice is fine and costs nothing more. Fees or credit from earlier
  cancellations that the cancelled booking had settled go back on the account.
- `GET /booking/orders/:id/charges` (task L22): charges the driver paid for the customer (parking, tolls) and the
  other additions the customer pays with the fare: `[{id, kind, amountPaise, note, hasReceipt, at}]`.
  `GET /booking/orders/:id/charges/:chargeId/receipt` gives the receipt photo.
- **Pickup code** (task L21): while the trip is `ASSIGNED` or `AT_PICKUP`, `trip.pickupCode` is the four-digit code
  to give the driver at handover (it is also sent by SMS). Status `RETURNED` means the receiver was not available
  and the goods came back.
- **Messages** (task L21): `GET /booking/orders/:id/messages?lang=` and `POST /booking/orders/:id/messages
  {preset}` with presets `COMING`, `WAIT_FEW_MIN`, `USE_MAIN_GATE`, `USE_SIDE_GATE`, `CALL_IN_APP`, `READY`, while the
  trip is live (`409 TRIP_NOT_LIVE`). The consignee uses `GET`/`POST /public/track/:token/messages` from the tracking
  link (10 per 10 minutes) while the goods are on the way or held. The tracking link's `returned: true` means the
  goods went back to the sender.
- **Change the drop** (task L21, same-city bookings): `POST /booking/orders/:id/drop-change {dropName, dropAddress,
  dropPincode?, dropLat?, dropLng?, consigneePhone?}` answers the new price and lines with `expiresAt`
  (`dropChangeMinutes`, 10). `POST /booking/orders/:id/drop-change/:changeId/accept` applies it and tells the
  driver. Refusals: `422 SAME_CITY_ONLY`, `409 DROP_LOCKED` (goods delivered or past the drop), `409
  CARRIER_TRIP`, `409 CASH_COLLECTED`, `422 DROP_LOCATION_REQUIRED` (the drop had map coordinates, so the new one
  needs them), `422 OTHER_CITY`, `409 DROP_CHANGE_CLOSED` / `DROP_CHANGE_EXPIRED` / `DROP_CHANGE_STALE`,
  `422 PREPAID_DROP_LOCKED` (paid online: call us).
- `GET /booking/orders/:id/receipt`: `kind: "INVOICE"` with the tax invoice once it is raised, otherwise
  `kind: "PROVISIONAL"` with what it will come to; both show `paidInCashPaise` and `paidOnlinePaise` (paid online,
  less refunds). A cancelled booking has none
  (`409 NO_RECEIPT`).

## Terms, fees and credits (task L22)

`GET /public/booking-terms?lang=en|hi|kn` (no sign-in; 60 a minute) is what the app shows before booking (PRD BKG-10
to BKG-12, FARE-5):

- `business`: `name`, `legalName`, `address`, `gstin`, `customerCare {phone, email}`, `grievanceOfficer {name, phone,
  email}` (null until set), from the `company` settings.
- `cancellation`: `{freeUntil: "ASSIGNED", graceMinutes, afterAssignedPaise, afterArrivedPaise, operatorCancelCredit:
  true}`. When the operator cancels a booking whose vehicle had set out, the customer gets the same amount as a
  credit (Consumer Protection (E-Commerce) Rules 2020, r.4(8)).
- `liability`: `{freightMultiple, carrierRiskOffered, carrierRiskRateBps}`; carrier's risk is offered only once a
  risk rate is set.
- `restrictedGoods`: `{version, items: [{code, name}], extraWords}`; the customer accepts `version` when booking.

Nothing is pre-selected for the customer: carrier's risk is off unless they choose it, and goods cover is not offered
(no insurer partner yet). `GET /booking/me` carries `account.balancePaise`: fees owed (positive) or credit (negative)
from cancellations, settled on the next booking. The release record against the Dark Patterns Guidelines is
`docs/DARK_PATTERNS.md`.

## Help and claims (PRD CTL-6, SAF-6; task L23)

A complaint or request is a ticket. It is acknowledged within 48 hours and resolved within 30 days of receipt
(Consumer Protection (E-Commerce) Rules 2020, r.4(5)); the install may set shorter clocks (settings `helpdesk`), never
longer. The customer is told by message when it is received, acknowledged, answered and resolved.

- `POST /booking/tickets {category, orderId?, subject?, description, fileIds?, claimedRupees?}` (10 a day). Categories:
  `FARE_DISPUTE`, `DAMAGE`, `LOSS`, `DRIVER_CONDUCT`, `LOST_ITEM`, `DELAY` (each names the booking: `422
  ORDER_REQUIRED`) and `OTHER`. Attach your own uploads (`POST /booking/files`, multipart `file`: JPEG, PNG, WebP or
  PDF up to 8 MB, 30 a day; `422 BAD_FILE` for anyone else's). `DAMAGE` and `LOSS`
  are claims and need `claimedRupees` (up to ₹2 crore; `422 CLAIM_AMOUNT_REQUIRED`; other categories `422
  NOT_A_CLAIM`), once the goods were picked up (`422 NOTHING_CARRIED`), within `helpdesk.claimDays` (30) of delivery
  or return (`422 CLAIM_WINDOW_CLOSED`; goods never delivered can be claimed at any time), one open claim per booking
  (`409 CLAIM_EXISTS`, also for two submits at once; a new one after a rejection is fine).
  Answers the ticket: `{id, ticketNo, category, channel, subject, status, order, ackDueAt, resolveDueAt, acknowledgedAt,
  resolvedAt, resolution, closedAt, overdue: "ACK" | "RESOLVE" | null, claim, messages: [{side, body, fileIds, at}]}`.
  `claim` is `{status, claimedPaise, capPaise, declaredValueRupees, carrierRisk, approvedPaise, decisionNote, decidedAt,
  settledAt, paidMode}`: the cap is the one fixed on the booking (BKG-12).
- `GET /booking/tickets/:id/files/:fileId` opens a file on your ticket (yours or one staff sent you).
- `GET /booking/tickets?status=` lists yours with `grievanceOfficer` (where to go if the desk does not resolve it);
  `GET /booking/tickets/:id` shows one, also with `grievanceOfficer`.
- `POST /booking/tickets/:id/messages {body, fileIds?}` adds to an open ticket (`409 TICKET_RESOLVED`, `409
  TICKET_CLOSED`).
- `POST /booking/tickets/:id/reopen {body}`: not satisfied with the resolution, within `helpdesk.reopenDays` (14) of it
  (`409 REOPEN_CLOSED`, `409 NOT_RESOLVED`); the resolve clock keeps its date. `POST /booking/tickets/:id/close`
  confirms a resolved ticket.
- `GET /booking/tickets/:id/certificate`: for a claim, a certificate of facts for your own insurer: the booking, the
  trip and its LR number, what the receiver noted at delivery, the photos on record (`trip.photosOnRecord`) and the
  ones you sent (`customerPhotos`), the declared value and liability, and the decision so far.

## Paying online (PRD PAY-2, PAY-3; task L16)

A booking made with `paymentMode: "ONLINE"` waits for its payment: `paymentStatus: "AWAITING"` until paid, and it is
cancelled if not paid by `payBy` (`payments.payWithinMinutes` after booking, 15 by default). It is not given a vehicle
until paid.

- `POST /booking/orders/:id/payment` opens the payment for the price shown, tax included:
  `{id, status, amountPaise, method, paidAt, checkout, refunds}`. `checkout` is `{kind: "REDIRECT", url}`: send the
  customer there; the aggregator sends them back to the booking. Asked again within 10 minutes, it returns the same
  attempt. Refusals: `409 NOT_ONLINE` (a cash booking), `409 ALREADY_PAID`, `409 PAYMENT_CLOSED` (cancelled, or
  `payBy` passed: book again), `409 ONLINE_PAYMENT_OFF`, `502 PAYMENT_UNAVAILABLE` (try again in a minute).
- `GET /booking/orders/:id/payments`: the attempts, newest first, each with its `refunds: [{amountPaise, status
  (PENDING, PROCESSED or FAILED), createdAt, processedAt}]`. The aggregator tells the platform a few seconds after
  the customer pays, so poll this while the booking is `AWAITING`.
- A cancelled booking paid online is refunded in full through the aggregator. How it works for the operator:
  `docs/PAYMENTS.md`.

## Cash (PRD PAY-1)

Cash orders come from the booking app, and staff can mark a console order `paymentMode: "CASH"`.

| Call | Who | What |
|---|---|---|
| `GET /trips/:id/cash` | the trip's driver or supplier, staff | `{paymentMode, toCollectPaise, collection}`: the invoice amount, tax included. |
| `POST /trips/:id/cash` `{amountPaise}` | the trip's driver, staff | Records the cash, once, from loading until the POD is verified and before the invoice. No more than is due. |
| `GET /cash/me` | a driver | Cash held, the limit, open collections, recent deposits. |
| `GET /cash/drivers`, `GET /cash/drivers/:id` | admin, operations, finance | Drivers holding cash, most first; one driver's position. |
| `POST /cash/deposits` `{driverId, amountPaise, mode, reference?}` | admin, finance | Cash handed over (`CASH`, `BANK` or `UPI`), applied to the oldest collections; never more than is held. |

The driver owes the cash to the operator (ledger account `DRIVER_CASH`). When the trip's settlement is approved, the
cash still held from that trip is taken off the payment, up to what is left to pay; the rest stays with the driver
until deposited. The invoice of a trip whose cash covers it is raised as paid; a part-cash invoice takes only the
rest when it is paid. A driver holding at least `cash.driverCashLimitPaise` (₹10,000 by default) gets no new cash
orders (`422 CASH_LIMIT`) until they deposit.

## Branding (PRD BKG-7; task L10)

- `GET /public/branding` (no sign-in): `{name, primaryColor, logoPath, carePhone, careEmail, bookingEnabled}`. The
  name is `branding.appName`, else the company's name; the colour is `#rrggbb`; `logoPath` is
  `/public/branding/logo` or `null`.
- `GET /public/branding/logo` serves the logo with its image type, `nosniff` and a five-minute cache; `404 NOT_FOUND`
  when none is set or its file is gone.
- Admin only: `PUT /settings/branding {"value": {"appName", "primaryColor"}}` and `PUT /branding/logo {fileId | null}`.
  The file must be a PNG, JPEG or WebP image the admin uploaded on its own (`POST /files`); a file of a trip, a
  document, a proof of delivery or a help ticket, or another user's upload, is refused with `409 FILE_IN_USE`, and
  the logo cannot later be attached to a ticket or a document.

## Live updates (PRD BKG-4; task L8)

Status changes of the account's orders and the position of their vehicle are pushed.

1. `POST /stream/tickets` with the customer token gives `{ticket, expiresInSec: 60}`, usable once.
2. Open `GET /api/v1/stream?ticket=<ticket>` as an event stream and wait for `ready`; then reload the bookings.

| Event | Data |
|---|---|
| `ready` | `{}`: reload now. |
| `trip` | `{orderId, status}`: one of the account's orders moved (`ASSIGNED`, `AT_PICKUP`, … `DELIVERED`, `CANCELLED`). |
| `position` | `{orderId, lat, lng, at}`: the vehicle's latest position, from an hour before pickup until delivery. |

On any end or error, close the stream and open a new one with a new ticket; streams end after 30 minutes and within a
minute of the login being removed. At most five per login. Every login of a company account sees that account's
orders.

The public tracking link has its own stream, with no sign-in: `GET /api/v1/stream/track/<token>` sends
`trip` `{status}` and `position` `{lat, lng, at}`, and ends when the link expires or the trip is cancelled. At most
ten at once per link. An automatic `EventSource` retry works here, since the link does not change.
