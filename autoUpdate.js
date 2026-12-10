// In-process update engine, used by:
//   - the automatic update check on hosts that run Node directly (Windows / bare Node)
//   - the "Force update" button on /edit (when not managed by systemd/Docker)
//   - scripts/update.js, which sqndash.ps1 calls on Windows
//
// What it does, in order:
//   1. Fetch from GitHub and work out the target version (see lib/release.js - by default
//      the newest release tag, not the tip of Update).
//   2. Never downgrade a device that is already at or ahead of the target (unless forced).
//   3. Reset to the target, and only run `npm install` if package.json actually changed.
//   4. CANARY: start a throw-away copy of the new code and wait for it to answer /healthz.
//   5. If that fails, roll back to the previous version, remember the bad release so it
//      isn't retried every few minutes, and leave the running dashboard untouched.
// Settings in data/ are git-ignored and are never touched.
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { spawnReplacement } = require('./lib/restart');
const { git, firstWord } = require('./lib/git');
const release = require('./lib/release');
const { runCanary } = require('./lib/canary');
const guard = require('./lib/settingsGuard');

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

function run(cmd, opts = {}) {
  return new Promise(resolve => {
    exec(cmd, {
      cwd: opts.cwd,
      timeout: opts.timeout || 60000,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) }
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, out: (stdout || '').trim(), err: (stderr || '').trim() });
    });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// `git reset --hard` can fail on Windows for a moment (a file briefly locked by antivirus or an
// editor) or because a crashed git left .git/index.lock behind. Clear a stale lock and try once more.
async function resetHard(cwd, sha) {
  let r = await git(['reset', '--hard', sha], { cwd, timeout: 30000 });
  if (r.ok) return r;
  try {
    const lock = path.join(cwd, '.git', 'index.lock');
    if (Date.now() - fs.statSync(lock).mtimeMs > 30000) fs.unlinkSync(lock);
  } catch (e) { /* no lock */ }
  await sleep(1500);
  r = await git(['reset', '--hard', sha], { cwd, timeout: 30000 });
  return r;
}

function writeStatus(dataDir, state, message, extra = {}) {
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    let prevForce = false;
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(dataDir, 'update-status.json'), 'utf8'));
      prevForce = !!(prev && prev.force);
    } catch (e) { /* ignore */ }
    const payload = JSON.stringify({
      state,
      message: String(message || '').slice(0, 500),
      time: Math.floor(Date.now() / 1000),
      force: extra.force != null ? !!extra.force : prevForce
    });
    const file = path.join(dataDir, 'update-status.json');
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, payload);
    fs.renameSync(tmp, file);
  } catch (e) { /* best effort */ }
}

// Flag for /status: code on disk is newer than the running process until next launch
function writeRestartPending(dataDir, info) {
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'restart-pending.json');
    fs.writeFileSync(file, JSON.stringify({
      label: (info && info.label) || '',
      short: (info && info.short) || '',
      time: Math.floor(Date.now() / 1000)
    }));
  } catch (e) { /* best effort */ }
}
function clearRestartPending(dataDir) {
  try { fs.unlinkSync(path.join(dataDir, 'restart-pending.json')); } catch (e) { /* none */ }
}
function readRestartPending(dataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dataDir, 'restart-pending.json'), 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch (e) { return null; }
}

// systemd (INVOCATION_ID) or Docker (/.dockerenv) already supervises the process and the Pi's
// own update timer handles updates - a second, in-process updater would fight it, and
// re-spawning a detached process outside systemd's control gets it killed.
function isSupervised() {
  return !!process.env.INVOCATION_ID || fs.existsSync('/.dockerenv');
}

async function npmInstallIfNeeded(cwd, depsChanged) {
  if (!fs.existsSync(path.join(cwd, 'package.json'))) return { ok: true, skipped: true };
  if (!depsChanged && fs.existsSync(path.join(cwd, 'node_modules'))) return { ok: true, skipped: true };
  // Always use the public registry so a lockfile written behind a private mirror still installs on Pis.
  return run('npm install --omit=dev --no-audit --no-fund --registry=https://registry.npmjs.org/', { cwd, timeout: 180000 });
}

