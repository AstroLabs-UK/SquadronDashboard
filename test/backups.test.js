const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const backupConfig = require('../lib/backupConfig');
const { putObject } = require('../lib/r2');
const googleDevice = require('../lib/googleDevice');
const { createBackupService, buildArchive, stripSecrets } = require('../lib/backupService');

const quiet = { error() {}, log() {} };
function dir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-backup-')); }
const resp = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

test('secrets are never shown to the browser', () => {
  const cfg = backupConfig.applyUpdate(backupConfig.DEFAULTS, {
    googleClientId: 'id.apps.googleusercontent.com', googleClientSecret: 'TOPSECRET',
    r2: { accountId: 'acc', bucketA: 'a', bucketB: 'b', accessKeyId: 'AK', secretAccessKey: 'R2SECRET' },
    supabase: { url: 'https://x.supabase.co/', serviceKey: 'SBKEY' }
  });
  const view = JSON.stringify(backupConfig.publicView(cfg));
  for (const s of ['TOPSECRET', 'R2SECRET', 'SBKEY']) assert.ok(!view.includes(s), 'leaked ' + s);
  assert.equal(backupConfig.publicView(cfg).r2.hasSecretAccessKey, true);
  assert.equal(cfg.supabase.url, 'https://x.supabase.co', 'trailing slash removed');
});

test('an empty secret field keeps the stored secret', () => {
  const a = backupConfig.applyUpdate(backupConfig.DEFAULTS, { googleClientSecret: 'KEEP' });
  const b = backupConfig.applyUpdate(a, { googleClientSecret: '' });
  assert.equal(b.googleClientSecret, 'KEEP');
});

test('the backup archive contains no secrets', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'data.json'), JSON.stringify({ squadronName: 'X', pointsWebhookSecret: 'WHSECRET', supabase: { url: 'u', serviceKey: 'SBSECRET' } }));
  const { buffer, name } = buildArchive({ dataDir: d, now: Date.UTC(2026, 11, 11, 3) });
  const text = zlib.gunzipSync(buffer).toString('utf8');
  assert.ok(!text.includes('WHSECRET') && !text.includes('SBSECRET'));
  assert.ok(text.includes('"squadronName":"X"'));
  assert.match(name, /^sqndash-\d{4}-\d{2}-\d{2}\.json\.gz$/);
  assert.equal(stripSecrets({ a: 1 }).a, 1);
});

test('R2 upload is signed and sends the body to the right bucket path', async () => {
  let seen;
  await putObject({
    r2: { accountId: 'acc123', accessKeyId: 'AK', secretAccessKey: 'SK' }, bucket: 'my-bucket', key: 'backups/x.json.gz',
    body: Buffer.from('hello'), fetchImpl: async (url, opts) => { seen = { url, opts }; return resp(200); }
  });
  assert.equal(seen.url, 'https://acc123.r2.cloudflarestorage.com/my-bucket/backups/x.json.gz');
  assert.match(seen.opts.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AK\//);
  assert.equal(seen.opts.body.toString(), 'hello');
});

test('an R2 error is reported with the bucket name', async () => {
  await assert.rejects(
    putObject({ r2: { accountId: 'a', accessKeyId: 'AK', secretAccessKey: 'SK' }, bucket: 'b2', key: 'k', body: 'x', fetchImpl: async () => resp(403, { message: 'denied' }) }),
    /bucket b2 returned HTTP 403/
  );
});

test('a run writes the same archive to both buckets, and one failing bucket does not stop the other', async () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'data.json'), '{}');
  backupConfig.save(d, backupConfig.applyUpdate(backupConfig.DEFAULTS, {
    r2: { accountId: 'acc', bucketA: 'good', bucketB: 'bad', accessKeyId: 'AK', secretAccessKey: 'SK' },
    enabled: { r2: true, drive: false, supabase: false }
  }));
  const hits = [];
  const svc = createBackupService({ dataDir: d, log: quiet, fetchImpl: async (url, opts = {}) => {
    if (opts.method === 'PUT') hits.push(url); // uploads only; retention lists and deletes are separate
    if (opts.method === 'GET') return { ok: true, status: 200, text: async () => '<ListBucketResult></ListBucketResult>' };
    return url.includes('/bad/') ? resp(500, { message: 'boom' }) : resp(200);
  } });
  const run = await svc.runNow();
  assert.equal(hits.length, 2);
  assert.equal(run.results['r2:good'].ok, true);
  assert.equal(run.results['r2:bad'].ok, false);
  assert.match(run.results['r2:bad'].error, /500/);
  assert.equal(svc.status().results['r2:good'].ok, true);
});

