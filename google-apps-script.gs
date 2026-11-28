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
  return jsonResponse({ ok: true, service: "clubyclub-signups", release: CLUBYCLUB_BACKEND_RELEASE });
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
const APP_ACCOUNT_HEADERS = ["Created at", "Email", "User type", "Display name", "School", "Skills", "Bio", "Availability", "Verified", "Verification code", "Code expires", "Session token", "Session expires", "Code sent at", "Code attempts", "Code window at", "Code request count", "Profile visibility"];
const APP_ROLE_HEADERS = ["Created at", "Owner email", "Club name", "Role title", "Category", "Description", "Commitment", "Location", "Status", "Skills", "Deadline", "Role ID"];
const APP_APPLICATION_HEADERS = ["Applied at", "Application ID", "Role ID", "Candidate email", "Candidate name", "Candidate school", "Candidate skills", "Note", "Status", "Club email", "Updated at"];
const APP_MESSAGE_HEADERS = ["Message ID", "Sent at", "Application ID", "Sender email", "Recipient email", "Body", "Read"];
const APP_CATEGORIES = ["Leadership", "Operations", "Creative", "Community"];

function appLocked(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return jsonResponse({ ok: false, error: "The service is busy. Please try again in a moment." });
  try { return operation(); }
  catch (error) { console.error(error); return jsonResponse({ ok: false, error: error.message || "The request could not be completed." }); }
  finally { lock.releaseLock(); }
}
function handleAppPost(event, action) {
  const handlers = {
    account_start: appAccountStart, account_verify: appAccountVerify,
    session_profile: appSessionProfile, account_signout: appSignout,
    account_type_save: appAccountTypeSave, profile_save: appProfileSave,
    matches_list: appMatchesList, role_create: appRoleCreate, role_update: appRoleUpdate,
    role_status_update: appRoleStatusUpdate, application_create: appApplicationCreate,
    applications_list: appApplicationsList, application_status_update: appApplicationStatusUpdate,
    messages_list: appMessagesList, message_send: appMessageSend, dashboard_data: appDashboardData,
  };
  if (!Object.prototype.hasOwnProperty.call(handlers, action)) return jsonResponse({ ok: false, error: "Unknown action." });
  return appLocked(() => handlers[action](event && event.parameter || {}));
}
function appSheet(name, headers) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("No spreadsheet is connected to the service.");
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) sheet = spreadsheet.insertSheet(name);
  const width = Math.max(sheet.getLastColumn(), headers.length);
  if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
  const current = sheet.getRange(1, 1, 1, width).getValues()[0].map(String);
  // Never rewrite an existing column or its values during schema expansion.
  headers.forEach((header) => {
    if (!current.includes(header)) {
      const index = current.findIndex((value) => !value);
      const column = index < 0 ? current.length : index;
      current[column] = header;
      sheet.getRange(1, column + 1).setValue(header);
    }
  });
  return sheet;
}
function appColumns(sheet) {
  const columns = {};
  sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].forEach((value, index) => { if (value) columns[String(value).trim()] = index + 1; });
  return columns;
}
function appRows(sheet) {
  const columns = appColumns(sheet);
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues().map((values, index) => {
    const record = { _row: index + 2 };
    Object.keys(columns).forEach((header) => { record[header] = values[columns[header] - 1]; });
    return record;
  });
}
function appFindRow(sheet, columnName, expected) {
  const target = String(expected || "").trim().toLowerCase();
  if (!target) return 0;
  const found = appRows(sheet).find((record) => String(record[columnName] || "").trim().toLowerCase() === target);
  return found ? found._row : 0;
}
function appRecord(sheet, row) {
  const values = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getValues()[0];
  const columns = appColumns(sheet);
  const record = {};
  Object.keys(columns).forEach((header) => { record[header] = values[columns[header] - 1]; });
  return record;
}
function appWrite(sheet, row, record) {
  const columns = appColumns(sheet);
  Object.keys(record).forEach((header) => {
    const value = record[header];
    // Treat profile, role and message content as text, never spreadsheet formulas.
    sheet.getRange(row, columns[header]).setValue(typeof value === "string" && value.startsWith("=") ? "'" + value : value);
  });
}
function appAppend(sheet, record) { appWrite(sheet, sheet.getLastRow() + 1, record); }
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
    availability: String(record.Availability || "open"), profile_visibility: String(record["Profile visibility"] || "private"),
  };
}
function appAccountStart(params) {
  const email = String(params.email || "").trim().toLowerCase();
  if (!isValidEmail(email)) throw new Error("Enter a valid email address.");
  if (getEffectiveUserEmail() !== CLUBYCLUB_OPS_EMAIL) throw new Error("Account email is temporarily unavailable. Please try again later.");
  const sheet = appSheet("Accounts", APP_ACCOUNT_HEADERS);
  let row = appFindRow(sheet, "Email", email);
  const record = row ? appRecord(sheet, row) : {};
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
  // Existing account types can only be changed by an authenticated request.
  appWrite(sheet, row, { "Verification code": appHash(email + ":" + code), "Code expires": new Date(now + 15 * 60000), "Code sent at": new Date(now), "Code attempts": 0, "Code window at": sameWindow ? record["Code window at"] : new Date(now), "Code request count": requests + 1 });
  MailApp.sendEmail({ to: email, subject: "Your clubyclub verification code", body: "Your clubyclub verification code is " + code + ". It expires in 15 minutes. If you did not request this code, you can ignore this email.", name: "clubyclub", replyTo: CLUBYCLUB_OPS_EMAIL });
  return jsonResponse({ ok: true, retry_after: 60, message: "Check your inbox for a 6-digit code. It expires in 15 minutes." });
}
function appAccountVerify(params) {
  const email = String(params.email || "").trim().toLowerCase();
  const sheet = appSheet("Accounts", APP_ACCOUNT_HEADERS);
  const row = appFindRow(sheet, "Email", email);
  if (!row) throw new Error("That code is invalid or expired. Request a new code.");
  const record = appRecord(sheet, row);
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
  if (record.Verified !== "Yes" || appTime(record["Session expires"]) <= Date.now()) return { sheet: null, row: 0 };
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
function appRoleOpen(role) { return role.status === "Open" && (!role.deadline || role.deadline >= appToday()); }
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
  return values;
}
function appRoleCreate(params) {
  const found = appRequireAccount(params);
  if (found.profile.user_type !== "club") throw new Error("Switch to the club workspace to post a role.");
  const values = appRoleValues(params);
  if (values.Deadline && values.Deadline < appToday()) throw new Error("Choose a deadline that has not passed.");
  const roleId = Utilities.getUuid();
  appAppend(appSheet("Roles", APP_ROLE_HEADERS), { ...values, "Created at": new Date(), "Owner email": found.profile.email, Status: "Open", "Role ID": roleId });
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
  return appRows(sheet).map((row) => {
    let roleId = String(row["Role ID"] || "");
    if (!roleId) { roleId = Utilities.getUuid(); appWrite(sheet, row._row, { "Role ID": roleId }); }
    return { role_id: roleId, owner_email: String(row["Owner email"] || "").toLowerCase(), club_name: String(row["Club name"] || ""), title: String(row["Role title"] || ""), category: String(row.Category || ""), description: String(row.Description || ""), commitment: String(row.Commitment || ""), location: String(row.Location || ""), skills: String(row.Skills || ""), deadline: appDeadline(row.Deadline), status: String(row.Status || "Open") };
  });
}
function appPublicRole(role) { const { owner_email, ...publicRole } = role; return publicRole; }
function appPage(items, pageValue, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(pageValue) || 1)));
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, pages };
}
function handleRolesList(params) {
  params = params || {};
  const query = String(params.query || "").trim().toLowerCase();
  const roles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).filter(appRoleOpen).filter((role) => (!params.category || role.category === params.category) && (!query || [role.title, role.club_name, role.description, role.skills, role.location].join(" ").toLowerCase().includes(query))).reverse();
  const page = appPage(roles, params.page, 12);
  return jsonResponse({ ok: true, roles: page.items.map(appPublicRole), total: page.total, page: page.page, pages: page.pages });
}
function handleRoleDetail(params) {
  const role = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS)).find((item) => item.role_id === String(params.role_id || ""));
  if (!role || !appRoleOpen(role)) throw new Error("This role is closed or no longer available.");
  return jsonResponse({ ok: true, role: appPublicRole(role) });
}
function appCandidateRecords(sheet, excludeEmail) {
  return appRows(sheet).filter((row) => row["User type"] === "candidate" && row.Verified === "Yes" && row["Profile visibility"] === "discoverable" && ["open", "limited"].includes(row.Availability) && String(row.Email).toLowerCase() !== String(excludeEmail).toLowerCase() && row["Display name"]).map((row) => ({ display_name: String(row["Display name"] || ""), school: String(row.School || ""), skills: String(row.Skills || ""), bio: String(row.Bio || "") }));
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
  if (appRows(applications).some((row) => row["Role ID"] === roleId && String(row["Candidate email"]).toLowerCase() === candidate.email)) throw new Error("You already applied to this role. Check your application tracker.");
  const note = String(params.note || "").trim();
  if (note.length > 1000) throw new Error("Keep your application note within 1,000 characters.");
  appAppend(applications, { "Applied at": new Date(), "Updated at": new Date(), "Application ID": Utilities.getUuid(), "Role ID": roleId, "Candidate email": candidate.email, "Candidate name": candidate.display_name, "Candidate school": candidate.school, "Candidate skills": candidate.skills, Note: note, Status: "Submitted", "Club email": role.owner_email });
  return jsonResponse({ ok: true, message: "Your application was sent to the club." });
}
function appApplicationData(profile, params) {
  const roles = appRoleRecords(appSheet("Roles", APP_ROLE_HEADERS));
  const items = appRows(appSheet("Applications", APP_APPLICATION_HEADERS)).filter((row) => String(row[profile.user_type === "club" ? "Club email" : "Candidate email"]).toLowerCase() === profile.email).reverse().map((row) => {
    const role = roles.find((item) => item.role_id === row["Role ID"]);
    return { application_id: String(row["Application ID"]), role_id: String(row["Role ID"]), role_title: role ? role.title : "Role", club_name: role ? role.club_name : "Club", candidate_name: String(row["Candidate name"] || ""), candidate_school: String(row["Candidate school"] || ""), candidate_skills: String(row["Candidate skills"] || ""), note: String(row.Note || ""), status: String(row.Status || "Submitted"), applied_at: new Date(row["Applied at"]).toISOString(), updated_at: new Date(row["Updated at"] || row["Applied at"]).toISOString() };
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
  const current = String(record.Status || "Submitted");
  const next = String(params.status || "");
  const transitions = isClub ? { Submitted: ["Shortlisted", "Accepted", "Rejected"], Shortlisted: ["Accepted", "Rejected"] } : { Submitted: ["Withdrawn"], Shortlisted: ["Withdrawn"] };
  if (!(transitions[current] || []).includes(next)) throw new Error("This application can no longer be changed to that status. Refresh your workspace.");
  appWrite(sheet, row, { Status: next, "Updated at": new Date() });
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
  return { profile, clubEmail, candidateEmail };
}
function appMessagesList(params) {
  const context = appMessageContext(params);
  const rows = appRows(appSheet("Messages", APP_MESSAGE_HEADERS)).filter((row) => row["Application ID"] === params.application_id).reverse();
  const page = appPage(rows, params.page, 50);
  return jsonResponse({ ok: true, page: page.page, pages: page.pages, total: page.total, messages: page.items.reverse().map((row) => ({ message_id: String(row["Message ID"]), sender_email: String(row["Sender email"]), sent_at: new Date(row["Sent at"]).toISOString(), body: String(row.Body || "") })) });
}
function appMessageSend(params) {
  const context = appMessageContext(params);
  const body = String(params.body || "").trim();
  if (!body || body.length > 2000) throw new Error("Write a message of up to 2,000 characters.");
  appAppend(appSheet("Messages", APP_MESSAGE_HEADERS), { "Message ID": Utilities.getUuid(), "Sent at": new Date(), "Application ID": String(params.application_id), "Sender email": context.profile.email, "Recipient email": context.profile.email === context.clubEmail ? context.candidateEmail : context.clubEmail, Body: body, Read: "No" });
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

function ensureHeaders(sheet) {
  const existingColumnCount = Math.max(sheet.getLastColumn(), 1);
  const existingRowCount = Math.max(sheet.getLastRow(), 1);
  const existingData = sheet.getRange(1, 1, existingRowCount, existingColumnCount).getValues();
  const existingHeaders = (existingData[0] || []).map((header) => String(header || "").trim());
  const headerIndexes = {};

  existingHeaders.forEach((header, index) => {
    if (header) headerIndexes[header] = index;
  });

  // Rebuild the visible table in the requested order while preserving values by header name.
  const migratedRows = existingData.slice(1).map((row) => SHEET_HEADERS.map((header) => {
    const index = headerIndexes[header];
    return index === undefined ? "" : row[index];
  }));
  sheet.getRange(1, 1, migratedRows.length + 1, SHEET_HEADERS.length)
    .setValues([SHEET_HEADERS, ...migratedRows]);

  if (existingColumnCount > SHEET_HEADERS.length) {
    sheet.deleteColumns(SHEET_HEADERS.length + 1, existingColumnCount - SHEET_HEADERS.length);
  }
}

function getHeaderColumnMap(sheet) {
  const headers = sheet.getRange(1, 1, 1, SHEET_HEADERS.length).getValues()[0]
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
  const row = Array(SHEET_HEADERS.length).fill("");
  row[columns["Submitted at"] - 1] = new Date();
  row[columns.Email - 1] = email;
  row[columns.Intent - 1] = intent;
  row[columns.Role - 1] = role;
  row[columns["Client time"] - 1] = String(params.client_time || "");
  row[columns.Status - 1] = status;
  row[columns["User agent"] - 1] = String(params.user_agent || "").slice(0, 500);
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length).setValues([row]);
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
