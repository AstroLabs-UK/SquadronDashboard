// Finding, downloading, restoring and cleaning up backups in R2 and Google Drive.
// Restore only touches the points database and settings; secrets stay on this device.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { signRequest } = require('./sigv4');
const { objectUrl } = require('./r2');

const PREFIX = 'backups/';
const RETENTION_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

// ---- R2 ----
async function r2List({ r2, bucket, fetchImpl = fetch, now = Date.now() }) {
  const base = `https://${r2.accountId}.r2.cloudflarestorage.com/${bucket}`;
  const url = `${base}?list-type=2&prefix=${encodeURIComponent(PREFIX)}`;
  const auth = signRequest({ method: 'GET', url, body: '', accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, now });
  const res = await fetchImpl(url, { method: 'GET', headers: auth, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`R2 bucket ${bucket} list returned HTTP ${res.status}`);
  const xml = await res.text();
  const out = [];
  const re = /<Contents>([\s\S]*?)<\/Contents>/g;
  let m;
  while ((m = re.exec(xml))) {
    const key = (m[1].match(/<Key>([\s\S]*?)<\/Key>/) || [])[1];
    const lm = (m[1].match(/<LastModified>([\s\S]*?)<\/LastModified>/) || [])[1];
    if (key) out.push({ source: 'r2', bucket, key, name: key.slice(PREFIX.length), modified: lm ? Date.parse(lm) : 0 });
  }
  return out;
}

async function r2Get({ r2, bucket, key, fetchImpl = fetch, now = Date.now() }) {
  const url = objectUrl(r2.accountId, bucket, key);
  const auth = signRequest({ method: 'GET', url, body: '', accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, now });
  const res = await fetchImpl(url, { method: 'GET', headers: auth, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`R2 download returned HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function r2Delete({ r2, bucket, key, fetchImpl = fetch, now = Date.now() }) {
  const url = objectUrl(r2.accountId, bucket, key);
  const auth = signRequest({ method: 'DELETE', url, body: '', accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, now });
  const res = await fetchImpl(url, { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(30000) });
  if (!res.ok && res.status !== 404) throw new Error(`R2 delete returned HTTP ${res.status}`);
}

// ---- Google Drive ----
async function driveList({ accessToken, folderId, fetchImpl = fetch }) {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,createdTime)&pageSize=200`;
  const r = await fetchImpl(url, { headers: { Authorization: 'Bearer ' + accessToken } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Drive list failed (HTTP ' + r.status + ')');
  return (j.files || []).map(f => ({ source: 'drive', id: f.id, name: f.name, modified: Date.parse(f.createdTime) || 0 }));
}

async function driveDownload({ accessToken, id, fetchImpl = fetch }) {
  const r = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('Drive download failed (HTTP ' + r.status + ')');
  return Buffer.from(await r.arrayBuffer());
}

async function driveDelete({ accessToken, id, fetchImpl = fetch }) {
  const r = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + accessToken } });
  if (!r.ok && r.status !== 404) throw new Error('Drive delete failed (HTTP ' + r.status + ')');
}

// ---- Retention: keep 30 days, delete older archives in every place that has them ----
async function cleanupOld({ listed, cutoff, deleteOne }) {
  const old = listed.filter(a => a.modified && a.modified < cutoff);
  const failed = [];
  for (const a of old) {
    try { await deleteOne(a); } catch (e) { failed.push(a.name + ': ' + e.message); }
  }
  return { deleted: old.length - failed.length, failed };
}

// ---- Unpacking and restoring ----
function unpackArchive(buffer) {
  let env;
  try { env = JSON.parse(zlib.gunzipSync(buffer).toString('utf8')); } catch (e) { throw new Error('not a Squadron Dashboard backup'); }
  if (!env || env.v !== 1 || typeof env.pointsDbBase64 !== 'string') throw new Error('unsupported backup version');
  return {
    createdAt: env.createdAt,
    pointsDb: Buffer.from(env.pointsDbBase64, 'base64'),
    settings: env.settings && typeof env.settings === 'object' ? env.settings : {}
  };
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// Keeps copies of what was replaced, so a bad restore can be undone by hand.
function restoreArchive({ dataDir, buffer, now = Date.now() }) {
  const a = unpackArchive(buffer);
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const dbFile = path.join(dataDir, 'points-db.json.gz');
  const setFile = path.join(dataDir, 'data.json');
  if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, path.join(dataDir, `points-db.json.gz.before-restore-${stamp}`));
  if (fs.existsSync(setFile)) fs.copyFileSync(setFile, path.join(dataDir, `data.json.before-restore-${stamp}`));
  writeAtomic(dbFile, a.pointsDb);
  // Settings from the archive never include secrets, so keep this device's own secrets.
  let current = {};
  try { current = JSON.parse(fs.readFileSync(setFile, 'utf8')); } catch (e) { /* none */ }
  const merged = { ...a.settings };
  if (current.supabase && current.supabase.serviceKey) merged.supabase = { ...(merged.supabase || {}), serviceKey: current.supabase.serviceKey };
  if (current.pointsWebhookSecret) merged.pointsWebhookSecret = current.pointsWebhookSecret;
  writeAtomic(setFile, JSON.stringify(merged, null, 2));
  return { createdAt: a.createdAt, restartRequired: true };
}

module.exports = { r2List, r2Get, r2Delete, driveList, driveDownload, driveDelete, cleanupOld, unpackArchive, restoreArchive, RETENTION_DAYS, DAY, PREFIX };
