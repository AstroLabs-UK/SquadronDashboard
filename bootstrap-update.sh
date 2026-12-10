#!/usr/bin/env bash
# Runs the update.sh that is on GitHub right now, not whatever copy happens to be sitting on this
# device's disk. That way, if update.sh itself ever needs fixing (the way updater.js was missing
# in v1.9.0), a device picks up the fix on its very next scheduled check - it isn't stuck running
# its own, possibly broken or out-of-date, copy forever.
#
# How: fetch the target branch, check out a throwaway copy of the repo at that commit (a git
# "worktree", not a clone - instant, shares the same .git), and run THAT update.sh, telling it
# (via SQNDASH_DIR) where the real app folder is so it still updates the right place.
#
# Falls back to running the update.sh already on disk if: this isn't a git checkout, GitHub can't
# be reached, or the fetched copy looks broken (fails a plain `bash -n` syntax check) - so a
# network blip or outage never bricks a device.
set -u
DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
cd "$DIR" || exit 1

run_local() {
  echo "[bootstrap] using the update.sh already on this device" >&2
  exec bash "$DIR/update.sh" "$@"
}

[ -d "$DIR/.git" ] || run_local "$@"
command -v git >/dev/null 2>&1 || run_local "$@"

# Same channel logic as sqndash.sh --channel / lib/release.js: stable (default) or update.
channel="$(tr -d '[:space:]' < "$DIR/data/update-channel" 2>/dev/null || true)"
case "$channel" in
  update|main) BRANCH=Update ;;
  *)           BRANCH=Stable ;;
esac

git fetch --quiet origin "$BRANCH" 2>/dev/null || run_local "$@"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/sqndash-boot.XXXXXX" 2>/dev/null)" || run_local "$@"
cleanup() {
  git worktree remove --force "$TMP" >/dev/null 2>&1
  rm -rf "$TMP" 2>/dev/null
  git worktree prune --quiet 2>/dev/null
}
trap cleanup EXIT

if git worktree add --quiet --detach "$TMP" "origin/$BRANCH" 2>/dev/null \
   && [ -f "$TMP/update.sh" ] && bash -n "$TMP/update.sh" 2>/dev/null; then
  SQNDASH_DIR="$DIR" bash "$TMP/update.sh" "$@"
  exit $?
fi

# Fetched copy is missing or doesn't even parse - don't trust it. Clean up and fall back.
trap - EXIT
cleanup
echo "[bootstrap] could not get a fresh update.sh from GitHub - using the copy on this device" >&2
exec bash "$DIR/update.sh" "$@"
