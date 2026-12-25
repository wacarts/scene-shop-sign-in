/**
 * Scene Shop Sign-In: Google Sheet backend.
 *
 * Paste this whole file into Extensions > Apps Script in the Google Sheet that
 * should hold the records, run setup() once, then deploy it as a web app.
 * Full steps are in README.md.
 */

var LOG_SHEET = 'Sign-In Log';
var EQUIPMENT_SHEET = 'Equipment';
var SIGNATURE_FOLDER = 'Scene Shop Signatures';

// A visit still open after this many hours is marked "No sign-out recorded".
var CLOSE_AFTER_HOURS = 14;

var HEADERS = [
  'Status', 'Name', 'Email', 'Signed in', 'Signed out', 'Minutes', 'Equipment',
  'Training certified', 'Safety certified', 'Signature', 'Training statement',
  'Safety statement', 'iPad', 'Visit ID'
];

var IN_SHOP = 'In shop';
var SIGNED_OUT = 'Signed out';
var NO_SIGN_OUT = 'No sign-out recorded';

var STARTING_EQUIPMENT = [
  'Table saw', 'Shop saw', 'Screwdrivers / drills', 'Miter (chop) saw', 'Band saw',
  'Circular saw', 'Jigsaw', 'Drill press', 'Router', 'Sander',
  'Pneumatic nailer / stapler', 'Hand tools'
];

/* ---------- Setup (run once from the Apps Script editor) ---------- */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());
  if (!props.getProperty('PASSCODE')) props.setProperty('PASSCODE', makePasscode_());

  var log = ss.getSheetByName(LOG_SHEET) || ss.insertSheet(LOG_SHEET, 0);
  if (log.getLastRow() === 0) {
    log.appendRow(HEADERS);
    log.setFrozenRows(1);
    log.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    ['Signed in', 'Signed out'].forEach(function (h) {
      log.getRange(2, HEADERS.indexOf(h) + 1, log.getMaxRows() - 1, 1)
        .setNumberFormat('mmm d, yyyy h:mm am/pm');
    });
  }

  var equipment = ss.getSheetByName(EQUIPMENT_SHEET);
  if (!equipment) {
    equipment = ss.insertSheet(EQUIPMENT_SHEET);
    equipment.appendRow(['Equipment (one per row, shown on the iPads in this order)']);
    STARTING_EQUIPMENT.forEach(function (name) { equipment.appendRow([name]); });
    equipment.setFrozenRows(1);
    equipment.getRange(1, 1).setFontWeight('bold');
    equipment.setColumnWidth(1, 420);
  }

  signatureFolder_();

  var hasTrigger = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'closeForgottenVisits';
  });
  if (!hasTrigger) ScriptApp.newTrigger('closeForgottenVisits').timeBased().everyHours(1).create();

  console.log('Setup finished. iPad passcode: ' + props.getProperty('PASSCODE'));
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Scene Shop')
    .addItem('Show iPad passcode', 'showPasscode')
    .addToUi();
}

function showPasscode() {
  var code = PropertiesService.getScriptProperties().getProperty('PASSCODE');
  SpreadsheetApp.getUi().alert(code
    ? 'iPad passcode: ' + code
    : 'Run setup() in the Apps Script editor first.');
}

function makePasscode_() {
  // Letters and digits that are hard to mix up when typed on an iPad.
  var alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var hex = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  var out = '';
  for (var i = 0; i < 12; i++) {
    out += alphabet.charAt(parseInt(hex.substr(i * 4, 4), 16) % alphabet.length);
    if (i === 3 || i === 7) out += '-';
  }
  return out;
}

/* ---------- Requests from the iPads ---------- */

