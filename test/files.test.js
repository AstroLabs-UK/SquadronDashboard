// Catches "works on my machine, crashes on the device": every relative require() in the app must
// point at a file that actually exists. If a file is missed when uploading a release to GitHub,
// this fails in CI instead of stopping a room screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const codeDirs = ['.', 'lib', 'routes', 'scripts'];

function jsFiles() {
  return codeDirs.flatMap(d => {
    const dir = path.join(root, d);
    return fs.readdirSync(dir).filter(f => f.endsWith('.js')).map(f => path.join(dir, f));
  });
}

function resolves(from, spec) {
  const base = path.resolve(path.dirname(from), spec);
  return [base, base + '.js', base + '.json', path.join(base, 'index.js')].some(p => fs.existsSync(p) && fs.statSync(p).isFile());
}

test('every relative require() points at a file that exists', () => {
  const missing = [];
  for (const file of jsFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      if (!resolves(file, m[1])) missing.push(path.relative(root, file) + ' -> ' + m[1]);
    }
  }
  assert.deepEqual(missing, [], 'missing files: ' + missing.join(', '));
});

test('the Dockerfile copies every folder the app needs', () => {
  const docker = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  for (const dir of ['lib', 'routes', 'public']) assert.match(docker, new RegExp('COPY ' + dir + ' '), dir + '/ is not copied into the image');
});

// A file named exactly "temp" (no extension) must never be part of the repo. .gitignore stops new
// ones being committed; this fails the test run / CI if one has slipped in (or was already tracked).
test('no file named "temp" is in the project', () => {
  const found = [];
  const skip = new Set(['node_modules', '.git', 'data']);
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'temp') found.push(path.relative(root, full));
    }
  })(root);
  assert.deepEqual(found, [], 'remove these (git rm --cached <file>, then commit): ' + found.join(', '));
});

test('Docker: the entrypoint script exists, is copied, and is not excluded by .dockerignore', () => {
  const docker = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(docker, /COPY docker-entrypoint\.sh /);
  assert.ok(fs.existsSync(path.join(root, 'docker-entrypoint.sh')));
  const ignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8');
  assert.match(ignore, /^!docker-entrypoint\.sh$/m);
  assert.match(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8'), /\*\.sh text eol=lf/);
});

// The check above looks at the folder on disk, so a file that exists locally but was never
// committed still passes. This one asks git: every file the app needs must be TRACKED, i.e. it
// will be in a fresh `git clone`. (Skipped when run outside a git checkout, e.g. from a zip.)
test('every required file is tracked by git (so a fresh clone has it)', t => {
  const { execFileSync } = require('child_process');
  let tracked;
  try {
    tracked = new Set(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean));
  } catch (e) { return t.skip('not a git checkout'); }
  if (!tracked.size) return t.skip('no tracked files');
  const untracked = [];
  for (const file of jsFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const base = path.resolve(path.dirname(file), m[1]);
      const hit = [base, base + '.js', base + '.json', path.join(base, 'index.js')].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
      if (hit && !tracked.has(path.relative(root, hit).split(path.sep).join('/'))) untracked.push(path.relative(root, hit));
    }
  }
  assert.deepEqual([...new Set(untracked)], [], 'required but NOT committed - git add these: ' + untracked.join(', '));
});
