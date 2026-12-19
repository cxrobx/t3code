#!/usr/bin/env bash
# Build the CX fork of the iOS app and install it on the iPhone Duo.
# Usage: fork/build-ios.sh [--no-install]
. "$(dirname "$0")/lib.sh"
# The push bridge's token is baked into the app, so read it from the Keychain for this build only.
# Run in a GUI session (a Herdr pane): an SSH session can't reach the Keychain.
if [ -n "${CXFORK_PUSH_BRIDGE_URL:-}" ] && [ -z "${CXFORK_PUSH_BRIDGE_TOKEN:-}" ]; then
  exec secret run -k CXFORK_PUSH_BRIDGE_TOKEN=CXCODE_PUSH_BRIDGE_TOKEN -- "$0" "$@"
fi
INSTALL=1
[ "${1:-}" = "--no-install" ] && INSTALL=0
S="$(scratch_dir build)"
echo "logs and build products: $S"

cd "$FORK_ROOT"
say "dependencies"
vp i > "$S/install.log" 2>&1 || { tail -20 "$S/install.log"; exit 1; }

# The nebula photo is local only (licence unchecked), so the committed art never holds it: draw the
# CX nebula art for this build and put the committed images back when the script exits.
if [ -f apps/mobile/assets/fork/welcome-nebula-source.jpg ]; then
  say "welcome art (CX nebula)"
  # shellcheck disable=SC2086
  trap 'cd "$FORK_ROOT" && git checkout -- $WELCOME_ART' EXIT
  uv run -q --with pillow --with numpy python3 -I fork/welcome-art.py
else
  echo "no apps/mobile/assets/fork/welcome-nebula-source.jpg: building with the committed welcome art"
fi

cd "$FORK_ROOT/apps/mobile"
say "native project (expo prebuild)"
vp exec expo prebuild --clean --platform ios --no-install > "$S/prebuild.log" 2>&1 || { tail -20 "$S/prebuild.log"; exit 1; }
(cd ios && pod install > "$S/pod.log" 2>&1) || { tail -20 "$S/pod.log"; exit 1; }
WORKSPACE="$(ls -d ios/*.xcworkspace | head -1)"
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"

say "xcodebuild $SCHEME (Release, signed for $CXFORK_APPLE_TEAM_ID)"
xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release \
  -destination "platform=iOS,id=$CXFORK_DEVICE_UDID" -derivedDataPath "$S/dd" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  -authenticationKeyPath "$CXFORK_ASC_KEY_PATH" -authenticationKeyID "$CXFORK_ASC_KEY_ID" \
  -authenticationKeyIssuerID "$CXFORK_ASC_ISSUER_ID" \
  DEVELOPMENT_TEAM="$CXFORK_APPLE_TEAM_ID" build > "$S/device-build.log" 2>&1 || {
  grep -E "error:" "$S/device-build.log" | sort -u | head -20
  exit 1
}
APP="$(ls -d "$S"/dd/Build/Products/Release-iphoneos/*.app | head -1)"
echo "built $APP"

if [ "$INSTALL" = 1 ]; then
  say "install on the Duo"
  for attempt in 1 2; do
    # A first install over Wi-Fi can drop the CoreDevice tunnel; one retry is the documented fix.
    if xcrun devicectl device install app --device "$CXFORK_DEVICE_COREDEVICE_ID" "$APP"; then
      break
    fi
    [ "$attempt" = 2 ] && exit 1
  done
fi
echo "done. Build products stay in $S until the cxb reaper clears them."
