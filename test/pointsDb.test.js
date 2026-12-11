const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { PointsDb, KEEP_COVERED_MS } = require('../lib/pointsDb');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-pointsdb-'));
  return path.join(dir, 'points-db.json.gz');
}
function clock(start = 1000) {
  let t = start;
  return { now: () => t, set: v => { t = v; }, tick: d => { t += d; } };
}
const quiet = { error() {}, log() {} };

test('sheet totals are the baseline; pending awards add on top', () => {
  const c = clock();
  const db = new PointsDb({ file: tmpFile(), now: c.now, log: quiet });
  db.setSnapshot([{ name: 'Alice', flight: 'Red', points: 10 }, { name: 'Bob', flight: 'Blue', points: 5 }], 1000);
  c.tick(100);
  db.addAward({ name: 'Alice', categoryId: 'b', categoryLabel: 'Parade', points: 2 });
  const lb = db.leaderboard();
  assert.equal(lb.rows[0].name, 'Alice');
  assert.equal(lb.rows[0].points, 12);
});

test('an award the sheet already includes is not counted twice', () => {
  const c = clock();
  const db = new PointsDb({ file: tmpFile(), now: c.now, log: quiet });
  db.setSnapshot([{ name: 'Alice', flight: 'Red', points: 10 }], 1000);
  c.set(1100);
  const { award } = db.addAward({ name: 'Alice', categoryId: 'b', points: 2 });
  db.markSynced(award.id, 1200);
  assert.equal(db.leaderboard().rows[0].points, 12, 'synced after the last read: still counted');
  db.setSnapshot([{ name: 'Alice', flight: 'Red', points: 12 }], 1300);
  assert.equal(db.leaderboard().rows[0].points, 12, 'a read after the sync already includes it: counted once');
});

test('a read taken before the sync finished does not hide the award', () => {
  const c = clock();
  const db = new PointsDb({ file: tmpFile(), now: c.now, log: quiet });
  db.setSnapshot([{ name: 'Alice', flight: 'Red', points: 10 }], 1000);
  c.set(1100);
  const { award } = db.addAward({ name: 'Alice', categoryId: 'b', points: 2 });
  db.markSynced(award.id, 1500);
  // the snapshot was read at 1000, before the sync at 1500, so it cannot include the award
  assert.equal(db.leaderboard().rows[0].points, 12);
});

test('adding the same award id twice saves one award', () => {
  const db = new PointsDb({ file: tmpFile(), log: quiet });
  db.setSnapshot([{ name: 'Alice', flight: 'Red', points: 0 }], 1);
  const a = db.addAward({ id: 'abc', name: 'Alice', categoryId: 'b', points: 2 });
  const b = db.addAward({ id: 'abc', name: 'Alice', categoryId: 'b', points: 2 });
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(db.pending().length, 1);
  assert.equal(db.leaderboard().rows[0].points, 2);
});

test('data survives a reload and is stored compressed', () => {
  const file = tmpFile();
  const db = new PointsDb({ file, log: quiet });
  db.setSnapshot([{ name: 'Alice', flight: 'Red', points: 7 }], 1);
  db.addAward({ id: 'x1', name: 'Alice', categoryId: 'b', points: 2 });
  const again = new PointsDb({ file, log: quiet });
  assert.equal(again.leaderboard().rows[0].points, 9);
  const raw = fs.readFileSync(file);
  assert.equal(raw[0], 0x1f, 'gzip magic bytes');
  assert.ok(zlib.gunzipSync(raw).toString('utf8').includes('"Alice"'));
  assert.ok(!fs.existsSync(file + '.tmp'), 'no temp file left behind');
});

test('an unreadable file is moved aside, not silently lost, and the app starts empty', () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'this is not gzip');
  const logs = [];
  const db = new PointsDb({ file, log: { error: m => logs.push(m), log() {} } });
  assert.deepEqual(db.leaderboard().rows, []);
  const aside = fs.readdirSync(path.dirname(file)).find(f => f.includes('unreadable'));
  assert.ok(aside, 'bad file kept for inspection');
  assert.equal(logs.length, 1);
});

test('flight totals skip blank and N/A flights', () => {
  const db = new PointsDb({ file: tmpFile(), log: quiet });
  db.setSnapshot([
    { name: 'A', flight: 'Red', points: 10 },
    { name: 'B', flight: 'red', points: 5 },
    { name: 'C', flight: 'N/A', points: 99 },
    { name: 'D', flight: '', points: 99 }
  ], 1);
  assert.deepEqual(db.leaderboard().flightRows, [{ flight: 'Red', points: 15 }]);
});

test('prune removes only old awards the sheet already has', () => {
  const c = clock(0);
  const db = new PointsDb({ file: tmpFile(), now: c.now, log: quiet });
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 10);
  c.set(20);
  const old = db.addAward({ id: 'old', name: 'A', categoryId: 'b', points: 1 }).award;
  db.markSynced(old.id, 30);
  db.markRemoteSynced(old.id, 30);
  const pendingOld = db.addAward({ id: 'pend', name: 'A', categoryId: 'b', points: 1 }).award;
  c.set(KEEP_COVERED_MS + 1000);
  db.setSnapshot([{ name: 'A', flight: '', points: 1 }], KEEP_COVERED_MS + 500);
  const removed = db.prune();
  assert.equal(removed, 1);
  assert.deepEqual(db.pending().map(a => a.id), [pendingOld.id], 'pending award is never pruned');
});

test('prune waits until both the sheet and Supabase have the award', () => {
  const c = clock(0);
  const db = new PointsDb({ file: tmpFile(), now: c.now, log: quiet });
  db.setSnapshot([{ name: 'A', flight: '', points: 0 }], 10);
  c.set(20);
  const a = db.addAward({ id: 'half', name: 'A', categoryId: 'b', points: 1 }).award;
  db.markSynced(a.id, 30);
  c.set(KEEP_COVERED_MS + 1000);
  db.setSnapshot([{ name: 'A', flight: '', points: 1 }], KEEP_COVERED_MS + 500);
  assert.equal(db.prune(), 0, 'not yet on Supabase, so kept');
  db.markRemoteSynced(a.id, 40);
  assert.equal(db.prune(), 1);
});
