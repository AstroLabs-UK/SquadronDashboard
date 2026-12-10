'use strict';
// Supervised update requests (systemd / Docker). The /edit page drops
// data/update-request.json; the Pi's update watcher (see update.sh) picks it up,
// runs the update and writes data/update-status.json, which getStatus() reads back.
const fs = require('fs');
const path = require('path');

const STALE_SECONDS = 15 * 60; // a "running"/"requested" state older than this is treated as stuck

function requestFile(dataDir) { return path.join(dataDir, 'update-request.json'); }
function statusFile(dataDir) { return path.join(dataDir, 'update-status.json'); }

function getStatus(dataDir) {
  try {
    const st = JSON.parse(fs.readFileSync(statusFile(dataDir), 'utf8'));
    if (!st || typeof st !== 'object') return { state: 'idle' };
    const now = Math.floor(Date.now() / 1000);
    if ((st.state === 'running' || st.state === 'requested') && st.time && now - st.time > STALE_SECONDS) {
      return { state: 'idle', message: 'Previous update did not finish', time: st.time, force: !!st.force };
    }
    return st;
  } catch (e) {
    return { state: 'idle' };
  }
}

function requestUpdate(dataDir) {
  try {
    const st = getStatus(dataDir);
    if (st.state === 'running' || st.state === 'requested') {
      return { ok: false, code: 409, error: 'An update is already in progress' };
    }
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const requestedAt = Date.now();
    const file = requestFile(dataDir);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ requestedAt }));
    fs.renameSync(tmp, file);
    return { ok: true, requestedAt };
  } catch (e) {
    return { ok: false, code: 500, error: 'could not request an update' };
  }
}

module.exports = { getStatus, requestUpdate };
