const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const restore = require('../lib/backupRestore');
const { buildArchive } = require('../lib/backupService');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-restore-')); }

test('archive round-trips and restore keeps this device secrets', () => {
  const src = tmpDir();
  fs.writeFileSync(path.join(src, 'points-db.json.gz'), zlib.gzipSync('{"awards":[1]}'));
  fs.writeFileSync(path.join(src, 'data.json'), JSON.stringify({ unit: 'A', supabase: { url: 'https://x', serviceKey: 'SECRET' }, pointsWebhookSecret: 'HOOK' }));
  const arc = buildArchive({ dataDir: src, now: Date.UTC(2026, 11, 1) });

  const dst = tmpDir();
  fs.writeFileSync(path.join(dst, 'data.json'), JSON.stringify({ unit: 'OLD', supabase: { serviceKey: 'LOCAL-KEY' }, pointsWebhookSecret: 'LOCAL-HOOK' }));
  const r = restore.restoreArchive({ dataDir: dst, buffer: arc.buffer, now: Date.UTC(2026, 11, 2) });
  assert.strictEqual(r.restartRequired, true);
  assert.strictEqual(zlib.gunzipSync(fs.readFileSync(path.join(dst, 'points-db.json.gz'))).toString(), '{"awards":[1]}');
  const set = JSON.parse(fs.readFileSync(path.join(dst, 'data.json'), 'utf8'));
  assert.strictEqual(set.unit, 'A');
  assert.strictEqual(set.supabase.serviceKey, 'LOCAL-KEY');
  assert.strictEqual(set.pointsWebhookSecret, 'LOCAL-HOOK');
  assert.ok(fs.readdirSync(dst).some(f => f.startsWith('data.json.before-restore-')), 'old settings kept');
});

test('restore rejects something that is not a backup', () => {
  assert.throws(() => restore.unpackArchive(Buffer.from('nope')), /not a Squadron Dashboard backup/);
  const bad = zlib.gzipSync(JSON.stringify({ v: 2, pointsDbBase64: '' }));
  assert.throws(() => restore.unpackArchive(bad), /unsupported backup version/);
});

test('cleanupOld deletes only archives older than the cutoff', async () => {
  const day = restore.DAY, now = Date.UTC(2026, 11, 20);
  const listed = [
    { name: 'old', key: 'backups/old', modified: now - 40 * day },
    { name: 'new', key: 'backups/new', modified: now - 2 * day }
  ];
  const deleted = [];
  const c = await restore.cleanupOld({ listed, cutoff: now - 30 * day, deleteOne: async a => { deleted.push(a.name); } });
  assert.deepStrictEqual(deleted, ['old']);
  assert.strictEqual(c.deleted, 1);
});

test('cleanupOld reports a failed delete without stopping the rest', async () => {
  const day = restore.DAY, now = Date.UTC(2026, 11, 20);
  const listed = [
    { name: 'a', modified: now - 40 * day },
    { name: 'b', modified: now - 41 * day }
  ];
  const c = await restore.cleanupOld({ listed, cutoff: now - 30 * day, deleteOne: async a => { if (a.name === 'a') throw new Error('boom'); } });
  assert.strictEqual(c.deleted, 1);
  assert.deepStrictEqual(c.failed, ['a: boom']);
});

test('r2List parses keys and dates from the S3 XML', async () => {
  const xml = `<?xml version="1.0"?><ListBucketResult><Contents><Key>backups/sqndash-2026-12-01.json.gz</Key><LastModified>2026-12-01T03:00:00.000Z</LastModified></Contents><Contents><Key>backups/sqndash-2026-12-02.json.gz</Key><LastModified>2026-12-02T03:00:00.000Z</LastModified></Contents></ListBucketResult>`;
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => xml });
  const out = await restore.r2List({ r2: { accountId: 'acct', accessKeyId: 'k', secretAccessKey: 's' }, bucket: 'bk', fetchImpl, now: Date.UTC(2026, 11, 3) });
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out[0].name, 'sqndash-2026-12-01.json.gz');
  assert.strictEqual(out[0].modified, Date.parse('2026-12-01T03:00:00.000Z'));
});
