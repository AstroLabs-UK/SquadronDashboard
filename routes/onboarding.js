const express = require('express');
const os = require('os');
const { isOnboardingDone } = require('../lib/onboarding');

function localIps() {
  const out = [];
  try {
    const ifs = os.networkInterfaces();
    for (const list of Object.values(ifs || {})) {
      for (const a of list || []) {
        if (a && a.family === 'IPv4' && !a.internal) out.push(a.address);
      }
    }
  } catch (e) { /* ignore */ }
  return out;
}

module.exports = function onboardingRoutes({ store, requireEditor, limiter }) {
  const router = express.Router();

  // Public: room screen + phone need this without PIN
  router.get('/api/onboarding/status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const data = store.load();
      const done = isOnboardingDone(data);
      const port = Number(process.env.PORT) || 3000;
      const ips = localIps();
      const urls = ips.map(ip => `http://${ip}:${port}/onboarding`);
      res.json({
        done,
        complete: !!data.onboardingComplete,
        skipped: !!data.onboardingSkipped,
        localIps: ips,
        onboardingUrls: urls,
        primaryUrl: urls[0] || `http://localhost:${port}/onboarding`
      });
    } catch (e) {
      res.status(500).json({ done: true, error: 'status failed' });
    }
  });

  // Completing / skipping: allow without PIN only when no PIN is set yet (true first run).
  // If a PIN exists, always require it — even while onboarding is incomplete.
  function softEditor(req, res, next) {
    if (typeof requireEditor.isEditor === 'function' && requireEditor.isEditor(req)) return next();
    try {
      const hasPin = typeof requireEditor.isProtected === 'function' && requireEditor.isProtected();
      if (!hasPin) {
        const data = store.load();
        if (!isOnboardingDone(data)) return next();
      }
    } catch (e) { /* fall through */ }
    return requireEditor(req, res, next);
  }

  router.post('/api/onboarding/complete', softEditor, limiter, (req, res) => {
    try {
      const current = store.load();
      // Merge optional settings from the wizard body without wiping unspecified fields
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const patch = { ...body, onboardingComplete: true, onboardingSkipped: false };
      delete patch.timetreePassword; // never accept blank password wipes here unless explicit
      const updated = store.sanitize(current, patch);
      store.save(updated);
      res.json({ ok: true, done: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'could not save' });
    }
  });

  router.post('/api/onboarding/skip', softEditor, limiter, (req, res) => {
    try {
      const current = store.load();
      // Skip only flips the flag — does not change any other settings
      const updated = store.sanitize(current, {
        onboardingComplete: true,
        onboardingSkipped: true
      });
      store.save(updated);
      res.json({ ok: true, done: true, skipped: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'could not skip' });
    }
  });

  return router;
};
