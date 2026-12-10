#!/usr/bin/env bash
# Run this BEFORE tagging a release:   bash scripts/release-check.sh
# It refuses to pass if anything is uncommitted/untracked, then clones the committed code into a
# temp folder (like a new device would), installs, boots it and waits for /healthz.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain)" ]; then
  echo "FAIL: uncommitted or untracked files - these would be missing from a fresh clone:"
  git status --short
  exit 1
fi
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if git rev-parse --verify -q "origin/$BRANCH" >/dev/null && [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$BRANCH")" ]; then
  echo "FAIL: local $BRANCH differs from origin/$BRANCH - push (or pull) first so the check matches GitHub"
  exit 1
fi

TMP="$(mktemp -d)"; trap 'kill "${PID:-0}" 2>/dev/null || true; rm -rf "$TMP"' EXIT
git clone --quiet . "$TMP/clone"
cd "$TMP/clone"
npm ci --omit=dev --no-audit --no-fund --silent
PORT=3918 DATA_DIR="$TMP/data" node server.js > "$TMP/boot.log" 2>&1 &
PID=$!
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3918/healthz >/dev/null 2>&1; then echo "OK: fresh clone boots and /healthz answers - safe to tag."; exit 0; fi
  kill -0 "$PID" 2>/dev/null || break
  sleep 1
done
echo "FAIL: fresh clone did not start:"; cat "$TMP/boot.log"; exit 1
