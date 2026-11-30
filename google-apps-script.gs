const SHEET_NAME = "Signups";
const CLUBYCLUB_BACKEND_RELEASE = "workspace-v2.0";
const CLUBYCLUB_OPS_EMAIL = "clubyclub.ops@gmail.com";
const ALLOWED_INTENTS = ["waitlist", "create_club", "find_role"];
const ALLOWED_ROLES = ["Vice President", "Treasurer", "Secretary", "Marketing Officer", "President", "Other"];
const SUMMARY_TIME_ZONE = "America/Los_Angeles";
const SUMMARY_SPREADSHEET_ID_PROPERTY = "WEEKLY_SUMMARY_SPREADSHEET_ID";
const SHEET_HEADERS = [
  "Submitted at",
  "Email",
  "Intent",
  "Role",
  "Client time",
  "Status",
  "User agent",
];

function doGet(event) {
  const action = String(event && event.parameter && event.parameter.action || "").trim();
  if (action === "roles_list") return appLocked(() => handleRolesList(event && event.parameter || {}));
  if (action === "role_detail") return appLocked(() => handleRoleDetail(event && event.parameter || {}));
  return jsonResponse({ ok: true, service: "clubyclub-signups", release: CLUBYCLUB_BACKEND_RELEASE, workspace_version: 3 });
}

// Run this once from the Apps Script editor after adding email confirmations.
function authorizeEmail() {
  assertClubyclubOpsAccount();
  return MailApp.getRemainingDailyQuota();
}

// Run once to send the owner a weekly digest on Fridays around 5 PM Pacific.
function setupWeeklySummary() {
  const sender = assertClubyclubOpsAccount();
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();

  if (!spreadsheet) {
    throw new Error("Open this script from the clubyclub Google Sheet before running setup.");
  }

  const sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error(`Missing sheet: ${SHEET_NAME}`);
  ensureHeaders(sheet);

  PropertiesService.getScriptProperties().setProperty(
    SUMMARY_SPREADSHEET_ID_PROPERTY,
    spreadsheet.getId(),
  );

  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === "sendWeeklySignupSummary")
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));

  ScriptApp.newTrigger("sendWeeklySignupSummary")
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.FRIDAY)
    .atHour(17)
    .nearMinute(0)
    .inTimezone(SUMMARY_TIME_ZONE)
    .create();

  return `Weekly summaries will be sent from ${sender} to ${CLUBYCLUB_OPS_EMAIL} on Fridays around 5 PM Pacific.`;
}

// Run once after updating the script to migrate the header row immediately.
function migrateSheetStructure() {
  assertClubyclubOpsAccount();
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Open this script from the clubyclub Google Sheet before running the migration.");
  const sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error(`Missing sheet: ${SHEET_NAME}`);
  ensureHeaders(sheet);
  return `Sheet migrated to: ${SHEET_HEADERS.join(" | ")}`;
}

function disableWeeklySummary() {
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === "sendWeeklySignupSummary")
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
}

function doPost(event) {
  if (PropertiesService.getScriptProperties().getProperty("APP_MAINTENANCE") === "yes") return jsonResponse({ ok:false, error:"The service is undergoing maintenance. Please try again later." });
  const requestedAction = String(event && event.parameter && event.parameter.action || "").trim();
  if (requestedAction && requestedAction !== "waitlist") return handleAppPost(event, requestedAction);

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  let sheet;
  let rowNumber;
  let email;
  let intent;
  let role;

  try {
    const params = event && event.parameter ? event.parameter : {};
    email = String(params.email || "").trim().toLowerCase();
    intent = String(params.intent || "waitlist").trim();
    role = String(params.role || "").trim();
    const honeypot = String(params.company || "").trim();

    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) throw new Error("No active spreadsheet is connected to this script.");
    sheet = spreadsheet.getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error(`Missing sheet: ${SHEET_NAME}`);
    ensureHeaders(sheet);

    if (honeypot) {
      appendStatusRow(sheet, params, email, intent, role, "spam_blocked");
      return jsonResponse({ ok: true, status: "spam_blocked" });
    }

    if (!isValidEmail(email)) {
      appendStatusRow(sheet, params, email, intent, role, "email_invalid");
      return jsonResponse({ ok: false, error: "invalid_email", status: "email_invalid" });
    }

    if (!ALLOWED_INTENTS.includes(intent)) {
      appendStatusRow(sheet, params, email, intent, role, "invalid_intent");
      return jsonResponse({ ok: false, error: "invalid_intent", status: "invalid_intent" });
    }

    if (intent === "find_role" && !ALLOWED_ROLES.includes(role)) {
      appendStatusRow(sheet, params, email, intent, role, "invalid_role");
      return jsonResponse({ ok: false, error: "invalid_role", status: "invalid_role" });
    }

    if (intent !== "find_role") {
      role = "";
    }

    if (hasRecentDuplicate(sheet, email, role)) {
      return jsonResponse({ ok: true, duplicate: true, email_sent: false, status: "duplicate_24h" });
    }

    rowNumber = appendStatusRow(sheet, params, email, intent, role, "pending");
  } catch (error) {
    console.error(error);
    return jsonResponse({ ok: false, error: "server_error" });
  } finally {
    lock.releaseLock();
  }

  const emailStatus = sendConfirmationEmail(email, intent, role);
  const columns = getHeaderColumnMap(sheet);
  sheet.getRange(rowNumber, columns["Status"]).setValue(emailStatus);
  SpreadsheetApp.flush();

  return jsonResponse({ ok: true, email_sent: emailStatus === "email_sent", status: emailStatus });
}


// Append account columns without moving existing profile or authentication data.
const APP_ACCOUNT_HEADERS = ["Created at", "Email", "User type", "Display name", "School", "Skills", "Bio", "Availability", "Verified", "Verification code", "Code expires", "Session token", "Session expires", "Code sent at", "Code attempts", "Code window at", "Code request count", "Profile visibility", "Notifications read through", "Delete code", "Delete expires", "Delete attempts", "Account state", "Restricted"];
const APP_ROLE_HEADERS = ["Created at", "Owner email", "Club name", "Role title", "Category", "Description", "Commitment", "Location", "Status", "Skills", "Deadline", "Role ID", "Work arrangement", "Hours per week", "Moderation", "Request ID"];
const APP_APPLICATION_HEADERS = ["Applied at", "Application ID", "Role ID", "Candidate email", "Candidate name", "Candidate school", "Candidate skills", "Note", "Status", "Club email", "Updated at", "Shortlisted at", "Accepted at", "Rejected at", "Withdrawn at", "Request ID"];
const APP_MESSAGE_HEADERS = ["Message ID", "Sent at", "Application ID", "Sender email", "Recipient email", "Body", "Read", "Request ID"];
const APP_CATEGORIES = ["Leadership", "Operations", "Creative", "Community"];

