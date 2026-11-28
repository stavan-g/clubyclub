import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from './backend-fixture.mjs';
const profile = { display_name: 'Student', school: 'School', skills: 'Python', bio: 'Building tools', availability: 'open', profile_visibility: 'discoverable' };
const roleFields = { club_name: 'Club', title: 'Developer', category: 'Creative', description: 'Build tools', commitment: '2 hours', location: 'Campus', skills: 'Python', deadline: '' };

function recruitment() {
  const b = createBackend();
  const club = b.account('club@example.com', 'club');
  const candidate = b.account('student@example.com');
  const role = b.role('club@example.com');
  assert.equal(b.post('application_create', { token: candidate, role_id: role, note: 'Interested in helping.' }).ok, true);
  const application = b.post('applications_list', { token: club }).applications[0].application_id;
  return { b, club, candidate, role, application };
}
test('codes and session tokens are hashed; codes are single use and sessions expire after seven days', () => {
  const b = createBackend(); const signed = b.signIn('student@example.com');
  const code = b.emails[0].body.match(/code is (\d{6})/)[1];
  assert.equal(b.post('account_verify', { email: 'student@example.com', code }).ok, false);
  assert.equal(b.post('session_profile', { token: signed.token }).ok, true);
  assert.equal(b.context.appRows(b.sheets.get('Accounts'))[0]['Session token'], b.context.appHash(signed.token));
  b.advance(7 * 86400000 + 1);
  assert.equal(b.post('session_profile', { token: signed.token }).ok, false);
});
test('existing account type cannot change by requesting a login code', () => {
  const b = createBackend(); const token = b.account('student@example.com');
  assert.equal(b.post('account_start', { email: 'student@example.com', user_type: 'club' }).ok, true);
  assert.equal(b.post('session_profile', { token }).profile.user_type, 'candidate');
  assert.equal(b.post('account_type_save', { token, user_type: 'club' }).profile.user_type, 'club');
  assert.equal(b.post('account_type_save', { user_type: 'club' }).ok, false);
});
test('resending a code is limited to once a minute and five times per hour', () => {
  const b = createBackend(); const params = { email: 'student@example.com' };
  assert.equal(b.post('account_start', params).ok, true);
  assert.match(b.post('account_start', params).error, /one minute/);
  for (let i = 1; i < 5; i++) { b.advance(61000); assert.equal(b.post('account_start', params).ok, true); }
  b.advance(61000); assert.match(b.post('account_start', params).error, /hour/);
  b.advance(3600000); assert.equal(b.post('account_start', params).ok, true);
});
test('five wrong verification attempts require a new code', () => {
  const b = createBackend(); b.post('account_start', { email: 'student@example.com' });
  const code = b.emails[0].body.match(/code is (\d{6})/)[1];
  for (let i = 0; i < 5; i++) assert.equal(b.post('account_verify', { email: 'student@example.com', code: '000000' }).ok, false);
  assert.match(b.post('account_verify', { email: 'student@example.com', code }).error, /Too many/);
  b.advance(61000); b.post('account_start', { email: 'student@example.com' });
  const newCode = b.emails.at(-1).body.match(/code is (\d{6})/)[1];
  assert.equal(b.post('account_verify', { email: 'student@example.com', code: newCode }).ok, true);
});
test('codes expire after fifteen minutes and signout revokes server access', () => {
  const b = createBackend(); b.post('account_start', { email: 'student@example.com' });
  const code = b.emails[0].body.match(/code is (\d{6})/)[1];
  b.advance(16 * 60000); assert.equal(b.post('account_verify', { email: 'student@example.com', code }).ok, false);
  const token = b.signIn('second@example.com').token;
  assert.equal(b.post('account_signout', { token }).ok, true);
  assert.equal(b.post('session_profile', { token }).ok, false);
});
test('legacy sessions without expiry are rejected and new sign-ins invalidate older sessions', () => {
  const b = createBackend(); const token = b.account('student@example.com', 'candidate', { 'Session expires': '' });
  assert.equal(b.post('session_profile', { token }).ok, false);
  const first = b.signIn('other@example.com').token; b.advance(61000);
  const second = b.signIn('other@example.com').token;
  assert.equal(b.post('session_profile', { token: first }).ok, false);
  assert.equal(b.post('session_profile', { token: second }).ok, true);
});
test('global email quota and reserved daily mail capacity are enforced', () => {
  const b = createBackend(); b.setQuota(1);
  assert.equal(b.post('account_start', { email: 'student@example.com' }).ok, false);
  b.setQuota(100);
  for (let i = 0; i < 40; i++) assert.equal(b.post('account_start', { email: `person${i}@example.com` }).ok, true);
  assert.equal(b.post('account_start', { email: 'another@example.com' }).ok, false);
});
test('profiles are private by default and discovery honors both visibility and availability', () => {
  const b = createBackend(); const club = b.account('club@example.com', 'club');
  const student = b.account('student@example.com'); b.role('club@example.com');
  assert.equal(b.post('matches_list', { token: club }).matches.length, 0);
  b.post('profile_save', { token: student, ...profile });
  assert.equal(b.post('matches_list', { token: club }).matches.length, 1);
  b.post('profile_save', { token: student, ...profile, availability: 'not_now' });
  assert.equal(b.post('matches_list', { token: club }).matches.length, 0);
  b.post('profile_save', { token: student, ...profile, profile_visibility: 'private' });
  assert.equal(b.post('matches_list', { token: club }).matches.length, 0);
});
test('profile validation prevents unsupported visibility and empty names', () => {
  const b = createBackend(); const token = b.account('student@example.com');
  assert.equal(b.post('profile_save', { token, ...profile, profile_visibility: 'everyone' }).ok, false);
  assert.equal(b.post('profile_save', { token, ...profile, display_name: '' }).ok, false);
});
test('only role owners in the club workspace can edit, close, or reopen', () => {
  const b = createBackend(); const owner = b.account('club@example.com', 'club'); const stranger = b.account('stranger@example.com', 'club');
  const role = b.role('club@example.com');
  assert.equal(b.post('role_update', { token: stranger, role_id: role, ...roleFields }).ok, false);
  assert.equal(b.post('role_status_update', { token: stranger, role_id: role, status: 'Closed' }).ok, false);
  assert.equal(b.post('role_update', { token: owner, role_id: role, ...roleFields, title: 'New title' }).ok, true);
  assert.equal(b.get('role_detail', { role_id: role }).role.title, 'New title');
  assert.equal(b.post('role_status_update', { token: owner, role_id: role, status: 'Closed' }).ok, true);
  assert.equal(b.get('roles_list').total, 0);
  assert.equal(b.post('role_status_update', { token: owner, role_id: role, status: 'Open' }).ok, true);
  assert.equal(b.get('roles_list').total, 1);
});
test('expired roles are excluded from browsing, detail lookup, matching and applications', () => {
  const b = createBackend(); const club = b.account('club@example.com', 'club'); const student = b.account('student@example.com');
  const role = b.role('club@example.com', { Deadline: '2020-01-01' });
  assert.equal(b.get('roles_list').total, 0);
  assert.equal(b.get('role_detail', { role_id: role }).ok, false);
  assert.equal(b.post('matches_list', { token: student }).matches.length, 0);
  assert.equal(b.post('application_create', { token: student, role_id: role }).ok, false);
  b.post('role_status_update', { token: club, role_id: role, status: 'Closed' });
  assert.equal(b.post('role_status_update', { token: club, role_id: role, status: 'Open' }).ok, false);
});
test('invalid dates and past-deadline new openings are rejected', () => {
  const b = createBackend(); const token = b.account('club@example.com', 'club');
  for (const deadline of ['2026-02-30', 'not-a-date', '2020-01-01']) assert.equal(b.post('role_create', { token, ...roleFields, deadline }).ok, false);
});
test('deadline remains open through the end of its date in Pacific time', () => {
  const b = createBackend(); const today = b.context.appToday();
  const role = b.role('club@example.com', { Deadline: today });
  assert.equal(b.get('role_detail', { role_id: role }).ok, true);
  b.advance(86400000); assert.equal(b.get('role_detail', { role_id: role }).ok, false);
});
test('role searches span the entire collection and paginate without exposing owner emails', () => {
  const b = createBackend(); for (let i = 0; i < 31; i++) b.role('club@example.com', { 'Role title': `Role ${i}`, Location: i === 0 ? 'Unique campus' : 'Campus' });
  const first = b.get('roles_list'); assert.equal(first.total, 31); assert.equal(first.pages, 3); assert.equal(first.roles.length, 12);
  assert.equal(b.get('roles_list', { page: 3 }).roles.length, 7);
  assert.equal(b.get('roles_list', { query: 'Unique' }).total, 1);
  assert.equal('owner_email' in first.roles[0], false);
});
test('requested skills change matching scores and results include links by role id', () => {
  const b = createBackend(); const token = b.account('student@example.com'); const id = b.role('club@example.com');
  const base = { title: 'Role', category: '', description: '' };
  const yes = b.context.appScoreMatch({ skills: 'Python' }, { ...base, skills: 'Python' });
  const no = b.context.appScoreMatch({ skills: 'Python' }, { ...base, skills: 'Accounting' });
  assert.equal(yes.score, 100); assert.equal(no.score, 0);
  assert.equal(b.post('matches_list', { token }).matches[0].role_id, id);
  assert.ok(b.context.appTokenize('C++ C# AI JS Python').includes('c++'));
});
test('duplicate applications are rejected and closed roles reject new applications', () => {
  const { b, club, candidate, role } = recruitment();
  assert.equal(b.post('application_create', { token: candidate, role_id: role }).ok, false);
  b.post('role_status_update', { token: club, role_id: role, status: 'Closed' });
  const another = b.account('other@example.com');
  assert.equal(b.post('application_create', { token: another, role_id: role }).ok, false);
});
test('clubs cannot apply and unnamed candidates must complete their profile', () => {
  const b = createBackend(); const club = b.account('club@example.com', 'club'); const role = b.role('club@example.com');
  const unnamed = b.account('student@example.com', 'candidate', { 'Display name': '' });
  assert.equal(b.post('application_create', { token: club, role_id: role }).ok, false);
  assert.equal(b.post('application_create', { token: unnamed, role_id: role }).ok, false);
});
test('withdrawal is final and clubs cannot accept a withdrawn application', () => {
  const { b, club, candidate, application } = recruitment();
  assert.equal(b.post('application_status_update', { token: candidate, application_id: application, status: 'Accepted' }).ok, false);
  assert.equal(b.post('application_status_update', { token: candidate, application_id: application, status: 'Withdrawn' }).ok, true);
  assert.equal(b.post('application_status_update', { token: club, application_id: application, status: 'Accepted' }).ok, false);
});
test('shortlisting and acceptance work; unrelated accounts cannot change applications', () => {
  const { b, club, candidate, application } = recruitment(); const other = b.account('other@example.com', 'club');
  assert.equal(b.post('application_status_update', { token: other, application_id: application, status: 'Rejected' }).ok, false);
  for (const status of ['Shortlisted', 'Accepted']) assert.equal(b.post('application_status_update', { token: club, application_id: application, status }).ok, true);
  assert.equal(b.post('application_status_update', { token: club, application_id: application, status: 'Rejected' }).ok, false);
  assert.equal(b.post('application_status_update', { token: candidate, application_id: application, status: 'Withdrawn' }).ok, false);
});
test('messaging requires acceptance and participation; conversations paginate', () => {
  const { b, club, candidate, application } = recruitment(); const other = b.account('other@example.com');
  assert.equal(b.post('message_send', { token: candidate, application_id: application, body: 'Hello' }).ok, false);
  b.post('application_status_update', { token: club, application_id: application, status: 'Accepted' });
  assert.equal(b.post('messages_list', { token: other, application_id: application }).ok, false);
  for (let i = 0; i < 53; i++) assert.equal(b.post('message_send', { token: candidate, application_id: application, body: `Message ${i}` }).ok, true);
  const latest = b.post('messages_list', { token: club, application_id: application });
  assert.equal(latest.total, 53); assert.equal(latest.messages.length, 50); assert.equal(latest.messages.at(-1).body, 'Message 52');
  assert.equal(b.post('messages_list', { token: club, application_id: application, page: 2 }).messages.length, 3);
});
test('dashboard totals include more than fifty applications and all owned roles', () => {
  const b = createBackend(); const club = b.account('club@example.com', 'club');
  for (let i = 0; i < 14; i++) b.role('club@example.com');
  const role = b.role('club@example.com');
  for (let i = 0; i < 61; i++) b.seed('Applications', { 'Applied at': new Date(), 'Updated at': new Date(), 'Application ID': `app-${i}`, 'Role ID': role, 'Candidate email': `student${i}@example.com`, 'Candidate name': 'Student', 'Club email': 'club@example.com', Status: 'Submitted' });
  const result = b.post('dashboard_data', { token: club });
  assert.equal(result.total, 61); assert.equal(result.applications.length, 12); assert.equal(result.pages, 6);
  assert.equal(result.role_total, 15); assert.equal(result.roles.length, 6); assert.equal(result.role_pages, 3);
  const last = b.post('dashboard_data', { token: club, page: 6, role_page: 3 });
  assert.equal(last.applications.length, 1); assert.equal(last.roles.length, 3);
});
test('schema expansion preserves existing data and defaults legacy profiles to private', () => {
  const b = createBackend(); const token = b.account('student@example.com'); const sheet = b.sheets.get('Accounts');
  const cells = sheet.cells; sheet.cells = cells.map((row) => row.slice(0, 12));
  b.context.appSheet('Accounts', vmHeaders(b));
  assert.equal(b.context.appRows(sheet)[0].Email, 'student@example.com');
  assert.equal(b.context.appPublicProfile(sheet, 2).profile_visibility, 'private');
  assert.equal(b.post('session_profile', { token }).ok, false);
});
function vmHeaders(b) { return ['Created at', 'Email', 'User type', 'Display name', 'School', 'Skills', 'Bio', 'Availability', 'Verified', 'Verification code', 'Code expires', 'Session token', 'Session expires', 'Code sent at', 'Code attempts', 'Code window at', 'Code request count', 'Profile visibility']; }
test('user text is stored as text and locks are released after failures', () => {
  const b = createBackend(); const token = b.account('student@example.com');
  assert.equal(b.post('profile_save', { token, ...profile, display_name: '=IMPORTXML("bad")' }).ok, true);
  assert.equal(b.post('session_profile', { token }).profile.display_name, '=IMPORTXML("bad")');
  assert.equal(b.post('role_create', { token, ...roleFields }).ok, false);
  assert.equal(b.locks().locked, false); assert.ok(b.locks().acquisitions >= 3);
});
