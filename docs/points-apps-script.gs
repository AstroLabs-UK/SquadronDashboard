// Google Apps Script for the dashboard's /points page (Squadron Points Tracker sheet).
//
// HOW THE SHEET WORKS
//  Master Log: A Name, B ID (category), C Flight, D Date, E Category (lookup), F Points (lookup),
//  G Comment. Rows 5-1000. E and F are formulas that look up the ID in Category Reference.
//  The Leaderboard adds up column F for each name.
//  Custom awards (IDs p and o) have 0 points in Category Reference, so they need the amount
//  typed in a Custom Amount column (H). F is changed to use H when H has a value. This is what
//  setupCustomAmount() does once.
//
// SETUP (once)
//  1. Paste this file into the sheet's Apps Script editor (Extensions > Apps Script). Keep your onEdit().
//  2. SECRET is optional. The default matches the one in the dashboard's data.json. Replace it with your own
//     string in both places, or clear it in both places to turn the check off.
//  3. Run setupCustomAmount() once from the editor (authorise it when asked). It adds the H column
//     header and updates F5:F1000 so custom amounts count.
//  4. Deploy > New deployment > Type: Web app. Execute as: Me. Who has access: Anyone.
//     Put the URL in data.json as "pointsWebhookUrl". Restart the dashboard.
//
// EACH AWARD
//  Writes ONE new row: the first row (5-1000) where Name and ID are both blank. Existing rows are
//  never changed, so totals add up. Only input cells are written (A, B, C, D, G, and H for custom);
//  the formulas in E and F are left alone.
//  Column I holds the dashboard's request id. An award whose id is already there is not written
//  again, so a retry after a lost reply cannot double-award.
//
//  UPGRADING: paste this file over the old one, save, then Deploy > Manage deployments > Edit >
//  New version > Deploy. The web app URL stays the same, so data.json does not change.

// Optional shared secret. Must match "pointsWebhookSecret" in data.json. Leave both empty to turn the check off.
const SECRET = 'TCVJuql6SdqLxbzT10i9rK7Z3GWgeijSrppBHhfEEOE';
const SHEET_NAME = 'Master Log';
const FIRST_ROW = 5;
const LAST_ROW = 1000;
const CUSTOM_COL = 8;               // H
const ROSTER_SHEET = 'Leaderboard';
const ROSTER_RANGE = 'A88:B163';    // name, flight - update if the roster moves
const CUSTOM_IDS = ['p', 'o'];      // Custom Addition, Custom Deduction
const REQUEST_COL = 9;              // I - the dashboard's award id, so a retried award is never written twice

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || '{}');
    if (SECRET && body.secret !== SECRET) return json({ ok: false, error: 'bad secret' });

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) return json({ ok: false, error: 'no sheet called ' + SHEET_NAME });

    const name = String(body.name || '').trim();
    const id = String(body.categoryId || '').trim().toLowerCase();
    const isCustom = CUSTOM_IDS.indexOf(id) !== -1;
    const amount = Number(body.points);
    if (!name || !id) return json({ ok: false, error: 'missing name or category' });
    if (isCustom && (!Number.isInteger(amount) || amount === 0)) return json({ ok: false, error: 'bad custom amount' });

    // Retry safety: the dashboard sends a requestId with every award. If this id is already in the
    // sheet, the earlier write went through (only the reply was lost), so report success and write nothing.
    const requestId = String(body.requestId || '').trim().slice(0, 80);
    if (requestId && requestIdExists(sheet, requestId)) {
      return json({ ok: true, duplicate: true, name: name, categoryId: id });
    }

    const row = findNewRow(sheet);
    if (row === -1) return json({ ok: false, error: 'Master Log is full (rows ' + FIRST_ROW + '-' + LAST_ROW + ')' });

    const flight = lookupFlight(ss, name);
    sheet.getRange(row, 1).setValue(name);
    sheet.getRange(row, 2).setValue(id);
    sheet.getRange(row, 3).setValue(flight);
    sheet.getRange(row, 4).setValue(new Date());
    sheet.getRange(row, 7).setValue(String(body.reason || '').slice(0, 200));
    if (isCustom) sheet.getRange(row, CUSTOM_COL).setValue(amount);
    if (requestId) sheet.getRange(row, REQUEST_COL).setValue(requestId);

    return json({ ok: true, name: name, categoryId: id, row: row });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  }
}

function requestIdExists(sheet, requestId) {
  const rows = LAST_ROW - FIRST_ROW + 1;
  const ids = sheet.getRange(FIRST_ROW, REQUEST_COL, rows, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === requestId) return true;
  }
  return false;
}

// First row from FIRST_ROW to LAST_ROW where both Name (A) and ID (B) are blank.
function findNewRow(sheet) {
  const rows = LAST_ROW - FIRST_ROW + 1;
  const ab = sheet.getRange(FIRST_ROW, 1, rows, 2).getValues();
  for (let i = 0; i < ab.length; i++) {
    if (String(ab[i][0]).trim() === '' && String(ab[i][1]).trim() === '') return FIRST_ROW + i;
  }
  return -1;
}

function lookupFlight(ss, name) {
  const lb = ss.getSheetByName(ROSTER_SHEET);
  if (!lb) return '';
  const data = lb.getRange(ROSTER_RANGE).getValues();
  for (let i = 0; i < data.length; i++) {
    if (String(data[i][0]).trim().toLowerCase() === name.toLowerCase()) return data[i][1];
  }
  return '';
}

// Run ONCE from the editor. Adds the Custom Amount column and makes F use it when it has a value.
function setupCustomAmount() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  sheet.getRange(4, CUSTOM_COL).setValue('Custom Amount');
  const formulas = [];
  for (let r = FIRST_ROW; r <= LAST_ROW; r++) {
    formulas.push([
      '=IF(H' + r + '<>"",H' + r + ',IFERROR(INDEX(\'Category Reference\'!$D$5:$D$20,MATCH(B' + r + ',\'Category Reference\'!$A$5:$A$20,0)),""))'
    ]);
  }
  sheet.getRange(FIRST_ROW, 6, formulas.length, 1).setFormulas(formulas);
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Keep your onEdit(e) for manual entry. It stamps the date and flight when a name is typed by hand.
