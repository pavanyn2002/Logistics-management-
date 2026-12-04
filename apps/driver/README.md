# Driver app (task L12)

The native Android app for platform drivers, built with Expo (SDK 58) and React Native. It lives outside the npm
workspaces: it has its own `package.json` and lock file, so the API and web installs never pull React Native.

What it does, against the install's API (`docs/DRIVER_API.md`):

- Sign in with the partner OTP in English, Hindi or Kannada; the app's language becomes the driver's (L20).
- Go online in a vehicle and share position in the background (a lasting notification on Android while online);
  the server's ping interval is followed, and being taken offline or a simulated position stops sharing.
- Offers: accept or decline, with the earning shown; they ring through push on their own channel.
- The trip: directions, arrivals with a fresh GPS fix, the sender's pickup code, loading, proof of delivery with
  photos and the receiver's code, receiver not available (return or hold), parking and tolls with the receipt,
  preset messages, emergency.
- No signal: loading, starting and unloading steps and preset messages wait on the phone and are sent in order when
  the connection is back (on opening the trip, every 15 seconds while some wait, and from the home screen); a step
  the office refuses is shown with the reason, with the later steps of that trip. A step that arrived although its
  answer was lost counts as sent. A new step queues behind those waiting; arrivals are never queued and wait for the
  queue, since the position must be fresh when the server sees it. A full queue drops its oldest message, never a step.
- The app opens with no signal (the user is kept on the phone); taken offline during a trip it goes online again;
  arrivals use the last known position when GPS does not answer within seconds; going offline mid-trip asks twice.
- Payouts with every deduction's reason, grievances to the dispute committee, the terms with acceptance, how
  orders and pay are decided, and deactivation notices with the appeal (L24).

## Develop

```bash
cd apps/driver
npm install
npm test            # jest-expo: the queue, trip steps, API client, presence, session, strings and the screens
npm run typecheck
EXPO_PUBLIC_API_URL=http://<laptop-ip>:3000/api/v1 npx expo start   # then open in a development build
```

Background location and push need a development build (`npx expo run:android`, JDK 21 and the Android SDK), not
Expo Go.

## Build for a client

Each client's install has its own API host. Before building, set `expo.extra.apiUrl` in `app.json` to
`https://<client host>/api/v1`, and for push give the build an Expo project (`expo.extra.eas.projectId`) linked to
the client's Firebase project. On the server, `NATIVE_PUSH=expo` (and `EXPO_ACCESS_TOKEN` if the project requires
it) turns native push on. Then `npx expo run:android --variant release`, or `eas build -p android`.
