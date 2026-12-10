const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const { git, firstWord, isSha } = require('../lib/git');
const release = require('../lib/release');
const updater = require('../updater');
const autoUpdate = require('../autoUpdate');

module.exports = function updateRoutes({ cwd, dataDir, requireEditor, limiter }) {
  const router = express.Router();
  let versionCache = { at: 0, body: null };
  const VERSION_TTL_MS = 30 * 1000;

  // Local checkout vs the update target (newest release tag by default - see lib/release.js).
  // The JSON keeps the same shape as before (local / remote / upToDate / behind / ahead) so the
  // /edit page works unchanged; `remote.ref` now says which release or branch is the target.
  router.get('/api/version', limiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (versionCache.body && Date.now() - versionCache.at < VERSION_TTL_MS) {
        return res.json(versionCache.body);
      }
      const head = await git(['rev-parse', 'HEAD'], { cwd });
      if (!isSha(firstWord(head.out))) {
        return res.json({ ok: false, error: 'Not a git checkout or git is not available on this machine', local: null, remote: null });
      }
      const localFull = firstWord(head.out);
      const localShort = firstWord((await git(['rev-parse', '--short', 'HEAD'], { cwd })).out) || localFull.slice(0, 7);
      const localMsg = (await git(['log', '-1', '--pretty=%s'], { cwd })).out || '';
      const local = { full: localFull, short: localShort, message: localMsg };

      await release.fetchRemote(cwd, 15000); // best effort - offline is fine
      const target = await release.resolveTarget({ cwd, dataDir });
      if (!target) {
        return res.json({ ok: true, local, remote: null, upToDate: null, behind: null, ahead: null,
          error: 'Could not find a release tag or origin/Stable — run: git fetch origin' });
      }
      const behind = parseInt((await git(['rev-list', '--count', 'HEAD..' + target.sha], { cwd })).out, 10) || 0;
      const ahead = parseInt((await git(['rev-list', '--count', target.sha + '..HEAD'], { cwd })).out, 10) || 0;
      const body = {
        ok: true,
        local,
        remote: { full: target.sha, short: target.short, message: target.message, ref: target.label },
        channel: target.channel,
        upToDate: localFull === target.sha,
        behind,
        ahead
      };
      versionCache = { at: Date.now(), body };
      res.json(body);
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e && e.message ? e.message : e), local: null, remote: null });
    }
  });

  // Force update. Under systemd or Docker the request is handed to the Pi's update watcher
  // (see updater.js / update.sh). On Windows / bare Node it runs in-process.
  router.post('/api/update', requireEditor, limiter, async (req, res) => {
    try {
      const hasGit = fs.existsSync(path.join(cwd, '.git'));
      const inProcess = hasGit && !autoUpdate.isSupervised() && process.env.UPDATE_IN_PROCESS !== '0';
      if (inProcess) {
        const requestedAt = Date.now();
        autoUpdate.writeStatus(dataDir, 'requested', 'Force update requested…', { force: true });
        res.json({ ok: true, requestedAt, mode: 'in-process' });
        // Respond first, then apply the update in a separate process - not by calling
        // checkAndUpdate() on the modules already loaded into THIS running server. Those were
        // loaded at startup and can't be refreshed without a restart, so a bug fixed on GitHub
        // since this process started would otherwise never be picked up. scripts/update.js
        // fetches a current copy of itself before doing anything else - see bootstrapUpdate()
        // there - so this goes through the same self-healing path as the Pi/CLI updaters.
        setTimeout(() => {
          autoUpdate.writeStatus(dataDir, 'running', 'Force update in progress…', { force: true });
          const child = spawn(process.execPath, [path.join(cwd, 'scripts', 'update.js'), '--force'], {
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, DATA_DIR: dataDir }
          });
          child.stdout.on('data', d => console.log('[update] ' + String(d).trim()));
          child.stderr.on('data', d => console.error('[update] ' + String(d).trim()));
          child.on('error', e => {
            console.error('[update] could not start the updater process', e);
            autoUpdate.writeStatus(dataDir, 'error', String(e && e.message ? e.message : e), { force: true });
          });
        }, 300);
        return;
      }
      const r = updater.requestUpdate(dataDir);
      if (!r.ok) return res.status(r.code).json({ ok: false, error: r.error });
      res.json({ ok: true, requestedAt: r.requestedAt, mode: 'request-file' });
    } catch (e) {
      console.error('[update] could not request update', e);
      res.status(500).json({ ok: false, error: 'could not request an update' });
    }
  });

  router.get('/api/update/status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(updater.getStatus(dataDir));
  });

  return router;
};
