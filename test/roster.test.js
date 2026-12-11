const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRoster, parsePoints } = require('../lib/roster');
const { parseCsv } = require('../lib/csv');

// Shaped like the real Leaderboard tab: a ranked section, then the ALL CADETS roster with a helper column.
const sheet = [
  'SQUADRON LEADERBOARD,,,',
  ',,,',
  'LEADERBOARD - RANKED,,,',
  'Rank,Name,Flight,Total Points',
  '1,Maftei,BAE,49',
  '2,Harman,Apache,41',
  ',,,',
  'ALL CADETS,,,',
  ',,,',
  'Name,Flight,Total Points,',
  'Maftei,BAE,49,49.000912',
  'Harman,Apache,41,41.000911',
  'Fowell,N/A,"1,250",1250.0009',
  ',,,',
  'Prowse,BAE,18,18.000911',
  'maftei,BAE,49,49.00091',
  ',,,-999999',
  ',,,-999999',
  'Broken,Red,abc,0'
].join('\n');

test('reads the ALL CADETS roster, not the ranked list above it', () => {
  const r = parseRoster(parseCsv(sheet));
  assert.deepEqual(r.map(c => c.name), ['Fowell', 'Harman', 'Maftei', 'Prowse']);
});

test('keeps name, flight and total points, and only those', () => {
  const r = parseRoster(parseCsv(sheet));
  const maftei = r.find(c => c.name === 'Maftei');
  assert.deepEqual(maftei, { name: 'Maftei', flight: 'BAE', points: 49 });
  assert.equal(r.find(c => c.name === 'Fowell').points, 1250);
});

test('skips blank rows, filler rows, duplicate names and unreadable points', () => {
  const r = parseRoster(parseCsv(sheet));
  assert.equal(r.filter(c => c.name === 'Maftei').length, 1, 'duplicate name kept once');
  assert.ok(!r.some(c => c.name === 'Broken'), 'unreadable points skipped');
  assert.ok(!r.some(c => c.points <= -999999));
});

test('returns an empty roster when there is no name/points header', () => {
  assert.deepEqual(parseRoster(parseCsv('hello,world\n1,2')), []);
});

test('parsePoints handles separators and blanks', () => {
  assert.equal(parsePoints('£1,250'), 1250);
  assert.equal(parsePoints(''), 0);
  assert.ok(Number.isNaN(parsePoints('x')));
});