function appLocked(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return jsonResponse({ ok: false, error: "The service is busy. Please try again in a moment." });
  try { appRequest = { sheets: {}, columns: {}, rows: {}, availability: {}, roles: null }; return operation(); }
  catch (error) { console.error(error); return jsonResponse({ ok: false, error: error.message || "The request could not be completed." }); }
  finally { appRequest = null; lock.releaseLock(); }
}
function handleAppPost(event, action) {
  const handlers = {
    account_start: appAccountStart, account_verify: appAccountVerify,
    session_profile: appSessionProfile, account_signout: appSignout,
    account_type_save: appAccountTypeSave, profile_save: appProfileSave,
    matches_list: appMatchesList, role_create: appRoleCreate, role_update: appRoleUpdate,
    role_status_update: appRoleStatusUpdate, application_create: appApplicationCreate,
    applications_list: appApplicationsList, application_status_update: appApplicationStatusUpdate,
    report_create: appReportCreate, block_set: appBlockSet, blocks_list: appBlocksList,
    moderation_list: appModerationList, moderation_action: appModerationAction,
    account_export: appAccountExport, account_delete_start: appDeleteStart, account_delete: appDeleteAccount,
    notifications_list: appNotificationsList, notifications_read: appNotificationsRead,
    messages_read: appMessagesRead, application_open: appApplicationOpen,
    saved_roles_list: appSavedRolesList, saved_role_set: appSavedRoleSet, saved_status: appSavedStatus,
    messages_list: appMessagesList, message_send: appMessageSend, dashboard_data: appDashboardData,
  };
  if (!Object.prototype.hasOwnProperty.call(handlers, action)) return jsonResponse({ ok: false, error: "Unknown action." });
  return appLocked(() => {
    const params = event && event.parameter || {};
    if (["profile_save", "account_type_save", "role_create", "role_update", "role_status_update", "application_create", "application_status_update", "message_send"].includes(action)) {
      if (appRequireAccount(params).profile.restricted) throw new Error("This account is restricted from posting, applying, decisions, and messaging. Contact support to request review. Privacy tools remain available.");
    }
    return handlers[action](params);
  });
}
// Request-local memoization only. Never reuse private rows between requests.
let appRequest = null;
function appEnsureHeaders(sheet, headers) {
  const width = sheet.getLastColumn();
  const current = width ? sheet.getRange(1, 1, 1, width).getValues()[0].map(v => String(v || "").trim()) : [];
  const named = current.filter(Boolean);
  if (new Set(named).size !== named.length) throw new Error("Duplicate sheet headers. Ask the operator to repair the schema.");
  const missing = headers.filter(header => !current.includes(header));
  if (missing.length) {
    const required = width + missing.length;
    if (sheet.getMaxColumns() < required) sheet.insertColumnsAfter(sheet.getMaxColumns(), required - sheet.getMaxColumns());
    // Append after the last occupied column, including unnamed/custom columns.
    sheet.getRange(1, width + 1, 1, missing.length).setValues([missing]);
  }
  const columns = {};
  current.concat(missing).forEach((header, index) => { if (header) columns[header] = index + 1; });
  return columns;
}
function appSheet(name, headers) {
  if (appRequest && appRequest.sheets[name]) return appRequest.sheets[name];
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("No spreadsheet is connected to the service.");
  const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  const columns = appEnsureHeaders(sheet, headers);
  if (appRequest) { appRequest.sheets[name] = sheet; appRequest.columns[name] = columns; }
  return sheet;
}
function appColumns(sheet) {
  const name = sheet.getName();
  if (appRequest && appRequest.columns[name]) return appRequest.columns[name];
  return appEnsureHeaders(sheet, []);
}
function appRows(sheet) {
  const name = sheet.getName();
  if (appRequest && appRequest.rows[name]) return appRequest.rows[name];
  const columns = appColumns(sheet);
  const rows = sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues().map((values, index) => {
    const record = { _row: index + 2 };
    Object.keys(columns).forEach(header => { record[header] = values[columns[header] - 1]; });
    return record;
  });
  if (appRequest) appRequest.rows[name] = rows;
  return rows;
}
function appFindRow(sheet, columnName, expected) {
  const target = String(expected || "").trim().toLowerCase();
  if (!target) return 0;
  const found = appRows(sheet).find(record => String(record[columnName] || "").trim().toLowerCase() === target);
  return found ? found._row : 0;
}
function appRecord(sheet, row) { return appRows(sheet).find(record => record._row === row) || {}; }
function appText(value) { return typeof value === "string" && /^[=+@-]/.test(value) ? "'" + value : value; }
function appWrite(sheet, row, record) {
  const columns = appColumns(sheet);
  const entries = Object.entries(record).map(([header, value]) => {
    if (!columns[header]) throw new Error("Unknown sheet column: " + header);
    return [columns[header], appText(value)];
  }).sort((a, b) => a[0] - b[0]);
  // Batch adjacent changed cells, never rewrite unrelated cells or formulas.
  const groups = [];
  entries.forEach(([column, value]) => {
    const last = groups[groups.length - 1];
    if (last && last.column + last.values.length === column) last.values.push(value);
    else groups.push({ column, values: [value] });
  });
  try { groups.forEach(group => sheet.getRange(row, group.column, 1, group.values.length).setValues([group.values])); }
  finally { if (appRequest) { delete appRequest.rows[sheet.getName()]; appRequest.roles = null; appRequest.availability = {}; } }
}
function appAppend(sheet, record) {
  const columns = appColumns(sheet);
  const values = Array(sheet.getLastColumn()).fill("");
  Object.entries(record).forEach(([key, value]) => {
    if (!columns[key]) throw new Error("Unknown sheet column: " + key);
    values[columns[key] - 1] = appText(value);
  });
  try { sheet.getRange(sheet.getLastRow() + 1, 1, 1, values.length).setValues([values]); }
  finally { if (appRequest) { delete appRequest.rows[sheet.getName()]; appRequest.roles = null; appRequest.availability = {}; } }
}
function appHash(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value), Utilities.Charset.UTF_8).map((byte) => (byte & 255).toString(16).padStart(2, "0")).join("");
}
function appRandomCode() { return String(100000 + parseInt(Utilities.getUuid().replace(/-/g, "").slice(0, 12), 16) % 900000); }
function appRandomToken() { return Utilities.getUuid() + Utilities.getUuid(); }
function appTime(value) { return value ? new Date(value).getTime() || 0 : 0; }
function appPublicProfile(sheet, row) {
  const record = appRecord(sheet, row);
  return {
    email: String(record.Email || ""), user_type: String(record["User type"] || "candidate"),
    display_name: String(record["Display name"] || ""), school: String(record.School || ""),
    skills: String(record.Skills || ""), bio: String(record.Bio || ""),
    availability: String(record.Availability || "open"), profile_visibility: String(record["Profile visibility"] || "private"), restricted: record.Restricted === "Yes", operator: appIsOperator(String(record.Email || "")),
  };
}
function appAccountStart(params, deleting = false) {
  const email = String(params.email || "").trim().toLowerCase();
  if (!isValidEmail(email)) throw new Error("Enter a valid email address.");
  if (getEffectiveUserEmail() !== CLUBYCLUB_OPS_EMAIL) throw new Error("Account email is temporarily unavailable. Please try again later.");
  const sheet = appSheet("Accounts", APP_ACCOUNT_HEADERS);
  let row = appFindRow(sheet, "Email", email);
  const record = row ? appRecord(sheet, row) : {};
  if (record["Account state"] || row && appDeletionCutoff(email) >= appTime(record["Created at"])) throw new Error("Account deletion is pending. Contact support if it does not complete.");
  const now = Date.now();
  if (now - appTime(record["Code sent at"]) < 60000) throw new Error("Wait one minute before requesting another code.");
  const sameWindow = now - appTime(record["Code window at"]) < 3600000;
  const requests = sameWindow ? Number(record["Code request count"] || 0) : 0;
  if (requests >= 5) throw new Error("Too many code requests. Try again in an hour.");
  const properties = PropertiesService.getScriptProperties();
  const bucket = String(Math.floor(now / 3600000));
  const globalCount = properties.getProperty("APP_CODE_HOUR") === bucket ? Number(properties.getProperty("APP_CODE_COUNT") || 0) : 0;
  if (globalCount >= 40 || MailApp.getRemainingDailyQuota() <= 1) throw new Error("Email sign-in is temporarily at capacity. Please try again later.");
  properties.setProperty("APP_CODE_HOUR", bucket);
  properties.setProperty("APP_CODE_COUNT", String(globalCount + 1));
  const code = appRandomCode();
  if (!row) {
    row = sheet.getLastRow() + 1;
    appWrite(sheet, row, { "Created at": new Date(now), Email: email, "User type": params.user_type === "club" ? "club" : "candidate", Verified: "No", "Profile visibility": "private", Availability: "open" });
  }
  // Deletion codes have their own scope and cannot be exchanged for a sign-in token.
  const fields = deleting ? { "Delete code": appHash("delete:" + email + ":" + code), "Delete expires": new Date(now + 10 * 60000), "Delete attempts": 0 } : { "Verification code": appHash(email + ":" + code), "Code expires": new Date(now + 15 * 60000), "Code attempts": 0 };
  appWrite(sheet, row, { ...fields, "Code sent at": new Date(now), "Code window at": sameWindow ? record["Code window at"] : new Date(now), "Code request count": requests + 1 });
  MailApp.sendEmail({ to: email, subject: deleting ? "Confirm clubyclub account deletion" : "Your clubyclub verification code", body: deleting ? "Your clubyclub deletion code is " + code + ". It expires in 10 minutes and only confirms account deletion. If you did not request deletion, do not share this code." : "Your clubyclub verification code is " + code + ". It expires in 15 minutes. If you did not request this code, you can ignore this email.", name: "clubyclub", replyTo: CLUBYCLUB_OPS_EMAIL });
  return jsonResponse({ ok: true, retry_after: 60, message: "Check your inbox for a 6-digit code. It expires in 15 minutes." });
}
function appAccountVerify(params) {
  const email = String(params.email || "").trim().toLowerCase();
  const sheet = appSheet("Accounts", APP_ACCOUNT_HEADERS);
  const row = appFindRow(sheet, "Email", email);
  if (!row) throw new Error("That code is invalid or expired. Request a new code.");
  const record = appRecord(sheet, row);
  if (record["Account state"] || appDeletionCutoff(email) >= appTime(record["Created at"])) throw new Error("Account deletion is pending.");
  const attempts = Number(record["Code attempts"] || 0);
  if (attempts >= 5) throw new Error("Too many incorrect attempts. Request a new code.");
  const code = String(params.code || "").trim();
  if (!record["Verification code"] || appTime(record["Code expires"]) <= Date.now()) throw new Error("That code is invalid or expired. Request a new code.");
  if (!/^\d{6}$/.test(code) || record["Verification code"] !== appHash(email + ":" + code)) {
    appWrite(sheet, row, { "Code attempts": attempts + 1 });
    throw new Error(attempts + 1 >= 5 ? "Too many incorrect attempts. Request a new code." : "That code is invalid or expired.");
  }
  const token = appRandomToken();
  const expires = new Date(Date.now() + 7 * 86400000);
  appWrite(sheet, row, { Verified: "Yes", "Verification code": "", "Code expires": "", "Code attempts": 0, "Session token": appHash(token), "Session expires": expires });
  return jsonResponse({ ok: true, token, expires_at: expires.toISOString(), profile: appPublicProfile(sheet, row) });
}
function appAuthorizedRow(token) {
  if (!token) return { sheet: null, row: 0 };
  const sheet = appSheet("Accounts", APP_ACCOUNT_HEADERS);
  const row = appFindRow(sheet, "Session token", appHash(token));
  if (!row) return { sheet: null, row: 0 };
  const record = appRecord(sheet, row);
  if (!isValidEmail(String(record.Email || "")) || record.Verified !== "Yes" || record["Account state"] || appDeletionCutoff(record.Email) >= appTime(record["Created at"]) || appTime(record["Session expires"]) <= Date.now()) return { sheet: null, row: 0 };
  return { sheet, row };
}
function appRequireAccount(params) {
  const found = appAuthorizedRow(String(params.token || ""));
  if (!found.row) throw new Error("Your session expired. Sign in again.");
  found.profile = appPublicProfile(found.sheet, found.row);
  return found;
}
function appSessionProfile(params) {
  const found = appRequireAccount(params);
  return jsonResponse({ ok: true, profile: found.profile, expires_at: new Date(appRecord(found.sheet, found.row)["Session expires"]).toISOString() });
}
function appSignout(params) {
  const found = appAuthorizedRow(String(params.token || ""));
  if (found.row) appWrite(found.sheet, found.row, { "Session token": "", "Session expires": "" });
  return jsonResponse({ ok: true });
}
function appAccountTypeSave(params) {
  const found = appRequireAccount(params);
  if (!["candidate", "club"].includes(params.user_type)) throw new Error("Choose a valid workspace type.");
  appWrite(found.sheet, found.row, { "User type": params.user_type });
  return jsonResponse({ ok: true, profile: appPublicProfile(found.sheet, found.row) });
}
function appProfileSave(params) {
  const found = appRequireAccount(params);
  const displayName = String(params.display_name || "").trim();
  if (!displayName || displayName.length > 120) throw new Error("Enter a name of up to 120 characters.");
  if (!["open", "limited", "not_now"].includes(params.availability)) throw new Error("Choose a valid availability option.");
  if (!["private", "discoverable"].includes(params.profile_visibility)) throw new Error("Choose a profile visibility option.");
  appWrite(found.sheet, found.row, { "Display name": displayName, School: String(params.school || "").trim().slice(0, 120), Skills: String(params.skills || "").trim().slice(0, 500), Bio: String(params.bio || "").trim().slice(0, 1000), Availability: params.availability, "Profile visibility": params.profile_visibility });
  return jsonResponse({ ok: true, profile: appPublicProfile(found.sheet, found.row) });
}
function appDeadline(value) {
  if (!value) return "";
  if (value instanceof Date) return Utilities.formatDate(value, SUMMARY_TIME_ZONE, "yyyy-MM-dd");
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0, 10) !== text) throw new Error("Enter a valid application deadline.");
  return text;
}
function appToday() { return Utilities.formatDate(new Date(), SUMMARY_TIME_ZONE, "yyyy-MM-dd"); }
function appRoleOpen(role) { return !role.hidden && role.status === "Open" && (!role.deadline || role.deadline >= appToday()); }
function appRoleValues(params) {
  const values = {};
  [["Club name", "club_name", 120], ["Role title", "title", 120], ["Description", "description", 2000], ["Commitment", "commitment", 120], ["Location", "location", 120], ["Skills", "skills", 500]].forEach(([header, key, max]) => {
    const text = String(params[key] || "").trim();
    if (text.length > max) throw new Error(key + " is too long.");
    values[header] = text;
  });
  if (!values["Club name"] || !values["Role title"] || !values.Description) throw new Error("Club name, role title, and description are required.");
  if (!APP_CATEGORIES.includes(params.category)) throw new Error("Choose a valid role category.");
  values.Category = params.category;
  values.Deadline = appDeadline(params.deadline);
  if (params.work_arrangement !== undefined) {
    if (!["", "campus", "remote", "hybrid"].includes(params.work_arrangement)) throw new Error("Choose a valid work arrangement.");
    values["Work arrangement"] = params.work_arrangement;
  }
  if (params.hours_per_week !== undefined) {
    const hours = String(params.hours_per_week).trim();
    if (hours && (!Number.isFinite(Number(hours)) || Number(hours) < 0 || Number(hours) > 168)) throw new Error("Enter weekly hours between 0 and 168.");
    values["Hours per week"] = hours === "" ? "" : Number(hours);
  }
  return values;
}
function appRoleCreate(params) {
  const found = appRequireAccount(params);
  if (found.profile.user_type !== "club") throw new Error("Switch to the club workspace to post a role.");
  const values = appRoleValues(params);
  if (values.Deadline && values.Deadline < appToday()) throw new Error("Choose a deadline that has not passed.");
  const requestId = appRequestId(params);
  const previous = requestId && appRows(appSheet("Roles", APP_ROLE_HEADERS)).find(r => r["Owner email"] === found.profile.email && r["Request ID"] === requestId);
  if (previous) return jsonResponse({ ok: true, role_id: previous["Role ID"] });
  const roleId = Utilities.getUuid();
  appAppend(appSheet("Roles", APP_ROLE_HEADERS), { ...values, "Request ID": requestId, "Created at": new Date(), "Owner email": found.profile.email, Status: "Open", "Role ID": roleId });
  return jsonResponse({ ok: true, role_id: roleId });
}
function appOwnedRole(params) {
  const found = appRequireAccount(params);
  const sheet = appSheet("Roles", APP_ROLE_HEADERS);
  const row = appFindRow(sheet, "Role ID", params.role_id);
  if (!row || found.profile.user_type !== "club" || String(appRecord(sheet, row)["Owner email"] || "").toLowerCase() !== found.profile.email) throw new Error("You do not have access to edit this role.");
  return { sheet, row };
}
function appRoleUpdate(params) {
  const found = appOwnedRole(params);
  const values = appRoleValues(params);
  if (appRecord(found.sheet, found.row).Status === "Open" && values.Deadline && values.Deadline < appToday()) throw new Error("Choose a future deadline or close the role first.");
  appWrite(found.sheet, found.row, values);
  return jsonResponse({ ok: true });
}
function appRoleStatusUpdate(params) {
  const found = appOwnedRole(params);
  if (!["Open", "Closed"].includes(params.status)) throw new Error("Choose Open or Closed.");
  const deadline = appDeadline(appRecord(found.sheet, found.row).Deadline);
  if (params.status === "Open" && deadline && deadline < appToday()) throw new Error("Edit the expired deadline before reopening this role.");
  appWrite(found.sheet, found.row, { Status: params.status });
  return jsonResponse({ ok: true });
}
function appRoleRecords(sheet) {
  if (appRequest && appRequest.roles) return appRequest.roles;
  const roles = appRows(sheet).map((row) => {
    let roleId = String(row["Role ID"] || "");
    if (!roleId) { roleId = Utilities.getUuid(); appWrite(sheet, row._row, { "Role ID": roleId }); }
    return { role_id: roleId, owner_email: String(row["Owner email"] || "").toLowerCase(), club_name: String(row["Club name"] || ""), title: String(row["Role title"] || ""), category: String(row.Category || ""), description: String(row.Description || ""), commitment: String(row.Commitment || ""), location: String(row.Location || ""), skills: String(row.Skills || ""), deadline: appDeadline(row.Deadline), status: String(row.Status || "Open"), created_at: row["Created at"] ? new Date(row["Created at"]).toISOString() : "", work_arrangement: String(row["Work arrangement"] || ""), hours_per_week: row["Hours per week"] === "" || row["Hours per week"] === undefined ? null : Number(row["Hours per week"]), hidden: row.Moderation === "Hidden" || appAccountUnavailable(String(row["Owner email"])) };
  });
  if (appRequest) appRequest.roles = roles;
  return roles;
}
function appPublicRole(role) { const { owner_email, hidden, ...publicRole } = role; return publicRole; }
function appPage(items, pageValue, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(pageValue) || 1)));
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, pages };
}
function handleRolesList(params) {
  params = params || {};
  const query = String(params.query || "").trim().toLowerCase();
  const location = String(params.location || "").trim().toLowerCase();
  const before = appDeadline(params.deadline_before);
  const maxHours = params.max_hours === undefined || params.max_hours === "" ? null : Number(params.max_hours);
  if (maxHours !== null && (!Number.isFinite(maxHours) || maxHours < 0 || maxHours > 168)) throw new Error("Choose valid weekly hours.");
  const roles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).filter(appRoleOpen).filter(role =>
    (!params.category || role.category === params.category) &&
    (!query || [role.title, role.club_name, role.description, role.skills, role.location].join(" ").toLowerCase().includes(query)) &&
    (!location || role.location.toLowerCase().includes(location)) &&
    (!params.work_arrangement || role.work_arrangement === params.work_arrangement) &&
    (maxHours === null || role.hours_per_week !== null && role.hours_per_week <= maxHours) &&
    (!before || role.deadline && role.deadline <= before)).reverse();
  if (params.sort === "closing") roles.sort((a,b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
  else roles.sort((a,b) => appTime(b.created_at) - appTime(a.created_at));
  const page = appPage(roles, params.page, 12);
  return jsonResponse({ ok: true, roles: page.items.map(appPublicRole), total: page.total, page: page.page, pages: page.pages });
}
function handleRoleDetail(params) {
  const role = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).find((item) => item.role_id === String(params.role_id || ""));
  if (!role || !appRoleOpen(role)) throw new Error("This role is closed or no longer available.");
  return jsonResponse({ ok: true, role: appPublicRole(role) });
}
function appCandidateRecords(sheet, excludeEmail) {
  return appRows(sheet).filter((row) => !appAccountUnavailable(String(row.Email)) && row["User type"] === "candidate" && row.Verified === "Yes" && row["Profile visibility"] === "discoverable" && ["open", "limited"].includes(row.Availability) && String(row.Email).toLowerCase() !== String(excludeEmail).toLowerCase() && row["Display name"]).map((row) => ({ display_name: String(row["Display name"] || ""), school: String(row.School || ""), skills: String(row.Skills || ""), bio: String(row.Bio || "") }));
}
function appMatchesList(params) {
  const found = appRequireAccount(params);
  const profile = found.profile;
  const roles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).filter(appRoleOpen);
  const matches = [];
  if (profile.user_type === "candidate") {
    if (!profile.skills.trim() && !profile.bio.trim()) return jsonResponse({ ok: true, mode: "candidate", needs_profile: true, matches: [] });
    roles.forEach((role) => { const scored = appScoreMatch(profile, role); if (scored.score > 0) matches.push({ ...appPublicRole(role), ...scored }); });
  } else {
    const candidates = appCandidateRecords(appSheet("Accounts", APP_ACCOUNT_HEADERS), profile.email);
    roles.filter((role) => role.owner_email === profile.email).forEach((role) => candidates.forEach((candidate) => { const scored = appScoreMatch(candidate, role); if (scored.score > 0) matches.push({ ...candidate, role_title: role.title, ...scored }); }));
  }
  return jsonResponse({ ok: true, mode: profile.user_type, matches: matches.sort((a, b) => b.score - a.score).slice(0, 25), message: "No shared terms found yet. Add relevant skills or check back as new profiles and roles are added." });
}
function appApplicationCreate(params) {
  const candidate = appRequireAccount(params).profile;
  if (candidate.user_type !== "candidate") throw new Error("Switch to the student workspace to apply.");
  if (!candidate.display_name.trim()) throw new Error("Save your name in your profile before applying.");
  const roleId = String(params.role_id || "");
  const role = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).find((item) => item.role_id === roleId);
  if (!role || !appRoleOpen(role)) throw new Error("Applications are closed for this role.");
  if (role.owner_email === candidate.email) throw new Error("You cannot apply to your own role.");
  const applications = appSheet("Applications", APP_APPLICATION_HEADERS);
  const previous = appRows(applications).find(row => row["Role ID"] === roleId && String(row["Candidate email"]).toLowerCase() === candidate.email);
  const requestId = appRequestId(params);
  if (previous) {
    if (requestId && previous["Request ID"] === requestId) return jsonResponse({ ok: true, application_id: previous["Application ID"], duplicate: true });
    throw new Error("You already applied to this role. Check your application tracker.");
  }
  const note = String(params.note || "").trim();
  if (note.length > 1000) throw new Error("Keep your application note within 1,000 characters.");
  appAppend(applications, { "Request ID": requestId, "Applied at": new Date(), "Updated at": new Date(), "Application ID": Utilities.getUuid(), "Role ID": roleId, "Candidate email": candidate.email, "Candidate name": candidate.display_name, "Candidate school": candidate.school, "Candidate skills": candidate.skills, Note: note, Status: "Submitted", "Club email": role.owner_email });
  return jsonResponse({ ok: true, message: "Your application was sent to the club." });
}
function appApplicationData(profile, params) {
  const roles = new Map(appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).map(r => [r.role_id,r]));
  const unread = {};
  appRows(appSheet("Messages", APP_MESSAGE_HEADERS)).forEach(m => { if (m["Recipient email"] === profile.email && m.Read !== "Yes") unread[m["Application ID"]] = (unread[m["Application ID"]] || 0) + 1; });
  const items = appRows(appSheet("Applications", APP_APPLICATION_HEADERS)).filter((row) => (params.application_id ? row["Application ID"] === params.application_id && [row["Club email"], row["Candidate email"]].includes(profile.email) : String(row[profile.user_type === "club" ? "Club email" : "Candidate email"]).toLowerCase() === profile.email)).reverse().map((row) => {
    const role = roles.get(row["Role ID"]);
    return { mode: row["Club email"] === profile.email ? "club" : "candidate", unread_messages: unread[row["Application ID"]] || 0, application_id: String(row["Application ID"]), role_id: String(row["Role ID"]), role_title: role ? role.title : "Role", club_name: role ? role.club_name : "Club", candidate_name: String(row["Candidate name"] || ""), candidate_school: String(row["Candidate school"] || ""), candidate_skills: String(row["Candidate skills"] || ""), note: String(row.Note || ""), status: String(row.Status || "Submitted"), applied_at: new Date(row["Applied at"]).toISOString(), updated_at: new Date(row["Updated at"] || row["Applied at"]).toISOString() };
  });
  const page = appPage(items, params.page, 12);
  return { applications: page.items, total: page.total, page: page.page, pages: page.pages };
}
function appApplicationsList(params) {
  const profile = appRequireAccount(params).profile;
  return jsonResponse({ ok: true, ...appApplicationData(profile, params) });
}
function appApplicationStatusUpdate(params) {
  const profile = appRequireAccount(params).profile;
  const sheet = appSheet("Applications", APP_APPLICATION_HEADERS);
  const row = appFindRow(sheet, "Application ID", params.application_id);
  if (!row) throw new Error("Application not found.");
  const record = appRecord(sheet, row);
  const isClub = profile.user_type === "club" && String(record["Club email"]).toLowerCase() === profile.email;
  const isCandidate = profile.user_type === "candidate" && String(record["Candidate email"]).toLowerCase() === profile.email;
  if (!isClub && !isCandidate) throw new Error("You do not have access to this application.");
  if ([record["Club email"], record["Candidate email"]].some(email => String(email).startsWith("deleted:"))) throw new Error("This participant deleted their account. The application is now a historical record.");
  const current = String(record.Status || "Submitted");
  const next = String(params.status || "");
  const transitions = isClub ? { Submitted: ["Shortlisted", "Accepted", "Rejected"], Shortlisted: ["Accepted", "Rejected"] } : { Submitted: ["Withdrawn"], Shortlisted: ["Withdrawn"] };
  if (current === next) return jsonResponse({ ok: true, status: next });
  if (!(transitions[current] || []).includes(next)) throw new Error("This application can no longer be changed to that status. Refresh your workspace.");
  appWrite(sheet, row, { Status: next, "Updated at": new Date(), [next + " at"]: new Date() });
  return jsonResponse({ ok: true, status: next });
}
function appMessageContext(params) {
  const profile = appRequireAccount(params).profile;
  const sheet = appSheet("Applications", APP_APPLICATION_HEADERS);
  const row = appFindRow(sheet, "Application ID", params.application_id);
  if (!row) throw new Error("Application not found.");
  const record = appRecord(sheet, row);
  const clubEmail = String(record["Club email"]).toLowerCase();
  const candidateEmail = String(record["Candidate email"]).toLowerCase();
  if (record.Status !== "Accepted" || ![clubEmail, candidateEmail].includes(profile.email)) throw new Error("Messaging is available to participants after an application is accepted.");
  return { profile, clubEmail, candidateEmail, peer: profile.email === clubEmail ? candidateEmail : clubEmail };
}
function appMessagesList(params) {
  const context = appMessageContext(params);
  const rows = appRows(appSheet("Messages", APP_MESSAGE_HEADERS)).filter((row) => row["Application ID"] === params.application_id).reverse();
  const page = appPage(rows, params.page, 50);
  return jsonResponse({ ok: true, page: page.page, pages: page.pages, total: page.total, can_send: !context.profile.restricted && !appAccountUnavailable(context.peer) && !appBlocked(context.profile.email, context.peer), blocked_by_you: appOwnBlock(context.profile.email, context.peer), messages: page.items.reverse().map((row) => ({ message_id: String(row["Message ID"]), sender_email: String(row["Sender email"]), sent_at: new Date(row["Sent at"]).toISOString(), body: String(row.Body || "") })) });
}
function appMessageSend(params) {
  const context = appMessageContext(params);
  if (appAccountUnavailable(context.peer) || appBlocked(context.profile.email, context.peer)) throw new Error("Messaging is unavailable for this conversation. Existing messages remain accessible.");
  const body = String(params.body || "").trim();
  if (!body || body.length > 2000) throw new Error("Write a message of up to 2,000 characters.");
  const sheet = appSheet("Messages", APP_MESSAGE_HEADERS);
  const requestId = appRequestId(params);
  if (requestId && appRows(sheet).some(r => r["Sender email"] === context.profile.email && r["Request ID"] === requestId)) return jsonResponse({ ok: true, duplicate: true });
  appAppend(sheet, { "Request ID": requestId, "Message ID": Utilities.getUuid(), "Sent at": new Date(), "Application ID": String(params.application_id), "Sender email": context.profile.email, "Recipient email": context.profile.email === context.clubEmail ? context.candidateEmail : context.clubEmail, Body: body, Read: "No" });
  return jsonResponse({ ok: true });
}
function appDashboardData(params) {
  const profile = appRequireAccount(params).profile;
  const roles = profile.user_type === "club" ? appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).filter((role) => role.owner_email === profile.email).reverse() : [];
  const page = appPage(roles, params.role_page, 6);
  return jsonResponse({ ok: true, mode: profile.user_type, ...appApplicationData(profile, params), roles: page.items.map((role) => ({ ...appPublicRole(role), expired: Boolean(role.deadline && role.deadline < appToday()) })), role_total: page.total, role_page: page.page, role_pages: page.pages });
}
function appTokenize(text) {
  const stopWords = ["the", "and", "for", "with", "from", "that", "this", "your", "you", "are", "will", "their", "role", "club", "open", "person", "someone", "into", "what", "have", "has", "our"];
  return Array.from(new Set((String(text || "").toLowerCase().match(/[a-z0-9][a-z0-9+#]*/g) || []).filter((term) => term.length >= 2 && !stopWords.includes(term))));
}
function appScoreMatch(profile, role) {
  const terms = new Set(appTokenize([profile.skills, profile.bio].join(" ")));
  const skills = appTokenize(role.skills);
  const context = appTokenize([role.title, role.category, role.description].join(" ")).filter((term) => !skills.includes(term));
  const sharedSkills = skills.filter((term) => terms.has(term));
  const sharedContext = context.filter((term) => terms.has(term));
  const denominator = skills.length * 3 + context.length;
  return { score: denominator ? Math.round((sharedSkills.length * 3 + sharedContext.length) / denominator * 100) : 0, matched_skills: sharedSkills.concat(sharedContext).slice(0, 8) };
}

function ensureHeaders(sheet) { appEnsureHeaders(sheet, SHEET_HEADERS); }

function getHeaderColumnMap(sheet) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
    .map((header) => String(header || "").trim());
  const columns = {};

  SHEET_HEADERS.forEach((header) => {
    const index = headers.indexOf(header);
    if (index === -1) throw new Error(`Missing required column: ${header}`);
    columns[header] = index + 1;
  });

  return columns;
}

function appendStatusRow(sheet, params, email, intent, role, status) {
  const columns = getHeaderColumnMap(sheet);
  const row = Array(sheet.getLastColumn()).fill("");
  row[columns["Submitted at"] - 1] = new Date();
  row[columns.Email - 1] = email;
  row[columns.Intent - 1] = intent;
  row[columns.Role - 1] = role;
  row[columns["Client time"] - 1] = String(params.client_time || "");
  row[columns.Status - 1] = status;
  row[columns["User agent"] - 1] = String(params.user_agent || "").slice(0, 500);
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length).setValues([row.map(appText)]);
  SpreadsheetApp.flush();
  return sheet.getLastRow();
}

function hasRecentDuplicate(sheet, email, role) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return false;

  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedRole = String(role || "").trim().toLowerCase();
  const columns = getHeaderColumnMap(sheet);
  const rows = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();

  return rows.some((row) => {
    const submittedAtValue = row[columns["Submitted at"] - 1];
    const submittedAt = submittedAtValue instanceof Date ? submittedAtValue.getTime() : new Date(submittedAtValue).getTime();
    return submittedAt >= cutoff
      && String(row[columns.Email - 1] || "").trim().toLowerCase() === normalizedEmail
      && String(row[columns.Role - 1] || "").trim().toLowerCase() === normalizedRole;
  });
}

function sendConfirmationEmail(email, intent, role) {
  const sender = getEffectiveUserEmail();

  if (sender !== CLUBYCLUB_OPS_EMAIL) {
    console.error(`Confirmation not sent: deploy the web app from ${CLUBYCLUB_OPS_EMAIL}. Current sender: ${sender || "unknown"}`);
    return "sender_mismatch";
  }

  try {
    const remainingQuota = MailApp.getRemainingDailyQuota();
    if (remainingQuota <= 0) {
      return "quota_exceeded";
    }
    if (remainingQuota === 1) {
      return "quota_reserved_for_summary";
    }

    const selection = getSelectionLabel(intent, role);
    const subject = "You’re on the clubyclub waitlist";
    const body = [
      "You’re officially on the clubyclub waitlist!",
      "",
      `Your selection: ${selection}`,
      "",
      "We saved your spot and will reach out as club opportunities become available.",
      "",
      "— The clubyclub team",
      "https://stavan-g.github.io/clubyclub/",
      "",
      "If you didn’t submit this email, you can safely ignore this message.",
    ].join("\n");

    const htmlBody = `
      <div style="margin:0;padding:32px 16px;background:#f4f0e6;font-family:Arial,sans-serif;color:#15213a">
        <div style="max-width:560px;margin:0 auto;overflow:hidden;background:#ffffff;border-radius:20px">
          <div style="padding:28px 32px;background:#132449;color:#ffffff">
            <div style="font-size:22px;font-weight:800">cluby<span style="color:#dfff67">club</span></div>
          </div>
          <div style="padding:34px 32px">
            <p style="margin:0 0 12px;color:#65708a;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:1px">You’re confirmed</p>
            <h1 style="margin:0 0 18px;font-size:28px;line-height:1.15;color:#132449">You’re officially on the waitlist!</h1>
            <p style="margin:0 0 22px;font-size:16px;line-height:1.6">We saved your spot for <strong>${escapeHtml(selection)}</strong>.</p>
            <div style="margin:0 0 24px;padding:18px 20px;background:#eef2ff;border-radius:14px">
              <strong style="display:block;margin-bottom:6px;color:#132449">What happens next?</strong>
              <span style="font-size:14px;line-height:1.55;color:#536078">We’ll keep your place and reach out as club opportunities and early access become available.</span>
            </div>
            <p style="margin:0;font-size:15px;line-height:1.6">Good people find good people.<br><strong>— The clubyclub team</strong></p>
          </div>
          <div style="padding:18px 32px;background:#f8f8f6;color:#7a8190;font-size:11px;line-height:1.5">
            You received this because this address was submitted at stavan-g.github.io/clubyclub. If that wasn’t you, you can safely ignore this email.
          </div>
        </div>
      </div>`;

    MailApp.sendEmail({
      to: email,
      subject,
      body,
      htmlBody,
      name: "clubyclub",
      replyTo: CLUBYCLUB_OPS_EMAIL,
    });

    return "email_sent";
  } catch (error) {
    console.error(error);
    return "email_failed";
  }
}

function sendWeeklySignupSummary() {
  assertClubyclubOpsAccount();
  const properties = PropertiesService.getScriptProperties();
  const spreadsheetId = properties.getProperty(SUMMARY_SPREADSHEET_ID_PROPERTY);

  const spreadsheet = spreadsheetId
    ? SpreadsheetApp.openById(spreadsheetId)
    : SpreadsheetApp.getActiveSpreadsheet();

  if (!spreadsheet) {
    throw new Error("Run setupWeeklySummary once before sending a summary.");
  }
  const sheet = spreadsheet.getSheetByName(SHEET_NAME);

  if (!sheet) {
    throw new Error(`Missing sheet: ${SHEET_NAME}`);
  }

  ensureHeaders(sheet);

  const now = new Date();
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const columns = getHeaderColumnMap(sheet);
  const values = sheet.getDataRange().getValues();
  const records = values.slice(1)
    .map((row) => ({
      submittedAt: row[columns["Submitted at"] - 1] instanceof Date
        ? row[columns["Submitted at"] - 1]
        : new Date(row[columns["Submitted at"] - 1]),
      email: String(row[columns.Email - 1] || ""),
      intent: String(row[columns.Intent - 1] || "waitlist"),
      role: String(row[columns.Role - 1] || ""),
      status: String(row[columns.Status - 1] || "not_recorded"),
    }))
    .filter((record) => !Number.isNaN(record.submittedAt.getTime()) && record.submittedAt >= cutoff)
    .sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime());

  const intentCounts = {
    create_club: records.filter((record) => record.intent === "create_club").length,
    find_role: records.filter((record) => record.intent === "find_role").length,
    waitlist: records.filter((record) => record.intent === "waitlist").length,
  };
  const roleCounts = records.reduce((counts, record) => {
    if (record.role) counts[record.role] = (counts[record.role] || 0) + 1;
    return counts;
  }, {});
  const statusCounts = records.reduce((counts, record) => {
    counts[record.status] = (counts[record.status] || 0) + 1;
    return counts;
  }, {});

  const roleSummary = Object.entries(roleCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([role, count]) => `${role}: ${count}`);
  const statusSummary = Object.entries(statusCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([status, count]) => `${status}: ${count}`);
  const recentRecords = records.slice(0, 25);
  const formattedPeriod = `${Utilities.formatDate(cutoff, SUMMARY_TIME_ZONE, "MMM d")}–${Utilities.formatDate(now, SUMMARY_TIME_ZONE, "MMM d, yyyy")}`;
  const subject = `clubyclub weekly summary — ${records.length} new signup${records.length === 1 ? "" : "s"}`;
  const bodyRows = recentRecords.length
    ? recentRecords.map((record) => [
      Utilities.formatDate(record.submittedAt, SUMMARY_TIME_ZONE, "MMM d, h:mm a"),
      record.email,
      getSelectionLabel(record.intent, record.role),
      record.status,
    ].join(" | "))
    : ["No new signups this week."];
  const body = [
    `clubyclub weekly signup summary (${formattedPeriod})`,
    "",
    `Total new signups: ${records.length}`,
    `Creating clubs: ${intentCounts.create_club}`,
    `Finding roles: ${intentCounts.find_role}`,
    `General waitlist: ${intentCounts.waitlist}`,
    "",
    `Requested roles: ${roleSummary.join(", ") || "None this week"}`,
    `Status: ${statusSummary.join(", ") || "No statuses this week"}`,
    "",
    "Newest signups:",
    ...bodyRows,
    "",
    `Open the full Sheet: ${spreadsheet.getUrl()}`,
  ].join("\n");

  const htmlRows = recentRecords.length
    ? recentRecords.map((record) => `
        <tr>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ebf0;white-space:nowrap">${escapeHtml(Utilities.formatDate(record.submittedAt, SUMMARY_TIME_ZONE, "MMM d, h:mm a"))}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ebf0">${escapeHtml(record.email)}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ebf0">${escapeHtml(getSelectionLabel(record.intent, record.role))}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ebf0">${escapeHtml(record.status)}</td>
        </tr>`).join("")
    : `<tr><td colspan="4" style="padding:20px 8px;color:#687187;text-align:center">No new signups this week.</td></tr>`;
  const roleChips = roleSummary.length
    ? roleSummary.map((item) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:7px 10px;background:#eef2ff;border-radius:999px;font-size:12px">${escapeHtml(item)}</span>`).join("")
    : `<span style="color:#687187;font-size:13px">No specific roles requested this week.</span>`;
  const htmlBody = `
    <div style="margin:0;padding:28px 14px;background:#f4f0e6;font-family:Arial,sans-serif;color:#15213a">
      <div style="max-width:720px;margin:0 auto;overflow:hidden;background:#ffffff;border-radius:20px">
        <div style="padding:26px 30px;background:#132449;color:#ffffff">
          <div style="font-size:22px;font-weight:800">cluby<span style="color:#dfff67">club</span></div>
          <div style="margin-top:7px;color:#c8d0de;font-size:13px">Weekly signup summary · ${escapeHtml(formattedPeriod)}</div>
        </div>
        <div style="padding:28px 30px">
          <h1 style="margin:0 0 20px;font-size:26px">${records.length} new signup${records.length === 1 ? "" : "s"}</h1>
          <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:26px">
            <div style="padding:14px 16px;background:#dfff67;border-radius:13px"><strong style="display:block;font-size:22px">${intentCounts.create_club}</strong><span style="font-size:12px">Creating clubs</span></div>
            <div style="padding:14px 16px;background:#dfe7ff;border-radius:13px"><strong style="display:block;font-size:22px">${intentCounts.find_role}</strong><span style="font-size:12px">Finding roles</span></div>
            <div style="padding:14px 16px;background:#ffe3dc;border-radius:13px"><strong style="display:block;font-size:22px">${intentCounts.waitlist}</strong><span style="font-size:12px">General waitlist</span></div>
          </div>
          <h2 style="margin:0 0 10px;font-size:16px">Requested roles</h2>
          <div style="margin-bottom:26px">${roleChips}</div>
          <h2 style="margin:0 0 10px;font-size:16px">Newest signups</h2>
          <div style="overflow-x:auto">
            <table style="width:100%;border-collapse:collapse;font-size:12px">
              <thead><tr style="background:#f5f6f8;text-align:left"><th style="padding:10px 8px">Time</th><th style="padding:10px 8px">Email</th><th style="padding:10px 8px">Selection</th><th style="padding:10px 8px">Status</th></tr></thead>
              <tbody>${htmlRows}</tbody>
            </table>
          </div>
          <a href="${escapeHtml(spreadsheet.getUrl())}" style="display:inline-block;margin-top:24px;padding:12px 18px;color:#132449;background:#dfff67;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none">Open the full Sheet</a>
        </div>
      </div>
    </div>`;

  MailApp.sendEmail({
    to: CLUBYCLUB_OPS_EMAIL,
    subject,
    body,
    htmlBody,
    name: "clubyclub",
    replyTo: CLUBYCLUB_OPS_EMAIL,
  });
}

function getEffectiveUserEmail() {
  return String(Session.getEffectiveUser().getEmail() || "").trim().toLowerCase();
}

function assertClubyclubOpsAccount() {
  const email = getEffectiveUserEmail();

  if (email !== CLUBYCLUB_OPS_EMAIL) {
    throw new Error(`Sign in as ${CLUBYCLUB_OPS_EMAIL} before authorizing, deploying, or creating the trigger.`);
  }

  return email;
}

function getSelectionLabel(intent, role) {
  if (intent === "find_role") return role ? `${role} opportunities` : "finding a club role";
  if (intent === "create_club") return "creating and growing a club";
  return "clubyclub early access";
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

// v3 activity uses durable source records; a failed secondary write cannot lose an event.
const APP_RECEIPT_HEADERS = ["Recipient", "Event ID", "Read at"];
const APP_SAVED_HEADERS = ["Email", "Role ID", "Saved at", "Title", "Club", "Category", "Active"];
function appRequestId(params) {
  const value = String(params.request_id || "");
  if (value && !/^[a-zA-Z0-9_-]{8,100}$/.test(value)) throw new Error("Invalid request identifier.");
  return value;
}
function appAccountUnavailable(email) {
  if (appRequest && email in appRequest.availability) return appRequest.availability[email];
  if (email.startsWith("deleted:")) return true;
  const row = appRows(appSheet("Accounts", APP_ACCOUNT_HEADERS)).find(r => r.Email === email);
  const result = Boolean(row && (row["Account state"] || row.Restricted === "Yes" || appDeletionCutoff(email) >= appTime(row["Created at"])));
  if (appRequest) appRequest.availability[email] = result;
  return result;
}
function appActivity(email) {
  const events = [];
  const push = (id, application, kind, label, time) => {
    if (time) events.push({ notification_id: appHash(email + ":" + id), application_id: application, kind, label, created_at: new Date(time).toISOString() });
  };
  appRows(appSheet("Applications", APP_APPLICATION_HEADERS)).forEach(r => {
    const id = String(r["Application ID"]);
    if (r["Club email"] === email) {
      push(id + ":Submitted", id, "application", "New application received", r["Applied at"]);
      if (r.Status === "Withdrawn") push(id + ":Withdrawn", id, "application", "Application withdrawn", r["Withdrawn at"] || r["Updated at"]);
    }
    if (r["Candidate email"] === email) ["Shortlisted", "Accepted", "Rejected"].forEach(status => {
      push(id + ":" + status, id, "application", "Application " + status.toLowerCase(), r[status + " at"] || (r.Status === status ? r["Updated at"] || r["Applied at"] : ""));
    });
  });
  appRows(appSheet("Messages", APP_MESSAGE_HEADERS)).filter(r => r["Recipient email"] === email).forEach(r => push("message:" + r["Message ID"], r["Application ID"], "message", "New message", r["Sent at"]));
  const receipts = new Set(appRows(appSheet("NotificationReads", APP_RECEIPT_HEADERS)).filter(r => r.Recipient === email).map(r => r["Event ID"]));

  return events.map(e => ({ ...e, read: receipts.has(e.notification_id) })).sort((a,b) => appTime(b.created_at) - appTime(a.created_at) || a.notification_id.localeCompare(b.notification_id));
}
function appNotificationsList(params) {
  const email = appRequireAccount(params).profile.email;
  const events = appActivity(email), page = appPage(events, params.page, 12);
  return jsonResponse({ ok: true, notifications: page.items, unread: events.filter(e => !e.read).length, total: page.total, page: page.page, pages: page.pages });
}
function appReadEvents(email, events) {
  const sheet = appSheet("NotificationReads", APP_RECEIPT_HEADERS);
  const unread = events.filter(e => !e.read);
  if (!unread.length) return;
  const columns = appColumns(sheet);
  const values = unread.map(e => {
    const row = Array(sheet.getLastColumn()).fill(""); row[columns.Recipient-1] = email; row[columns["Event ID"]-1] = e.notification_id; row[columns["Read at"]-1] = new Date(); return row;
  });
  sheet.getRange(sheet.getLastRow()+1,1,values.length,sheet.getLastColumn()).setValues(values);
  if (appRequest) delete appRequest.rows[sheet.getName()];
}
function appNotificationsRead(params) {
  const found = appRequireAccount(params), email = found.profile.email;
  const events = appActivity(email);
  if (params.all === "yes") appReadEvents(email, events);
  else {
    const event = events.find(e => e.notification_id === params.notification_id);
    if (!event) throw new Error("Notification not found.");
    appReadEvents(email, [event]);
  }
  return jsonResponse({ ok: true });
}
function appApplicationOpen(params) {
  const found = appRequireAccount(params), email = found.profile.email;
  const row = appRows(appSheet("Applications", APP_APPLICATION_HEADERS)).find(r => r["Application ID"] === params.application_id && [r["Candidate email"], r["Club email"]].includes(email));
  if (!row) throw new Error("Application not found.");
  appReadEvents(email, appActivity(email).filter(e => e.application_id === params.application_id && e.kind === "application"));
  return jsonResponse({ ok: true });
}
function appMessagesRead(params) {
  const email = appMessageContext(params).profile.email;
  const ids = String(params.message_ids || "").split(",").filter(Boolean);
  if (ids.length > 50) throw new Error("Too many messages.");
  const sheet = appSheet("Messages", APP_MESSAGE_HEADERS);
  const rows = appRows(sheet).filter(r => ids.includes(r["Message ID"]) && r["Application ID"] === params.application_id && r["Recipient email"] === email);
  // Ignore sent messages; never acknowledge another conversation or recipient.
  rows.filter(r => r.Read !== "Yes").forEach(r => appWrite(sheet, r._row, { Read: "Yes" }));
  const events = appActivity(email);
  appReadEvents(email, events.filter(e => rows.some(r => e.notification_id === appHash(email + ":message:" + r["Message ID"]))));
  return jsonResponse({ ok: true });
}
function appSavedRows(email) { return appRows(appSheet("SavedRoles", APP_SAVED_HEADERS)).filter(r => r.Email === email && r.Active === "Yes"); }
function appSavedRoleSet(params) {
  const profile = appRequireAccount(params).profile;
  if (profile.user_type !== "candidate") throw new Error("Use the student workspace to save roles.");
  if (!["yes", "no"].includes(params.saved)) throw new Error("Choose whether to save this role.");
  const sheet = appSheet("SavedRoles", APP_SAVED_HEADERS);
  const existing = appRows(sheet).find(r => r.Email === profile.email && r["Role ID"] === params.role_id);
  if (params.saved === "no") { if (existing) appWrite(sheet, existing._row, { Active: "No" }); return jsonResponse({ ok: true, saved: false }); }
  if (existing && existing.Active === "Yes") return jsonResponse({ ok: true, saved: true });
  const role = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).find(r => r.role_id === params.role_id && appRoleOpen(r));
  if (!role) throw new Error("Only open roles can be saved.");
  const values = { Email: profile.email, "Role ID": role.role_id, "Saved at": new Date(), Title: role.title, Club: role.club_name, Category: role.category, Active: "Yes" };
  if (existing) appWrite(sheet, existing._row, values); else appAppend(sheet, values);
  return jsonResponse({ ok: true, saved: true });
}
function appSavedStatus(params) {
  const email = appRequireAccount(params).profile.email;
  const ids = String(params.role_ids || "").split(",").slice(0, 25);
  return jsonResponse({ ok: true, saved_ids: appSavedRows(email).filter(r => ids.includes(r["Role ID"])).map(r => r["Role ID"]) });
}
function appSavedRolesList(params) {
  const email = appRequireAccount(params).profile.email;
  const page = appPage(appSavedRows(email).reverse(), params.page, 12);
  const roles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS));
  return jsonResponse({ ok: true, total: page.total, page: page.page, pages: page.pages, roles: page.items.map(r => {
    const role = roles.find(item => item.role_id === r["Role ID"]);
    // Closed/expired listings expose only the title/club/category saved earlier, never private current content.
    return role && appRoleOpen(role) ? { ...appPublicRole(role), available: true } : { role_id: r["Role ID"], title: r.Title, club_name: r.Club, category: r.Category, available: false, unavailable_reason: "This saved role is closed, expired, or unavailable. Applications are disabled." };
  }) });
}

