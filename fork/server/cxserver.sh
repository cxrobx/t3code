#!/bin/bash
# CX fork server: build it, switch the background T3 service to it, or switch back to the official
# release. See fork/server/README.md. Run it outside T3 (a Herdr pane or Terminal): switching
# restarts the T3 server, which also ends T3's own terminals.
set -euo pipefail

WORKTREE=${CXSERVER_WORKTREE:-$HOME/Projects/t3code-cxserver}
RELEASES=${CXSERVER_RELEASES:-$HOME/.local/share/cx-t3-server/releases}
T3_HOME=${T3CODE_HOME:-$HOME/.t3}
STATE=$T3_HOME/runtime/service-state.json
WATCHDOG=gui/$(id -u)/com.cx.t3-watchdog
WATCHDOG_PLIST=$HOME/Library/LaunchAgents/com.cx.t3-watchdog.plist

CLEANUP=()
trap 'for step in ${CLEANUP[@]+"${CLEANUP[@]}"}; do eval "$step"; done' EXIT
die() { echo "cxserver: $*" >&2; exit 1; }
active_version() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["activeVersion"])' "$STATE"; }
active_runtime() { echo "$T3_HOME/runtime/versions/$(active_version)/t3"; }
is_fork() { [[ $1 == *-preview.* && -d $RELEASES/v$1 ]]; }
newest_release() { ls -1 "$RELEASES" 2> /dev/null | sed 's/^v//' | sort -V | tail -1; }

status() {
  local v
  v=$(active_version)
  if is_fork "$v"; then echo "Background service: CX fork server $v"; else echo "Background service: official t3 $v"; fi
  echo "Fork releases built: $(ls -1 "$RELEASES" 2> /dev/null | tr '\n' ' ')"
  echo "Runtimes installed: $(ls -1 "$T3_HOME/runtime/versions" | tr '\n' ' ')"
}

