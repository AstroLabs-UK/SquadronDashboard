const express = require('express');
const backupConfig = require('../lib/backupConfig');
const googleDevice = require('../lib/googleDevice');

// Backup settings and Google sign-in for the onboarding screen and /edit. All routes need the PIN/editor login.
module.exports = function backupRoutes({ dataDir, backups, requireEditor, limiter, pendingDevice = { current: null } }) {
  const router = express.Router();
  const guard = limiter || ((req, res, next) => next());

  router.get('/api/backup/config', requireEditor, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(backupConfig.publicView(backupConfig.load(dataDir)));
  });

  router.post('/api/backup/config', requireEditor, guard, (req, res) => {
    try {
      const next = backupConfig.applyUpdate(backupConfig.load(dataDir), req.body);
      backupConfig.save(dataDir, next);
      res.json({ ok: true, config: backupConfig.publicView(next) });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'could not save the backup settings' });
    }
  });

  // Step 1 of Google sign-in: returns a code to type at google.com/device on a phone.
  router.post('/api/backup/google/start', requireEditor, guard, async (req, res) => {
    try {
      const cfg = backupConfig.load(dataDir);
      if (!cfg.googleClientId) return res.status(400).json({ ok: false, error: 'Enter the Google client ID first' });
      if (!cfg.googleClientSecret) return res.status(400).json({ ok: false, error: 'Enter the Google client secret first' });
      const d = await googleDevice.startDeviceFlow({ clientId: cfg.googleClientId });
      pendingDevice.current = { deviceCode: d.deviceCode, intervalSec: d.intervalSec, expiresAt: Date.now() + d.expiresInSec * 1000 };
      res.json({ ok: true, userCode: d.userCode, verificationUrl: d.verificationUrl, intervalSec: d.intervalSec, expiresInSec: d.expiresInSec });
    } catch (e) {
      res.status(502).json({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  // Step 2: the page polls this until Google confirms. Stores the refresh token on this device only.
  router.get('/api/backup/google/status', requireEditor, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const p = pendingDevice.current;
    if (!p) return res.json({ state: 'idle' });
    if (Date.now() > p.expiresAt) { pendingDevice.current = null; return res.json({ state: 'expired' }); }
    try {
      const cfg = backupConfig.load(dataDir);
      const r = await googleDevice.pollDeviceFlow({ clientId: cfg.googleClientId, clientSecret: cfg.googleClientSecret, deviceCode: p.deviceCode });
      if (r.state === 'done') {
        pendingDevice.current = null;
        const next = { ...cfg, googleRefreshToken: r.refreshToken };
        backupConfig.save(dataDir, next);
        return res.json({ state: 'done', signedIn: true });
      }
      if (r.state === 'denied' || r.state === 'expired' || r.state === 'error') pendingDevice.current = null;
      if (r.state === 'slow_down') p.intervalSec += 5;
      res.json({ state: r.state, error: r.error, intervalSec: p.intervalSec });
    } catch (e) {
      res.status(502).json({ state: 'error', error: String(e && e.message ? e.message : e) });
    }
  });

  router.post('/api/backup/supabase', requireEditor, guard, (req, res) => {
    try {
      const next = backupConfig.applyUpdate(backupConfig.load(dataDir), { supabase: req.body || {} });
      backupConfig.save(dataDir, next);
      res.json({ ok: true, config: backupConfig.publicView(next) });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'could not save the Supabase details' });
    }
  });

  router.post('/api/backup/google/disconnect', requireEditor, guard, (req, res) => {
    const cfg = backupConfig.load(dataDir);
    backupConfig.save(dataDir, { ...cfg, googleRefreshToken: '', driveFolderId: '', enabled: { ...cfg.enabled, drive: false } });
    res.json({ ok: true });
  });

  router.get('/api/backup/status', requireEditor, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ lastRun: backups.status() || null });
  });

  router.post('/api/backup/run', requireEditor, guard, async (req, res) => {
    try {
      const run = await backups.runNow();
      res.json({ ok: Object.values(run.results).every(r => r.ok) || !run.anyEnabled, lastRun: run });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  return router;
};
