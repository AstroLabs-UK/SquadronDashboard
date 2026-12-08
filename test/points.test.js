const test = require('node:test');
const assert = require('node:assert/strict');
const { listCadetNames, validateAward, presetList } = require('../lib/points');
const { parseCsv } = require('../lib/csv');

const sheet = [
  'SQUADRON POINTS,,,',
  ',,,',
  'Name,Flight,Points',
  'Zara,Red,12',
  '"Bob, Jr",Blue,40',
  'alice,Red,50',
  'Alice,Red,50',
  ',,,',
  'Not A Cadet,,999'
].join('\n');

test('lists every cadet under the last Name header, de-duplicated and A-Z, skipping blank rows', () => {
  assert.deepEqual(listCadetNames(parseCsv(sheet)), ['alice', 'Bob, Jr', 'Not A Cadet', 'Zara']);
});

test('uses the ALL CADETS roster (later header), not the ranked section above it', () => {
  const csv = [
    'LEADERBOARD - RANKED,,,',
    'Rank,Name,Flight,Total Points',
    '1,Zara,Red,50',
    ',,,',
    'ALL CADETS,,,',
    'Name,Flight,Total Points',
    'Zara,Red,50',
    'Yusuf,Blue,',
    ',,,',
    'Carl,Blue,'
  ].join('\n');
  assert.deepEqual(listCadetNames(parseCsv(csv)), ['Carl', 'Yusuf', 'Zara']);
});

test('returns empty list when there is no name/points header', () => {
  assert.deepEqual(listCadetNames(parseCsv('foo,bar\n1,2')), []);
});

test('preset categories use the fixed sheet points, ignoring anything sent', () => {
  const r = validateAward({ name: 'Zara', categoryId: 'e', points: 1 }, ['Zara']);
  assert.equal(r.ok, true);
  assert.equal(r.value.points, 30);
  assert.equal(r.value.categoryId, 'e');
  assert.equal(r.value.categoryLabel, 'Annual Camp');
});

test('negative preset (late to parade) is -2', () => {
  assert.equal(validateAward({ name: 'Zara', categoryId: 'h' }, ['Zara']).value.points, -2);
});

test('custom addition must be positive, custom deduction must be negative', () => {
  assert.equal(validateAward({ name: 'Zara', categoryId: 'p', points: 7, reason: ' Helped ' }, ['Zara']).value.reason, 'Helped');
  assert.equal(validateAward({ name: 'Zara', categoryId: 'p', points: -3 }, ['Zara']).ok, false);
  assert.equal(validateAward({ name: 'Zara', categoryId: 'o', points: -3 }, ['Zara']).value.points, -3);
  assert.equal(validateAward({ name: 'Zara', categoryId: 'o', points: 3 }, ['Zara']).ok, false);
});

test('refuses unknown cadets, unknown categories, zero, decimals, out of range and missing names', () => {
  assert.equal(validateAward({ name: 'Nobody', categoryId: 'b' }, ['Zara']).ok, false);
  assert.equal(validateAward({ name: 'Zara', categoryId: 'zz' }, ['Zara']).ok, false);
  assert.equal(validateAward({ name: 'Zara', categoryId: 'p', points: 0 }, ['Zara']).ok, false);
  assert.equal(validateAward({ name: 'Zara', categoryId: 'p', points: 1.5 }, ['Zara']).ok, false);
  assert.equal(validateAward({ name: 'Zara', categoryId: 'p', points: 5000 }, ['Zara']).ok, false);
  assert.equal(validateAward({ name: '', categoryId: 'b' }, ['Zara']).ok, false);
});

test('preset list has the 13 fixed categories and no custom ones', () => {
  const ids = presetList().map(p => p.id);
  assert.equal(ids.length, 13);
  assert.equal(ids.includes('p'), false);
  assert.equal(ids.includes('o'), false);
});
