// Helpers for the /points page: list cadets from the points sheet and validate an award.
// Pure functions (no network / disk) so they can be unit tested.

const MAX_POINTS = 1000;

// From "40F Squadron Points Tracker - Category Reference". Fixed-point categories.
// 'p' (Custom Addition) and 'o' (Custom Deduction) take a typed amount instead.
const CATEGORIES = {
  b: { group: 'Attendance & Events', label: 'Parade Night Attendance', points: 2 },
  c: { group: 'Attendance & Events', label: 'One-Day Squadron Event', points: 5 },
  d: { group: 'Attendance & Events', label: 'Weekend Camp', points: 15 },
  e: { group: 'Attendance & Events', label: 'Annual Camp', points: 30 },
  f: { group: 'Behaviour & Conduct', label: 'Positive Conduct Note', points: 5 },
  g: { group: 'Behaviour & Conduct', label: 'Helping Run an Activity', points: 5 },
  h: { group: 'Behaviour & Conduct', label: 'Late to Parade', points: -2 },
  i: { group: 'Behaviour & Conduct', label: 'Poor Conduct / Discipline Issue', points: -5 },
  j: { group: 'Achievement', label: 'Classification Exam Passed', points: 10 },
  k: { group: 'Achievement', label: 'Badge / Qualification Earned', points: 10 },
  l: { group: 'Achievement', label: 'Promotion', points: 15 },
  m: { group: 'Competitions', label: 'Competition Win (1st)', points: 10 },
  n: { group: 'Competitions', label: 'Competition Placed (2nd/3rd)', points: 5 },
  p: { group: 'Custom', label: 'Custom Addition', points: null },
  o: { group: 'Custom', label: 'Custom Deduction', points: null }
};
const MAX_REASON = 200;

// Every cadet name in the sheet, not just the top 20 the leaderboard shows.
// The Leaderboard tab has a ranked section first and an "ALL CADETS" roster lower down, and the
// roster is the full list, so this uses the LAST Name/Points header in the file. Blank rows are
// skipped (not treated as the end), so the roster is read to the bottom. Names are de-duplicated
// (case-insensitive) and sorted A-Z.
function listCadetNames(table) {
  const lowerRow = row => row.map(c => String(c).toLowerCase());
  let headerRowIdx = -1;
  for (let i = table.length - 1; i >= 0; i--) {
    const lower = lowerRow(table[i]);
    if (lower.some(c => c.includes('name')) && lower.some(c => c.includes('point') || c.includes('total'))) {
      headerRowIdx = i;
      break;
    }
  }
  if (headerRowIdx === -1) return [];

  const nameIdx = lowerRow(table[headerRowIdx]).findIndex(h => h.includes('name'));
  const seen = new Map();
  for (let i = headerRowIdx + 1; i < table.length; i++) {
    const name = String(table[i][nameIdx] || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en-GB', { sensitivity: 'base' }));
}

// Checks the body of POST /api/points/award.
// Preset categories always use the sheet's fixed points (the client cannot change them).
// Custom awards use 'p' for positive and 'o' for negative, and must be a whole number.
// Returns { ok: true, value } or { ok: false, error }.

// Optional per-install override: data.pointsCategories is a map of id -> {group,label,points}
function resolveCategories(overrides) {
  if (!overrides || typeof overrides !== "object") return CATEGORIES;
  const out = { ...CATEGORIES };
  for (const [id, c] of Object.entries(overrides)) {
    if (!c || typeof c !== "object") continue;
    const idKey = String(id).slice(0, 8);
    out[idKey] = {
      group: String(c.group || (out[idKey] && out[idKey].group) || "Custom").slice(0, 80),
      label: String(c.label || (out[idKey] && out[idKey].label) || idKey).slice(0, 80),
      points: c.points === null || c.points === undefined
        ? (out[idKey] ? out[idKey].points : null)
        : (Number.isFinite(Number(c.points)) ? Number(c.points) : null)
    };
  }
  return out;
}

function validateAward(body, knownNames, categories) {
  const b = body || {};
  const CATEGORIES_USE = categories || CATEGORIES;
  const name = String(b.name == null ? '' : b.name).trim();
  if (!name) return { ok: false, error: 'Choose a cadet first' };
  if (knownNames && !knownNames.some(n => n.toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: 'That cadet is not in the points sheet any more - refresh the page' };
  }

  const categoryId = String(b.categoryId || '');
  const cat = CATEGORIES[categoryId];
  if (!cat) return { ok: false, error: 'Choose a category' };

  let points;
  if (cat.points !== null) {
    points = cat.points;
  } else {
    const raw = typeof b.points === 'string' ? b.points.trim() : b.points;
    points = Number(raw);
    if (raw === '' || raw == null || !Number.isInteger(points)) {
      return { ok: false, error: 'Points must be a whole number' };
    }
    if (points === 0) return { ok: false, error: 'Points cannot be zero' };
    if (Math.abs(points) > MAX_POINTS) {
      return { ok: false, error: `Points must be between -${MAX_POINTS} and ${MAX_POINTS}` };
    }
    if (categoryId === 'p' && points < 0) return { ok: false, error: 'Custom Addition must be positive - use a minus for deductions' };
    if (categoryId === 'o' && points > 0) return { ok: false, error: 'Custom Deduction must be negative' };
  }

  const note = String(b.reason == null ? '' : b.reason).trim().slice(0, MAX_REASON);
  return { ok: true, value: { name, categoryId, categoryLabel: cat.label, points, reason: note } };
}

// Preset list for the page (ids, labels and points only).
function presetList(categories) {
  const src = categories || CATEGORIES;
  return Object.entries(src)
    .filter(([, c]) => c.points !== null)
    .map(([id, c]) => ({ id, label: c.label, group: c.group, points: c.points }));
}

module.exports = { listCadetNames, validateAward, presetList, resolveCategories, CATEGORIES, MAX_POINTS, MAX_REASON };
