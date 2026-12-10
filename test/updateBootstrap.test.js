// Windows/Node equivalent of test/bootstrapUpdate.test.js: scripts/update.js should run a copy of
// ITSELF fetched fresh from GitHub rather than trusting whatever is on disk (see bootstrapUpdate()
// in that file). Uses two real local git repos - no network, no mocking of git.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execSync } = require('child_process');

const root = path.join(__dirname, '..');
const haveGit = (() => { try { execFileSync('git', ['--version']); return true; } catch (e) { return false; } })();

function git(cwd, args) { execFileSync('git', args, { cwd, stdio: 'pipe' }); }
function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '--quiet', '-b', 'Stable']);
  git(dir, ['config', 'user.email', 'a@b.test']);
  git(dir, ['config', 'user.name', 'Test']);
}
function commitAll(dir, msg) { git(dir, ['add', '-A']); git(dir, ['commit', '--quiet', '-m', msg]); }

test('scripts/update.js runs the copy fetched from "GitHub", not a broken local one', { skip: !haveGit && 'git not available' }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-win-bootstrap-'));
  const origin = path.join(base, 'origin');
  const device = path.join(base, 'device');

  // "GitHub": a scripts/update.js that just proves it ran, against the real SQNDASH_DIR.
  initRepo(origin);
  fs.mkdirSync(path.join(origin, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(origin, 'scripts', 'update.js'),
    "const fs=require('fs'),path=require('path');" +
    "const d=process.env.SQNDASH_DIR;" +
    "fs.mkdirSync(path.join(d,'data'),{recursive:true});" +
    "fs.writeFileSync(path.join(d,'data','which-ran'),'good');");
  commitAll(origin, 'good update.js');

  // Device: cloned from origin, but its own scripts/update.js is broken.
  execFileSync('git', ['clone', '--quiet', origin, device]);
  fs.writeFileSync(path.join(device, 'scripts', 'update.js'), 'this is not valid javascript (((');
  // Only the two files this test exercises need to be real; copy the rest of the module graph
  // bootstrapUpdate() itself needs from the real repo, since the "device" clone is minimal.
  fs.mkdirSync(path.join(device, 'lib'), { recursive: true });
  for (const f of ['git.js', 'release.js']) fs.copyFileSync(path.join(root, 'lib', f), path.join(device, 'lib', f));
  fs.copyFileSync(path.join(root, 'autoUpdate.js'), path.join(device, 'autoUpdate.js'));
  // autoUpdate.js requires a couple more lib files transitively - bring in anything it needs.
  for (const f of fs.readdirSync(path.join(root, 'lib'))) {
    if (!fs.existsSync(path.join(device, 'lib', f))) fs.copyFileSync(path.join(root, 'lib', f), path.join(device, 'lib', f));
  }
  // Use the REAL bootstrapUpdate() logic by requiring the device's own (broken-entry but
  // otherwise real) scripts/update.js is not possible since it's broken - so exercise the bootstrap
  // by invoking it as a child process the same way sqndash.ps1 / the web route do.
  fs.writeFileSync(path.join(device, 'scripts', 'bootstrap-entry.js'),
    `process.env.SQNDASH_DIR = ${JSON.stringify(device)};\n` +
    `const { bootstrapUpdate } = require(${JSON.stringify(path.join(root, 'scripts', 'update.js'))});\n` +
    `(async () => { const rc = await bootstrapUpdate(['--check']); process.exit(rc === null ? 99 : rc); })();\n`);

  const markerPath = path.join(device, 'data', 'which-ran');
  assert.equal(fs.existsSync(markerPath), false);

  // bootstrapUpdate() resolves `cwd` from SQNDASH_DIR read at module-load time of the REAL
  // scripts/update.js (this repo), so point it at the device repo via env, and give it the
  // device's own git remote/channel context by running with cwd = device.
  execFileSync(process.execPath, [path.join(device, 'scripts', 'bootstrap-entry.js')],
    { cwd: device, env: { ...process.env, SQNDASH_DIR: device }, stdio: 'pipe' });

  assert.equal(fs.existsSync(markerPath), true, 'the fetched scripts/update.js never ran');
  assert.equal(fs.readFileSync(markerPath, 'utf8').trim(), 'good');

  const wt = execSync('git worktree list', { cwd: device }).toString();
  assert.equal(wt.trim().split('\n').length, 1, 'left a worktree behind:\n' + wt);
});
