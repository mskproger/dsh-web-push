# Web Push

Delivers native notifications to the home-screen web app when the agent needs approval.

## What you get

Notifications arrive through the browser's own push service (Apple Push Service on iOS, FCM on
Android) — no third-party app and no notification service. The payload is signed with VAPID and
encrypted with `aes128gcm` per Web Push (RFC 8291/8292).

The plugin registers `/sw.js`, `/push-boot.js`, `/push/vapid` and `/push/subscribe`, injects a small
bootstrap script into the page head, and offers an "Enable notifications" button **only in
standalone mode** — iOS grants push permission to home-screen apps, not to Safari tabs.

On `approval/request` the notification is sent to every saved subscription. Keys and subscriptions
live in `$DSH_HOME/push/`.

## Requirements

- iOS/iPadOS 16.4+ with the app added to the home screen from Safari, or an installed Android PWA.
- HTTPS with a trusted certificate.
- The Harness must be running: the notification is produced inside it.
- A web-surface profile (`desktop` or `web`) so the `webServer` service exists.

## Configuration

| Field | Purpose |
|---|---|
| `stateDirectory` | Where to write keys and subscriptions. Empty — `$DSH_HOME/push`. |
| `clickUrl` | What a notification tap opens. Empty — the current app address. |
| `subject` | VAPID publisher contact (`mailto:` or URL). Set your own. |
| `welcomePush` | Send a confirmation notification on the first subscription. |

## Verification

`/sw.js` must answer `200 application/javascript`, `/push/vapid` must answer `{"key":"…"}`. After
tapping the button on the home-screen app, the subscription appears in `subscriptions.json`.

## Limitations

- The plugin only observes an approval request; it never approves or denies it.
- With a "never ask" approval policy no event is emitted and no notification is sent.
- Subscriptions are bound to the origin: changing the domain requires subscribing again.
- If the OS evicted the web app, delivery still happens, but the app opens only on a notification
  tap.
