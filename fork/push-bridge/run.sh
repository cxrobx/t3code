#!/usr/bin/env bash
# Start the CX Code push bridge with its secrets from the Keychain. The LaunchAgent runs this; run it
# by hand from a GUI session (a Herdr pane) to watch the logs. See README.md.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="/opt/homebrew/opt/node@24/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin"
cd "$REPO/infra/relay"
exec secret run \
  -k CXCODE_APNS_KEY -k CXCODE_APNS_KEY_ID \
  -k CXCODE_T3_READ_TOKEN -k CXCODE_PUSH_BRIDGE_TOKEN \
  -- node src/fork/pushBridge/main.ts
