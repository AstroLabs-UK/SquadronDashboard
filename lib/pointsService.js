// Ties the local points database to the Google Sheet:
//   - refresh():  reads the sheet's ALL CADETS roster into the local database (only that data)
//   - sync():     pushes awards made on this device to the sheet, oldest first
// Both run on timers in the background, and the routes call ensureFresh() before answering, so the
// dashboard and the points page keep working from the local copy when the sheet or internet is down.

const path = require('path');
const { parseCsv } = require('./csv');
const { parseRoster } = require('./roster');
const { PointsDb } = require('./pointsDb');
const { createPointsSync } = require('./pointsSync');
const { createSupabaseSync, configFrom } = require('./supabaseSync');
const backupConfig = require('./backupConfig');
const { withRetries, fetchWithTimeout } = require('./upstream');

const DEFAULT_REFRESH_MS = 5 * 60 * 1000;   // background roster refresh
const DEFAULT_SYNC_MS = 60 * 1000;          // background push of pending awards
const FRESH_MS = 2 * 60 * 1000;             // a request older than this triggers a refresh
const REFRESH_COOLDOWN_MS = 60 * 1000;      // never hit the sheet more than once a minute on requests

function createPointsService({
  store,
  dataDir,
  fetchImpl = fetchWithTimeout,
  postImpl = (url, opts) => fetch(url, opts),
  refreshMs = DEFAULT_REFRESH_MS,
  syncMs = DEFAULT_SYNC_MS,
  log = console
}) {
  const db = new PointsDb({ file: path.join(dataDir, 'points-db.json.gz'), log });
  const sync = createPointsSync({
    db,
    getConfig: () => {
      const d = store.load();
      // Awards are only pushed to a sheet that is in use
      if (d.leaderboardStorage === 'device') return { webhook: '', secret: '' };
      return { webhook: d.pointsWebhookUrl, secret: d.pointsWebhookSecret };
    },
    post: postImpl
  });

  // Off-site copy (optional): only runs when supabase.url and supabase.serviceKey are set.
  // Supabase details: the secret backup settings if set, otherwise data.json.
  const remote = createSupabaseSync({
    db,
    getConfig: () => {
      const base = configFrom(store);
      const b = backupConfig.load(dataDir).supabase || {};
      return { ...base, url: b.url || base.url, key: b.serviceKey || base.key };
    }
  });

  let lastError = null;
  let lastErrorAt = 0;
  let lastAttemptAt = 0;
  let inflight = null;
  let timers = [];

  async function refresh() {
    const d = store.load();
    // 'device' keeps the roster on this device only: the sheet is never read.
    if (d.leaderboardStorage === 'device') return { skipped: true, reason: 'roster is kept on this device' };
    const leaderboardCsvUrl = d.leaderboardCsvUrl;
    if (!leaderboardCsvUrl) return { skipped: true, reason: 'no leaderboard sheet URL set' };
    lastAttemptAt = Date.now();
    try {
      const roster = await withRetries(async () => {
        const r = await fetchImpl(leaderboardCsvUrl, { timeoutMs: 10000 });
        if (!r.ok) throw new Error('the sheet returned HTTP ' + r.status + ' - is it still published to the web?');
        const text = await r.text();
        if (!text || !String(text).trim()) throw new Error('the sheet returned an empty file');
        const cadets = parseRoster(parseCsv(text));
        if (!cadets.length) throw new Error('no ALL CADETS roster found in the sheet');
        return cadets;
      }, { retries: 1, delaysMs: [500], label: 'points-roster' });
      db.setSnapshot(roster, Date.now());
      lastError = null;
      db.prune();
      return { ok: true, cadets: roster.length };
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
      lastErrorAt = Date.now();
      log.error('[points] roster refresh failed: ' + lastError);
      return { ok: false, error: lastError };
    }
  }

  // Refresh when the local copy is old, but never more than once per cooldown. Concurrent callers share one attempt.
  function ensureFresh() {
    const snap = db.getSnapshot();
    const age = snap ? Date.now() - snap.fetchedAt : Infinity;
    if (age < FRESH_MS) return Promise.resolve({ ok: true });
    if (Date.now() - lastAttemptAt < REFRESH_COOLDOWN_MS && snap) return Promise.resolve({ ok: false, cached: true });
    if (!inflight) inflight = refresh().finally(() => { inflight = null; });
    return inflight;
  }

  function runSyncs() {
    sync.run().catch(() => {});
    remote.run().catch(() => {});
  }

  function start() {
    stop();
    const t1 = setInterval(() => { refresh().catch(() => {}); }, refreshMs);
    const t2 = setInterval(() => { runSyncs(); }, syncMs);
    t1.unref(); t2.unref();
    timers = [t1, t2];
    refresh().catch(() => {});
    runSyncs();
  }

  function stop() {
    for (const t of timers) clearInterval(t);
    timers = [];
  }

  return {
    db,
    sync,
    remote,
    runSyncs,
    refresh,
    ensureFresh,
    start,
    stop,
    // true when the most recent sheet read failed, so the dashboard can show the data as stale
    isStale: () => !!lastError && lastErrorAt >= (db.getSnapshot() ? db.getSnapshot().fetchedAt : 0),
    lastError: () => lastError
  };
}

module.exports = { createPointsService };
