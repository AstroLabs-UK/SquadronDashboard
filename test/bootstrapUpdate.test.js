// Proves the actual point of bootstrap-update.sh: a device whose own update.sh is broken still
// picks up a GOOD one from GitHub, because it fetches and runs that instead of trusting disk.
// Builds two real, local git repos (no network) - "origin" (what's on GitHub) and "device" (what's
// on an installed Pi) - so this exercises the real git fetch/worktree code path, not a mock.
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

test('a device with a broken update.sh runs the GOOD one fetched from "GitHub" instead', { skip: !haveGit && 'git not available' }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-bootstrap-'));
  const origin = path.join(base, 'origin'); // stands in for GitHub
  const device = path.join(base, 'device'); // stands in for an installed device

  // "GitHub": a good update.sh that just writes a marker proving IT ran, using the directory the
  // bootstrap tells it to act on (SQNDASH_DIR) rather than its own (temp) location.
  initRepo(origin);
  fs.writeFileSync(path.join(origin, 'update.sh'),
    '#!/usr/bin/env bash\nset -u\nD="${SQNDASH_DIR:-$PWD}"\necho good > "$D/data/which-ran"\nexit 0\n');
  fs.mkdirSync(path.join(origin, 'data'), { recursive: true });
  fs.writeFileSync(path.join(origin, 'data', '.keep'), '');
  commitAll(origin, 'good update.sh');

  // The device: cloned from origin, but its OWN update.sh is broken (bad syntax - won't even run).
  execFileSync('git', ['clone', '--quiet', origin, device]);
  fs.writeFileSync(path.join(device, 'update.sh'), '#!/usr/bin/env bash\nthis is not valid bash ((((\n');
  fs.copyFileSync(path.join(root, 'bootstrap-update.sh'), path.join(device, 'bootstrap-update.sh'));
  fs.chmodSync(path.join(device, 'bootstrap-update.sh'), 0o755);
  fs.mkdirSync(path.join(device, 'data'), { recursive: true });

  const markerPath = path.join(device, 'data', 'which-ran');
  assert.equal(fs.existsSync(markerPath), false);

  execFileSync('bash', [path.join(device, 'bootstrap-update.sh')], { cwd: device, stdio: 'pipe' });

  assert.equal(fs.existsSync(markerPath), true, 'the fetched update.sh never ran');
  assert.equal(fs.readFileSync(markerPath, 'utf8').trim(), 'good',
    'ran the broken on-disk update.sh instead of the one fetched from "GitHub"');

  // No leftover worktree registered against the device's repo.
  const wt = execSync('git worktree list', { cwd: device }).toString();
  assert.equal(wt.trim().split('\n').length, 1, 'left a worktree behind:\n' + wt);
});

test('falls back to the local update.sh when the remote cannot be reached', { skip: !haveGit && 'git not available' }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sqn-bootstrap-offline-'));
  const origin = path.join(base, 'origin');
  const device = path.join(base, 'device');
  initRepo(origin);
  fs.writeFileSync(path.join(origin, 'update.sh'), '#!/usr/bin/env bash\nexit 0\n');
  commitAll(origin, 'init');
  execFileSync('git', ['clone', '--quiet', origin, device]);

  // Point origin at a path that doesn't exist, simulating "GitHub unreachable".
  git(device, ['remote', 'set-url', 'origin', path.join(base, 'does-not-exist')]);
  fs.writeFileSync(path.join(device, 'update.sh'),
    '#!/usr/bin/env bash\nset -u\nD="${SQNDASH_DIR:-$PWD}"\necho local > "$D/data/which-ran"\nexit 0\n');
  fs.copyFileSync(path.join(root, 'bootstrap-update.sh'), path.join(device, 'bootstrap-update.sh'));
  fs.chmodSync(path.join(device, 'bootstrap-update.sh'), 0o755);
  fs.mkdirSync(path.join(device, 'data'), { recursive: true });

  execFileSync('bash', [path.join(device, 'bootstrap-update.sh')], { cwd: device, stdio: 'pipe' });

  assert.equal(fs.readFileSync(path.join(device, 'data', 'which-ran'), 'utf8').trim(), 'local',
    'should have fallen back to the on-disk update.sh when the fetch failed');
});
