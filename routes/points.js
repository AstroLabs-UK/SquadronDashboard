const express = require('express');
const fs = require('fs');
const path = require('path');
const { validateAward, presetList, resolveCategories } = require('../lib/points');

// /points lets staff award a cadet a preset or custom number of points.
//
// Local first: an award is saved to this device's points database the moment it is made, so it
// works offline and counts straight away on the leaderboard. It is then pushed to the Google Sheet
// in the background (lib/pointsSync.js) and retried until the sheet confirms it.
module.exports = function pointsRoutes({ store, service, requireEditor, limiter }) {
  const router = express.Router();
  const guard = limiter || ((req, res, next) => next());

  // The Apps Script that the sheet needs, for the onboarding "Copy setup script" button.
  router.get('/api/points/setup-script', (req, res) => {
    try {
      const file = path.join(__dirname, '..', 'docs', 'points-apps-script.gs');
      res.set('Content-Type', 'text/plain; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.send(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      res.status(500).send('setup script not found');
    }
  });

  // The cadet roster when it is kept on this device (leaderboardStorage 'device').
  router.get('/api/points/roster', requireEditor, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const snap = service.db.getSnapshot();
    res.json({ cadets: snap ? snap.cadets.map(c => ({ name: c.name, flight: c.flight })) : [] });
  });

  // Replaces the roster. Accepts lines of "Name, Flight" (or tab-separated). Refused when a sheet supplies the roster.
  router.post('/api/points/roster', requireEditor, guard, (req, res) => {
    if (store.load().leaderboardStorage !== 'device') {
      return res.status(409).json({ ok: false, error: 'The roster comes from the sheet. Choose "This device only" to edit it here.' });
    }
    const text = typeof (req.body || {}).text === 'string' ? req.body.text : '';
    const seen = new Set();
    const cadets = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(/\t|,/).map(p => p.trim());
      const name = (parts[0] || '').slice(0, 80);
      const flight = (parts[1] || '').slice(0, 40);
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      cadets.push({ name, flight });
      if (cadets.length >= 500) break;
    }
    if (!cadets.length) return res.status(400).json({ ok: false, error: 'Add at least one cadet, one per line' });
    service.db.setSnapshot(cadets, Date.now());
    res.json({ ok: true, count: cadets.length });
  });

  router.get('/api/points/presets', requireEditor, (req, res) => res.json({ presets: presetList() }));

  router.get('/api/points/cadets', requireEditor, async (req, res) => {
    try {
      const { leaderboardCsvUrl } = store.load();
      if (!leaderboardCsvUrl) {
        return res.json({ names: [], note: 'No points sheet URL set yet - add one on /edit' });
      }
      await service.ensureFresh();
      const snap = service.db.getSnapshot();
      if (!snap) {
        return res.status(502).json({ error: 'cadet list fetch failed', detail: service.lastError() || 'the sheet has not been read yet' });
      }
      res.set('Cache-Control', 'no-store');
      res.json({ names: service.db.cadetNames(), updatedAt: snap.fetchedAt, stale: service.isStale() });
    } catch (e) {
      res.status(502).json({ error: 'cadet list fetch failed', detail: String(e && e.message ? e.message : e) });
    }
  });

  router.post('/api/points/award', requireEditor, guard, async (req, res) => {
    try {
      const data = store.load();
      await service.ensureFresh();
      const names = service.db.cadetNames();
      if (!names.length) {
        return res.status(502).json({ ok: false, error: 'Cadet list not loaded yet - check the points sheet URL and try again' });
      }

      const cats = resolveCategories(data.pointsCategories);
      const check = validateAward(req.body, names, cats);
      if (!check.ok) return res.status(400).json({ ok: false, error: check.error });

      // A client requestId (sent once per submit) makes a double-click save only one award.
      const body = req.body || {};
      const requestId = String(body.requestId || body.idempotencyKey || '').trim().slice(0, 80) || undefined;
      const { award, duplicate } = service.db.addAward({ id: requestId, ...check.value });

      // Push in the background: the staff member gets an answer straight away.
      service.runSyncs();

      const webhookSet = /^https:\/\//i.test(String(data.pointsWebhookUrl || '').trim());
      const pending = service.db.pending().length;
      const warning = webhookSet ? undefined : 'Saved on this device. It will not reach the sheet until pointsWebhookUrl is set.';
      console.log(`[points] ${award.categoryId} ${award.points} to ${award.name} (${duplicate ? 'duplicate' : 'saved locally'})`);
      res.json({
        ok: true,
        saved: true,
        synced: !!award.syncedAt,
        duplicate,
        id: award.id,
        pending,
        ...(warning ? { warning } : {}),
        name: award.name,
        categoryId: award.categoryId,
        categoryLabel: award.categoryLabel,
        points: award.points,
        reason: award.reason
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Points could not be saved on this device: ' + String(e && e.message ? e.message : e) });
    }
  });

  return router;
};
