/**
 * Scene Shop Sign-In: Google Sheet backend.
 *
 * Paste this whole file into Extensions > Apps Script in the Google Sheet that
 * should hold the records, run setup() once, then deploy it as a web app.
 * Full steps are in README.md.
 */

var LOG_SHEET = 'Sign-In Log';
var EQUIPMENT_SHEET = 'Equipment';
var CHANGES_SHEET = 'Changes';
var SIGNATURE_FOLDER = 'Scene Shop Signatures';

// A visit still open after this many hours is marked "No sign-out recorded".
var CLOSE_AFTER_HOURS = 14;

var HEADERS = [
  'Status', 'Name', 'Reason', 'Signed in', 'Signed out', 'Minutes', 'Equipment',
  'Training certified', 'Safety certified', 'Signature', 'Training statement',
  'Safety statement', 'iPad', 'Visit ID', 'Signed in by', 'Signed out by', 'Last changed'
];

// One row each time someone adds tools, or certifies after an admin signed them in.
var CHANGE_HEADERS = [
  'Time', 'Name', 'Change', 'Tools added', 'Training certified', 'Safety certified', 'Signature',
  'Training statement', 'Safety statement', 'iPad', 'Visit ID', 'Change ID'
];

// Lets the iPads notice when this script is older than the app needs.
var SCRIPT_VERSION = 2;

var DATE_FORMAT = 'mmm d, yyyy h:mm am/pm';
var MAX_PIN_TRIES = 5;
var PIN_LOCK_SECONDS = 300;

var IN_SHOP = 'In shop';
var SIGNED_OUT = 'Signed out';
var NO_SIGN_OUT = 'No sign-out recorded';

var STARTING_EQUIPMENT = [
  'Table saw', 'Screwdrivers / drills', 'Miter (chop) saw', 'Band saw',
  'Circular saw', 'Jigsaw', 'Drill press', 'Router', 'Sander',
  'Pneumatic nailer / stapler', 'Hand tools'
];

/* ---------- Setup (run once, and again after updating this file) ---------- */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());
  if (!props.getProperty('PASSCODE')) props.setProperty('PASSCODE', makePasscode_());

  if (!props.getProperty('ADMIN_PIN')) props.setProperty('ADMIN_PIN', makePin_());

  var log = ss.getSheetByName(LOG_SHEET) || ss.insertSheet(LOG_SHEET, 0);
  if (log.getLastRow() === 0) {
    log.appendRow(HEADERS);
    log.setFrozenRows(1);
    log.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    ['Signed in', 'Signed out'].forEach(function (h) {
      log.getRange(2, HEADERS.indexOf(h) + 1, log.getMaxRows() - 1, 1)
        .setNumberFormat(DATE_FORMAT);
    });
  }
  // A log made by an earlier version gains any new columns at the end.
  var present = log.getRange(1, 1, 1, log.getLastColumn()).getValues()[0].map(String);
  HEADERS.filter(function (h) { return present.indexOf(h) < 0; }).forEach(function (h) {
    log.getRange(1, log.getLastColumn() + 1).setValue(h).setFontWeight('bold');
  });
  present = log.getRange(1, 1, 1, log.getLastColumn()).getValues()[0].map(String);
  log.getRange(2, present.indexOf('Last changed') + 1, log.getMaxRows() - 1, 1).setNumberFormat(DATE_FORMAT);

  var changes = ss.getSheetByName(CHANGES_SHEET);
  if (!changes) {
    changes = ss.insertSheet(CHANGES_SHEET);
    changes.appendRow(CHANGE_HEADERS);
    changes.setFrozenRows(1);
    changes.getRange(1, 1, 1, CHANGE_HEADERS.length).setFontWeight('bold');
    changes.getRange(2, 1, changes.getMaxRows() - 1, 1).setNumberFormat(DATE_FORMAT);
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

  console.log('Setup finished. iPad passcode: ' + props.getProperty('PASSCODE') +
    '   Admin PIN: ' + props.getProperty('ADMIN_PIN'));
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Scene Shop')
    .addItem('Show iPad passcode and admin PIN', 'showCodes')
    .addToUi();
}

