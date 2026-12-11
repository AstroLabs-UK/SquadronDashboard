const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PointsDb } = require('../lib/pointsDb');
const { createSupabaseSync } = require('../lib/supabaseSync');

const quiet = { error() {}, log() {} };
const KEY = 'eyJhbGciOiJIUzI1NiJ9.service-role-test-key-value';
const cfg = { url: 'https://abc.supabase.co', key: KEY, deviceName: 'pi-room' };
function newDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-sb-')), 'db.json.gz');
  const db = new PointsDb({ file, log: quiet });
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  return db;
}
const ok = () => ({ ok: true, status: 201, text: async () => '' });

test('upserts awards to /rest/v1/awards with the service key and marks them remote-synced', async () => {
  const db = newDb();
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', categoryLabel: 'Parade', points: 2, reason: '' });
  let seen;
  const sb = createSupabaseSync({ db, getConfig: () => cfg, fetchImpl: async (url, opts) => { seen = { url, opts, rows: JSON.parse(opts.body) }; return ok(); } });
  const r = await sb.run();
  assert.equal(r.sent, 1);
  assert.equal(seen.url, 'https://abc.supabase.co/rest/v1/awards?on_conflict=id');
  assert.equal(seen.opts.headers.apikey, KEY);
  assert.match(seen.opts.headers.Prefer, /merge-duplicates/);
  assert.equal(seen.rows[0].id, 'one');
  assert.equal(seen.rows[0].category_id, 'b');
  assert.equal(seen.rows[0].device, 'pi-room');
  assert.equal(db.pendingRemote().length, 0);
});

test('keeps the sheet and Supabase markers separate', async () => {
  const db = newDb();
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  const sb = createSupabaseSync({ db, getConfig: () => cfg, fetchImpl: async () => ok() });
  await sb.run();
  assert.equal(db.pending().length, 1, 'still waiting for the sheet');
  assert.equal(db.pendingRemote().length, 0, 'Supabase has it');
});

test('does nothing and says why when Supabase is not configured', async () => {
  const db = newDb();
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  let calls = 0;
  const sb = createSupabaseSync({ db, getConfig: () => ({ url: '', key: '' }), fetchImpl: async () => { calls++; return ok(); } });
  const r = await sb.run();
  assert.equal(calls, 0);
  assert.match(r.reason, /not set up/);
  assert.equal(r.pending, 1);
});

test('rejects a non-https URL rather than sending the key anywhere', async () => {
  const db = newDb();
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  let calls = 0;
  const sb = createSupabaseSync({ db, getConfig: () => ({ url: 'http://evil.example', key: KEY }), fetchImpl: async () => { calls++; return ok(); } });
  await sb.run();
  assert.equal(calls, 0);
});

test('an HTTP error keeps the award pending and records the reason', async () => {
  const db = newDb();
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  const sb = createSupabaseSync({ db, getConfig: () => cfg, fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'JWT expired' }) });
  const r = await sb.run();
  assert.equal(r.failed, 1);
  assert.equal(db.pendingRemote().length, 1);
  assert.match(db.pendingRemote()[0].lastError, /401.*JWT expired/);
});

test('a retried batch is safe: the same ids are upserted, not duplicated', async () => {
  const db = newDb();
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  let n = 0;
  const sb = createSupabaseSync({ db, getConfig: () => cfg, fetchImpl: async () => { n++; if (n === 1) throw new Error('timeout'); return ok(); } });
  await sb.run();
  const r = await sb.run();
  assert.equal(r.sent, 1);
  assert.equal(db.pendingRemote().length, 0);
});