function appIsOperator(email) {
  // This configuration is server-owned; never accept privileges from request fields.
  const configured = PropertiesService.getScriptProperties().getProperty("APP_OPERATOR_EMAILS");
  return (configured === null ? CLUBYCLUB_OPS_EMAIL : configured).split(",").map(s => s.trim().toLowerCase()).includes(email);
}
function appDeletionKey(email) { return "APP_DELETED_" + appHash(String(email).toLowerCase()); }
function appDeletionCutoff(email) { return appTime(PropertiesService.getScriptProperties().getProperty(appDeletionKey(email))); }
function appAccountExport(params) {
  const found = appRequireAccount(params), email = found.profile.email;
  const applications = appRows(appSheet("Applications", APP_APPLICATION_HEADERS)).filter(r => [r["Candidate email"], r["Club email"]].includes(email));
  const ids = new Set(applications.map(r => r["Application ID"]));
  const ownRoles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).filter(r => r.owner_email === email).map(appPublicRole);
  const messages = appRows(appSheet("Messages", APP_MESSAGE_HEADERS)).filter(r => ids.has(r["Application ID"]));
  const { operator, restricted, ...profile } = found.profile;
  const data = {
    format: "clubyclub-account-v1", exported_at: new Date().toISOString(), profile,
    notification_preferences: { in_app: true, email_notifications: false },
    owned_roles: ownRoles,
    saved_roles: appSavedRows(email).map(r => ({ role_id: r["Role ID"], saved_at: r["Saved at"], title: r.Title, club: r.Club, category: r.Category })),
    applications: applications.map(r => ({ application_id: r["Application ID"], role_id: r["Role ID"], status: r.Status, applied_at: r["Applied at"], updated_at: r["Updated at"], participation: r["Candidate email"] === email ? "candidate" : "club", ...(r["Candidate email"] === email ? { name: r["Candidate name"], school: r["Candidate school"], skills: r["Candidate skills"], note: r.Note } : {}) })),
    conversations: messages.map(r => ({ message_id: r["Message ID"], application_id: r["Application ID"], author: r["Sender email"] === email ? "you" : "other participant", sent_at: r["Sent at"], read: r.Read === "Yes", ...(r["Sender email"] === email ? { body: r.Body } : { body_omitted: "Other participants' text is available in the conversation and omitted from bulk export to minimize third-party data." }) })),
    notifications: appActivity(email),
    interest_list: []
  };
  const signups = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (signups) data.interest_list = appRows(signups).filter(r => r.Email === email).map(r => ({ submitted_at:r["Submitted at"], intent:r.Intent, role:r.Role, status:r.Status }));
  return jsonResponse({ ok: true, data });
}
function appDeleteStart(params) {
  const found = appRequireAccount(params);
  appAccountStart({ email: found.profile.email }, true);
  return jsonResponse({ ok: true, message: "A deletion code was sent to your account email. It expires in 10 minutes." });
}
function appDeleteAccount(params) {
  const found = appRequireAccount(params), email = found.profile.email;
  if (params.confirm !== "DELETE") throw new Error("Confirm deletion by typing DELETE.");
  const record = appRecord(found.sheet, found.row);
  if (Number(record["Delete attempts"] || 0) >= 5 || !record["Delete code"] || appTime(record["Delete expires"]) <= Date.now()) throw new Error("Request a fresh deletion code.");
  if (record["Delete code"] !== appHash("delete:" + email + ":" + String(params.code || "").trim())) {
    appWrite(found.sheet, found.row, { "Delete attempts": Number(record["Delete attempts"] || 0) + 1 });
    throw new Error("The deletion code is incorrect.");
  }
  // The deletion ledger is outside Sheet backups. It revokes access even if a subsequent Sheet write fails.
  PropertiesService.getScriptProperties().setProperty(appDeletionKey(email), new Date().toISOString());
  appWrite(found.sheet, found.row, { "Account state": "Deleting", "Session token": "", "Session expires": "", "Verification code": "", "Code expires": "", "Delete code": "" });
  appEraseAccount(email);
  return jsonResponse({ ok: true, deleted: true });
}
function appBlankRecord(record) { const out = {}; Object.keys(record).filter(k => k !== "_row").forEach(k => { out[k] = ""; }); return out; }
function appRedactRecord(name, record, email, alias, ownedIds) {
  const r = { ...record };
  if (name === "Accounts" && r.Email === email) return { ...appBlankRecord(r), "Account state": "Deleted" };
  if (["SavedRoles", "Signups"].includes(name) && r.Email === email || name === "NotificationReads" && r.Recipient === email || name === "Blocks" && [r.Blocker, r.Blocked].includes(email)) return appBlankRecord(r);
  if (name === "SavedRoles" && ownedIds.includes(r["Role ID"])) { r.Title = "Removed role"; r.Club = "Deleted club"; r.Category = ""; }
  if (name === "Roles" && r["Owner email"] === email) return { ...appBlankRecord(r), "Role ID": r["Role ID"], "Owner email": alias, "Role title": "Removed role", "Club name": "Deleted club", Status: "Closed" };
  if (name === "Applications") {
    if (r["Candidate email"] === email) { r["Candidate email"] = alias; r["Candidate name"] = "Deleted account"; r["Candidate school"] = ""; r["Candidate skills"] = ""; r.Note = ""; }
    if (r["Club email"] === email) r["Club email"] = alias;
  }
  if (name === "Messages") {
    if (r["Sender email"] === email) { r["Sender email"] = alias; r.Body = "[Message removed by account deletion]"; }
    if (r["Recipient email"] === email) r["Recipient email"] = alias;
  }
  if (name === "Reports") {
    if (r.Reporter === email) { r.Reporter = alias; r.Details = ""; }
    if (r.Subject === email) { r.Subject = alias; r.Details = ""; r.Decision = ""; }
  }
  return r;
}
function appSchemas() { return { Accounts: APP_ACCOUNT_HEADERS, Roles: APP_ROLE_HEADERS, Applications: APP_APPLICATION_HEADERS, Messages: APP_MESSAGE_HEADERS, SavedRoles: APP_SAVED_HEADERS, NotificationReads: APP_RECEIPT_HEADERS, Signups: SHEET_HEADERS, Reports: APP_REPORT_HEADERS, Blocks: APP_BLOCK_HEADERS, ModerationAudit: APP_AUDIT_HEADERS }; }
function appEraseAccount(email) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const roleSheet = book.getSheetByName("Roles");
  const ownedIds = roleSheet ? appRows(roleSheet).filter(r => r["Owner email"] === email || r["Owner email"] === "deleted:" + appHash("account:" + email).slice(0, 24)).map(r => r["Role ID"]) : [];
  // No address in the retained relationship marker; deterministic for repeatable recovery.
  const alias = "deleted:" + appHash("account:" + email).slice(0, 24);
  const names = Object.keys(appSchemas()).filter(n => n !== "Accounts").concat("Accounts");
  names.forEach(name => {
    const sheet = book.getSheetByName(name); if (!sheet) return;
    appRows(sheet).forEach(record => {
      const next = appRedactRecord(name, record, email, alias, ownedIds), changed = {};
      Object.keys(next).filter(k => k !== "_row" && next[k] !== record[k]).forEach(k => { changed[k] = next[k]; });
      const whollyOwned = ["Accounts", "SavedRoles", "Signups"].includes(name) && record.Email === email || name === "NotificationReads" && record.Recipient === email || name === "Blocks" && [record.Blocker, record.Blocked].includes(email) || name === "Roles" && record["Owner email"] === email;
      if (whollyOwned) {
        const columns = appColumns(sheet), values = Array(sheet.getLastColumn()).fill("");
        Object.entries(next).forEach(([key,value]) => { if (columns[key]) values[columns[key]-1] = appText(value); });
        sheet.getRange(record._row,1,1,values.length).setValues([values]);
        if (appRequest) { delete appRequest.rows[name]; appRequest.roles = null; appRequest.availability = {}; }
      } else if (Object.keys(changed).length) appWrite(sheet, record._row, changed);
    });
  });
}
// Editor-only recovery for an interrupted deletion; not exposed through doPost.
function resumeAccountDeletions() {
  assertClubyclubOpsAccount();
  return appLocked(() => {
    const rows = appRows(appSheet("Accounts", APP_ACCOUNT_HEADERS)).filter(r => r.Email && (r["Account state"] === "Deleting" || appDeletionCutoff(r.Email) >= appTime(r["Created at"])));
    rows.forEach(r => appEraseAccount(r.Email));
    return jsonResponse({ ok: true, completed: rows.length });
  });
}

