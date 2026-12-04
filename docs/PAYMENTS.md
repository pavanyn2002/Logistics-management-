# Online payments

PRD PAY-2 and PAY-3; task L16. A customer can pay a booking online through the payment aggregator the operator
chooses. The platform never holds the money: the aggregator collects it and tells the platform by webhook. Refunds go
back through the aggregator, and every night the platform checks the day before against the aggregator.

This build carries one adapter, the **test aggregator** (`mock`). It moves no money and is never offered in
production. A real aggregator's adapter (Razorpay, Cashfree, PayU or another) is added when the client chooses one and
has an account; it implements `src/payments/types.ts` and needs no change elsewhere.

## Switching it on

1. **Admin → Payment gateways**: set the gateway up with its settings and a **webhook secret** (needed to switch it
   on), then switch it on. Switching one on switches the others off. Credentials are stored encrypted and shown
   masked, so type them again each time you save.
2. In the aggregator's dashboard, point its webhook at `https://<install>/api/v1/payments/<code>/webhook` with the
   same secret.
3. **Admin → Settings → payments**: `onlineBooking: true`. `payWithinMinutes` (5 to 120, default 15) is how long a
   customer has to pay after booking.

The booking app offers "pay online" only when both are on (the quote's `paymentModes` then includes `ONLINE`). Cash to
the driver stays available.

### The test aggregator (`mock`)

Settings: `{}`, or `{"refuseRefunds": true}`, `{"failRefunds": true}` (takes the refund, answers failed) or
`{"unreachable": true}` to try failures. Its checkout is a page of the
booking app, `/book/test-pay/<ref>`, with **Pay** and **Fail** buttons. The page works only while `mock` is switched on
and the API is not in production. Its payments live in the API's memory, so a restart forgets them. Its refunds stay
"being processed" until a test sends their webhook (`MockPayments.finishRefund`); nothing finishes them on a demo
install.

## What happens to a booking paid online

| Step | What the platform does |
|---|---|
| Booked | The order is `paymentMode: ONLINE`, `paymentStatus: AWAITING`, with `payBy` = now + `payWithinMinutes`. It is not dispatched, offered to drivers or agencies, assigned or handed to a carrier until paid (`409 AWAITING_PAYMENT`). Its drop cannot be changed in the app (`422 PREPAID_DROP_LOCKED`). Only the booking app takes online orders: the console and the API channel take credit or cash. |
| Paying | `POST /booking/orders/:id/payment` opens a payment for the price shown, tax included, and returns its checkout; the aggregator is told when the booking stops waiting (`payBy`). Asked again within 10 minutes for the same amount, it returns the same attempt, so a double tap makes one payment. |
| Paid | The aggregator's webhook (signature checked, each event stored once) marks the payment `PAID` and the order `PAID`. Ledger: Dr `PAYMENT_GATEWAY`, Cr `CUSTOMER_RECEIVABLE`. |
| Failed | The payment is `FAILED`; the customer can pay again while `payBy` has not passed. |
| Not paid in time | Every minute, a booking past `payBy` is cancelled. Cancelling a booking, for any reason, expires its open attempts. A payment arriving after that is refunded at once. |
| Paid twice, or a wrong amount | A second payment is refunded at once. An amount that differs from the attempt is not applied; a `PAYMENT_AMOUNT_MISMATCH` alert asks finance to look in the aggregator's dashboard. Such a payment is not paid here, so it cannot be refunded from the platform: refund it in the aggregator's dashboard (the next reconciliation then lists that refund as made outside the platform). |
| Cancelled | Everything paid and not yet refunded goes back in full, recorded with the cancellation. A cancellation fee is carried to the next booking, as for cash. |
| Delivered | No cash is collected. The invoice counts what was paid online, less refunds, like cash the driver collected: fully paid, it is raised `PAID`; otherwise only the rest is due when it is marked paid. Paid more than the invoice (the price was lowered after paying) raises an `ORDER_OVERPAID` alert: refund the difference from the order. |

## Refunds

- **Who:** admin and finance, from the order's page (Online payment → Refund), or `POST /payments/:id/refunds
  {amountPaise, reason}`. At most what is left of the payment (`422 REFUND_TOO_LARGE` with `details.leftPaise`).
- **Order:** the refund is recorded first, under a lock on the payment, so two refunds can never add up to more than
  was paid. Then it goes to the aggregator, with the refund's own id as the reference, so sending it again can never
  refund twice.
- **States:** `PENDING` until the aggregator's webhook says `PROCESSED` (the ledger then reverses: Dr
  `CUSTOMER_RECEIVABLE`, Cr `PAYMENT_GATEWAY`) or `FAILED`. A refusal, or the aggregator answering that it failed,
  leaves it `FAILED` with the reason and raises a `REFUND_FAILED` alert; a failed refund gave nothing back, so the
  amount can be refunded again.
- **Not confirmed:** when the aggregator cannot be reached or its answer is lost, the refund may have gone through, so
  it stays `PENDING` ("Not confirmed yet") and still counts against the payment. It is sent again every minute, with
  the same reference, for a day; then a `REFUND_UNCONFIRMED` alert asks finance to check the aggregator's dashboard
  before refunding again. Refunds recorded but never sent (a restart at the wrong moment) are sent the same way.
- **A refund after delivery:** refunded before the invoice is raised, that much stays due on the invoice. Refunded
  after an invoice raised `PAID`, the refund leaves the customer's account owing that much with no invoice to mark
  paid: there is no credit note yet (known gap).

## Reconciliation

Every night at 04:30 India time, the platform asks the aggregator about every payment started the day before, every
refund made that day, every refund still pending from any day, and payments still open from the three days before. Finance can check any day by hand (Finance → Online payments → Check this day, or `POST
/payment-reconciliations {day: "YYYY-MM-DD"}`). Each run is kept with what it found:

| Found | Fixed by the platform? |
|---|---|
| Paid at the aggregator, not recorded here (a lost webhook) | Yes, when the amount matches |
| A refund finished at the aggregator, still pending here | Yes |
| The aggregator holds a different amount | No: look into it |
| Recorded as paid here, not paid at the aggregator | No: look into it |
| Refunds differ (for example one made in the aggregator's dashboard) | No: look into it |

A payment the aggregator could not be asked about is listed in the run's `error`.

## API

| Call | Who | What |
|---|---|---|
| `GET /payment-gateways` | admin, finance | Each adapter, set up or not, with its settings masked. |
| `PUT /payment-gateways/:code {name?, enabled, config, webhookSecret?}` | admin | `400 WEBHOOK_SECRET_REQUIRED`, `400 BAD_GATEWAY_CONFIG`, `400 MASKED_VALUE`. |
| `GET /payments?status=&refunds=PENDING\|FAILED&page=` | admin, finance, operations | Payments with their order and refunds, newest first. |
| `GET /orders/:id/payments` | admin, finance, operations | An order's payments with refunds and the aggregator's events. |
| `POST /payments/:id/refunds` | admin, finance | See Refunds. |
| `GET /payment-reconciliations`, `POST /payment-reconciliations {day}` | admin, finance | The last 60 runs; check a day. |
| `POST /payments/:code/webhook` | the aggregator (signed) | `401 BAD_SIGNATURE` for an unknown or unsigned gateway alike; a gateway switched off is still heard. `400 BAD_EVENT`; `503 TRY_AGAIN` for a refund's notice that arrived before the refund was recorded. |
| `POST /payments/test-checkout/:ref {outcome: PAID\|FAILED}` | the test checkout page | `404` in production or while `mock` is off. |

The customer's side is in `docs/BOOKING_API.md` (Paying online).