function doGet() {
  return reply_({ ok: true, message: 'The scene shop sign-in service is running.' });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return reply_({ ok: false, code: 'invalid', message: 'Unreadable request.' });
  }

  var passcode = PropertiesService.getScriptProperties().getProperty('PASSCODE');
  if (!passcode || normalize_(req.passcode) !== normalize_(passcode)) {
    return reply_({ ok: false, code: 'auth', message: 'Wrong passcode.' });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return reply_({ ok: false, code: 'busy', message: 'The sheet is busy.' });
  }
  try {
    if (req.action === 'signIn') signIn_(req.visit || {});
    else if (req.action === 'signOut') signOut_(req);
    else if (req.action !== 'state') throw invalid_('Unknown action.');
    SpreadsheetApp.flush();
    return reply_({ ok: true, active: activeVisits_(), equipment: equipment_() });
  } catch (err) {
    console.error(err);
    return reply_({ ok: false, code: err.invalid ? 'invalid' : 'server', message: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function signIn_(v) {
  var id = String(v.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) throw invalid_('Missing visit ID.');
  var name = clean_(v.name, 100);
  var email = clean_(v.email, 150);
  var equipment = Array.isArray(v.equipment)
    ? v.equipment.map(function (x) { return clean_(x, 80); }).filter(String) : [];
  if (!name) throw invalid_('Missing name.');
  if (!equipment.length) throw invalid_('No equipment selected.');
  if (v.trained !== true) throw invalid_('Training was not certified.');
  if (v.safety !== true) throw invalid_('Safety was not certified.');
  var sig = String(v.signature || '');
  if (sig.indexOf('data:image/png;base64,') !== 0 || sig.length > 500000) throw invalid_('Missing signature.');
  var at = date_(v.at);

  var log = log_();
  // An iPad resends if it never heard back, so the same visit can arrive twice.
  if (findRow_(log, id)) return;

  var bytes = Utilities.base64Decode(sig.split(',')[1]);
  var stamp = Utilities.formatDate(at, Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  var file = signatureFolder_().createFile(
    Utilities.newBlob(bytes, 'image/png', stamp + ' ' + name.replace(/[\\\/]/g, '-') + '.png'));

  var record = {
    'Status': IN_SHOP,
    'Name': text_(name),
    'Email': text_(email),
    'Signed in': at,
    'Equipment': text_(equipment.join(', ')),
    'Training certified': 'Yes',
    'Safety certified': 'Yes',
    'Signature': file.getUrl(),
    'Training statement': text_(clean_(v.trainingStatement, 1000)),
    'Safety statement': text_(clean_(v.safetyStatement, 1000)),
    'iPad': text_(clean_(v.device, 60)),
    'Visit ID': text_(id)
  };
  log.sheet.appendRow(log.headers.map(function (h) {
    return record[h] === undefined ? '' : record[h];
  }));
}

function signOut_(req) {
  var log = log_();
  var row = findRow_(log, String(req.id || ''));
  if (!row) throw invalid_('That visit is not in the sheet.');
  if (row.values[log.col['Signed out']]) return;
  var at = date_(req.at);
  var start = new Date(row.values[log.col['Signed in']]);
  set_(log, row.number, 'Signed out', at);
  set_(log, row.number, 'Minutes', Math.max(0, Math.round((at - start) / 60000)));
  set_(log, row.number, 'Status', SIGNED_OUT);
}

/** Runs hourly. Never invents a sign-out time; it only flags the visit. */
function closeForgottenVisits() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var log = log_();
    var cutoff = Date.now() - CLOSE_AFTER_HOURS * 3600000;
    log.rows.forEach(function (values, i) {
      if (values[log.col['Status']] === IN_SHOP &&
          new Date(values[log.col['Signed in']]).getTime() < cutoff) {
        set_(log, i + 2, 'Status', NO_SIGN_OUT);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Sheet helpers ---------- */

function book_() {
  return SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
}

/** Columns are found by header text, so they can be reordered in the sheet. */
function log_() {
  var sheet = book_().getSheetByName(LOG_SHEET);
  if (!sheet) throw new Error('The "' + LOG_SHEET + '" tab is missing. Run setup() again.');
  var data = sheet.getDataRange().getValues();
  var headers = data.shift().map(String);
  var col = {};
  headers.forEach(function (h, i) { col[h] = i; });
  HEADERS.forEach(function (h) {
    if (col[h] === undefined) throw new Error('The "' + h + '" column is missing from the log.');
  });
  return { sheet: sheet, headers: headers, col: col, rows: data };
}

function findRow_(log, id) {
  for (var i = log.rows.length - 1; i >= 0; i--) {
    if (id && String(log.rows[i][log.col['Visit ID']]) === id) {
      return { number: i + 2, values: log.rows[i] };
    }
  }
  return null;
}

function set_(log, rowNumber, header, value) {
  log.sheet.getRange(rowNumber, log.col[header] + 1).setValue(value);
}

function activeVisits_() {
  var log = log_();
  return log.rows.filter(function (r) { return r[log.col['Status']] === IN_SHOP; })
    .map(function (r) {
      return {
        id: String(r[log.col['Visit ID']]),
        name: String(r[log.col['Name']]),
        equipment: String(r[log.col['Equipment']]),
        at: new Date(r[log.col['Signed in']]).toISOString()
      };
    });
}

function equipment_() {
  var sheet = book_().getSheetByName(EQUIPMENT_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var seen = {};
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues()
    .map(function (r) { return clean_(r[0], 80); })
    .filter(function (name) {
      if (!name || seen['_' + name]) return false;
      return (seen['_' + name] = true);
    });
}

/** Signatures live next to the sheet, so they inherit that folder's sharing. */
function signatureFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SIGNATURE_FOLDER_ID');
  if (id) {
    try {
      var existing = DriveApp.getFolderById(id);
      if (!existing.isTrashed()) return existing;
    } catch (err) { /* deleted: make a new one below */ }
  }
  var parents = DriveApp.getFileById(props.getProperty('SHEET_ID')).getParents();
  var folder = parents.hasNext()
    ? parents.next().createFolder(SIGNATURE_FOLDER) : DriveApp.createFolder(SIGNATURE_FOLDER);
  props.setProperty('SIGNATURE_FOLDER_ID', folder.getId());
  return folder;
}

/* ---------- Small helpers ---------- */

function clean_(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

/** A leading apostrophe makes Sheets store text as typed, never as a formula. */
function text_(value) { return value ? "'" + value : ''; }

function normalize_(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function date_(iso) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) throw invalid_('Bad time.');
  return d;
}

function invalid_(message) {
  var err = new Error(message);
  err.invalid = true;
  return err;
}

function reply_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
