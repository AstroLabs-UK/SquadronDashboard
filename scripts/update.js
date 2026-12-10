#!/usr/bin/env node
// Command-line front end to the update engine (used by sqndash.ps1 on Windows).
//   node scripts/update.js --check     compare this copy with the update target
//   node scripts/update.js --update    update if there is a newer version
//   node scripts/update.js --force     re-apply the target even if already on it
// Exit codes:  0 = up to date / nothing to do   10 = updated (restart needed)
//              11 = behind (--check only)       20 = new version failed its safety check, rolled back
//              1 = could not reach GitHub       3 = not a git checkout / no target
//              4 = could not switch files (git reset failed)   5 = could not read the local commit
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { git, firstWord } = require('../lib/git');
const release = require('../lib/release');
const { checkAndUpdate } = require('../autoUpdate');

// Normally this script acts on its own folder. bootstrapUpdate() below instead runs a copy of
// THIS file fetched fresh from GitHub, from a temp folder - that copy is told the real app folder
// via SQNDASH_DIR, since __dirname would otherwise point at the temp folder.
const cwd = process.env.SQNDASH_DIR ? path.resolve(process.env.SQNDASH_DIR) : path.join(__dirname, '..');
const dataDir = process.env.DATA_DIR || path.join(cwd, 'data');
const ORIGIN = 'https://github.com/AstroLabs-UK/SquadronDashboard.git';

// Written synchronously: on Windows, process.exit() can cut off buffered output when stdout is a
// pipe (which is what PowerShell uses inside a function), and the result line went missing.
function say(msg) {
  try { fs.writeSync(1, msg + '\n'); } catch (e) { console.log(msg); }
}

function codeForResult(r) {
  if (r.updated) return 10;
  if (r.rolledBack) return 20;
  switch (r.reason) {
    case 'fetch failed': return 1;
    case 'not a git repository':
    case 'no remote ref': return 3;
    case 'reset failed': return 4;
    case 'no local HEAD': return 5;
    default: return 0;
  }
}

/** Zip installs have no .git — link to GitHub so --update works. */
async function ensureGitCheckout() {
  if (fs.existsSync(path.join(cwd, '.git'))) return true;
  say('This folder is not a git checkout. Linking to GitHub so updates work…');
  let r = await git(['init'], { cwd });
  if (!r.ok) { say('git init failed: ' + (r.err || r.out)); return false; }
  await git(['remote', 'remove', 'origin'], { cwd });
  r = await git(['remote', 'add', 'origin', ORIGIN], { cwd });
  if (!r.ok) {
    r = await git(['remote', 'set-url', 'origin', ORIGIN], { cwd });
  }
  if (!r.ok) { say('Could not set origin remote'); return false; }
  say('Fetching origin…');
  r = await git(['fetch', '--tags', 'origin'], { cwd, timeout: 120000 });
  if (!r.ok) { say('Could not reach GitHub'); return false; }
  r = await git(['checkout', '-B', 'Stable', 'origin/Stable'], { cwd });
  if (!r.ok) r = await git(['checkout', '-B', 'main', 'origin/main'], { cwd });
  if (!r.ok) {
    say('Could not check out Stable/main from origin');
    return false;
  }
  say('Linked to GitHub (Stable).');
  return true;
}

