const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PointsDb } = require('../lib/pointsDb');
const { createPointsSync } = require('../lib/pointsSync');

const quiet = { error() {}, log() {} };
function newDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-sync-')), 'db.json.gz');
  return new PointsDb({ file, log: quiet });
}
const okResponse = (body = { ok: true }) => ({ ok: true, status: 200, json: async () => body });
const cfg = { webhook: 'https://script.google.com/macros/s/x/exec', secret: 's' };

test('pushes pending awards in order, with the award id as requestId', async () => {
  const db = newDb();
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  db.addAward({ id: 'two', name: 'A', categoryId: 'c', points: 5 });
  const bodies = [];
  const sync = createPointsSync({ db, getConfig: () => cfg, post: async (url, opts) => { bodies.push(JSON.parse(opts.body)); return okResponse(); } });
  const r = await sync.run();
  assert.equal(r.sent, 2);
  assert.deepEqual(bodies.map(b => b.requestId), ['one', 'two']);
  assert.equal(bodies[0].secret, 's');
  assert.equal(db.pending().length, 0);
});

test('a failure stops the run, keeps the award pending, and records the error', async () => {
  const db = newDb();
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  db.addAward({ id: 'two', name: 'A', categoryId: 'c', points: 5 });
  let calls = 0;
  const sync = createPointsSync({ db, getConfig: () => cfg, post: async () => { calls++; throw new Error('network down'); } });
  const r = await sync.run();
  assert.equal(calls, 1, 'stops after the first failure');
  assert.equal(r.failed, 1);
  assert.equal(db.pending().length, 2);
  assert.equal(db.pending()[0].lastError, 'network down');
});

test('a "duplicate" reply counts as synced', async () => {
  const db = newDb();
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  const sync = createPointsSync({ db, getConfig: () => cfg, post: async () => okResponse({ ok: true, duplicate: true }) });
  await sync.run();
  assert.equal(db.pending().length, 0);
});

test('a script error reply is a failure, not a success', async () => {
  const db = newDb();
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  const sync = createPointsSync({ db, getConfig: () => cfg, post: async () => okResponse({ ok: false, error: 'bad secret' }) });
  await sync.run();
  assert.equal(db.pending().length, 1);
  assert.equal(db.pending()[0].lastError, 'bad secret');
});

test('with no webhook set, awards stay pending and nothing is sent', async () => {
  const db = newDb();
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  let calls = 0;
  const sync = createPointsSync({ db, getConfig: () => ({ webhook: '' }), post: async () => { calls++; return okResponse(); } });
  const r = await sync.run();
  assert.equal(calls, 0);
  assert.equal(r.pending, 1);
  assert.match(r.reason, /not set/);
});

test('overlapping runs do not send the same award twice', async () => {
  const db = newDb();
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 1);
  db.addAward({ id: 'one', name: 'A', categoryId: 'b', points: 2 });
  let calls = 0;
  const sync = createPointsSync({ db, getConfig: () => cfg, post: async () => { calls++; await new Promise(r => setTimeout(r, 20)); return okResponse(); } });
  const [a, b] = await Promise.all([sync.run(), sync.run()]);
  assert.equal(calls, 1);
  assert.equal(b.skipped, true);
  assert.equal(a.sent, 1);
});
