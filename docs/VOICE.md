# Masked calling

A trip's driver and its customer or consignee can call each other without either learning the other's number: both
phones show the install's **virtual number**, rented from a voice provider (PRD CTL-5, task L15b). Calls work only
while the trip is in progress, every call is logged (who, when, how long), and nothing is recorded unless the client
switches recording on, in which case callers hear a notice first.

## 1. Providers

| Code | What | Use |
|---|---|---|
| `mock` | Test provider: keeps the calls it was asked to bridge in memory | Tests and demos. **Refused in production** (`403 TEST_PROVIDER`). |
| `webhook` | Generic HTTPS voice gateway (§3) | Production, in front of Exotel, Knowlarity, Plivo or similar. |

```
PUT /api/v1/voice/providers/webhook          (admin)
{
  "enabled": true,
  "config": { "url": "https://voice-adapter.internal.example/bridge", "token": "a-long-random-token", "virtualNumber": "08047112233" },
  "webhookSecret": "the-secret-your-adapter-signs-callbacks-with"
}
```

Switching one provider on switches the others off. The token is stored encrypted and shown masked; the address is
shown without its query string. Setting a provider up is in the audit log.

## 2. When a call goes through

Calls are possible from assignment until the goods are unloaded (`ASSIGNED`, `AT_PICKUP`, `LOADED`, `IN_TRANSIT`,
`AT_DROP`, `UNLOADED`); after that, and for cancelled trips, the numbers are no longer connected. A trip run by a
carrier has no driver of ours to call.

**From an app (bridge).** The provider rings the caller first, then connects the other side.

| Route | Who | Calls |
|---|---|---|
| `POST /api/v1/trips/{id}/calls` `{"to": "CUSTOMER" \| "CONSIGNEE"}` | The trip's own driver | The customer or the consignee |
| `POST /api/v1/booking/orders/{id}/call` | A booking customer, for their own order | The driver of the order's trip in progress |

The answer is `{"callId", "status": "REQUESTED", "callerId": "<virtual number>"}`: "you will get a call from this
number". It never contains the other side's number. 20 calls an hour a login. A booking login is checked as it is
now (a deactivated or moved login stops at once, and only while booking is open). Errors: `409 TRIP_NOT_LIVE`,
`409 NO_NUMBER` (the other side has no mobile number), `409 NO_CALLER_NUMBER`, `503 VOICE_NOT_SET_UP`,
`502 CALL_FAILED` (the provider refused or was not reached; the call is logged as failed).

**Dialling the virtual number (inbound).** The consignee finds the number on the tracking page (`callNumber`, shown
only while the trip is in progress) and can call from their own phone. The provider asks the platform whom to connect:

- the trip's driver reaches the customer until the goods are loaded, then the consignee (or the customer if there is
  no consignee number);
- the consignee, the customer (its phone, or any of its active booking logins' phones) reaches the driver;
- a number on several live trips reaches the one most recently updated on which the other side can be reached
  (trips run by a carrier have no driver of ours and are skipped);
- anyone else hears "This number connects calls for trips in progress only" and is logged as `REFUSED`, and so does
  a number that has called 30 times in the last hour.

A booking individual's own phone is also their account's phone, so it keeps reaching the driver of their live
trips after that login is deactivated.

## 3. The gateway contract

**Bridge** (the platform calls your adapter):

```
POST <url>
Authorization: Bearer <token>
{"action": "bridge", "reference": "<call id>", "from": "919845012345", "to": "919900011122",
 "callerId": "08047112233", "record": false, "maxSeconds": 900, "announce": null | "<notice to play to both sides first>"}
```

Answer `2xx`, optionally `{"id": "<your call id>"}` for status reports (otherwise `webhook:<reference>`). Anything
else fails the call.

**Inbound** (your adapter asks the platform), signed with HMAC-SHA256 of the raw body in `X-Webhook-Signature`:

```
POST /api/v1/voice/webhook/connect
{"callId": "<your call id>", "from": "+919845012345"}

→ 200 {"connect": "919900011122" | null, "callerId": "08047112233", "record": false, "maxSeconds": 900, "announce": null | "<text to speak first>"}
```

Connect with `callerId` as the number the callee sees: **never pass the caller's own number through**, as many
providers do by default. `connect: null` means play `announce` and hang up. Asking again about the same `callId`
from the same number gets the same answer; from another number it is refused.

**Status** (your adapter tells the platform), signed the same way:

```
POST /api/v1/voice/webhook/webhook
{"reports": [{"id": "<your call id>", "reference": "<our call id, for bridged calls>", "status": "ringing" | "answered" | "in-progress" | "completed" | "no-answer" | "busy" | "failed" | "canceled",
              "durationSec": 74, "recordingUrl": "https://…"}]}
```

Status moves forward only (`REQUESTED` → `RINGING` → `IN_PROGRESS` → a final status), and a final status stays; a
later report can still fill in a missing length or recording. Echo `reference` (the bridge request's) so a report
that arrives before your bridge answer still matches. A call counts as answered when it is in progress, or
completed with a length above zero. A recording link is kept only for a call made while recording was on, and only
an `https` one. Unknown, switched-off
or wrongly signed providers all get `401 BAD_SIGNATURE`; an unreadable body gets `400 BAD_EVENT`.

## 4. The log and settings

`GET /api/v1/calls?tripId=&status=` (admin, operations): direction, who called whom (driver, customer, consignee),
masked numbers, status, length, whether there is a recording (the link is for admins only). Rows older than
`retentionDays` are deleted hourly; recordings kept at the provider are deleted there, under the provider's own
retention setting.

| Setting (Admin → Settings → voice) | Default | Meaning |
|---|---|---|
| `recording` | false | Ask the provider to record. Switch on only with notice to drivers and customers (terms, and the spoken notice the platform adds) and a lawful basis (`docs/COMPLIANCE.md`). |
| `maxCallMinutes` | 15 | Longest call (1–60). |
| `retentionDays` | 180 | How long the call log keeps a call (7–3650). |

The apps' call buttons come with L10 (customer), L11 (console) and L12 (driver).
