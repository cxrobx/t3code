#!/usr/bin/env bash
# Merge the latest upstream main into the fork, verify the fork's patches survived, and
# optionally build and install on the Duo.
# Usage: fork/sync.sh [--build]
# Exit codes: 0 merged and verified (or already current), 2 conflicts to resolve, 3 checks failed.
. "$(dirname "$0")/lib.sh"
cd "$FORK_ROOT"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "The working tree has uncommitted changes. Commit or discard them first." >&2
  exit 1
fi
GENERATED="apps/mobile/generated-uniwind-themes.css apps/mobile/generated-uniwind-theme-names.json apps/mobile/uniwind-types.d.ts"
WELCOME_ART="apps/mobile/assets/splash/welcome-dark.png apps/mobile/assets/splash/welcome-light.png apps/mobile/assets/welcome-motion/mark.png apps/mobile/assets/welcome-motion/light/mark.png"
# rerere remembers how each conflict was resolved and replays it on the next merge.
git config rerere.enabled true
git config rerere.autoupdate true

say "fetch upstream"
git fetch --quiet upstream main
BEHIND="$(git rev-list --count HEAD..upstream/main)"
UPSTREAM_SHA="$(git rev-parse --short upstream/main)"
if [ "$BEHIND" = 0 ]; then
  echo "Already up to date with upstream/main ($UPSTREAM_SHA)."
else
  say "merge $BEHIND upstream commits (upstream/main $UPSTREAM_SHA)"
  if ! git merge --no-ff --no-commit upstream/main > /dev/null 2>&1; then
    # Generated theme files conflict whenever upstream changes a theme: take upstream's, regenerate.
    for generated in $GENERATED; do
      if git diff --name-only --diff-filter=U | grep -qxF "$generated"; then
        git checkout --theirs -- "$generated" && git add -- "$generated"
      fi
    done
    # Upstream changed the welcome art: redraw the CX mark on upstream's new art.
    if git diff --name-only --diff-filter=U | grep -qxF -f <(tr ' ' '\n' <<< "$WELCOME_ART"); then
      uv run -q --with pillow --with numpy python3 -I fork/welcome-art.py
      # shellcheck disable=SC2086
      git add -- $WELCOME_ART
      echo "Upstream changed the welcome art; redrew CX on it. Check the launch screen."
    fi
    # The widget and Live Activity mark is ours; redraw it rather than take upstream's T3.
    if git diff --name-only --diff-filter=U | grep -qxF apps/mobile/assets/widget/T3Mark.svg; then
      uv run -q --with fonttools python3 -I fork/widget-mark.py
      git add -- apps/mobile/assets/widget/T3Mark.svg
    fi
    if [ -n "$(git diff --name-only --diff-filter=U)" ]; then
      echo "Conflicts to resolve (merge left in progress; finish with git commit, or git merge --abort):"
      git diff --name-only --diff-filter=U | sed 's/^/  /'
      exit 2
    fi
  fi
fi

say "dependencies"
S="$(scratch_dir sync)"
vp i > "$S/install.log" 2>&1 || { tail -20 "$S/install.log"; exit 3; }
"$FORK_ROOT/fork/regen-themes.sh"
# shellcheck disable=SC2086
git add -- $GENERATED

say "verify the fork's patches"
FAILED=0
# Files where the fork differs from upstream: the whole patch surface.
CHANGED="$(git diff --name-only upstream/main -- . ':!fork' | grep -E '\.(ts|tsx)$' || true)"
if [ -n "$CHANGED" ]; then
  # shellcheck disable=SC2086
  vp run check $CHANGED > "$S/check.log" 2>&1 || { echo "check failed: $S/check.log"; FAILED=1; }
fi
(cd apps/mobile && vp test run app.config.test.ts src/lib/mobileTheme.test.ts > "$S/test.log" 2>&1) ||
  { echo "config tests failed: $S/test.log"; FAILED=1; }

# Canary: the resolved app must carry only the fork's identifiers and keep OTA updates off.
(cd apps/mobile && vp exec expo config --json --type public 2> /dev/null) > "$S/config.json" || true
python3 -I "$FORK_ROOT/fork/config_canary.py" "$S/config.json" || FAILED=1

# Canary: each patch's hook must still be wired in after the merge.
while IFS='|' read -r file marker; do
  case "$file" in "" | \#*) continue ;; esac
  grep -qF -- "$marker" "$file" 2> /dev/null || { echo "patch missing: '$marker' not in $file"; FAILED=1; }
done < fork/patch-markers.txt

if [ "$FAILED" = 1 ]; then
  echo "Checks failed. Logs: $S. Any merge is left uncommitted for fixing." >&2
  exit 3
fi
echo "All fork checks passed."

if [ "$BEHIND" != 0 ]; then
  git commit --quiet --no-edit -m "chore(fork): merge upstream $UPSTREAM_SHA"
  echo "Merged and verified: $(git log --oneline -1)"
fi

if [ "${1:-}" = "--build" ]; then
  "$FORK_ROOT/fork/build-ios.sh"
fi