function showCodes() {
  var props = PropertiesService.getScriptProperties();
  var code = props.getProperty('PASSCODE');
  SpreadsheetApp.getUi().alert(code
    ? 'iPad passcode: ' + code + '\nAdmin PIN: ' + props.getProperty('ADMIN_PIN')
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

function makePin_() {
  var n = parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 8), 16) % 1000000;
  return ('000000' + n).slice(-6);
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
    else if (req.action === 'signOut') signOut_(req, 'Self');
    else if (req.action === 'change') change_(req);
    else if (req.action === 'adminUnlock') requireAdmin_(req);
    else if (req.action === 'adminSignIn') signIn_(req.visit || {}, requireAdmin_(req));
    else if (req.action === 'adminSignOut') signOut_(req, requireAdmin_(req));
    else if (req.action !== 'state') throw invalid_('Unknown action.');
    SpreadsheetApp.flush();
    return reply_({ ok: true, version: SCRIPT_VERSION, active: activeVisits_(), equipment: equipment_() });
  } catch (err) {
    console.error(err);
    return reply_({ ok: false, code: err.code || 'server', message: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/** Checks the admin PIN and returns the text recorded in the "by" columns. */
function requireAdmin_(req) {
  var cache = CacheService.getScriptCache();
  var tries = Number(cache.get('pinTries') || 0);
  if (tries >= MAX_PIN_TRIES) throw fail_('admin', 'Too many wrong PINs. Wait five minutes and try again.');
  var pin = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN');
  if (!pin || String(req.pin || '').trim() !== String(pin).trim()) {
    cache.put('pinTries', String(tries + 1), PIN_LOCK_SECONDS);
    throw fail_('admin', 'That admin PIN is not right.');
  }
  cache.remove('pinTries');
  var name = clean_(req.adminName, 100);
  if (!name) throw fail_('admin', 'Enter your name.');
  return 'Admin: ' + name;
}

/**
 * admin is set when an administrator signs someone in. Certifications and a
 * signature are then never recorded, whatever the request contains.
 */
function signIn_(v, admin) {
  var id = visitId_(v.id);
  var name = clean_(v.name, 100);
  var equipment = tools_(v.equipment);
  if (!name) throw invalid_('Missing name.');
  if (!equipment.length) throw invalid_('No equipment selected.');
  if (!admin) requireCertified_(v);
  var at = date_(v.at);

  var log = log_();
  // An iPad resends if it never heard back, so the same visit can arrive twice.
  if (findRow_(log, id)) return;

  append_(log.sheet, log.headers, {
    'Status': IN_SHOP,
    'Name': text_(name),
    'Reason': text_(clean_(v.reason, 60)),
    'Signed in': at,
    'Equipment': text_(equipment.join(', ')),
    'Training certified': admin ? 'No' : 'Yes',
    'Safety certified': admin ? 'No' : 'Yes',
    'Signature': admin ? '' : saveSignature_(v.signature, name, at),
    'Training statement': admin ? '' : text_(clean_(v.trainingStatement, 1000)),
    'Safety statement': admin ? '' : text_(clean_(v.safetyStatement, 1000)),
    'iPad': text_(clean_(v.device, 60)),
    'Visit ID': text_(id),
    'Signed in by': text_(admin || 'Self')
  });
}

function signOut_(req, by) {
  var log = log_();
  var row = findRow_(log, String(req.id || ''));
  if (!row) throw invalid_('That visit is not in the sheet.');
  if (row.values[log.col['Signed out']]) return;
  var at = date_(req.at);
  var start = new Date(row.values[log.col['Signed in']]);
  set_(log, row.number, 'Signed out', at);
  set_(log, row.number, 'Minutes', Math.max(0, Math.round((at - start) / 60000)));
  set_(log, row.number, 'Signed out by', text_(by));
  set_(log, row.number, 'Status', SIGNED_OUT);
}

/**
 * Someone in the shop adds tools, or certifies after an admin signed them in.
 * The original certification stays in the log; each change gets its own row,
 * certification and signature in the Changes tab.
 */
function change_(req) {
  var changeId = visitId_(req.changeId);
  requireCertified_(req);
  var at = date_(req.at);
  var wanted = tools_(req.equipment);
  if (!wanted.length) throw invalid_('No equipment selected.');

  var sheet = book_().getSheetByName(CHANGES_SHEET);
  if (!sheet) throw new Error('The "' + CHANGES_SHEET + '" tab is missing. Run setup() again.');
  var data = sheet.getDataRange().getValues();
  var headers = data.shift().map(String);
  CHANGE_HEADERS.forEach(function (h) {
    if (headers.indexOf(h) < 0) throw new Error('The "' + h + '" column is missing from the Changes tab.');
  });
  var idCol = headers.indexOf('Change ID');
  if (data.some(function (r) { return String(r[idCol]) === changeId; })) return;

  var log = log_();
  var row = findRow_(log, String(req.id || ''));
  if (!row) throw invalid_('That visit is not in the sheet.');
  var name = String(row.values[log.col['Name']]);
  var before = String(row.values[log.col['Equipment']]).split(', ').filter(String);
  var certified = isCertified_(log, row.values);
  var added = wanted.filter(function (t) { return before.indexOf(t) < 0; });
  // Tools already certified stay on the record. An admin's choices can be corrected.
  var equipment = certified ? before.concat(added) : wanted;
  var signature = saveSignature_(req.signature, name, at);

  set_(log, row.number, 'Equipment', text_(equipment.join(', ')));
  if (!certified) {
    set_(log, row.number, 'Training certified', 'Yes');
    set_(log, row.number, 'Safety certified', 'Yes');
    set_(log, row.number, 'Signature', signature);
    set_(log, row.number, 'Training statement', text_(clean_(req.trainingStatement, 1000)));
    set_(log, row.number, 'Safety statement', text_(clean_(req.safetyStatement, 1000)));
  }
  set_(log, row.number, 'Last changed', at);

  append_(sheet, headers, {
    'Time': at,
    'Name': text_(name),
    'Change': certified ? 'Added tools' : 'Certified after admin sign-in',
    'Tools added': text_(added.join(', ')),
    'Training certified': 'Yes',
    'Safety certified': 'Yes',
    'Signature': signature,
    'Training statement': text_(clean_(req.trainingStatement, 1000)),
    'Safety statement': text_(clean_(req.safetyStatement, 1000)),
    'iPad': text_(clean_(req.device, 60)),
    'Visit ID': text_(String(req.id)),
    'Change ID': text_(changeId)
  });
}

function requireCertified_(v) {
  if (v.trained !== true) throw invalid_('Training was not certified.');
  if (v.safety !== true) throw invalid_('Safety was not certified.');
  var sig = String(v.signature || '');
  if (sig.indexOf('data:image/png;base64,') !== 0 || sig.length > 500000) throw invalid_('Missing signature.');
}

function saveSignature_(dataUrl, name, at) {
  var stamp = Utilities.formatDate(at, Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  return signatureFolder_().createFile(Utilities.newBlob(
    Utilities.base64Decode(String(dataUrl).split(',')[1]), 'image/png',
    stamp + ' ' + name.replace(/[\\\/]/g, '-') + '.png')).getUrl();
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
    if (col[h] === undefined) throw new Error('The "' + h + '" column is missing from the log. Run setup() again.');
  });
  return { sheet: sheet, headers: headers, col: col, rows: data };
}

function append_(sheet, headers, record) {
  sheet.appendRow(headers.map(function (h) { return record[h] === undefined ? '' : record[h]; }));
  // appendRow resets the date format of the cells it fills, so set it again.
  var row = sheet.getLastRow();
  headers.forEach(function (h, i) {
    if (record[h] instanceof Date) sheet.getRange(row, i + 1).setNumberFormat(DATE_FORMAT);
  });
}

function isCertified_(log, values) {
  return values[log.col['Training certified']] === 'Yes' && values[log.col['Safety certified']] === 'Yes';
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
        certified: isCertified_(log, r),
        at: new Date(r[log.col['Signed in']]).toISOString()
      };
    });
}

function equipment_() {
  var sheet = book_().getSheetByName(EQUIPMENT_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var seen = {};
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues()
    .map(function (r) { return tool_(r[0]); })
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

/** Tool lists are stored separated by commas, so a name cannot contain one. */
function tool_(value) { return clean_(value, 80).replace(/\s*,\s*/g, ' / '); }

function tools_(list) { return Array.isArray(list) ? list.map(tool_).filter(String) : []; }

function visitId_(value) {
  if (!/^[a-f0-9]{32}$/.test(String(value))) throw invalid_('Missing ID.');
  return String(value);
}

/** A leading apostrophe makes Sheets store text as typed, never as a formula. */
function text_(value) { return value ? "'" + value : ''; }

function normalize_(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function date_(iso) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) throw invalid_('Bad time.');
  return d;
}

function invalid_(message) { return fail_('invalid', message); }

function fail_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}

function reply_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
