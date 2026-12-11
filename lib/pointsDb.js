// Local-first points database. Zero dependencies: one gzip-compressed JSON file, written atomically
// (temp file + rename) so a power cut mid-write can never leave a half-written database.
//
// What it holds
//   snapshot  - the cadet roster as last read from the sheet, with the time it was read (fetchedAt)
//   awards    - every award made on this device, with a stable id, and when it reached the sheet
//
// How totals are worked out (no double counting)
//   The sheet's own totals are the baseline. An award is added on top of the baseline UNLESS the
//   sheet is known to already include it: that is the case when it synced at or before the moment
//   the snapshot was read. So an award that is still pending, or synced after the last read, is
//   counted; once a later read covers it, it is not.
//
// Storage: awards older than 90 days that the sheet already includes are pruned, so the file
// stays small for years of use.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const VERSION = 1;
const KEEP_COVERED_MS = 90 * 24 * 60 * 60 * 1000;
const BLANK_FLIGHTS = new Set(['', 'n/a', 'na', '-', 'none', 'null']);

function emptyState() {
  return { v: VERSION, snapshot: null, awards: [] };
}

class PointsDb {
  constructor({ file, now = () => Date.now(), log = console } = {}) {
    if (!file) throw new Error('PointsDb needs a file path');
    this.file = file;
    this.now = now;
    this.log = log;
    this.state = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return emptyState();
      const json = zlib.gunzipSync(fs.readFileSync(this.file)).toString('utf8');
      const obj = JSON.parse(json);
      if (!obj || obj.v !== VERSION || !Array.isArray(obj.awards)) throw new Error('unrecognised file shape');
      return obj;
    } catch (e) {
      // Never lose the file silently: move the unreadable copy aside and start clean.
      const aside = this.file + '.unreadable-' + this.now();
      try { fs.renameSync(this.file, aside); } catch (e2) { /* ignore */ }
      this.log.error(`[points-db] could not read ${this.file} (${e.message}); moved it to ${aside}`);
      return emptyState();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    const buf = zlib.gzipSync(Buffer.from(JSON.stringify(this.state)), { level: 9 });
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, this.file);
  }

  // ----- roster snapshot -----
  setSnapshot(cadets, fetchedAt = this.now()) {
    this.state.snapshot = {
      fetchedAt,
      cadets: (cadets || []).map(c => ({ name: String(c.name), flight: String(c.flight || ''), points: Number(c.points) || 0 }))
    };
    this.save();
  }

  getSnapshot() {
    return this.state.snapshot;
  }

  cadetNames() {
    const snap = this.state.snapshot;
    return snap ? snap.cadets.map(c => c.name) : [];
  }

  // ----- awards -----
  // Adding the same id twice returns the existing award (safe against double-submits and retries).
  addAward({ id, name, categoryId, categoryLabel, points, reason }) {
    const awardId = String(id || crypto.randomUUID()).slice(0, 80);
    const existing = this.state.awards.find(a => a.id === awardId);
    if (existing) return { award: existing, duplicate: true };
    const award = {
      id: awardId,
      name: String(name),
      categoryId: String(categoryId),
      categoryLabel: String(categoryLabel || ''),
      points: Number(points),
      reason: String(reason || ''),
      createdAt: this.now(),
      syncedAt: null,
      remoteSyncedAt: null,
      attempts: 0,
      lastError: null
    };
    this.state.awards.push(award);
    this.save();
    return { award, duplicate: false };
  }

  pending() {
    return this.state.awards.filter(a => !a.syncedAt).sort((a, b) => a.createdAt - b.createdAt);
  }

  markSynced(id, at = this.now()) {
    const a = this.state.awards.find(x => x.id === id);
    if (!a) return;
    a.syncedAt = at;
    a.lastError = null;
    this.save();
  }

  // Supabase keeps its own sync marker, separate from the sheet's, so each destination catches up independently.
  pendingRemote() {
    return this.state.awards.filter(a => !a.remoteSyncedAt).sort((a, b) => a.createdAt - b.createdAt);
  }

  markRemoteSynced(id, at = this.now()) {
    const a = this.state.awards.find(x => x.id === id);
    if (!a) return;
    a.remoteSyncedAt = at;
    this.save();
  }

  markFailed(id, error) {
    const a = this.state.awards.find(x => x.id === id);
    if (!a) return;
    a.attempts = (a.attempts || 0) + 1;
    a.lastError = String(error || 'unknown error').slice(0, 200);
    this.save();
  }

  // An award counts toward totals unless the sheet snapshot already includes it.
  _counted(a) {
    const snap = this.state.snapshot;
    if (!snap) return true;
    return !(a.syncedAt && a.syncedAt <= snap.fetchedAt);
  }

  // ----- totals -----
  totals() {
    const byName = new Map();
    const snap = this.state.snapshot;
    if (snap) {
      for (const c of snap.cadets) byName.set(c.name.toLowerCase(), { name: c.name, flight: c.flight, points: c.points });
    }
    for (const a of this.state.awards) {
      if (!this._counted(a)) continue;
      const key = a.name.toLowerCase();
      if (!byName.has(key)) byName.set(key, { name: a.name, flight: '', points: 0 });
      byName.get(key).points += a.points;
    }
    return [...byName.values()];
  }

  // Same shape the dashboard already reads: { rows, flightRows }.
  leaderboard({ limit = 20, flightLimit = 8 } = {}) {
    const all = this.totals();
    const rows = all
      .slice()
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }))
      .slice(0, limit)
      .map(c => ({ name: c.name, points: c.points, flight: c.flight || null }));

    const flights = new Map();
    for (const c of all) {
      const label = (c.flight || '').trim();
      const key = label.toLowerCase();
      if (BLANK_FLIGHTS.has(key)) continue;
      if (!flights.has(key)) flights.set(key, { flight: label, points: 0 });
      flights.get(key).points += c.points;
    }
    const flightRows = [...flights.values()]
      .sort((a, b) => b.points - a.points)
      .slice(0, flightLimit);

    return { rows, flightRows: flightRows.length ? flightRows : null };
  }

  // Drops awards that are safely in the sheet and older than 90 days. Returns how many were removed.
  prune() {
    const snap = this.state.snapshot;
    if (!snap) return 0;
    const cutoff = this.now() - KEEP_COVERED_MS;
    const before = this.state.awards.length;
    this.state.awards = this.state.awards.filter(a => !(a.syncedAt && a.syncedAt <= snap.fetchedAt && a.remoteSyncedAt && a.createdAt < cutoff));
    const removed = before - this.state.awards.length;
    if (removed) this.save();
    return removed;
  }
}

module.exports = { PointsDb, KEEP_COVERED_MS };