build() {
  cd "$WORKTREE"
  [[ -z $(git status --porcelain) ]] || die "$WORKTREE has uncommitted changes."
  local base node_version version n=1 scratch
  base=$(git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude '*-*' HEAD)
  base=${base#v}
  while [[ -d $RELEASES/v$base-preview.$(date +%Y%m%d).$n ]]; do n=$((n + 1)); done
  version=$base-preview.$(date +%Y%m%d).$n
  node_version=$(node -p 'require("./package.json").engines.node')
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/cxserver-build.XXXXXX")
  # The version stamp edits package.json files; put them back however the build ends.
  CLEANUP+=('git -C "$WORKTREE" checkout -- $(git -C "$WORKTREE" diff --name-only -- "*package.json") 2> /dev/null' "rm -rf '$scratch'")
  echo "Building CX fork server $version (official v$base + cx-server patches)"
  vp i
  node scripts/update-release-package-versions.ts "$version"
  T3CODE_TELEMETRY_CHANNEL=dev vp run build:desktop:bundle
  node scripts/apply-web-brand-assets.ts production apps/server/dist/client
  T3CODE_TELEMETRY_CHANNEL=dev vp env exec --node "$node_version" -- node apps/server/scripts/cli.ts build-exe
  # The resource monitor is unchanged from the official release; reuse its binary.
  local monitor=$T3_HOME/runtime/versions/$base/resource-monitor
  [[ -d $monitor ]] || die "No official $base runtime to take the resource monitor from. Run: t3 update $base"
  cp -R "$monitor" "$scratch/resource-monitor"
  vp env exec --node "$node_version" -- node scripts/build-cli-archive.ts --platform mac --arch arm64 \
    --version "$version" --resource-monitor-dir "$scratch/resource-monitor" --output-dir "$scratch/out"
  vp env exec --node "$node_version" -- node scripts/smoke-cli-archive.ts \
    --archive "$scratch/out/t3-$version-darwin-arm64.tar.gz" --expect-version "$version"
  mkdir -p "$RELEASES/v$version"
  mv "$scratch/out/t3-$version-darwin-arm64.tar.gz" "$RELEASES/v$version/"
  (cd "$RELEASES/v$version" && shasum -a 256 "t3-$version-darwin-arm64.tar.gz" > SHA256SUMS)
  echo "Built $RELEASES/v$version. Switch to it with: $0 fork $version"
}

# The watchdog restarts a server that stops answering; keep it out of the way of a planned restart.
pause_watchdog() {
  if launchctl print "$WATCHDOG" > /dev/null 2>&1; then
    launchctl bootout "$WATCHDOG" 2> /dev/null || true
    CLEANUP+=('launchctl bootstrap "gui/$(id -u)" "$WATCHDOG_PLIST" 2> /dev/null || true')
  fi
}

update_to() {
  local version=$1
  shift
  pause_watchdog
  echo "Switching the background service from $(active_version) to $version"
  # t3 update snapshots the database, trial-boots the new runtime and rolls back if it fails.
  local update=("$(active_runtime)" update "$version" --allow-downgrade --yes "$@")
  if [[ $version == *-preview.* && $(active_version) != *-preview.* ]]; then
    # Moving onto a preview build asks for a keypress in a terminal, even with --yes.
    # expect gives it one, so the switch also runs from a LaunchAgent or a script.
    local answerer
    answerer=$(mktemp "${TMPDIR:-/tmp}/cxserver-answer.XXXXXX")
    CLEANUP+=("rm -f '$answerer'")
    cat > "$answerer" << 'EXP'
set timeout 120
spawn -noecho {*}$argv
expect {
  "Install the preview build anyway?" { send -- $env(ANSWER); set timeout -1; expect eof }
  eof {}
  timeout { puts "cxserver: t3 update never asked to confirm"; exit 1 }
}
exit [lindex [wait] 3]
EXP
    T3CODE_HOME=$T3_HOME ANSWER=${CXSERVER_PREVIEW_ANSWER:-y} expect "$answerer" "${update[@]}"
  else
    T3CODE_HOME=$T3_HOME "${update[@]}"
  fi
  [[ $(active_version) == "$version" ]] || die "The service is still on $(active_version)."
  echo "Done: the background service runs $version."
}

use_fork() {
  local version=${1:-$(newest_release)}
  [[ -n $version && -f $RELEASES/v$version/SHA256SUMS ]] || die "No built fork release ${version:-at all}. Run: $0 build"
  local port server_pid
  port=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
  python3 -I -m http.server "$port" --bind 127.0.0.1 --directory "$RELEASES" > /dev/null 2>&1 &
  server_pid=$!
  CLEANUP+=("kill $server_pid 2> /dev/null || true")
  sleep 1
  export T3CODE_RELEASE_BASE_URL=http://127.0.0.1:$port
  update_to "$version"
}

use_official() {
  local current version
  current=$(active_version)
  version=${1:-${current%%-preview.*}}
  if [[ $version == latest ]]; then
    pause_watchdog
    T3CODE_HOME=$T3_HOME "$(active_runtime)" update --channel stable --allow-downgrade --yes
    echo "Done: the background service runs $(active_version)."
  else
    update_to "$version"
  fi
}

# A service switch kills the invoking agent and can strand a half-finished update.
inside_t3() {
  [[ -n ${T3CODE_THREAD_ID:-}${T3_BOOT_SERVICE_UNIT:-}${T3_SERVICE_LAUNCHER_CONTEXT:-} ]] && return 0
  local pid=$PPID name
  while [[ $pid =~ ^[0-9]+$ && $pid -gt 1 ]]; do
    name=$(ps -p "$pid" -o comm=) || return 0
    case ${name##*/} in t3|t3-server|T3\ Code|T3\ Code\ Helper*) return 0 ;; esac
    pid=$(ps -p "$pid" -o ppid= | tr -d ' ') || return 0
  done
  return 1
}

case ${1:-status} in
  fork|official)
    if inside_t3; then die "Switch services from a terminal outside T3. Status and build are safe here."; fi ;;
esac

case ${1:-status} in
  status) status ;;
  build) build ;;
  fork) use_fork "${2:-}" ;;
  official) use_official "${2:-}" ;;
  *) die "usage: $0 [status | build | fork [version] | official [version | latest]]" ;;
esac