async function check() {
  if (!fs.existsSync(path.join(cwd, '.git'))) {
    const ok = await ensureGitCheckout();
    if (!ok) return 3;
  }
  say('Fetching from GitHub...');
  if (!(await release.fetchRemote(cwd))) { say('Could not reach GitHub'); return 1; }
  const target = await release.resolveTarget({ cwd, dataDir });
  const localSha = firstWord((await git(['rev-parse', 'HEAD'], { cwd })).out);
  const localShort = firstWord((await git(['rev-parse', '--short', 'HEAD'], { cwd })).out);
  const localMsg = (await git(['log', '-1', '--pretty=%s'], { cwd })).out;
  say('Local:   ' + localShort + '  ' + localMsg);
  if (!target) { say('Target:  (no release tag or origin/Stable found)'); return 3; }
  say('Target:  ' + target.short + '  ' + target.message + '  (' + target.label + ', ' + target.channel + ' channel)');
  if (localSha === target.sha) { say('Status: up to date'); return 0; }
  if (await release.isAncestor(cwd, target.sha, localSha)) { say('Status: this copy is newer than the target - nothing to update'); return 0; }
  const behind = (await git(['rev-list', '--count', 'HEAD..' + target.sha], { cwd })).out || '?';
  say('Status: behind by ' + behind + ' commit(s)');
  return 11;
}

async function update(force) {
  if (!fs.existsSync(path.join(cwd, '.git'))) {
    const ok = await ensureGitCheckout();
    if (!ok) return 3;
  }
  say(force ? 'Forcing an update...' : 'Checking for an update...');
  const r = await checkAndUpdate({ cwd, dataDir, force });
  say('[update] ' + (r.label ? r.label + ': ' : '') + r.reason + (r.detail ? ' - ' + r.detail : ''));
  return codeForResult(r);
}

// Runs this same file fetched fresh from GitHub (via a throwaway git worktree, sharing the same
// .git so it's instant - not a clone) instead of trusting the copy on disk, the same reasoning
// as bootstrap-update.sh on Linux: a bug in the update engine shouldn't be able to strand a
// device running it. Returns an exit code if that ran, or null if we should just run normally
// (not a git checkout, GitHub unreachable, already running the fetched copy, etc).
async function bootstrapUpdate(argv) {
  if (process.env.SQNDASH_BOOTSTRAPPED === '1') return null;
  if (!fs.existsSync(path.join(cwd, '.git'))) return null;
  const channel = release.readChannel(dataDir);
  const branch = channel === 'update' ? 'Update' : 'Stable';
  if (!(await git(['fetch', '--quiet', 'origin', branch], { cwd, timeout: 45000 })).ok) return null;

  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'sqndash-boot-'));
  try {
    if (!(await git(['worktree', 'add', '--quiet', '--detach', wt, 'origin/' + branch], { cwd, timeout: 30000 })).ok) return null;
    const entry = path.join(wt, 'scripts', 'update.js');
    if (!fs.existsSync(entry)) return null;
    return await new Promise(resolve => {
      const child = spawn(process.execPath, [entry, ...argv], {
        cwd: wt,
        stdio: 'inherit',
        env: { ...process.env, SQNDASH_DIR: cwd, SQNDASH_BOOTSTRAPPED: '1' }
      });
      child.on('error', () => resolve(null));
      child.on('exit', code => resolve(code === null ? 1 : code));
    });
  } finally {
    await git(['worktree', 'remove', '--force', wt], { cwd }).catch(() => {});
    try { fs.rmSync(wt, { recursive: true, force: true }); } catch (e) { /* best effort */ }
    await git(['worktree', 'prune', '--quiet'], { cwd }).catch(() => {});
  }
}

if (require.main === module) {
  (async () => {
    const arg = process.argv[2] || '--check';
    const bootstrapped = await bootstrapUpdate(process.argv.slice(2));
    if (bootstrapped !== null) {
      process.exitCode = bootstrapped;
      setTimeout(() => process.exit(bootstrapped), 50);
      return;
    }
    let code;
    if (arg === '--check') code = await check();
    else if (arg === '--update') code = await update(false);
    else if (arg === '--force') code = await update(true);
    else { say('usage: node scripts/update.js --check | --update | --force'); code = 2; }
    process.exitCode = code;
    setTimeout(() => process.exit(code), 300); // output is already written; don't hang on stray handles
  })().catch(e => {
    say('[update] crashed: ' + (e && e.stack ? e.stack : e));
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 300);
  });
}

module.exports = { codeForResult, bootstrapUpdate };
