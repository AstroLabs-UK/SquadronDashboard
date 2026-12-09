const path = require('path');
const express = require('express');
const { parseCsv } = require('../lib/csv');
const { listCadetNames, validateAward, presetList } = require('../lib/points');
const { createCache } = require('../lib/cache');
const { withRetries, fetchWithTimeout } = require('../lib/upstream');

// /points lets staff award a cadet a preset or custom number of points.
//
// Reading: the cadet list comes from the same published CSV as the leaderboard (leaderboardCsvUrl).
// Writing: a published sheet is read-only, so awards are POSTed to a Google Apps Script web app
// (pointsWebhookUrl in data.json) that writes to the sheet. See docs/points-apps-script.gs.
module.exports = function pointsRoutes({ store, cacheDir, requireEditor, limiter, fetchImpl = fetchWithTimeout, postImpl = (url, opts) => fetch(url, opts) }) {
  const router = express.Router();
  // Short-lived request ids so a double-submit does not award twice
  const recentAwards = new Map(); // id -> expiry ms
  const AWARD_IDEM_TTL_MS = 2 * 60 * 1000;
  function pruneAwardIds() {
    const now = Date.now();
    for (const [k, exp] of recentAwards) if (exp <= now) recentAwards.delete(k);
  }
  const cache = createCache({
    ttlMs: 2 * 60 * 1000,
    staleMs: 6 * 60 * 60 * 1000,
    cooldownMs: 60 * 1000,
    service: 'points-cadets',
    persistPath: cacheDir ? path.join(cacheDir, 'points-cadets.json') : null
  });

  async function loadCadetNames(csvUrl) {
    const { value, stale, updatedAt } = await cache.get(csvUrl, async () => {
      return withRetries(async () => {
        const r = await fetchImpl(csvUrl, { timeoutMs: 10000 });
        if (!r.ok) throw new Error('the sheet returned HTTP ' + r.status + ' - is it still published to the web?');
        const text = await r.text();
        if (!text || !String(text).trim()) throw new Error('the sheet returned an empty file');
        return listCadetNames(parseCsv(text));
      }, { retries: 1, delaysMs: [500], label: 'points-cadets' });
    });
    return { names: value, stale, updatedAt };
  }

  router.get('/api/points/presets', requireEditor, (req, res) => res.json({ presets: presetList() }));

  router.get('/api/points/cadets', requireEditor, async (req, res) => {
    try {
      const { leaderboardCsvUrl } = store.load();
      if (!leaderboardCsvUrl) {
        return res.json({ names: [], note: 'No points sheet URL set yet - add one on /edit' });
      }
      const result = await loadCadetNames(leaderboardCsvUrl);
      res.set('Cache-Control', 'no-store');
      res.json(result);
    } catch (e) {
      res.status(502).json({ error: 'cadet list fetch failed', detail: String(e && e.message ? e.message : e) });
    }
  });

  router.post('/api/points/award', requireEditor, limiter || ((req, res, next) => next()), async (req, res) => {
    try {
      const data = store.load();
      const webhook = String(data.pointsWebhookUrl || '').trim();
      if (!webhook || !/^https:\/\//i.test(webhook)) {
        return res.status(400).json({ ok: false, error: 'Points saving is not set up yet - add pointsWebhookUrl to data.json' });
      }
      if (!data.leaderboardCsvUrl) {
        return res.status(400).json({ ok: false, error: 'No points sheet URL set yet - add one on /edit' });
      }

      // Check the cadet against a fresh list, so a typo or a removed cadet is refused.
      const { names } = await loadCadetNames(data.leaderboardCsvUrl);
      const cats = resolveCategories(data.pointsCategories);
      const check = validateAward(req.body, names, cats);
      if (!check.ok) return res.status(400).json({ ok: false, error: check.error });

      // Idempotency: optional client requestId (or derived fingerprint) ignores duplicates for 2 min
      pruneAwardIds();
      const body = req.body || {};
      const requestId = String(body.requestId || body.idempotencyKey || '').trim().slice(0, 80)
        || (check.value.name + '|' + check.value.categoryId + '|' + check.value.points + '|' + (check.value.reason || '')).slice(0, 120);
      if (recentAwards.has(requestId)) {
        return res.json({ ok: true, duplicate: true, ...check.value });
      }

      // fetchWithTimeout is GET-only, so the POST uses fetch directly with the same timeout style.
      const r = await postImpl(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: String(data.pointsWebhookSecret || ''),
          ...check.value,
          at: new Date().toISOString()
        }),
        signal: AbortSignal.timeout(10000),
        redirect: 'error'
      });
      const payload = await r.json().catch(() => ({}));
      if (!r.ok || payload.ok !== true) {
        const reason = payload.error || ('the sheet script returned HTTP ' + r.status);
        return res.status(502).json({ ok: false, error: 'Points were not saved: ' + reason });
      }
      recentAwards.set(requestId, Date.now() + AWARD_IDEM_TTL_MS);
      console.log(`[points] ${check.value.categoryId} ${check.value.points} to ${check.value.name}`);
      res.json({ ok: true, ...check.value });
    } catch (e) {
      res.status(502).json({ ok: false, error: 'Points were not saved: ' + String(e && e.message ? e.message : e) });
    }
  });

  return router;
};
