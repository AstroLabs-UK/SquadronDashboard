const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPointsService } = require('../lib/pointsService');

function setup(data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-local-'));
  const store = { load: () => data };
  const svc = createPointsService({ store, dataDir: dir, log: { error() {}, log() {}, warn() {} } });
  return { svc, dir };
}

test('device mode never reads the sheet', async () => {
  let fetched = false;
  const store = { load: () => ({ leaderboardStorage: 'device', leaderboardCsvUrl: 'https://sheet' }) };
  const svc = createPointsService({ store, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-l-')), fetchImpl: async () => { fetched = true; return { ok: true, text: async () => '' }; }, log: { error() {} } });
  const r = await svc.refresh();
  assert.equal(r.skipped, true);
  assert.equal(fetched, false);
});

test('device mode: awards count against the local roster, with nothing pushed to a sheet', async () => {
  const { svc } = setup({ leaderboardStorage: 'device', pointsWebhookUrl: 'https://script' });
  svc.db.setSnapshot([{ name: 'Jane Smith', flight: 'Alpha' }, { name: 'Sam Jones', flight: 'Bravo' }], Date.now());
  svc.db.addAward({ id: 'a1', name: 'Jane Smith', categoryId: 'x', categoryLabel: 'X', points: 5, reason: '' });
  const lb = svc.db.leaderboard({ limit: 20, flightLimit: 8 });
  const jane = lb.rows.find(r => r.name === 'Jane Smith');
  assert.ok(jane, 'Jane is on the board');
  assert.equal(jane.points, 5);
  assert.equal(svc.db.pending().length, 1, 'award is still local');
});
