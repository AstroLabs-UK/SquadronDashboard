// Backup settings and secrets, kept in data/backup-config.json (owner-only, 0600).
// Kept OUT of data.json on purpose: data.json is snapshotted and copied into backups, and secrets must never be.
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  googleClientId: '',
  googleClientSecret: '',
  googleRefreshToken: '',
  driveFolderId: '',
  r2: { accountId: '', bucketA: '', bucketB: '', accessKeyId: '', secretAccessKey: '' },
  supabase: { url: '', serviceKey: '' },
  enabled: { drive: false, r2: false, supabase: false },
  dailyAt: '03:00'
};

function filePath(dataDir) { return path.join(dataDir, 'backup-config.json'); }

function load(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(dataDir), 'utf8'));
    return { ...DEFAULTS, ...raw, r2: { ...DEFAULTS.r2, ...(raw.r2 || {}) }, supabase: { ...DEFAULTS.supabase, ...(raw.supabase || {}) }, enabled: { ...DEFAULTS.enabled, ...(raw.enabled || {}) } };
  } catch (e) {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}

function save(dataDir, cfg) {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = filePath(dataDir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath(dataDir));
}

// What the browser may see: secrets are replaced by yes/no flags.
function publicView(cfg) {
  return {
    googleClientId: cfg.googleClientId,
    googleSignedIn: !!cfg.googleRefreshToken,
    hasGoogleClientSecret: !!cfg.googleClientSecret,
    driveFolderId: cfg.driveFolderId ? 'set' : '',
    r2: { accountId: cfg.r2.accountId, bucketA: cfg.r2.bucketA, bucketB: cfg.r2.bucketB, accessKeyId: cfg.r2.accessKeyId, hasSecretAccessKey: !!cfg.r2.secretAccessKey },
    supabase: { url: cfg.supabase.url, hasServiceKey: !!cfg.supabase.serviceKey },
    enabled: cfg.enabled,
    dailyAt: cfg.dailyAt
  };
}

// Applies a browser update. Empty secret fields keep the stored secret (so the form never needs re-typing).
function applyUpdate(cfg, body) {
  const b = body && typeof body === 'object' ? body : {};
  const str = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
  const out = { ...cfg, r2: { ...cfg.r2 }, enabled: { ...cfg.enabled }, supabase: { ...cfg.supabase } };
  if (b.googleClientId !== undefined) out.googleClientId = str(b.googleClientId);
  if (str(b.googleClientSecret)) out.googleClientSecret = str(b.googleClientSecret, 300);
  if (b.r2 && typeof b.r2 === 'object') {
    out.r2.accountId = str(b.r2.accountId, 80);
    out.r2.bucketA = str(b.r2.bucketA, 63);
    out.r2.bucketB = str(b.r2.bucketB, 63);
    out.r2.accessKeyId = str(b.r2.accessKeyId, 120);
    if (str(b.r2.secretAccessKey)) out.r2.secretAccessKey = str(b.r2.secretAccessKey, 200);
  }
  if (b.enabled && typeof b.enabled === 'object') {
    for (const k of ['drive', 'r2', 'supabase']) if (typeof b.enabled[k] === 'boolean') out.enabled[k] = b.enabled[k];
  }
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.dailyAt || ''))) out.dailyAt = b.dailyAt;
  if (b.supabase && typeof b.supabase === 'object') {
    if (str(b.supabase.url, 200)) out.supabase.url = str(b.supabase.url, 200).replace(/\/+$/, '');
    if (str(b.supabase.serviceKey, 400)) out.supabase.serviceKey = str(b.supabase.serviceKey, 400);
  }
  return out;
}

module.exports = { load, save, publicView, applyUpdate, DEFAULTS };
