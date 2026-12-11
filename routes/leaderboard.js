const express = require('express');

// The leaderboard is now served from the local points database (see lib/pointsService.js).
// The sheet is read only for the cadet roster, and awards made on this device count straight away,
// even when the sheet cannot be reached. In Google Sheets: File > Share > Publish to web > Leaderboard tab > CSV.
module.exports = function leaderboardRoutes({ store, service }) {
  const router = express.Router();

  router.get('/api/leaderboard', async (req, res) => {
    try {
      const { leaderboardCsvUrl } = store.load();
      if (!leaderboardCsvUrl) {
        res.set('Cache-Control', 'public, max-age=30');
        return res.json({ rows: [], note: 'No leaderboard CSV URL set yet - add one on /edit' });
      }
      await service.ensureFresh();
      const snap = service.db.getSnapshot();
      if (!snap) {
        return res.status(502).json({ error: 'leaderboard fetch failed', detail: service.lastError() || 'the sheet has not been read yet' });
      }
      const view = service.db.leaderboard();
      res.set('Cache-Control', 'public, max-age=30');
      res.json({
        ...view,
        stale: service.isStale(),
        updatedAt: snap.fetchedAt,
        pending: service.db.pending().length
      });
    } catch (e) {
      res.status(502).json({ error: 'leaderboard fetch failed', detail: String(e && e.message ? e.message : e) });
    }
  });

  return router;
};
