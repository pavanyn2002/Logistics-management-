# Messaging: SMS, WhatsApp and push

The API sends text messages (SMS, or WhatsApp where allowed) through one **messaging provider** per install, and
browser **push notifications** to logins that have allowed them. Every message is a row in the message log, so staff
can see what was sent, what failed and why (PRD CTL-3, task L15).

## 1. Providers

| Code | What | Channels | Use |
|---|---|---|---|
| `mock` | Test provider: keeps messages in memory, signs delivery reports with the account's callback secret | SMS, WhatsApp | Tests and demos. **Refused in production** (`403 TEST_PROVIDER`) and hidden from the provider list there. |
| `webhook` | Generic HTTPS gateway: POSTs each message to an address you control | SMS by default; WhatsApp if you list it | Production, behind a small adapter for your SMS / WhatsApp vendor. |

Adapters for named vendors (MSG91, Gupshup, the WhatsApp Cloud API) come as their own tasks once the client has an
account; until then the webhook gateway carries everything.

Set one up as an admin:

```
PUT /api/v1/messaging/providers/webhook
{
  "enabled": true,
  "config": {
    "url": "https://sms-adapter.internal.example/send",
    "token": "a-long-random-token-for-the-adapter",
    "channels": ["SMS", "WHATSAPP"],
    "senderId": "TRNSPT",
    "templates": { "LOGIN_CODE": { "dlt": "1107161234567890" }, "TRIP_ASSIGNED": { "dlt": "…", "whatsapp": "trip_assigned_v1" } }
  },
  "webhookSecret": "the-secret-your-adapter-signs-reports-with"
}
```

- `url` must be `https://` (plain `http://` only for `localhost` / `127.0.0.1`, for an adapter on the same machine).
- `token` is at least 16 characters; it is stored encrypted and shown masked (`…5678`) in `GET messaging/providers`.
- `templates` maps a message kind to whatever ids your vendor needs (the DLT template id, the WhatsApp template
  name); the gateway passes the entry through untouched.
- Switching one provider on switches the others off. An install with no enabled provider falls back to the
  `NOTIFY_WEBHOOK_URL` / `NOTIFY_WEBHOOK_TOKEN` environment variables (SMS only, the original set-up), and with
  neither, production records each message as failed with "No messaging provider is set up" and logs an error.

## 2. The gateway contract

```
POST <url>
Authorization: Bearer <token>
Content-Type: application/json

{
  "reference": "6f1c…",            // the message id; use it to de-duplicate
  "channel": "SMS",                 // or "WHATSAPP"
  "to": "919876543210",             // country code + 10 digits
  "kind": "LOGIN_CODE",
  "text": "123456 is your login code. It is valid for 5 minutes. Do not share it.",
  "message": "…",                   // the same as text (the original contract's field name)
  "params": { "code": "123456" },   // the template's variables, for vendors that fill templates themselves
  "template": { "dlt": "1107161234567890" },
  "senderId": "TRNSPT"
}
```

Answer `2xx`, optionally with `{"id": "<your id>"}` so delivery reports can refer to it (otherwise the id is
`webhook:<reference>`; give each message its own id, as a repeated one cannot be matched to reports). `4xx` (other than 408 and 429) means "never going to work": the message fails at once (and a
WhatsApp message falls back to SMS). `5xx`, 408, 429, a timeout (8 s) or a network error is tried again.

**Change from the original contract:** `to` now carries the country code (`91…`) and the text is in `text` as well
as `message`. An adapter written for the original `{to, message}` body needs to accept the 12-digit number.

### Delivery reports

```
POST /api/v1/messaging/webhook/webhook          (the second "webhook" is the provider code)
X-Webhook-Signature: <hex HMAC-SHA256 of the raw body with the callback secret>

{"reports": [{"id": "<your id>", "status": "delivered" | "read" | "failed", "error": "optional"}]}
```

Status only moves forward: delivered after sent, read after sent or delivered, failed only after sent (a failure
report after a delivery report is ignored). A failed WhatsApp message falls back to SMS once. A report for an unknown
provider, a disabled one, a bad signature or the test provider in production all get the same `401 BAD_SIGNATURE`,
so the address tells an outsider nothing; an unreadable body gets `400 BAD_EVENT`. The answer is
`{"received": n, "applied": m}`. Send a report only after answering the send request: one that arrives before the
platform has your id is not matched (and is counted in `received` but not `applied`).

## 3. Message kinds

The English wording is what the client registers: on DLT for SMS (`docs/COMPLIANCE.md` §5) and with Meta for
WhatsApp. Variables are in braces. Hindi and Kannada come with L20.