test('Drive is skipped when not connected, and reports why', async () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'data.json'), '{}');
  backupConfig.save(d, backupConfig.applyUpdate(backupConfig.DEFAULTS, { enabled: { drive: true, r2: false, supabase: false } }));
  const svc = createBackupService({ dataDir: d, log: quiet, fetchImpl: async () => resp(200) });
  const run = await svc.runNow();
  assert.equal(run.results.drive.ok, false);
  assert.match(run.results.drive.error, /not connected/);
});

test('runIfDue waits for the set time and runs only once a day', async () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'data.json'), '{}');
  backupConfig.save(d, backupConfig.applyUpdate(backupConfig.DEFAULTS, { dailyAt: '03:00', r2: { accountId: 'acc', bucketA: 'a', bucketB: '', accessKeyId: 'AK', secretAccessKey: 'SK' }, enabled: { r2: true, drive: false, supabase: false } }));
  let t = new Date(2026, 11, 11, 2, 30).getTime();
  let calls = 0;
  const svc = createBackupService({ dataDir: d, log: quiet, now: () => t, fetchImpl: async () => { calls++; return resp(200); } });
  assert.equal(svc.runIfDue(), null, 'too early');
  t = new Date(2026, 11, 11, 3, 5).getTime();
  await svc.runIfDue();
  const after = calls;
  t = new Date(2026, 11, 11, 9, 0).getTime();
  assert.equal(svc.runIfDue(), null, 'already ran today');
  assert.ok(after > 0);
  assert.equal(calls, after);
});

test('Google device flow reports pending, then done with a refresh token', async () => {
  const seq = [resp(428, { error: 'authorization_pending' }), resp(200, { refresh_token: 'RT', access_token: 'AT', expires_in: 3600 })];
  const fetchImpl = async () => seq.shift();
  assert.equal((await googleDevice.pollDeviceFlow({ clientId: 'c', clientSecret: 's', deviceCode: 'd', fetchImpl })).state, 'pending');
  const done = await googleDevice.pollDeviceFlow({ clientId: 'c', clientSecret: 's', deviceCode: 'd', fetchImpl });
  assert.equal(done.state, 'done');
  assert.equal(done.refreshToken, 'RT');
});

test('Google device flow maps refusal, expiry and slow_down', async () => {
  const run = async body => (await googleDevice.pollDeviceFlow({ clientId: 'c', clientSecret: 's', deviceCode: 'd', fetchImpl: async () => resp(400, body) })).state;
  assert.equal(await run({ error: 'access_denied' }), 'denied');
  assert.equal(await run({ error: 'expired_token' }), 'expired');
  assert.equal(await run({ error: 'slow_down' }), 'slow_down');
});

test('a revoked Google grant is reported so the user is asked to sign in again', async () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'data.json'), '{}');
  backupConfig.save(d, { ...backupConfig.DEFAULTS, googleClientId: 'c', googleClientSecret: 's', googleRefreshToken: 'OLD', enabled: { drive: true, r2: false, supabase: false } });
  const svc = createBackupService({ dataDir: d, log: quiet, fetchImpl: async () => resp(400, { error: 'invalid_grant' }) });
  await assert.rejects(svc.accessToken(), /invalid_grant|HTTP|invalid/);
  assert.equal(backupConfig.load(d).googleRefreshToken, '', 'stored token cleared');
});
