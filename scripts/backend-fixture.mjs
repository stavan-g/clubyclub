import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

export function createBackend(options = {}) {
  const metrics = { reads: 0, writes: 0, cellsRead: 0 };
  let failWrite = 0;
  let clock = Date.now();
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  class Sheet {
    constructor(name) { this.name = name; this.cells = []; this.maxColumns = 26; }
    getLastRow() { return this.cells.reduce((last, row, index) => row?.some((value) => value !== '' && value !== undefined) ? index + 1 : last, 0); }
    getLastColumn() { return this.cells.reduce((max, row) => Math.max(max, row?.length || 0), 0); }
    getName() { return this.name; }
    getMaxColumns() { return this.maxColumns; }
    insertColumnsAfter(_, count) { this.maxColumns += count; }
    getRange(row, column, height = 1, width = 1) {
      return {
        getValues: () => { metrics.reads++; metrics.cellsRead += height * width; return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => this.cells[row + y - 1]?.[column + x - 1] ?? '')); },
        getValue: () => this.cells[row - 1]?.[column - 1] ?? '',
        setValue: (value) => {
          if (failWrite && --failWrite === 0) throw new Error("Fixture write failure");
          metrics.writes++;
          this.cells[row - 1] ||= [];
          this.cells[row - 1][column - 1] = typeof value === 'string' && value.startsWith("'=") ? value.slice(1) : value;
          return this;
        },
        setValues: (values) => {
          if (failWrite && --failWrite === 0) throw new Error("Fixture write failure");
          metrics.writes++;
          values.forEach((items, y) => items.forEach((value, x) => { this.cells[row + y - 1] ||= []; this.cells[row + y - 1][column + x - 1] = typeof value === "string" && value.startsWith("'= ".replace(" ", "")) ? value.slice(1) : value; }));
          return this;
        },
      };
    }
  }
  const sheets = new Map();
  const properties = new Map();
  const emails = [];
  let quota = 100;
  let locked = false;
  let acquisitions = 0;
  const context = {
    Date: ClockDate, console: { error() {} },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ getSheetByName: (name) => sheets.get(name), insertSheet: (name) => { const sheet = new Sheet(name); sheets.set(name, sheet); return sheet; } }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: (text) => ({ setMimeType() { return this; }, getContent: () => text }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'SHA256' }, Charset: { UTF_8: 'UTF8' },
      computeDigest: (_, value) => [...crypto.createHash('sha256').update(value).digest()],
      formatDate: (date, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date),
    },
    LockService: { getScriptLock: () => ({ waitLock: () => { if (locked) throw new Error("Busy"); locked = true; acquisitions++; }, tryLock: () => { if (locked) return false; locked = true; acquisitions++; return true; }, releaseLock: () => { locked = false; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => properties.get(key) ?? null, setProperty: (key, value) => properties.set(key, value) }) },
    MailApp: { getRemainingDailyQuota: () => quota, sendEmail: (mail) => { if (!quota) throw new Error('Email unavailable.'); emails.push(mail); quota--; } },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'clubyclub.ops@gmail.com' }) },
  };
  vm.createContext(context);
  vm.runInContext(options.source || fs.readFileSync(new URL('../google-apps-script.gs', import.meta.url), 'utf8'), context);
  const post = (action, params = {}) => JSON.parse(context.doPost({ parameter: { action, ...params } }).getContent());
  const get = (action, params = {}) => JSON.parse(context.doGet({ parameter: { action, ...params } }).getContent());
  function seed(name, values) {
    const headers = { Accounts: 'APP_ACCOUNT_HEADERS', Roles: 'APP_ROLE_HEADERS', Applications: 'APP_APPLICATION_HEADERS', Messages: 'APP_MESSAGE_HEADERS' };
    const sheet = context.appSheet(name, vm.runInContext(headers[name], context));
    context.appAppend(sheet, values);
    return sheet;
  }
  function account(email, type = 'candidate', extra = {}) {
    const token = crypto.randomUUID();
    seed('Accounts', { 'Created at': new ClockDate(), Email: email, 'User type': type, 'Display name': type === 'club' ? 'Test club organizer' : 'Test student', School: 'Test school', Skills: 'Python, design', Bio: 'I build tools and plan events.', Availability: 'open', 'Profile visibility': 'private', Verified: 'Yes', 'Session token': context.appHash(token), 'Session expires': new ClockDate(clock + 7 * 86400000), ...extra });
    return token;
  }
  function role(owner, extra = {}) {
    const role_id = crypto.randomUUID();
    seed('Roles', { 'Created at': new ClockDate(), 'Owner email': owner, 'Club name': 'Test club', 'Role title': 'Developer', Category: 'Creative', Description: 'Build tools for club events.', Commitment: '2 hours per week', Location: 'Campus', Skills: 'Python', Status: 'Open', Deadline: '', 'Role ID': role_id, ...extra });
    return role_id;
  }
  function signIn(email, type = 'candidate') {
    const start = post('account_start', { email, user_type: type });
    if (!start.ok) throw new Error(start.error);
    const code = emails.at(-1).body.match(/code is (\d{6})/)[1];
    const verified = post('account_verify', { email, code });
    if (!verified.ok) throw new Error(verified.error);
    return verified;
  }
  return { metrics, resetMetrics: () => Object.keys(metrics).forEach(key => metrics[key] = 0), failWrite: (n = 1) => { failWrite = n; }, holdLock: (value) => { locked = value; }, context, sheets, properties, emails, post, get, seed, account, role, signIn, advance: (ms) => { clock += ms; }, setQuota: (value) => { quota = value; }, locks: () => ({ locked, acquisitions }), now: () => clock };
}
