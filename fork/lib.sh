# Shared setup for the fork scripts. Source it; don't run it.
set -euo pipefail
FORK_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/share/vite-plus/bin:/opt/homebrew/lib/ruby/gems/4.0.0/bin:$PATH"
set -a
# shellcheck source=cx.env
. "$FORK_ROOT/fork/cx.env"
set +a
export APP_VARIANT=production EXPO_NO_GIT_STATUS=1 LANG=en_US.UTF-8
# Upstream commits lockfile entries a few days old; pnpm's default age guard rejects them.
export pnpm_config_minimum_release_age=1440

scratch_dir() {
  local base=/Volumes/cxb/Offload/tmp
  [ -d "$base" ] || base="${TMPDIR:-/tmp}"
  mktemp -d "$base/cxcode-$1.XXXX"
}

say() { printf '\n== %s\n' "$*"; }