/**
 * @returns {Promise<{ updated: boolean, reason: string, rolledBack?: boolean, local?: string,
 *                     remote?: string, short?: string, label?: string }>}
 */
async function checkAndUpdate({ cwd, dataDir, force = false, canary = runCanary, snapDir = guard.defaultSnapshotDir(cwd) }) {
  if (!fs.existsSync(path.join(cwd, '.git'))) {
    return { updated: false, reason: 'not a git repository' };
  }
  writeStatus(dataDir, 'running', 'Checking GitHub for updates…');

  if (!(await release.fetchRemote(cwd))) {
    writeStatus(dataDir, 'error', 'Could not reach GitHub');
    return { updated: false, reason: 'fetch failed' };
  }

  const localSha = firstWord((await git(['rev-parse', 'HEAD'], { cwd })).out);
  if (!localSha) {
    writeStatus(dataDir, 'error', 'Could not read local commit');
    return { updated: false, reason: 'no local HEAD' };
  }

  const target = await release.resolveTarget({ cwd, dataDir });
  if (!target) {
    writeStatus(dataDir, 'error', 'No release tag or origin/Stable found on GitHub');
    return { updated: false, reason: 'no remote ref' };
  }

  const localShort = firstWord((await git(['rev-parse', '--short', 'HEAD'], { cwd })).out) || localSha.slice(0, 7);

  if (!force) {
    if (localSha === target.sha) {
      writeStatus(dataDir, 'done', 'Already on the latest version (' + localShort + ', ' + target.label + ')');
      return { updated: false, reason: 'up to date', local: localSha, remote: target.sha };
    }
    // Never downgrade: this copy already contains everything in the target (e.g. a dev checkout ahead of the last release)
    if (await release.isAncestor(cwd, target.sha, localSha)) {
      writeStatus(dataDir, 'done', 'Already on the latest version (' + localShort + ' is newer than ' + target.label + ')');
      return { updated: false, reason: 'ahead of target', local: localSha, remote: target.sha };
    }
    if (release.readSkip(dataDir) === target.sha) {
      writeStatus(dataDir, 'error', 'Skipping ' + target.label + ' (' + target.short + ') - it failed its safety check earlier');
      return { updated: false, reason: 'skipping release that failed earlier', local: localSha, remote: target.sha };
    }
  }

  writeStatus(dataDir, 'running', 'Downloading ' + target.label + '…');
  const depsChanged = await release.dependenciesChanged(cwd, localSha, target.sha);

  // Settings are snapshotted outside the app folder and put back after every code swap, so
  // they survive even a release with a broken/missing .gitignore (see lib/settingsGuard.js)
  const snapped = guard.snapshot(dataDir, snapDir);
  const reset = await resetHard(cwd, target.sha);
  if (!reset.ok) {
    if (snapped) guard.restore(dataDir, snapDir);
    const detail = (reset.err || reset.out || 'unknown').split('\n').slice(0, 3).join(' ');
    writeStatus(dataDir, 'error', 'git reset failed: ' + detail);
    return { updated: false, reason: 'reset failed', detail };
  }
  await git(['clean', '-fd', ...guard.CLEAN_KEEP], { cwd, timeout: 15000 });
  if (snapped) guard.restore(dataDir, snapDir);

  const inst = await npmInstallIfNeeded(cwd, depsChanged);
  writeStatus(dataDir, 'running', 'Testing ' + target.label + ' before switching to it…');
  const check = inst.ok ? await canary({ cwd, dataDir }) : { ok: false, reason: 'npm install failed' };

  if (!check.ok) {
    // Roll back so the running dashboard (and the next restart) keep using the last good version
    await resetHard(cwd, localSha);
    await git(['clean', '-fd', ...guard.CLEAN_KEEP], { cwd, timeout: 15000 });
    if (snapped) guard.restore(dataDir, snapDir);
    if (depsChanged) await npmInstallIfNeeded(cwd, true);
    release.writeSkip(dataDir, target.sha, check.reason);
    writeStatus(dataDir, 'error',
      target.label + ' failed its safety check (' + check.reason + ') - rolled back to ' + localShort);
    return { updated: false, rolledBack: true, reason: 'rolled back: ' + check.reason, local: localSha, remote: target.sha, label: target.label };
  }

  writeStatus(dataDir, 'done', 'Updated to ' + target.label + ' (' + target.short + ') — takes effect on next launch');
  writeRestartPending(dataDir, { label: target.label, short: target.short });
  return { updated: true, reason: 'updated', local: localSha, remote: target.sha, short: target.short, label: target.label };
}

