# dsh-web-push

Native notifications for your DeepSeek Harness home-screen web app, delivered when the agent needs
your approval — no third-party app, no notification service subscription. Push goes straight to the
browser's push service (Apple Push Service on iOS, FCM on Android), signed and encrypted according
to Web Push: VAPID signature (RFC 8292) and `aes128gcm` payload encryption (RFC 8291).

Works well together with [dsh-phone-bridge](https://github.com/mskproger/dsh-phone-bridge): the
bridge gives the phone the Harness, this plugin lets the phone tell you when the Harness is waiting.

Russian version: [README.ru.md](README.ru.md).

## How it works

1. The plugin registers four routes on the Harness web server: `/sw.js` (service worker),
   `/push-boot.js` (bootstrap script), `/push/vapid` (public key) and `/push/subscribe`
   (subscription intake).
2. `<script src="/push-boot.js" defer>` is injected into the page head. The script registers the
   service worker and, **only in standalone mode** (installed on the home screen), shows a
   "🔔 Enable notifications" button. In a normal browser tab iOS gives no push permission, so the
   button is deliberately hidden there.
3. On tap, iOS asks for permission, the page calls `PushManager.subscribe()` with the VAPID key and
   posts the subscription to `/push/subscribe`. The subscription is checked with
   `ctx.connection.requestRejection`: without an authorized session it is rejected.
4. On the `approval/request` event the plugin encrypts the notification and sends it to every saved
   subscription. The service worker shows it; tapping it focuses or opens the Harness.

VAPID keys and subscriptions live in `$DSH_HOME/push/` (`vapid.json`, `subscriptions.json`).

## Requirements

- iOS/iPadOS 16.4+ with the web app added to the home screen **from Safari**
  (Share → Add to Home Screen). Inside a `WKWebView` wrapper `PushManager` is unavailable and no
  notification will arrive. Android Chrome/Firefox installed as a PWA work as well.
- HTTPS with a certificate the browser trusts.
- The Harness must be running: the notification is produced inside it.
- A web-surface DSH profile (`desktop` or `web`) so the `webServer` service exists.

## Install

### Desktop app

1. Clone this repository:

   ```sh
   git clone https://github.com/mskproger/dsh-web-push.git
   ```

2. Open **Plugins → Add plugin** and point it at the cloned directory.
3. Enable the bundle, then restart the app once so the routes are registered.
4. Open your Harness on the phone from the home screen and tap "🔔 Enable notifications".

### CLI profile

```sh
dsh plugin --profile web add github:mskproger/dsh-web-push
```

The command installs the package and appends it to `dsh.profile.bundles`; restart the profile
afterwards. If you install with your own package manager instead, add `dsh-web-push` to
`dsh.profile.bundles` yourself.

Installing on a DSH prerelease may report an incompatibility because of `engines.dsh`; grant a
version exemption in the plugin manager, or drop the `engines.dsh` field from `package.json`.

## Configure

Override the defaults in your profile's `cordis.patch.yml`; a matching entry replaces the whole
`config` object, so repeat the fields you want to keep:

```yaml
- id: web-push
  name: dsh-web-push
  config:
    stateDirectory: ''
    clickUrl: https://dsh.example.com/
    subject: mailto:you@example.com
    welcomePush: true
```

| Field | Purpose |
|---|---|
| `stateDirectory` | Where to write keys and subscriptions. Empty — `$DSH_HOME/push`. |
| `clickUrl` | What a notification tap should open. Empty — the current app address. |
| `subject` | VAPID publisher contact (`mailto:` or `https:`). Set your own address; push services may use it to contact you about a misbehaving sender. |
| `welcomePush` | Send a test notification on the first subscription. |

The button and the icon: notifications use the PWA icons that the DSH web server already serves
(`/icon-192.png`), so nothing extra to supply.

## Check it

1. Verify the routes respond (from the machine running the Harness, with a valid session or via the
   bridge link):

   ```sh
   curl -s -o /dev/null -w '%{http_code} %{content_type}\n' https://dsh.example.com/sw.js
   curl -s https://dsh.example.com/push/vapid
   ```

   Expect `200 application/javascript` and `{"key":"…"}`.

2. Open the app from the home screen, tap the button, allow notifications. With `welcomePush: true`
   a confirmation notification arrives immediately.
3. The subscription appears in `$DSH_HOME/push/subscriptions.json`.
4. Ask the agent to run something that requires approval and see the notification.

If the button never appears, the page is not in standalone mode: open it from the home-screen icon,
not from a Safari tab.

## Privacy

- The notification text is encrypted end-to-end between this plugin and your browser. The push
  service (Apple, Google, Mozilla) sees only the endpoint and the ciphertext.
- Subscriptions are stored locally, never sent anywhere except to their own push endpoint.
- `/push/subscribe` accepts a subscription only from an authorized DSH session; an anonymous POST is
  answered with the connection's rejection status.
- The service keeps up to 10 subscriptions and drops the oldest; expired endpoints (HTTP 404/410)
  are removed automatically.

## Limitations

- A notification is shown by the service worker; if the OS evicted the web app, delivery still
  happens, but the app opens only when you tap the notification.
- With an approval policy set to "never ask", no `approval/request` event is emitted and no
  notification is sent.
- Subscriptions are bound to the origin: changing the domain means subscribing again.
- This plugin only observes the approval request — it never approves or denies it.

## Updating

The plugin manager refuses to install a package that is already present (`already-installed`), so an
update is an explicit pair — remove, then install:

```sh
dsh plugin --profile web remove dsh-web-push
dsh plugin --profile web add github:mskproger/dsh-web-push
```

In the Desktop app use **Plugins → Remove**, then **Add plugin** with the same git reference.
State the plugin keeps — the VAPID keys and the existing subscriptions in `$DSH_HOME/push/` —
survives, so phones do not need to subscribe again.

## Protecting secrets

The repository is meant to stay impersonal. Domain names, LAN addresses and tokens belong in your
profile's `cordis.patch.yml`, which is never versioned here.

A pre-commit hook is included. Enable it once per clone and teach it your own patterns:

```sh
git config core.hooksPath .githooks
printf '%s\n' 'my-domain\.ru|10\.0\.0\.' > "$(git rev-parse --git-dir)/secret-patterns"
```

The hook blocks a commit when staged lines match a generic secret shape (`ghp_…`, `sk-or-v1-…`,
`BEGIN … PRIVATE KEY`) or one of your local patterns. `.git/secret-patterns` never leaves your
machine.

## License

MIT — see [LICENSE](LICENSE).
