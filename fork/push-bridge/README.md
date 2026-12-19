# CX Code push bridge

Push notifications and Live Activities for CX Code, from the Mac mini. The official app gets them
from T3's relay, which only signs for `com.t3tools.t3code`; this bridge does the same job for
`app.cxcode` with no cloud services.

## How it works

The bridge is a read-only client of the official T3 server on the mini (`127.0.0.1:3773`). It holds
a session limited to `orchestration:read`, subscribes to the thread shell over the server's
WebSocket, and works out each thread's state with the server's own rules
(`projectThreadAwarenessV2`, the same publish rules as `AgentAwarenessRelay`: unchanged states
skipped, completions confirmed for 5 seconds, a wait keeps its first time, working threads renewed
every 4 minutes). It then builds the relay's aggregate, alerts and APNs payloads with the relay's
code (`infra/relay/src/agentActivity`) and sends them to APNs over HTTP/2.

The server needs no change. Its own relay link (T3 Connect for the official app) is untouched.

The app talks to the bridge where it would talk to the relay: device registration, the Live
Activity push token and the activity snapshot (`apps/mobile/src/fork/pushBridge.ts`). The phone
reaches the bridge through Tailscale Serve, with a bearer token baked into the build.

Source: `infra/relay/src/fork/pushBridge/`. State (registered devices, current rows) is in
`~/Library/Application Support/cxcode-push/state.json`.

## Secrets (Keychain names)

| Name                       | What                                                               |
| -------------------------- | ------------------------------------------------------------------ |
| `CXCODE_APNS_KEY`          | The APNs .p8 key, base64-encoded or PEM                            |
| `CXCODE_APNS_KEY_ID`       | Its key ID                                                         |
| `CXCODE_T3_READ_TOKEN`     | A T3 server session with only `orchestration:read`                 |
| `CXCODE_PUSH_BRIDGE_TOKEN` | The bearer token the app sends (32+ characters); baked into builds |

Issue the two tokens from a GUI session (a Herdr pane), never printing them:

```sh
~/.t3/runtime/versions/0.1.16/t3 auth session issue --scope orchestration:read \
  --label "CX Code push bridge" --ttl 365d --token-only | secret set CXCODE_T3_READ_TOKEN
openssl rand -hex 32 | secret set CXCODE_PUSH_BRIDGE_TOKEN
```

Use the service's own `t3` binary (the version in `~/.t3/runtime/versions` that the service runs),
not an older one on PATH. Rotating the bridge token means a rebuild of the app.

## Running it

```sh
cp fork/push-bridge/com.cx.cxcode-push.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.cx.cxcode-push.plist
tailscale serve --bg --https=8797 8797
```

Add `8797` to `~/.config/dev-reaper/keep.conf`. Logs go to `~/Library/Logs/cxcode-push.log`;
`curl -s http://127.0.0.1:8797/healthz` shows whether the T3 stream is connected and how many devices
are registered. Restart after a `sync.sh` merge so it runs the new code:
`launchctl kickstart -k gui/$(id -u)/com.cx.cxcode-push`.

Settings, all optional, as environment variables in the plist:

| Variable                  | Default                                                      |
| ------------------------- | ------------------------------------------------------------ |
| `CXCODE_APNS_ENVIRONMENT` | `sandbox` (development-signed builds); `production`          |
| `CXCODE_PUSH_PORT`        | `8797`, on 127.0.0.1 only                                    |
| `CXCODE_T3_URL`           | `http://127.0.0.1:3773`                                      |
| `CXCODE_APNS_TEAM_ID`     | `CCYV5HQZCM`                                                 |
| `CXCODE_APNS_BUNDLE_ID`   | `app.cxcode` (Live Activities add `.push-type.liveactivity`) |
| `CXCODE_PUSH_STATE_FILE`  | `~/Library/Application Support/cxcode-push/state.json`       |

## Differences from the official app

- iOS only: no Android (FCM) delivery.
- A completion that happened while the bridge was down is not announced when it comes back.
- The Live Activity is not a list of running work. It shows threads waiting for an answer, threads that
  failed and threads that finished in the last 8 hours and haven't been opened, and it ends when none are
  left. Settings → Notifications → Show finished threads (per device) leaves the finished ones off. The bridge starts it by push (`attributes-type: LiveActivityAttributes`). A card that iOS started
  but whose update token never came back blocks another start for 30 minutes; opening the app sends the
  token. A card swiped away comes back only for something new.
- Approval and question alerts carry the request itself (`cxAnswer` and a category), so the app can answer
  from the notification. The bridge stays read-only: it reads the thread's pending request over HTTP and
  the app sends the answer. Approve is offered only when the alert shows the whole command. The command
  or question text passes through Apple's push service and shows on the Lock Screen.
- One user: every registered device sees every thread on the mini's server.
- The bridge token is in the app bundle, so anyone holding the installed app could register a
  device. Reaching the bridge also needs the tailnet.