function restartProcess(cwd) {
  // Launch the replacement first (it waits ~2 s for this process to release the port), then exit.
  // If it can't even be launched, stay running rather than leave the dashboard stopped.
  try {
    spawnReplacement({ cwd });
  } catch (e) {
    console.error('[auto-update] could not start the replacement process - staying on the current one', e);
    writeStatus(process.env.DATA_DIR || path.join(cwd, 'data'), 'error', 'Updated, but the restart failed - restart the dashboard manually');
    return;
  }
  process.exit(0);
}

// Shared in-process checker so "at launch", the interval, and "on wake" all share one lock.
let _checkCtx = null; // { cwd, dataDir, busy, lastStartedAt }

async function runUpdateTick(label) {
  if (!_checkCtx) return;
  if (_checkCtx.busy) return;
  const flag = (process.env.AUTO_UPDATE || '').toLowerCase();
  if (flag === '0' || flag === 'false') return;
  if (!fs.existsSync(path.join(_checkCtx.cwd, '.git'))) return;

  _checkCtx.busy = true;
  _checkCtx.lastStartedAt = Date.now();
  try {
    console.log('[auto-update] ' + label + '…');
    const result = await checkAndUpdate({ cwd: _checkCtx.cwd, dataDir: _checkCtx.dataDir, force: false });
    if (result.updated) {
      console.log('[auto-update] applied ' + (result.short || result.remote) + ' — ready on next launch (no restart)');
      return;
    }
    console.log('[auto-update] ' + result.reason);
  } catch (e) {
    console.error('[auto-update] error', e);
    writeStatus(_checkCtx.dataDir, 'error', String(e && e.message ? e.message : e));
  } finally {
    _checkCtx.busy = false;
  }
}

// Fire a check when the room screen wakes (PIN / HDMI). Debounced so rapid wakes do not spam GitHub.
function requestCheckOnWake() {
  if (!_checkCtx) return;
  const since = Date.now() - (_checkCtx.lastStartedAt || 0);
  if (since < 2 * 60 * 1000) {
    console.log('[auto-update] wake check skipped — last check was ' + Math.round(since / 1000) + 's ago');
    return;
  }
  setTimeout(() => runUpdateTick('check on wake'), 1500);
}

function startAutoUpdate({ cwd, dataDir, intervalMs }) {
  const flag = (process.env.AUTO_UPDATE || '').toLowerCase();
  if (flag === '0' || flag === 'false') {
    console.log('[auto-update] disabled (AUTO_UPDATE=0)');
    return;
  }
  if (!fs.existsSync(path.join(cwd, '.git'))) {
    console.log('[auto-update] skipped — no .git folder (e.g. Docker image without git history)');
    return;
  }

  _checkCtx = { cwd, dataDir, busy: false, lastStartedAt: 0 };

  // Under systemd/Docker the host timer does the regular schedule; we still keep _checkCtx
  // so a wake (or manual force) can run an in-process check without fighting respawn.
  if (isSupervised() && flag !== '1' && flag !== 'true') {
    console.log('[auto-update] interval skipped - systemd/Docker timer handles the schedule; wake checks still run');
    return;
  }

  const ms = intervalMs || parseInt(process.env.AUTO_UPDATE_MS || '', 10) || DEFAULT_INTERVAL_MS;
  setTimeout(() => runUpdateTick('check at launch'), 8000);
  setInterval(() => runUpdateTick('scheduled check'), ms);
  console.log('[auto-update] enabled (' + release.readChannel(dataDir) + ' channel) — check at launch, then every ' + Math.round(ms / 60000) + ' min');
}

module.exports = {
  checkAndUpdate, startAutoUpdate, requestCheckOnWake, restartProcess, writeStatus,
  isSupervised, writeRestartPending, clearRestartPending, readRestartPending
};
