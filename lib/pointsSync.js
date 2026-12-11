// Pushes awards made on this device to the Google Sheet (via the Apps Script web app), oldest first.
//
// Each award carries its id as requestId; the script refuses a requestId it has already written,
// so a retry after a lost reply can never award twice. A reply saying "duplicate" counts as synced.
// On the first failure the run stops, so awards always reach the sheet in the order they were made.

const DEFAULT_TIMEOUT_MS = 10000;

function createPointsSync({ db, getConfig, post, timeoutMs = DEFAULT_TIMEOUT_MS, now = () => Date.now() }) {
  let running = false;

  async function run() {
    if (running) return { skipped: true, sent: 0, failed: 0, pending: db.pending().length };
    running = true;
    const result = { skipped: false, sent: 0, failed: 0, pending: 0, reason: null };
    try {
      const cfg = getConfig() || {};
      const webhook = String(cfg.webhook || '').trim();
      if (!webhook || !/^https:\/\//i.test(webhook)) {
        result.reason = 'pointsWebhookUrl is not set';
      } else {
        for (const a of db.pending()) {
          try {
            const r = await post(webhook, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                secret: String(cfg.secret || ''),
                requestId: a.id,
                name: a.name,
                categoryId: a.categoryId,
                categoryLabel: a.categoryLabel,
                points: a.points,
                reason: a.reason,
                at: new Date(a.createdAt).toISOString()
              }),
              signal: AbortSignal.timeout(timeoutMs),
              redirect: 'error'
            });
            const payload = await r.json().catch(() => ({}));
            if (r.ok && payload.ok === true) {
              db.markSynced(a.id, now());
              result.sent++;
              continue;
            }
            throw new Error(payload.error || ('the sheet script returned HTTP ' + r.status));
          } catch (e) {
            db.markFailed(a.id, e && e.message ? e.message : e);
            result.failed++;
            result.reason = String(e && e.message ? e.message : e);
            break; // keep order: nothing after a failed award is sent yet
          }
        }
      }
      result.pending = db.pending().length;
      return result;
    } finally {
      running = false;
    }
  }

  return { run };
}

module.exports = { createPointsSync };
