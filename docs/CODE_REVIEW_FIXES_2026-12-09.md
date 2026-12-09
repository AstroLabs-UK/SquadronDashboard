# Code review fixes (9 Dec 2026) — v1.9.0

Applied against Stable `97924f8` / zip baseline.

## Security
- `/api/data` no longer returns `pointsWebhookSecret` or `pointsWebhookUrl` to non-editors
- Default `pointsWebhookSecret` is empty; installer generates a random secret on first setup
- Mesh `shareableData` strips calendar URLs, TimeTree email, and points webhook fields
- Mesh optional `groupSecret` on announcements + `/api/mesh/settings` pulls
- Mesh host matching is exact IP:port (no `includes` false positives)
- HTML sanitizer is multi-pass and strips nested/split tags and slash-form event handlers
- Onboarding treats `Your Squadron Name` as unconfigured
- Onboarding write endpoints require the PIN whenever one is set

## Reliability
- Mesh followers skip `store.save()` when applied settings are unchanged
- `calendar.clear()` only runs when calendar-related fields change
- Rate limiter no longer double-counts QR/memory routes
- `uncaughtException` logs and exits so systemd can restart
- Leaderboard parses points with thousands separators / currency symbols
- Points awards are idempotent for ~2 minutes (requestId or fingerprint)
- Optional `data.pointsCategories` overrides hard-coded presets
- `/api/version` and `/api/status` cached ~30s
- TimeTree event sync has a max page depth
- Mesh `hostUrl` validated as http(s); https hosts skipped with a log (http pull only)
- Canary process does not start mesh discovery

## Display schedule
- `/api/boot.scheduleOn` now uses `shouldDisplayBeOn` (weekly windows + parade override)
- Removed broken `lastScheduleOn` / `enforceDisplaySchedule` calls

## Repo hygiene
- Added `.gitignore` (keeps `data/` out of git), `.gitattributes`, `package-lock.json`

## Known remaining limitations
- Auth sessions remain PIN-derived and stateless (logout is cookie-side; PIN change invalidates)
- Custom HTML sanitizer is improved but not a full DOM parser; prefer trusted editors
- Points category UI still uses defaults unless `pointsCategories` is set in data.json