| Kind | Sent to | Wording |
|---|---|---|
| `LOGIN_CODE` ★ | Partner signing in | {code} is your login code. It is valid for 5 minutes. Do not share it. |
| `BOOKING_CODE` ★ | Customer signing in to book | {code} is your booking code. It is valid for 5 minutes. Do not share it. |
| `DELIVERY_CODE` ★ | Consignee | Delivery code for {tripNo}: {code}. Share it with the driver only after you receive the goods. |
| `PARTNER_NUMBER` | A partner's number used on the booking sign-in | This number has a partner login, so it cannot sign in to book. Use another number. |
| `TRIP_ASSIGNED` | Driver (SMS and push) | Trip {tripNo}: {from} to {to}, vehicle {vehicle}. Report at {pickupName} by {reportBy}. |
| `IN_TRANSIT` | Consignee and customer (SMS); customer (push) | Consignment {consignment} from {from} is on its way in vehicle {vehicle}. Expected by {expectedBy}. Track: {trackUrl} |
| `DELIVERED` | Customer (SMS and push) | Delivered: order {orderNo} ({from} to {to}), consignment {consignment}. Proof of delivery is available in your account. |
| `DOCUMENT_EXPIRING` | Document holder | Reminder: {document} of {subject} expires in {days} day(s). Please renew it and share the new copy, or trips cannot be assigned. |
| `DOCUMENT_EXPIRED` | Document holder | Reminder: {document} of {subject} has expired. Please renew it and share the new copy, or trips cannot be assigned. |
| `SOS` | Control room number (company settings) | SOS from {who} ({phone}), vehicle {vehicle}, trip {tripNo}. {note}{where} |
| `NEW_OFFER` | Driver (push only) | New order: {from} to {to}, you earn {earning}. Open the app to accept. |

★ One-time codes: sent over SMS even when WhatsApp comes first, unless `codesOverWhatsapp` is on; they expire after
5 minutes and are never retried or resent after that (the person asks for a new code). The "Track:" part is left
out when no public address is set.

## 4. Retries, fallback and the log

- A message is written as `QUEUED` and sent at once. A failure worth retrying puts it back in the queue after
  `retryMinutes[attempt]` (default 1, 5, 15 minutes); after `maxAttempts` (default 3) it is `FAILED`. A worker in
  each API replica sends due messages every 15 seconds and frees any message stuck in `SENDING` for over 2 minutes
  (a replica that died mid-send).
- With `whatsappFirst` on and a provider that has WhatsApp, messages go by WhatsApp; a WhatsApp message that fails
  (at once, after its retries, or by a failure report) is sent once more by SMS.
- `GET /api/v1/messages` (admin, operations) lists messages, newest first, filtered by `status`, `channel`, `kind`,
  `phone`, `relatedType`/`relatedId` (`TRIP`, `DOCUMENT`, `OTP`). It shows the masked number (`******3210`), never
  the parameters, which can hold codes. Parameters are stored encrypted.
- `POST /api/v1/messages/{id}/retry` sends a failed message again (after fixing the provider, say). Not for push
  (`409 PUSH_NOT_RETRIED`), codes (`409 CODE_NOT_RESENT`), numbers that are not mobiles (`409 BAD_NUMBER`), a
  WhatsApp message already sent again by SMS (`409 FELL_BACK`: retry the SMS if that failed) or messages that have
  not failed (`409 NOT_FAILED`).
- A new one-time code drops any older code to the same number still waiting to be retried ("A newer code was
  sent"), so a stale code never arrives late. A message that cannot be read (provider settings or parameters sealed
  with another data key) fails at once rather than waiting; one freed after a crash more often than `maxAttempts`
  fails ("Tried too many times"); a push left mid-send is closed as failed.
- Setting a provider up is in the audit log, with its token and secret hidden. Staff see the gateway address without
  its query string (`https://…/send?…`), as it can carry a key.
- Messages older than `retentionDays` (default 90) are deleted by the worker.

## 5. Push notifications

Push reaches a login whose app is closed: a driver hears of a new offer or trip, a customer of their order's
progress. It needs a VAPID key pair in the environment:

```
npx web-push generate-vapid-keys
VAPID_PUBLIC_KEY=…
VAPID_PRIVATE_KEY=…
VAPID_SUBJECT=mailto:ops@yourcompany.in        # or https://…; the push services contact this address
```

Set both keys and the subject, or none (the API refuses to start with only some). Without them push is off and
`GET /push/key` answers `{"enabled": false}`.

| Route | Who | What |
|---|---|---|
| `GET /api/v1/push/key` | any login, customers included | `{publicKey, enabled}` for `PushManager.subscribe` |
| `POST /api/v1/me/push-subscriptions` | any login | Saves the browser's subscription `{endpoint, keys: {p256dh, auth}}`. Only the browser push services (Google, Mozilla, Microsoft, Apple) are accepted as endpoints (`400 BAD_PUSH_ENDPOINT`). At most 10 browsers a login; the oldest go. 20 an hour. |
| `DELETE /api/v1/me/push-subscriptions` | any login | `{endpoint}`; removes only the caller's own subscription. |
| `POST /api/v1/auth/logout` | — | Takes an optional `pushEndpoint` beside `refreshToken`: signing out on a shared browser also stops that browser getting the login's pushes. Apps should send it. |

A push is logged as a `PUSH` message to the login (not a phone). The audit log keeps neither endpoints nor keys.
A browser posting an endpoint another login holds takes it over (one browser, one login at a time). A browser the push service reports as gone
(404/410) is forgotten. Push is not retried. The web app's service worker and the "allow notifications" prompt come
with L10 (customer app) and L12 (driver app).

## 6. Settings (Admin → Settings → messaging)

| Setting | Default | Meaning |
|---|---|---|
| `whatsappFirst` | false | Send by WhatsApp when the provider has it (needs the person's WhatsApp opt-in, which the client collects). |
| `codesOverWhatsapp` | false | Also send one-time codes by WhatsApp (WhatsApp authentication templates). |
| `maxAttempts` | 3 | Tries before a message fails (1–10). |
| `retryMinutes` | [1, 5, 15] | Wait before each retry; 1 to 6 steps, each 1–1440 whole minutes. |
| `retentionDays` | 90 | How long the log keeps a message (7–3650). |
| `push` | true | Send push notifications (when VAPID keys are set). |
