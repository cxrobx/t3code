"""Fail when the resolved Expo config would ship upstream's identity or OTA updates."""

import json
import os
import sys

config = json.load(open(sys.argv[1]))
text = json.dumps(config)
problems = []
if config.get("ios", {}).get("bundleIdentifier") != os.environ["CXFORK_IOS_BUNDLE_ID"]:
    problems.append("bundle ID is not the fork's")
if "com.t3tools" in text:
    problems.append(
        "upstream identifiers remain (a new extension or entitlement? extend apps/mobile/fork.config.ts)"
    )
if config.get("updates", {}).get("enabled") is not False:
    problems.append("OTA updates are on and would replace the fork's JavaScript")
print("config canary:", "; ".join(problems) or "ok")
sys.exit(1 if problems else 0)