const APP_REPORT_HEADERS = ["Report ID", "Created at", "Reporter", "Type", "Target ID", "Subject", "Reason", "Details", "Status", "Decision", "Updated at"];
const APP_BLOCK_HEADERS = ["Blocker", "Blocked", "Application ID", "Created at", "Active"];
const APP_AUDIT_HEADERS = ["Action ID", "Created at", "Operator ID", "Report ID", "Action", "Note", "Applied"];
function appOwnBlock(email, peer) { return appRows(appSheet("Blocks", APP_BLOCK_HEADERS)).some(r => r.Blocker === email && r.Blocked === peer && r.Active === "Yes"); }
function appBlocked(a, b) { return appOwnBlock(a,b) || appOwnBlock(b,a); }
function appBlockSet(params) {
  const context = appMessageContext(params);
  if (!["yes", "no"].includes(params.blocked)) throw new Error("Choose block or unblock.");
  const sheet = appSheet("Blocks", APP_BLOCK_HEADERS);
  const row = appRows(sheet).find(r => r.Blocker === context.profile.email && r.Blocked === context.peer);
  const values = { Blocker:context.profile.email, Blocked:context.peer, "Application ID":params.application_id, "Created at":new Date(), Active:params.blocked === "yes" ? "Yes" : "No" };
  if (row) appWrite(sheet,row._row,values); else if (params.blocked === "yes") appAppend(sheet,values);
  return jsonResponse({ ok:true });
}
function appBlocksList(params) {
  const email = appRequireAccount(params).profile.email;
  const page = appPage(appRows(appSheet("Blocks", APP_BLOCK_HEADERS)).filter(r => r.Blocker === email && r.Active === "Yes"), params.page, 12);
  return jsonResponse({ ok:true, blocks:page.items.map(r => ({ application_id:r["Application ID"], blocked_at:r["Created at"] })), total:page.total, page:page.page, pages:page.pages });
}
function appReportCreate(params) {
  const profile = appRequireAccount(params).profile;
  if (!["misleading", "spam", "harassment", "other"].includes(params.reason)) throw new Error("Choose a report reason.");
  const details = String(params.details || "").trim();
  if (details.length > 1000) throw new Error("Keep report details within 1,000 characters.");
  let subject;
  if (params.type === "role") {
    const role = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).find(r => r.role_id === params.target_id && appRoleOpen(r));
    if (!role) throw new Error("Role not available for reporting.");
    subject = role.owner_email;
  } else if (params.type === "message") {
    const message = appRows(appSheet("Messages", APP_MESSAGE_HEADERS)).find(r => r["Message ID"] === params.target_id && [r["Sender email"],r["Recipient email"]].includes(profile.email));
    if (!message) throw new Error("Message not available for reporting.");
    subject = message["Sender email"];
  } else throw new Error("Choose a role or message to report.");
  const sheet = appSheet("Reports", APP_REPORT_HEADERS), rows = appRows(sheet);
  if (rows.some(r => r.Reporter === profile.email && r.Type === params.type && r["Target ID"] === params.target_id)) return jsonResponse({ ok:true, message:"Your report has been received." });
  if (rows.filter(r => r.Reporter === profile.email && appTime(r["Created at"]) > Date.now() - 86400000).length >= 5) throw new Error("You have reached today's report limit. For urgent concerns, contact support.");
  appAppend(sheet,{ "Report ID":Utilities.getUuid(), "Created at":new Date(), Reporter:profile.email, Type:params.type, "Target ID":params.target_id, Subject:subject, Reason:params.reason, Details:details, Status:"Open" });
  return jsonResponse({ ok:true, message:"Your report has been received. The operator can review it. Reports are not shared with the reported account." });
}
function appRequireOperator(params) {
  const found = appRequireAccount(params);
  if (!appIsOperator(found.profile.email)) throw new Error("Operator access is required.");
  return found;
}
function appModerationList(params) {
  appRequireOperator(params);
  const page = appPage(appRows(appSheet("Reports", APP_REPORT_HEADERS)).filter(r => r["Report ID"] && (!params.status || r.Status === params.status)).reverse(),params.page,12);
  const roles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS));
  const messages = appRows(appSheet("Messages", APP_MESSAGE_HEADERS));
  return jsonResponse({ ok:true, total:page.total, page:page.page, pages:page.pages, reports:page.items.map(r => {
    const target = r.Type === "role" ? roles.find(x => x.role_id === r["Target ID"]) : messages.find(x => x["Message ID"] === r["Target ID"]);
    return { report_id:r["Report ID"], type:r.Type, reason:r.Reason, details:r.Details, status:r.Status, decision:r.Decision, created_at:r["Created at"], content:target ? r.Type === "role" ? target.title + "\n" + target.description : target.Body : "Content unavailable", actions:r.Type === "role" ? ["resolve","hide","restore","restrict","unrestrict"] : ["resolve","restrict","unrestrict"] };
  }) });
}
function appModerationAction(params) {
  const operator = appRequireOperator(params).profile;
  const sheet = appSheet("Reports", APP_REPORT_HEADERS), row = appRows(sheet).find(r => r["Report ID"] === params.report_id);
  if (!row) throw new Error("Report not found.");
  const action = String(params.decision || ""), note = String(params.note || "").trim();
  if (!["resolve","hide","restore","restrict","unrestrict"].includes(action) || !note || note.length > 1000) throw new Error("Choose an action and add a decision note of up to 1,000 characters.");
  if (["hide","restore"].includes(action) && row.Type !== "role") throw new Error("This report does not reference a role.");
  if (["restrict","unrestrict"].includes(action) && appIsOperator(row.Subject)) throw new Error("Operator privileges must be managed in server configuration.");
  const requestId = appRequestId(params); if (!requestId) throw new Error("A request identifier is required.");
  const audit = appSheet("ModerationAudit", APP_AUDIT_HEADERS);
  let entry = appRows(audit).find(r => r["Action ID"] === requestId);
  if (entry && (entry["Operator ID"] !== appHash(operator.email) || entry["Report ID"] !== params.report_id || entry.Action !== action || entry.Note !== note)) throw new Error("This request identifier belongs to a different decision.");
  if (entry && entry.Applied === "Yes") return jsonResponse({ ok:true });
  if (!entry) { appAppend(audit,{ "Action ID":requestId,"Created at":new Date(),"Operator ID":appHash(operator.email),"Report ID":params.report_id,Action:action,Note:note,Applied:"Pending" }); entry = appRows(audit).find(r => r["Action ID"] === requestId); }
  if (["hide","restore"].includes(action)) {
    const roles = appSheet("Roles",APP_ROLE_HEADERS), target = appFindRow(roles,"Role ID",row["Target ID"]);
    if (!target) throw new Error("Role not found.");
    appWrite(roles,target,{ Moderation:action === "hide" ? "Hidden" : "" });
  }
  if (["restrict","unrestrict"].includes(action)) {
    const accounts = appSheet("Accounts",APP_ACCOUNT_HEADERS), target = appFindRow(accounts,"Email",row.Subject);
    if (!target) throw new Error("Account no longer exists.");
    appWrite(accounts,target,{ Restricted:action === "restrict" ? "Yes" : "" });
  }
  appWrite(sheet,row._row,{ Status:"Reviewed",Decision:note,"Updated at":new Date() });
  appWrite(audit,entry._row,{ Applied:"Yes" });
  return jsonResponse({ ok:true });
}

