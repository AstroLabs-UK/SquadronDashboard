const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { backupHealth } = require('../lib/backupService');

function dirWith(cfg, state) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-health-'));
  if (cfg) fs.writeFileSync(path.join(d, 'backup-config.json'), JSON.stringify(cfg));
  if (state) fs.writeFileSync(path.join(d, 'backup-state.json'), JSON.stringify(state));
  return d;
}
const on = { enabled: { drive: true, r2: false, supabase: false } };
const now = Date.UTC(2026, 11, 11, 12);

test('warns when backups are on but none has run', () => {
  assert.equal(backupHealth(dirWith(on, null), now).status, 'WARNING');
});

test('ok after a recent successful run', () => {
  const h = backupHealth(dirWith(on, { lastRun: { at: new Date(now - 3600e3).toISOString(), results: { drive: { ok: true } } } }), now);
  assert.equal(h.status, 'ONLINE');
});

test('warns and names the failing place', () => {
  const h = backupHealth(dirWith(on, { lastRun: { at: new Date(now).toISOString(), results: { drive: { ok: false, error: 'token expired' } } } }), now);
  assert.equal(h.status, 'WARNING');
  assert.match(h.text, /drive \(token expired\)/);
});

test('warns when the last run is over 36 hours old', () => {
  const h = backupHealth(dirWith(on, { lastRun: { at: new Date(now - 37 * 3600e3).toISOString(), results: { drive: { ok: true } } } }), now);
  assert.equal(h.status, 'WARNING');
});

test('says so when off-site backups are not set up', () => {
  const h = backupHealth(dirWith({ enabled: { drive: false, r2: false, supabase: false } }, null), now);
  assert.match(h.text, /not set up/);
});
