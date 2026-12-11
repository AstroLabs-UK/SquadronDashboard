// Reads ONLY the cadet roster from the points sheet's published Leaderboard tab.
//
// The tab has two sections: a ranked top list, and an "ALL CADETS" roster lower down that holds
// every cadet with Name, Flight and Total Points. The roster is the one we keep. We also skip the
// helper column, the -999999 filler rows, and blank rows. Master Log (the award history) is NOT
// imported: awards live in the local database from the moment they are made.
//
// Pure function (no network / disk) so it can be unit tested.

const SENTINEL_FLOOR = -999999;

function cellText(v) {
  return v == null ? '' : String(v).trim();
}

// Points cells can hold "1,250", "£1,250" or a plain number. Anything unreadable counts as 0.
function parsePoints(v) {
  const raw = cellText(v).replace(/[,£$€\s]/g, '');
  if (raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

// Returns [{ name, flight, points }] sorted A-Z, one entry per cadet (de-duplicated, case-insensitive).
function parseRoster(table) {
  if (!Array.isArray(table)) return [];
  const lowerRow = row => row.map(c => cellText(c).toLowerCase());

  // The LAST header with a name and a points/total column is the roster header.
  let headerIdx = -1;
  for (let i = table.length - 1; i >= 0; i--) {
    const lower = lowerRow(table[i]);
    if (lower.some(c => c.includes('name')) && lower.some(c => c.includes('point') || c.includes('total'))) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return [];

  const headers = lowerRow(table[headerIdx]);
  const nameIdx = headers.findIndex(h => h.includes('name'));
  const pointsIdx = headers.findIndex(h => h.includes('point') || h.includes('total'));
  const flightIdx = headers.findIndex(h => h.includes('flight'));

  const byName = new Map();
  for (let i = headerIdx + 1; i < table.length; i++) {
    const row = table[i];
    const name = cellText(row[nameIdx]);
    if (!name) continue; // blank row (the sheet has gaps); keep reading

    const points = parsePoints(row[pointsIdx]);
    if (!Number.isFinite(points)) continue;       // unreadable value: skip this cadet
    if (points <= SENTINEL_FLOOR) continue;       // filler row used by the sheet's helper column

    const key = name.toLowerCase();
    if (byName.has(key)) continue;
    byName.set(key, {
      name,
      flight: flightIdx !== -1 ? cellText(row[flightIdx]) : '',
      points
    });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }));
}

module.exports = { parseRoster, parsePoints };
