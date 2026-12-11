// Daily backups of the points database and settings to every enabled place:
//   - Cloudflare R2, two buckets (the same archive in each, so one bucket failing loses nothing)
//   - Google Drive (a folder this app creates)
//   - Supabase (the live awards table is already a copy; its status is reported here)
// Secrets are never put in an archive. Failures are recorded per target and never stop the others.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const backupConfig = require('./backupConfig');
const googleDevice = require('./googleDevice');
const { putObject } = require('./r2');
const driveBackup = require('./driveBackup');

const SECRET_KEYS = [['supabase', 'serviceKey'], ['pointsWebhookSecret']];

function stripSecrets(obj) {
  const copy = JSON.parse(JSON.stringify(obj || {}));
  for (const p of SECRET_KEYS) {
    let o = copy;
    for (let i = 0; i < p.length - 1 && o; i++) o = o[p[i]];
    if (o && p.length) delete o[p[p.length - 1]];
  }
  return copy;
}

function localDate(now) {
  const d = new Date(now);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function buildArchive({ dataDir, now = Date.now() }) {
  const dbFile = path.join(dataDir, 'points-db.json.gz');
  const dbBytes = fs.existsSync(dbFile) ? fs.readFileSync(dbFile) : Buffer.alloc(0);
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8')); } catch (e) { /* none yet */ }
  const envelope = {
    v: 1,
    createdAt: new Date(now).toISOString(),
    pointsDbBase64: dbBytes.toString('base64'),
    settings: stripSecrets(settings)
  };
  return { name: `sqndash-${localDate(now)}.json.gz`, buffer: zlib.gzipSync(Buffer.from(JSON.stringify(envelope)), { level: 9 }) };
}

function statePath(dataDir) { return path.join(dataDir, 'backup-state.json'); }
function readState(dataDir) {
  try { return JSON.parse(fs.readFileSync(statePath(dataDir), 'utf8')); } catch (e) { return { lastDate: null, lastRun: null }; }
}
function writeState(dataDir, state) {
  const tmp = statePath(dataDir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, statePath(dataDir));
}

function createBackupService({ dataDir, fetchImpl = fetch, supabaseStatus = () => null, log = console, now = () => Date.now() }) {
  let running = null;
  let accessCache = { token: '', exp: 0 };

  async function accessToken() {
    if (accessCache.token && Date.now() < accessCache.exp - 60000) return accessCache.token;
    const cfg = backupConfig.load(dataDir);
    if (!cfg.googleRefreshToken) throw new Error('Google Drive is not connected');
    try {
      const t = await googleDevice.refreshAccessToken({ clientId: cfg.googleClientId, clientSecret: cfg.googleClientSecret, refreshToken: cfg.googleRefreshToken, fetchImpl });
      accessCache = { token: t.accessToken, exp: Date.now() + t.expiresIn * 1000 };
      return t.accessToken;
    } catch (e) {
      if (e.revoked) { // access was revoked in the Google account: ask for sign-in again
        const c = backupConfig.load(dataDir); c.googleRefreshToken = ''; backupConfig.save(dataDir, c);
      }
      throw e;
    }
  }

  async function runOnce() {
    const cfg = backupConfig.load(dataDir);
    const archive = buildArchive({ dataDir, now: now() });
    const results = {};

    if (cfg.enabled.r2) {
      for (const bucket of [cfg.r2.bucketA, cfg.r2.bucketB].filter(Boolean)) {
        try {
          await putObject({ r2: cfg.r2, bucket, key: 'backups/' + archive.name, body: archive.buffer, fetchImpl, now: now() });
          results['r2:' + bucket] = { ok: true };
        } catch (e) {
          results['r2:' + bucket] = { ok: false, error: e.message };
        }
      }
    }

    if (cfg.enabled.drive) {
      try {
        const token = await accessToken();
        const folderId = await driveBackup.ensureFolder({ accessToken: token, existingId: cfg.driveFolderId, fetchImpl });
        if (folderId !== cfg.driveFolderId) { const c = backupConfig.load(dataDir); c.driveFolderId = folderId; backupConfig.save(dataDir, c); }
        await driveBackup.uploadFile({ accessToken: token, folderId, name: archive.name, buffer: archive.buffer, fetchImpl });
        results.drive = { ok: true };
      } catch (e) {
        results.drive = { ok: false, error: e.message };
      }
    }

    if (cfg.enabled.supabase) {
      results.supabase = supabaseStatus() || { ok: false, error: 'Supabase mirror has not run yet' };
    }

    const anyEnabled = Object.keys(results).length > 0;
    const state = readState(dataDir);
    state.lastRun = { at: new Date(now()).toISOString(), file: archive.name, results, anyEnabled };
    state.lastDate = localDate(now());
    writeState(dataDir, state);
    const failed = Object.entries(results).filter(([, r]) => !r.ok).map(([k]) => k);
    if (failed.length) log.error('[backup] failed: ' + failed.join(', '));
    return state.lastRun;
  }

  // Runs at most once at a time. Returns the record of the run.
  function runNow() {
    if (!running) running = runOnce().finally(() => { running = null; });
    return running;
  }

  // Runs once a day, after dailyAt, if today's backup has not happened yet.
  function runIfDue() {
    const cfg = backupConfig.load(dataDir);
    const state = readState(dataDir);
    const d = new Date(now());
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (state.lastDate === localDate(now()) || hhmm < cfg.dailyAt) return null;
    if (!cfg.enabled.r2 && !cfg.enabled.drive && !cfg.enabled.supabase) return null;
    return runNow();
  }

  function status() {
    return readState(dataDir).lastRun;
  }

  return { runNow, runIfDue, status, accessToken, buildArchive };
}

module.exports = { createBackupService, buildArchive, stripSecrets, localDate };
