const express = require('express');
const { setDisplayPower } = require('../lib/hdmiPower');

// Remote control from /edit and /events: reload, notice, wake, sleep, parade-now.
// Kept in memory on purpose - a restart clears any notice. The display picks it up from /api/boot.
module.exports = function controlRoutes({ requireEditor, limiter, now = Date.now, onWake, store }) {
  const router = express.Router();
  const state = { reloadId: 0, wakeId: 0, sleepId: 0, notice: null }; // notice: { text, until (ms) }

  function publicState() {
    const notice = state.notice && state.notice.until > now()
      ? { text: state.notice.text, secondsLeft: Math.ceil((state.notice.until - now()) / 1000) }
      : null;
    if (!notice) state.notice = null;
    return { reload: state.reloadId, wake: state.wakeId, sleep: state.sleepId, notice };
  }

  function wakeDisplay() {
    state.wakeId++;
    try { setDisplayPower(true); } catch (e) { /* ignore */ }
    if (typeof onWake === 'function') {
      try { onWake(); } catch (e) { /* ignore */ }
    }
  }

  function sleepDisplay() {
    state.sleepId++;
    try { setDisplayPower(false); } catch (e) { /* ignore */ }
  }

  router.post('/api/control', requireEditor, limiter, (req, res) => {
    const b = req.body || {};
    if (b.action === 'reload') {
      state.reloadId++;
      return res.json({ ok: true });
    }
    if (b.action === 'notice') {
      const text = String(b.text == null ? '' : b.text).trim().slice(0, 300);
      if (!text) return res.status(400).json({ ok: false, error: 'Type a message first' });
      const minutes = Math.min(720, Math.max(1, Math.round(Number(b.minutes)) || 30));
      state.notice = { text, until: now() + minutes * 60000 };
      return res.json({ ok: true, minutes });
    }
    if (b.action === 'clear-notice') {
      state.notice = null;
      return res.json({ ok: true });
    }
    if (b.action === 'wake') {
      wakeDisplay();
      return res.json({ ok: true, wake: state.wakeId });
    }
    if (b.action === 'sleep') {
      // Soft sleep for the room TV (black cover + best-effort HDMI blank). Not a Pi power-off.
      sleepDisplay();
      return res.json({ ok: true, sleep: state.sleepId });
    }
    // Force the room screen awake until a chosen local time (or +minutes).
    if (b.action === 'parade-now') {
      if (!store || typeof store.load !== 'function') {
        return res.status(500).json({ ok: false, error: 'store unavailable' });
      }
      let until = 0;
      if (b.until) {
        // "HH:MM" today (or tomorrow if already past)
        const m = String(b.until).match(/^(\d{1,2}):(\d{2})$/);
        if (m) {
          const d = new Date(now());
          d.setSeconds(0, 0);
          d.setHours(Number(m[1]), Number(m[2]), 0, 0);
          if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
          until = d.getTime();
        }
      }
      if (!until) {
        const minutes = Math.min(12 * 60, Math.max(15, Math.round(Number(b.minutes)) || 150));
        until = now() + minutes * 60000;
      }
      try {
        const current = store.load();
        const updated = store.sanitize(current, { paradeOverrideUntil: until });
        store.save(updated);
      } catch (e) {
        return res.status(500).json({ ok: false, error: 'could not save override' });
      }
      wakeDisplay();
      return res.json({ ok: true, until, wake: state.wakeId });
    }
    if (b.action === 'clear-parade') {
      if (store && typeof store.load === 'function') {
        try {
          const current = store.load();
          const updated = store.sanitize(current, { paradeOverrideUntil: 0 });
          store.save(updated);
        } catch (e) { /* ignore */ }
      }
      return res.json({ ok: true });
    }
    res.status(400).json({ ok: false, error: 'Unknown action' });
  });

  return { router, publicState, wakeDisplay, sleepDisplay };
};
