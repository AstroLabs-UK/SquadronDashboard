const express = require('express');

module.exports = function meshRoutes({ mesh, store, requireEditor, limiter }) {
  const router = express.Router();

  // Public: peers on the LAN can pull shared settings from a host
  router.get('/api/mesh/settings', limiter, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const data = store.load();
      const m = (data && data.mesh) || {};
      if (!m.enabled || m.role !== 'host') {
        return res.status(503).json({ ok: false, error: 'This device is not acting as a mesh host' });
      }
      // When a group secret is configured, require it on the pull
      const expected = String(m.groupSecret || '');
      if (expected) {
        const provided = String((req.query && req.query.secret) || (req.headers['x-mesh-secret']) || '');
        if (provided !== expected) {
          return res.status(401).json({ ok: false, error: 'mesh group secret required' });
        }
      }
      res.json({ ok: true, data: mesh.shareableData(data), nodeId: mesh.nodeId, at: Date.now() });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  router.get('/api/mesh/status', requireEditor, limiter, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ ok: true, ...(mesh.status()) });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  router.post('/api/mesh/pull', requireEditor, limiter, async (req, res) => {
    try {
      const r = await mesh.pullFromHost();
      res.json(r && r.ok ? { ok: true, host: r.host } : { ok: false, error: (r && r.error) || 'pull failed' });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  return router;
};