// Backup/recovery tools are editor-only and never reachable through the public API.
function appSnapshot(book) {
  const tables = {};
  book.getSheets().forEach(sheet => {
    if (!sheet.getLastColumn()) return;
    const range = sheet.getRange(1,1,Math.max(1,sheet.getLastRow()),sheet.getLastColumn());
    const values = range.getValues(), formulas = range.getFormulas();
    tables[sheet.getName()] = values.map((row,y) => row.map((value,x) => formulas[y][x] || appText(value)));
  });
  return tables;
}
function appRecoveryPlan(snapshot) {
  const schemas = appSchemas(), tables = {}, changes = { revoked_sessions:0, deleted_accounts:0 };
  Object.entries(snapshot).forEach(([name,cells]) => {
    if (!schemas[name]) throw new Error("Recovery stopped: unrecognized table " + name + ". Review it separately before recovery.");
    if (!Array.isArray(cells) || !cells.length) throw new Error("Invalid backup table.");
    const headers=cells[0].map(v=>String(v||""));
    if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) throw new Error("Duplicate backup headers: " + name);
    const required = { Accounts:["Email","Created at"], Roles:["Role ID","Owner email"], Applications:["Application ID","Role ID","Candidate email","Club email"], Messages:["Message ID","Application ID"] }[name] || [];
    if (required.some(h=>!headers.includes(h))) throw new Error("Required backup columns missing: " + name);
    tables[name]={headers,rows:cells.slice(1).map(row=>Object.fromEntries(headers.map((h,i)=>[h || "__unnamed_"+i,row[i] === undefined ? "" : row[i]])))};
  });
  if (!tables.Accounts || !tables.Roles) throw new Error("Recovery requires Accounts and Roles tables.");
  const unique = (name,key) => {
    const items=(tables[name]?.rows || []).map(r=>r[key]).filter(Boolean);
    if(new Set(items).size!==items.length)throw new Error("Duplicate identifiers in " + name);
    return new Set(items);
  };
  unique("Accounts","Email"); const roles=unique("Roles","Role ID"), apps=unique("Applications","Application ID"); unique("Messages","Message ID");
  if ((tables.Applications?.rows||[]).some(r=>r["Application ID"]&&!roles.has(r["Role ID"])))throw new Error("Backup contains an application without its role.");
  if ((tables.Messages?.rows||[]).some(r=>r["Message ID"]&&!apps.has(r["Application ID"])))throw new Error("Backup contains a message without its application.");
  const deleted=tables.Accounts.rows.filter(r=>r.Email && (r["Account state"] || appDeletionCutoff(r.Email)>=appTime(r["Created at"])));
  deleted.forEach(account=>{
    const email=account.Email,alias="deleted:"+appHash("account:"+email).slice(0,24);
    const ids=tables.Roles.rows.filter(r=>r["Owner email"]===email || r["Owner email"]===alias).map(r=>r["Role ID"]);
    Object.entries(tables).forEach(([name,table])=>{table.rows=table.rows.map(r=>appRedactRecord(name,r,email,alias,ids));});
    changes.deleted_accounts++;
  });
  const authFields=["Session token","Session expires","Verification code","Code expires","Delete code","Delete expires"];
  tables.Accounts.rows.forEach(r=>{if(r["Session token"])changes.revoked_sessions++;authFields.forEach(key=>{if(key in r)r[key]="";});});
  const output={};
  Object.entries(tables).forEach(([name,table])=>{output[name]=[table.headers,...table.rows.map(r=>table.headers.map((h,i)=>r[h || "__unnamed_"+i]))];});
  return {tables:output,changes};
}
function createBackendBackup() {
  assertClubyclubOpsAccount();
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try {
    const copy=SpreadsheetApp.getActiveSpreadsheet().copy("Clubyclub private backup " + new Date().toISOString());
    // Inert authentication values in backups reduce the consequences of an accidental restore.
    const accounts=copy.getSheetByName("Accounts");
    if(accounts) appRows(accounts).forEach(r=>{
      const fields={};["Session token","Session expires","Verification code","Code expires","Delete code","Delete expires"].forEach(key=>{if(key in r)fields[key]="";});
      appWrite(accounts,r._row,fields);
    });
    return {backup_url:copy.getUrl(),created_at:new Date().toISOString(),sharing:"Keep restricted to the operator. Check sharing before moving into any folder."};
  } finally {lock.releaseLock();}
}
function validateBackendRecovery() {
  assertClubyclubOpsAccount();
  const id=PropertiesService.getScriptProperties().getProperty("APP_RECOVERY_SOURCE_ID");
  if(!id || id===SpreadsheetApp.getActiveSpreadsheet().getId())throw new Error("Set APP_RECOVERY_SOURCE_ID to a private backup, not the live Sheet.");
  const plan=appRecoveryPlan(appSnapshot(SpreadsheetApp.openById(id)));
  return {valid:true,tables:Object.keys(plan.tables),changes:plan.changes,dry_run:true};
}
function prepareBackendRecovery() {
  assertClubyclubOpsAccount();
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try {
    const props=PropertiesService.getScriptProperties(),id=props.getProperty("APP_RECOVERY_SOURCE_ID");
    if(!id || id===SpreadsheetApp.getActiveSpreadsheet().getId())throw new Error("Choose a private backup in APP_RECOVERY_SOURCE_ID.");
    // Re-read the live deletion ledger at preparation time; do not trust an earlier validation.
    const plan=appRecoveryPlan(appSnapshot(SpreadsheetApp.openById(id)));
    const recovered=SpreadsheetApp.create("Clubyclub recovery review " + new Date().toISOString());
    const initial=recovered.getSheets()[0];
    Object.entries(plan.tables).forEach(([name,cells])=>{
      const sheet=recovered.insertSheet(name),width=cells[0].length;
      if(sheet.getMaxColumns()<width)sheet.insertColumnsAfter(sheet.getMaxColumns(),width-sheet.getMaxColumns());
      if(sheet.getMaxRows()<cells.length)sheet.insertRowsAfter(sheet.getMaxRows(),cells.length-sheet.getMaxRows());
      sheet.getRange(1,1,cells.length,width).setValues(cells);
    });
    recovered.deleteSheet(initial);
    return {recovery_url:recovered.getUrl(),changes:plan.changes,live_data_changed:false};
  } finally {lock.releaseLock();}
}
