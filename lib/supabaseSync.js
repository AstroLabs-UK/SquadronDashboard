// Mirrors awards to Supabase (Postgres over its REST API) as an off-site copy, so the points
// survive the device dying and can be read from other devices later.
//
// Zero dependencies: plain fetch to <url>/rest/v1/awards. Uses the SERVICE key, which must only ever
// live on the server (data.json or the SUPABASE_SERVICE_KEY environment variable), never in the browser.
// Upserts on id, so retrying after a lost reply cannot create duplicates.
// Schema: docs/supabase-schema.sql

const DEFAULT_TIMEOUT_MS = 10000;
const BATCH = 100;

function configFrom(store) {
  const d = store.load();
  const s = d.supabase || {};
  return {
    url: String(process.env.SUPABASE_URL || s.url || '').trim().replace(/\/+$/, ''),
    key: String(process.env.SUPABASE_SERVICE_KEY || s.serviceKey || '').trim(),
    deviceName: String(s.deviceName || '').slice(0, 80)
  };
}

function createSupabaseSync({ db, getConfig, fetchImpl = (u, o) => fetch(u, o), timeoutMs = DEFAULT_TIMEOUT_MS, now = () => Date.now() }) {
  let running = false;
  let last = null;

  function isConfigured(cfg) {
    return /^https:\/\/[^/]+$/i.test(cfg.url) && cfg.key.length > 20;
  }

  async function run() {
    if (running) return { skipped: true, sent: 0, failed: 0, pending: db.pendingRemote().length };
    running = true;
    const result = { skipped: false, sent: 0, failed: 0, pending: 0, reason: null };
    try {
      const cfg = getConfig() || {};
      if (!isConfigured(cfg)) {
        result.reason = 'Supabase is not set up (supabase.url and supabase.serviceKey)';
      } else {
        const todo = db.pendingRemote();
        for (let i = 0; i < todo.length; i += BATCH) {
          const batch = todo.slice(i, i + BATCH);
          try {
            const rows = batch.map(a => ({
              id: a.id,
              name: a.name,
              category_id: a.categoryId,
              category_label: a.categoryLabel,
              points: a.points,
              reason: a.reason,
              created_at: new Date(a.createdAt).toISOString(),
              device: cfg.deviceName || null
            }));
            const r = await fetchImpl(cfg.url + '/rest/v1/awards?on_conflict=id', {
              method: 'POST',
              headers: {
                apikey: cfg.key,
                Authorization: 'Bearer ' + cfg.key,
                'Content-Type': 'application/json',
                Prefer: 'resolution=merge-duplicates,return=minimal'
              },
              body: JSON.stringify(rows),
              signal: AbortSignal.timeout(timeoutMs)
            });
            if (!r.ok) {
              const text = typeof r.text === 'function' ? await r.text().catch(() => '') : '';
              throw new Error('Supabase returned HTTP ' + r.status + (text ? ': ' + text.slice(0, 160) : ''));
            }
            for (const a of batch) db.markRemoteSynced(a.id, now());
            result.sent += batch.length;
          } catch (e) {
            const msg = String(e && e.message ? e.message : e);
            for (const a of batch) db.markFailed(a.id, 'supabase: ' + msg);
            result.failed += batch.length;
            result.reason = msg;
            break; // keep order; the next run retries from here
          }
        }
      }
      result.pending = db.pendingRemote().length;
      last = { ok: result.failed === 0 && !result.reason, at: new Date(now()).toISOString(), sent: result.sent, pending: result.pending, error: result.reason };
      return result;
    } finally {
      running = false;
    }
  }

  // The last run's outcome, for the backup status page.
  function lastStatus() {
    return last;
  }

  return { run, lastStatus, isConfigured: () => isConfigured(getConfig() || {}) };
}

module.exports = { createSupabaseSync, configFrom };
