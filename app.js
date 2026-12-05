const endpoint = window.CLUBYCLUB_CONFIG?.waitlistEndpoint?.trim();
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const storage = {
  get(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* The active tab can still use its session. */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* Storage may be blocked. */ } },
};
const state = {
  token: storage.get('clubyclub_token'), email: '', profile: null, pendingEmail: '',
  roles: new Map(), rolesPage: 1, rolesPages: 1, dashboardPage: 1, rolePage: 1,
  selectedRole: null, pendingRole: '', ownedRoles: new Map(), appliedRoles: new Set(),
  authVersion: 0, sessionTimer: null, rolesRequest: 0, dashboardRequest: 0, matchesRequest: 0, savedIds: new Set(), savedPage: 1, notificationPage: 1, notificationRequest: 0, savedRequest: 0, focusedApplication: "", lastNotificationRefresh: 0,
};
let toastTimer;
let searchTimer;
let resendTimer;
let roleTrigger;
let detailRequest = 0;
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])); }
function dateText(value, includeTime = false) {
  if (!value) return 'Not specified';
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00' : value);
  return Number.isNaN(date.getTime()) ? 'Not specified' : (includeTime ? timeFormatter : dateFormatter).format(date);
}
function message(selector, text, error = false) {
  const element = $(selector);
  element.textContent = text;
  element.classList.toggle('error', error);
}
function showToast(title, text = '', error = false) {
  $('[data-toast-title]').textContent = title;
  $('[data-toast-message]').textContent = text;
  $('[data-toast]').classList.toggle('error', error);
  $('[data-toast]').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('[data-toast]').classList.remove('show'), 5500);
}
async function request(url, options = {}) {
  if (!endpoint) throw new Error('The service is temporarily unavailable. Please try again later.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error('The service could not complete the request. Please try again.');
    let result;
    try { result = await response.json(); }
    catch { throw new Error('The service returned an unexpected response. Please try again later.'); }
    if (!result.ok) throw new Error(result.error || 'The request could not be completed.');
    return result;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The request timed out. Refresh to check whether it completed before trying again.');
    throw error;
  } finally { clearTimeout(timer); }
}
let serviceCheck;
function ensureService() {
  if (!serviceCheck) {
    serviceCheck = request(endpoint, { cache: 'no-store' }).then((result) => {
      if (result.release !== 'workspace-v2.0' || result.workspace_version !== 3) throw new Error('The workspace is being updated. Please try again shortly.');
    }).catch((error) => { serviceCheck = null; throw error; });
  }
  return serviceCheck;
}
const writeKeys = new Map();
async function call(action, values = {}) {
  const key = ['role_create','application_create','message_send','moderation_action'].includes(action) ? action + JSON.stringify(values) : '';
  if (key) { if (!writeKeys.has(key)) writeKeys.set(key, crypto.randomUUID()); values = { ...values, request_id:writeKeys.get(key) }; }
  const token = values.token;
  try {
    await ensureService();
    const result = await request(endpoint, { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: new URLSearchParams({ action, ...values }) });
    if (key) writeKeys.delete(key);
    if (token && token !== state.token) throw new Error('Your sign-in changed. Please try again.');
    return result;
  } catch (error) {
    if (token && token === state.token && error.message.startsWith('Your session expired.')) {
      clearSession();
      goView('account');
      message('[data-account-message]', 'Your session expired. Sign in again to continue.', true);
    }
    throw error;
  }
}
async function read(action, values = {}) { await ensureService(); return request(endpoint + '?' + new URLSearchParams({ action, ...values })); }
async function withBusy(element, task, label = 'Saving…') {
  const buttons = element.matches('button') ? [element] : $$('button[type="submit"]', element);
  if (buttons.some((button) => button.disabled)) return;
  const originals = buttons.map((button) => button.textContent);
  buttons.forEach((button) => { button.disabled = true; button.textContent = label; });
  element.setAttribute('aria-busy', 'true');
  try { return await task(); }
  finally {
    buttons.forEach((button, index) => { button.disabled = false; button.textContent = originals[index]; });
    element.removeAttribute('aria-busy');
  }
}
function resetAccountScroll() {
  if (location.hash === '#account') window.scrollTo({ top: 0, behavior: 'instant' });
}
function renderView(focus = false) {
  history.scrollRestoration = location.hash === '#account' ? 'manual' : 'auto';
  let view = window.location.hash.slice(1) || 'roles';
  if (!['roles', 'account', 'dashboard', 'profile', 'matches', 'post-role', 'notifications', 'saved', 'moderation'].includes(view)) view = 'roles';
  if (['dashboard', 'profile', 'matches', 'post-role', 'notifications', 'saved', 'moderation'].includes(view) && !state.profile) view = 'account';
  if (view === 'moderation' && !state.profile?.operator) view = 'account';
  if (view === 'post-role' && state.profile?.user_type !== 'club') view = 'dashboard';
  $$('.workspace-section').forEach((section) => { section.hidden = (section.dataset.view || section.id) !== view; });
  $$('[data-view-link]').forEach((link) => {
    if (link.dataset.viewLink === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (focus) $('.workspace-section:not([hidden]) h2').focus({ preventScroll: true });
  if (state.profile) {
    loadNotifications();
    if (view === 'matches') loadMatches();
    if (view === 'moderation') loadModeration();
    if (view === 'notifications') loadNotifications();
    if (view === 'saved') loadSaved();
    if (view === 'dashboard') loadDashboard();
  }
}
function goView(view, focus = true) {
  if (location.hash !== '#' + view) history.pushState(null, '', '#' + view);
  renderView(focus);
  resetAccountScroll();
}
function updateAccountUI() {
  const signedIn = Boolean(state.profile);
  const club = state.profile?.user_type === 'club';
  $('[data-signed-out]').hidden = signedIn;
  $('[data-signed-in]').hidden = !signedIn;
  $('[data-account-status]').textContent = signedIn ? (club ? 'Club workspace' : 'Student workspace') : 'Not signed in';
  $('[data-header-account]').textContent = signedIn ? 'Your account' : 'Sign in';
  $('[data-account-email]').textContent = state.email;
  $('#account-title').textContent = signedIn ? 'Your account.' : 'Start with your email.';
  $$('[data-auth-nav]').forEach((link) => { link.hidden = !signedIn; });
  $$('[data-operator-nav]').forEach(link => { link.hidden = !state.profile?.operator; });
  $$('[data-candidate-nav]').forEach(link => { link.hidden = !signedIn || club; });
  $$('[data-club-nav]').forEach((link) => { link.hidden = !signedIn || !club; });
  $('[data-view-link="dashboard"]').textContent = club ? 'Roles & applicants' : 'Your applications';
  $('[data-rail-note]').textContent = signedIn ? (club ? 'Post a clear opening, review applications, and connect with accepted candidates.' : 'Keep your profile current. You choose whether clubs can discover you in matching.') : 'Browse without an account. Sign in when you find a role that interests you.';
  renderRoles();
  renderView();
}
function fillProfile(profile) {
  state.profile = profile;
  state.email = profile.email;
  const form = $('[data-profile-form]');
  Object.entries(profile).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value || ''; });
  $('[data-type-form]').elements.user_type.value = profile.user_type;
  updateAccountUI();
}
function clearSession(keepStored = false) {
  state.authVersion += 1; writeKeys.clear();
  state.token = ''; state.email = ''; state.profile = null; state.pendingEmail = '';
  state.ownedRoles.clear(); state.appliedRoles.clear(); state.savedIds.clear(); state.focusedApplication = ""; state.lastNotificationRefresh = 0;
  ["[data-notifications-feed]", "[data-saved-feed]", "[data-unread-count]"].forEach(selector => $(selector).replaceChildren());
  clearTimeout(state.sessionTimer);
  clearInterval(resendTimer);
  if (!keepStored) { storage.remove('clubyclub_token'); storage.remove('clubyclub_email'); }
  $('[data-profile-form]').reset(); $('[data-start-form]').reset(); $('[data-verify-form]').reset();
  $('[data-verify-form]').hidden = true;
  const codeButton = $('[data-start-form] button'); codeButton.disabled = false; codeButton.textContent = 'Email me a code';
  $('[data-match-feed]').replaceChildren(); $('[data-dashboard-feed]').replaceChildren();
  if ($('[data-role-dialog]').open) $('[data-role-dialog]').close();
  $('[data-delete-form]').reset(); $('[data-delete-form]').hidden = true;
  $('[data-moderation-feed]').replaceChildren(); $('[data-blocks-feed]').replaceChildren(); $('[data-report-form]').reset(); $('[data-report-dialog]').close();
  resetRoleForm(); updateAccountUI();
}
function setSessionExpiry(value) {
  clearTimeout(state.sessionTimer);
  const milliseconds = new Date(value).getTime() - Date.now();
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) { clearSession(); return; }
  $('[data-session-expiry]').textContent = 'Sign-in expires ' + dateText(value, true) + '.';
  state.sessionTimer = setTimeout(() => { clearSession(); goView('account'); message('[data-account-message]', 'Your session expired. Sign in again to continue.'); }, Math.min(milliseconds, 2147483647));
}
async function loadSession() {
  if (!state.token) { updateAccountUI(); return; }
  const version = state.authVersion;
  try {
    const result = await call('session_profile', { token: state.token });
    if (version !== state.authVersion) return;
    fillProfile(result.profile); setSessionExpiry(result.expires_at);
    loadDashboard(); loadNotifications();
  } catch (error) {
    if (version !== state.authVersion) return;
    // A network interruption must not silently discard a valid session.
    updateAccountUI();
    message('[data-account-message]', 'Could not restore your session. Reload to try again, or sign in with a new code.', true);
  }
}
function rolesPager() {
  $('[data-role-pagination]').hidden = state.rolesPages <= 1;
  $('[data-role-page]').textContent = 'Page ' + state.rolesPage + ' of ' + state.rolesPages;
  $('[data-role-prev]').disabled = state.rolesPage <= 1;
  $('[data-role-next]').disabled = state.rolesPage >= state.rolesPages;
}
let currentRoles = [];
function renderRoles() {
  const feed = $('[data-role-feed]');
  if (!currentRoles.length) return;
  feed.innerHTML = currentRoles.map((role) => {
    const skillTags = role.skills ? '<div class="role-tags">' + role.skills.split(',').filter((skill) => skill.trim()).slice(0, 5).map((skill) => '<span>' + escapeHtml(skill.trim()) + '</span>').join('') + '</div>' : '';
    return '<article class="feed-role"><div class="feed-role-top"><span class="role-category">' + escapeHtml(role.category) + '</span><span class="status-pill success">Open</span></div><h3>' + escapeHtml(role.title) + '</h3><p class="club-name">' + escapeHtml(role.club_name) + '</p><p class="role-excerpt">' + escapeHtml(role.description) + '</p>' + skillTags + '<div class="role-facts"><span>' + escapeHtml(role.location || 'Location not specified') + '</span><span>' + escapeHtml(role.commitment || 'Commitment not specified') + '</span></div><div class="role-card-bottom"><small>' + (role.deadline ? 'Apply by ' + escapeHtml(dateText(role.deadline)) : 'No set deadline') + '</small>' + saveControl(role.role_id) + '<button class="text-button" type="button" data-role-details="' + escapeHtml(role.role_id) + '">View role <span aria-hidden="true"><svg class="arrow-icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 15 15 5M5 5h10v10" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></span></button></div></article>';
  }).join('');
}
async function loadRoles(page = 1) {
  const sequence = ++state.rolesRequest;
  const feed = $('[data-role-feed]');
  feed.setAttribute('aria-busy', 'true');
  $('[data-role-count]').textContent = 'Loading roles…';
  const filters = Object.fromEntries(new FormData($('[data-search-form]')));
  const query = filters.query.trim(), category = filters.category;
  const filtered = Object.entries(filters).some(([key,value]) => value && !(key === 'sort' && value === 'newest'));
  $('[data-clear-search]').hidden = !filtered;
  if (location.hash !== '#account') {
    const url = new URL(location.href);
    Object.entries(filters).forEach(([key, value]) => { if (value && !(key === 'sort' && value === 'newest')) url.searchParams.set(key,value); else url.searchParams.delete(key); });
    url.searchParams.set('page', page);
    history.replaceState(null, '', url);
  }
  try {
    const result = await read('roles_list', { ...filters, page });
    if (sequence !== state.rolesRequest) return;
    state.rolesPage = result.page; state.rolesPages = result.pages;
    currentRoles = result.roles;
    result.roles.forEach((role) => state.roles.set(role.role_id, role));
    $('[data-role-count]').textContent = result.total + (result.total === 1 ? ' open role' : ' open roles') + (filtered ? ' matching your filters' : '');
    if (!result.roles.length) feed.innerHTML = '<div class="empty-state"><span class="empty-mark" aria-hidden="true"><svg class="arrow-icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 15 15 5M5 5h10v10" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></span><h3>' + (filtered ? 'Try a different direction.' : 'The next opening starts here.') + '</h3><p>' + (filtered ? 'No open roles match these filters. Try another keyword or clear the filters.' : 'No open roles have been posted yet. Check back later or sign in as a club to post an opening.') + '</p></div>';
    else renderRoles();
    rolesPager(); refreshSavedStatus();
  } catch (error) {
    if (sequence !== state.rolesRequest) return;
    currentRoles = [];
    feed.innerHTML = '<div class="empty-state"><h3>Roles could not be loaded.</h3><p>' + escapeHtml(error.message) + '</p><button class="button button-outline" type="button" data-retry-roles>Try again</button></div>';
    $('[data-role-count]').textContent = 'Roles unavailable';
    $('[data-role-pagination]').hidden = true;
  } finally { if (sequence === state.rolesRequest) feed.setAttribute('aria-busy', 'false'); }
}
function roleLink(roleId) { const url = new URL(location.href); url.searchParams.set('role', roleId); url.hash = 'roles'; return url.href; }
async function openRole(roleId, trigger) {
  const sequence = ++detailRequest;
  roleTrigger = trigger || document.activeElement;
  state.selectedRole = null;
  const dialog = $('[data-role-dialog]');
  $('[data-role-detail]').innerHTML = '<h2 id="detail-title">Loading role…</h2>';
  $('[data-detail-application]').hidden = true;
  message('[data-application-message]', '');
  $('[data-application-form]').reset();
  if (!dialog.open) dialog.showModal();
  try {
    const { role } = await read('role_detail', { role_id: roleId });
    if (sequence !== detailRequest || !dialog.open) return;
    state.roles.set(role.role_id, role); state.selectedRole = role;
    const alreadyApplied = state.appliedRoles.has(role.role_id);
    const prompt = !state.profile ? '<p class="notice">Sign in to apply and share your profile with this club.</p><button class="button button-primary" type="button" data-detail-signin>Sign in to apply</button>' : state.profile.user_type === 'club' ? '<p class="notice">You’re using the club workspace. Switch to the student workspace in your account to apply.</p>' : alreadyApplied ? '<p class="notice">You have applied to this role. Follow its progress in your applications.</p>' : '';
    $('[data-role-detail]').innerHTML = '<p class="role-category">' + escapeHtml(role.category) + '</p><h2 id="detail-title">' + escapeHtml(role.title) + '</h2><p class="detail-club">' + escapeHtml(role.club_name) + '</p><dl class="detail-facts"><div><dt>Location</dt><dd>' + escapeHtml(role.location || 'Not specified') + '</dd></div><div><dt>Time commitment</dt><dd>' + escapeHtml(role.commitment || 'Not specified') + '</dd></div><div><dt>Apply by</dt><dd>' + escapeHtml(role.deadline ? dateText(role.deadline) + ' (Pacific time)' : 'No set deadline') + '</dd></div></dl><h3>About the role</h3><p class="detail-description">' + escapeHtml(role.description) + '</p><h3>Skills wanted</h3><p>' + escapeHtml(role.skills || 'No specific skills listed.') + '</p><p><a class="text-link" href="' + escapeHtml(roleLink(role.role_id)) + '" data-copy-role>Copy link to this role</a></p>' + saveControl(role.role_id) + (state.profile ? '<button class="text-button" type="button" data-report-role="' + escapeHtml(role.role_id) + '">Report role</button>' : '') + prompt;
    refreshSavedStatus([role.role_id]);
    $('[data-detail-application]').hidden = !state.profile || state.profile.user_type !== 'candidate' || alreadyApplied;
    const button = $('[data-application-form] button'); button.disabled = false; button.textContent = 'Send application';
    const url = new URL(location.href); url.searchParams.set('role', role.role_id); history.replaceState(null, '', url);
  } catch (error) {
    if (sequence !== detailRequest || !dialog.open) return;
    $('[data-role-detail]').innerHTML = '<h2 id="detail-title">Role unavailable.</h2><p>' + escapeHtml(error.message) + '</p>';
  }
}
$('[data-close-dialog]').addEventListener('click', () => $('[data-role-dialog]').close());
$('[data-role-dialog]').addEventListener('close', () => {
  detailRequest += 1;
  const url = new URL(location.href); url.searchParams.delete('role'); history.replaceState(null, '', url);
  if (roleTrigger?.isConnected && !roleTrigger.closest('[hidden]')) roleTrigger.focus({ preventScroll: true });
});
function confirmChange(title, description, label) {
  const dialog = $('[data-confirm-dialog]');
  $('[data-confirm-title]').textContent = title;
  $('[data-confirm-description]').textContent = description;
  $('[data-confirm-button]').textContent = label;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}
async function loadMatches() {
  if (!state.profile) return;
  const version = state.authVersion;
  const sequence = ++state.matchesRequest;
  const feed = $('[data-match-feed]'); feed.setAttribute('aria-busy', 'true');
  try {
    const result = await call('matches_list', { token: state.token });
    if (version !== state.authVersion || sequence !== state.matchesRequest) return;
    $('[data-match-heading]').textContent = result.mode === 'club' ? 'Candidates with common ground.' : 'Roles related to your profile.';
    if (result.needs_profile) { feed.innerHTML = '<div class="empty-state"><h3>Tell us a little about yourself.</h3><p>Add your skills or bio to start comparing your profile with roles.</p><a class="text-link" href="#profile">Complete your profile</a></div>'; return; }
    if (!result.matches.length) { feed.innerHTML = '<div class="empty-state"><h3>No matches yet.</h3><p>' + escapeHtml(result.message) + '</p></div>'; return; }
    feed.innerHTML = result.matches.map((match) => {
      if (result.mode !== 'club') state.roles.set(match.role_id, match);
      return '<article class="match-card"><div class="match-card-top"><div><h3>' + escapeHtml(result.mode === 'club' ? match.display_name : match.title) + '</h3><p class="feed-meta">' + escapeHtml(result.mode === 'club' ? (match.school || 'School not specified') + ' · ' + match.role_title : match.club_name) + '</p></div><span class="match-score">' + escapeHtml(match.score) + '/100 shared-term score</span></div><p>' + escapeHtml(result.mode === 'club' ? match.bio || match.skills : match.description) + '</p><div class="match-tags" aria-label="Shared terms">' + match.matched_skills.map((term) => '<span>' + escapeHtml(term) + '</span>').join('') + '</div>' + (result.mode !== 'club' ? '<button class="text-button" type="button" data-role-details="' + escapeHtml(match.role_id) + '">View role and apply <span aria-hidden="true"><svg class="arrow-icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 15 15 5M5 5h10v10" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></span></button>' : '') + '</article>';
    }).join('');
  } catch (error) { if (version === state.authVersion && sequence === state.matchesRequest) feed.innerHTML = '<div class="empty-state"><h3>Matches could not be loaded.</h3><p>' + escapeHtml(error.message) + '</p><button class="text-button" type="button" data-retry-matches>Try again</button></div>'; }
  finally { if (sequence === state.matchesRequest) feed.setAttribute('aria-busy', 'false'); }
}
function pager(kind, page, pages) {
  return pages <= 1 ? '' : '<nav class="pagination" aria-label="' + (kind === 'dashboard' ? 'Application' : 'Posted role') + ' pages"><button class="button button-small button-outline" type="button" data-' + kind + '-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>Previous</button><span>Page ' + page + ' of ' + pages + '</span><button class="button button-small button-outline" type="button" data-' + kind + '-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>Next</button></nav>';
}
function renderApplication(application, mode) {
  mode = application.mode || mode;
  const id = escapeHtml(application.application_id);
  const active = ['Submitted', 'Shortlisted'].includes(application.status);
  const action = (label, status, danger = false) => '<button class="text-button' + (danger ? ' danger' : '') + '" type="button" data-app-status="' + status + '" data-application-id="' + id + '">' + label + '</button>';
  let actions = '';
  if (mode === 'club' && active) actions = (application.status === 'Submitted' ? action('Shortlist', 'Shortlisted') : '') + action('Accept', 'Accepted') + action('Reject', 'Rejected', true);
  if (mode === 'candidate' && active) actions = action('Withdraw application', 'Withdrawn', true);
  if (application.status === 'Accepted') actions += '<button class="text-button" type="button" data-view-messages="' + id + '">Open messages' + (application.unread_messages ? ' (' + application.unread_messages + ' unread)' : '') + '</button>';
  return '<article class="application-card" data-application-card="' + id + '"><div class="application-card-top"><div><h4>' + escapeHtml(application.role_title) + '</h4><p class="feed-meta">' + escapeHtml(mode === 'club' ? application.candidate_name || 'Candidate' : application.club_name) + '</p></div><span class="application-status status-' + escapeHtml(application.status.toLowerCase()) + '">' + escapeHtml(application.status) + '</span></div>' + (mode === 'club' ? '<p>' + escapeHtml([application.candidate_school, application.candidate_skills].filter(Boolean).join(' · ') || 'No school or skills provided.') + '</p>' : '') + '<p class="application-note">' + escapeHtml(application.note || 'No application note added.') + '</p><p class="application-meta">Updated ' + escapeHtml(dateText(application.updated_at, true)) + '</p><div class="application-actions">' + actions + '</div><div class="application-messages" data-messages-for="' + id + '" hidden></div></article>';
}
let dashboardFlight = null;
function loadDashboard() {
  const key = [state.authVersion,state.dashboardPage,state.rolePage,state.focusedApplication].join(':');
  if (dashboardFlight?.key === key) return dashboardFlight.promise;
  const flight = {key,promise:renderDashboard().finally(()=>{if(dashboardFlight===flight)dashboardFlight=null;})};
  dashboardFlight=flight;return flight.promise;
}
async function renderDashboard() {
  if (!state.profile) return;
  const version = state.authVersion;
  const sequence = ++state.dashboardRequest;
  const feed = $('[data-dashboard-feed]'); feed.setAttribute('aria-busy', 'true');
  try {
    const result = await call('dashboard_data', { token: state.token, page: state.dashboardPage, role_page: state.rolePage, application_id: state.focusedApplication });
    if (version !== state.authVersion || sequence !== state.dashboardRequest) return;
    state.dashboardPage = result.page; state.rolePage = result.role_page;
    state.ownedRoles = new Map(result.roles.map((role) => [role.role_id, role]));
    if (result.mode === 'candidate') result.applications.forEach((application) => state.appliedRoles.add(application.role_id));
    $('[data-dashboard-heading]').textContent = result.mode === 'club' ? 'Your roles & applicants.' : 'Your applications.';
    const owned = result.mode !== 'club' ? '' : '<section class="dashboard-panel"><div class="panel-heading"><h3>Your posted roles</h3><span>' + result.role_total + ' total</span></div>' + (result.roles.length ? result.roles.map((role) => '<article class="owned-role"><div><h4>' + escapeHtml(role.title) + '</h4><p>' + escapeHtml(role.club_name) + ' · ' + escapeHtml(role.expired && role.status === 'Open' ? 'Deadline passed' : role.status) + '</p></div><div class="application-actions"><button class="text-button" type="button" data-edit-role="' + escapeHtml(role.role_id) + '">Edit</button><button class="text-button" type="button" data-role-status="' + (role.status === 'Open' ? 'Closed' : 'Open') + '" data-role-id="' + escapeHtml(role.role_id) + '">' + (role.status === 'Open' ? 'Close role' : 'Reopen') + '</button></div></article>').join('') : '<div class="empty-state"><p>No roles posted yet.</p><a class="text-link" href="#post-role">Post your first opening</a></div>') + pager('owned', result.role_page, result.role_pages) + '</section>';
    feed.innerHTML = (state.focusedApplication ? '<button class="text-button" type="button" data-all-applications>Back to all applications</button>' : '') + '<div class="dashboard-stat"><strong>' + result.total + '</strong><span>' + (result.mode === 'club' ? 'applications received across your roles' : 'applications sent') + '</span></div>' + owned + '<section class="dashboard-panel applications-panel"><div class="panel-heading"><h3>' + (result.mode === 'club' ? 'Review applicants' : 'Application tracker') + '</h3><span>' + result.total + ' total</span></div>' + (result.applications.length ? '<div class="application-list">' + result.applications.map((application) => renderApplication(application, result.mode)).join('') + '</div>' : '<div class="empty-state"><h3>' + (result.mode === 'club' ? 'Ready when applications arrive.' : 'Your next step starts with a role.') + '</h3><p>' + (result.mode === 'club' ? 'Applications to your openings will appear here.' : 'Browse open roles and apply when you find a good fit.') + '</p>' + (result.mode === 'club' ? '' : '<a class="text-link" href="#roles">Explore open roles</a>') + '</div>') + pager('dashboard', result.page, result.pages) + '</section>';
  } catch (error) { if (version === state.authVersion && sequence === state.dashboardRequest) feed.innerHTML = '<div class="empty-state"><h3>Your workspace could not be loaded.</h3><p>' + escapeHtml(error.message) + '</p><button class="text-button" type="button" data-retry-dashboard>Try again</button></div>'; }
  finally { if (sequence === state.dashboardRequest) feed.setAttribute('aria-busy', 'false'); }
}
async function loadMessages(card, applicationId, page = 1) {
  const panel = $('[data-messages-for]', card);
  const version = state.authVersion;
  panel.hidden = false; panel.setAttribute('aria-busy', 'true');
  try {
    const result = await call('messages_list', { token: state.token, application_id: applicationId, page });
    if (version !== state.authVersion || !panel.isConnected) return;
    panel.innerHTML = '<div class="thread-heading"><h5>Messages</h5><button class="text-button" type="button" data-hide-messages>Close conversation</button></div><div class="message-thread">' + (result.messages.length ? result.messages.map((item) => '<div class="message-bubble' + (item.sender_email === state.email ? ' mine' : '') + '"><small>' + (item.sender_email === state.email ? 'You' : 'Other participant') + '</small><p>' + escapeHtml(item.body) + '</p><time datetime="' + escapeHtml(item.sent_at) + '">' + escapeHtml(dateText(item.sent_at, true)) + '</time>' + (item.sender_email !== state.email ? '<button class="text-button" type="button" data-report-message-id="' + escapeHtml(item.message_id) + '">Report message</button>' : '') + '</div>').join('') : '<p class="empty-state">No messages yet. Start the conversation.</p>') + '</div>' + (result.pages > 1 ? '<nav class="pagination" aria-label="Conversation pages"><button class="text-button" type="button" data-message-page="' + (result.page + 1) + '"' + (result.page >= result.pages ? ' disabled' : '') + '>Older</button><span>Page ' + result.page + ' of ' + result.pages + '</span><button class="text-button" type="button" data-message-page="' + (result.page - 1) + '"' + (result.page <= 1 ? ' disabled' : '') + '>Newer</button></nav>' : '') + '<form class="message-form" data-message-form><label><span class="sr-only">Message</span><textarea name="body" rows="3" maxlength="2000" placeholder="Write a message…" required></textarea></label><button class="button button-primary" type="submit">Send message</button><p class="form-message full" role="status" data-message-result></p></form>';
    panel.insertAdjacentHTML('beforeend', '<p class="form-note">Blocking stops new messages in both directions across your conversations. Existing records remain available.</p><button class="text-button" type="button" data-block-application="' + escapeHtml(applicationId) + '" data-block-value="' + (result.blocked_by_you ? 'no' : 'yes') + '">' + (result.blocked_by_you ? 'Unblock participant' : 'Block participant') + '</button>');
    if (!result.can_send) { $('[data-message-form]',panel).hidden = true; panel.insertAdjacentHTML('beforeend','<p class="notice">Messaging is unavailable for this conversation. You can still read its history.</p>'); }
    if (!panel.hidden && !panel.closest('.workspace-section')?.hidden && document.visibilityState === 'visible') {
      await call('messages_read', { token: state.token, application_id: applicationId, message_ids: result.messages.map(m => m.message_id).join(',') });
      signalActivity();
    }
  } catch (error) { if (version === state.authVersion && panel.isConnected) panel.innerHTML = '<p class="form-message error">' + escapeHtml(error.message) + '</p><button class="text-button" type="button" data-view-messages="' + escapeHtml(applicationId) + '">Try again</button>'; }
  finally { panel.removeAttribute('aria-busy'); }
}
function resetRoleForm() {
  $('[data-role-form]').reset(); $('[data-role-form]').elements.role_id.value = '';
  $('[data-role-form-title]').textContent = 'Post an opening.'; $('[data-role-submit]').textContent = 'Publish role';
  $('[data-cancel-edit]').hidden = true; message('[data-role-message]', '');
}
function startResendCountdown(seconds) {
  clearInterval(resendTimer);
  const button = $('[data-start-form] button');
  const until = Date.now() + seconds * 1000;
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    button.disabled = remaining > 0;
    button.textContent = remaining ? 'Resend in ' + remaining + 's' : 'Resend code';
    if (!remaining) clearInterval(resendTimer);
  };
  tick(); resendTimer = setInterval(tick, 1000);
}
$('[data-start-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  let cooldown = 0;
  await withBusy(form, async () => {
    try {
      const data = Object.fromEntries(new FormData(form));
      const result = await call('account_start', data);
      state.pendingEmail = data.email.trim().toLowerCase();
      $('[data-verify-form]').hidden = false; $('[data-verify-form]').reset();
      message('[data-account-message]', result.message + ' Sent to ' + state.pendingEmail + '.');
      $('[data-verify-form] input').focus(); cooldown = result.retry_after || 60;
    } catch (error) { message('[data-account-message]', error.message, true); }
  }, 'Sending code…');
  if (cooldown) startResendCountdown(cooldown);
});
$('[data-verify-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  await withBusy(form, async () => {
    try {
      const result = await call('account_verify', { email: state.pendingEmail, code: form.elements.code.value.trim() });
      state.authVersion += 1; state.token = result.token;
      storage.set('clubyclub_token', state.token); storage.remove('clubyclub_email');
      fillProfile(result.profile); setSessionExpiry(result.expires_at);
      clearInterval(resendTimer); form.reset();
      message('[data-account-message]', 'You’re signed in.');
      loadMatches(); loadDashboard(); loadNotifications();
      if (state.pendingRole) { const roleId = state.pendingRole; state.pendingRole = ''; goView('roles'); openRole(roleId); }
      else goView(result.profile.display_name ? 'dashboard' : 'profile');
      showToast('Signed in', 'Your workspace is ready.');
    } catch (error) { message('[data-account-message]', error.message, true); }
  }, 'Verifying…');
});
$('[data-signout]').addEventListener('click', async (event) => {
  await withBusy(event.currentTarget, async () => {
    try {
      await call('account_signout', { token: state.token });
      clearSession(); goView('account'); message('[data-account-message]', 'You’re signed out on this device.');
    } catch (error) { message('[data-account-message]', 'Sign-out could not be confirmed. Try again to revoke this session. ' + error.message, true); }
  }, 'Signing out…');
});
$('[data-type-form]').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget;
  if (form.elements.user_type.value === state.profile?.user_type) return;
  await withBusy(form, async () => {
    try {
      const result = await call('account_type_save', { token: state.token, user_type: form.elements.user_type.value });
      state.authVersion += 1; state.dashboardPage = 1; state.rolePage = 1;
      state.appliedRoles.clear(); resetRoleForm(); fillProfile(result.profile);
      loadMatches(); loadDashboard(); message('[data-account-message]', 'Workspace updated. Your saved records are preserved.');
    } catch (error) { message('[data-account-message]', error.message, true); }
  }, 'Switching…');
});
$('[data-profile-form]').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget;
  await withBusy(form, async () => {
    try {
      const result = await call('profile_save', { token: state.token, ...Object.fromEntries(new FormData(form)) });
      fillProfile(result.profile); message('[data-profile-message]', 'Profile saved. Your visibility and availability settings are active.'); loadMatches();
    } catch (error) { message('[data-profile-message]', error.message, true); }
  });
});
$('[data-role-form]').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget;
  const editing = Boolean(form.elements.role_id.value);
  const saved = await withBusy(form, async () => {
    try {
      await call(editing ? 'role_update' : 'role_create', { token: state.token, ...Object.fromEntries(new FormData(form)) });
      showToast(editing ? 'Role updated' : 'Role published', 'Your role information has been saved.');
      loadRoles(); loadMatches(); loadDashboard();
      return true;
    } catch (error) { message('[data-role-message]', error.message, true); return false; }
  }, editing ? 'Saving changes…' : 'Publishing…');
  if (saved) { resetRoleForm(); goView('dashboard'); }
});
$('[data-cancel-edit]').addEventListener('click', () => { resetRoleForm(); goView('dashboard'); });
$('[data-application-form]').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget;
  if (!state.selectedRole) return;
  const roleId = state.selectedRole.role_id;
  const version = state.authVersion;
  const sent = await withBusy(form, async () => {
    try {
      await call('application_create', { token: state.token, role_id: roleId, note: form.elements.note.value.trim() });
      if (version !== state.authVersion) return false;
      state.appliedRoles.add(roleId); loadDashboard();
      if (state.selectedRole?.role_id === roleId) message('[data-application-message]', 'Application sent. Follow its progress in your applications.');
      return true;
    } catch (error) { if (version === state.authVersion) message('[data-application-message]', error.message, true); return false; }
  }, 'Sending application…');
  if (sent && state.selectedRole?.role_id === roleId) { form.reset(); $('[data-detail-application]').hidden = true; }
});
$('[data-search-form]').addEventListener('submit', (event) => { event.preventDefault(); clearTimeout(searchTimer); loadRoles(); });
$('[data-role-search]').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => loadRoles(), 350); });
$('[data-search-form]').addEventListener('change', () => { clearTimeout(searchTimer); loadRoles(); });
$('[data-clear-search]').addEventListener('click', () => { $('[data-search-form]').reset(); loadRoles(); });
$('[data-role-prev]').addEventListener('click', () => loadRoles(state.rolesPage - 1));
$('[data-role-next]').addEventListener('click', () => loadRoles(state.rolesPage + 1));
$('[data-refresh-roles]').addEventListener('click', () => loadRoles(state.rolesPage));
$('[data-refresh-matches]').addEventListener('click', loadMatches);
$('[data-refresh-dashboard]').addEventListener('click', loadDashboard);
// Delegation also covers cards refreshed after a state change.
document.addEventListener('click', async (event) => {
  const button = event.target.closest('button, a');
  if (!button || button.disabled) return;
  const data = button.dataset;
  if (data.viewLink) { event.preventDefault(); if (data.viewLink === 'dashboard') state.focusedApplication = ''; goView(data.viewLink); }
  if (data.roleDetails) openRole(data.roleDetails, button);
  if ('retryRoles' in data) loadRoles();
  if ('retryMatches' in data) loadMatches();
  if ('retryDashboard' in data) loadDashboard();
  if ('detailSignin' in data) { state.pendingRole = state.selectedRole?.role_id || ''; $('[data-role-dialog]').close(); goView('account'); }
  if ('copyRole' in data) {
    event.preventDefault();
    try { await navigator.clipboard.writeText(button.href); showToast('Link copied', 'You can share this role’s link.'); }
    catch { message('[data-application-message]', 'Copy this link from your browser’s address bar.'); }
  }
  if (data.editRole) {
    const role = state.ownedRoles.get(data.editRole); if (!role) return;
    resetRoleForm(); const form = $('[data-role-form]');
    Object.entries(role).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value || ''; });
    $('[data-role-form-title]').textContent = 'Edit your opening.'; $('[data-role-submit]').textContent = 'Save changes'; $('[data-cancel-edit]').hidden = false;
    goView('post-role');
  }
  if (data.roleStatus) {
    const closing = data.roleStatus === 'Closed';
    if (!await confirmChange(closing ? 'Close this role?' : 'Reopen this role?', closing ? 'This removes the opening from discovery and stops new applications. Existing applications and messages stay available.' : 'This makes the role public and accepts new applications again. Its deadline must not have passed.', closing ? 'Close role' : 'Reopen role')) return;
    await withBusy(button, async () => {
      try { await call('role_status_update', { token: state.token, role_id: data.roleId, status: data.roleStatus }); loadDashboard(); loadRoles(); loadMatches(); showToast(closing ? 'Role closed' : 'Role reopened'); }
      catch (error) { showToast('Role could not be updated', error.message, true); }
    });
  }
  if (data.appStatus) {
    const explanations = { Accepted: 'Accepting opens messaging between you and the candidate. This decision is final in the workspace.', Rejected: 'The candidate will see this decision in their tracker. This decision is final in the workspace.', Withdrawn: 'The club will see that you withdrew. You cannot submit another application to this role.' };
    if (explanations[data.appStatus] && !await confirmChange(data.appStatus === 'Withdrawn' ? 'Withdraw this application?' : 'Update this application?', explanations[data.appStatus], data.appStatus === 'Withdrawn' ? 'Withdraw application' : data.appStatus === 'Accepted' ? 'Accept candidate' : 'Reject application')) return;
    await withBusy(button, async () => {
      try { await call('application_status_update', { token: state.token, application_id: data.applicationId, status: data.appStatus }); loadDashboard(); showToast('Application updated', 'Status: ' + data.appStatus + '.'); }
      catch (error) { showToast('Application could not be updated', error.message, true); }
    });
  }
  if (data.viewMessages) loadMessages(button.closest('[data-application-card]'), data.viewMessages);
  if ('hideMessages' in data) button.closest('[data-messages-for]').hidden = true;
  if (data.messagePage) { const card = button.closest('[data-application-card]'); loadMessages(card, card.dataset.applicationCard, Number(data.messagePage)); }
  if (data.dashboardPage) { state.dashboardPage = Number(data.dashboardPage); loadDashboard(); }
  if (data.ownedPage) { state.rolePage = Number(data.ownedPage); loadDashboard(); }
});
$('[data-dashboard-feed]').addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-message-form]'); if (!form) return;
  event.preventDefault(); const card = form.closest('[data-application-card]');
  await withBusy(form, async () => {
    try { await call('message_send', { token: state.token, application_id: card.dataset.applicationCard, body: form.elements.body.value.trim() }); await loadMessages(card, card.dataset.applicationCard); }
    catch (error) { const status = $('[data-message-result]', form); if (status) { status.textContent = error.message; status.classList.add('error'); } }
  }, 'Sending…');
});
window.addEventListener('hashchange', () => renderView(true));
window.addEventListener('popstate', () => {
  renderView();
  resetAccountScroll();
});
window.addEventListener('pageshow', resetAccountScroll);
window.addEventListener('storage', (event) => {
  if (event.key === 'clubyclub_token' && event.newValue !== state.token) {
    clearSession(true);
    if (event.newValue) { state.token = event.newValue; loadSession(); }
    else { goView('account'); message('[data-account-message]', 'You signed out in another tab.'); }
  }
});
const params = new URLSearchParams(location.search);
for (const [key, value] of params) if ($('[data-search-form]').elements[key]) $('[data-search-form]').elements[key].value = value;
if (['candidate', 'club'].includes(params.get('type'))) $('[data-start-form]').elements.user_type.value = params.get('type');
$('[data-year]').textContent = new Date().getFullYear();
renderView();
loadSession().then(() => { if (params.get('role')) openRole(params.get('role')); });
loadRoles(Number(params.get('page')) || 1);

function saveControl(id) {
  if (state.profile?.user_type !== 'candidate') return '';
  const saved = state.savedIds.has(id);
  return '<button class="text-button" type="button" data-save-role="' + escapeHtml(id) + '" aria-pressed="' + saved + '">' + (saved ? 'Unsave role' : 'Save role') + '</button>';
}
async function refreshSavedStatus(ids = currentRoles.map(r => r.role_id)) {
  if (state.profile?.user_type !== 'candidate' || !ids.length) return;
  const version = state.authVersion;
  try {
    const result = await call('saved_status', { token: state.token, role_ids: ids.join(',') });
    if (version !== state.authVersion) return;
    ids.forEach(id => state.savedIds.delete(id)); result.saved_ids.forEach(id => state.savedIds.add(id));
    $$('[data-save-role]').forEach(button => { const saved = state.savedIds.has(button.dataset.saveRole); button.textContent = saved ? 'Unsave role' : 'Save role'; button.setAttribute('aria-pressed', String(saved)); });
  } catch { /* A save action still verifies state on the server. */ }
}
async function loadSaved() {
  if (!state.profile) return;
  const version = state.authVersion, sequence = ++state.savedRequest, feed = $('[data-saved-feed]');
  feed.setAttribute('aria-busy', 'true');
  try {
    const result = await call('saved_roles_list', { token: state.token, page: state.savedPage });
    if (version !== state.authVersion || sequence !== state.savedRequest) return;
    state.savedPage = result.page; result.roles.forEach(r => state.savedIds.add(r.role_id));
    feed.innerHTML = result.roles.length ? result.roles.map(role => '<article class="saved-card"><span class="role-category">' + escapeHtml(role.category) + '</span><h3>' + escapeHtml(role.title) + '</h3><p>' + escapeHtml(role.club_name) + '</p><p>' + (role.available ? 'Open for applications' : escapeHtml(role.unavailable_reason)) + '</p><div class="application-actions">' + saveControl(role.role_id) + (role.available ? '<button class="text-button" type="button" data-role-details="' + escapeHtml(role.role_id) + '">View role</button>' : '<button class="text-button" disabled>Applications unavailable</button>') + '</div></article>').join('') + pager('saved',result.page,result.pages) : '<div class="empty-state"><h3>No saved roles yet.</h3><p>Save an opening while browsing to return to it later.</p><a class="text-link" href="#roles">Explore roles</a></div>';
  } catch (error) { if (version === state.authVersion) feed.innerHTML = '<p class="form-message error">' + escapeHtml(error.message) + '</p><button class="text-button" data-refresh-saved>Try again</button>'; }
  finally { if (sequence === state.savedRequest) feed.removeAttribute('aria-busy'); }
}
async function loadNotifications(force = false) {
  if (!state.profile || (!force && Date.now() - state.lastNotificationRefresh < 30000)) return;
  state.lastNotificationRefresh = Date.now();
  const version = state.authVersion, sequence = ++state.notificationRequest, feed = $('[data-notifications-feed]');
  feed.setAttribute('aria-busy', 'true');
  try {
    const result = await call('notifications_list', { token: state.token, page: state.notificationPage });
    if (version !== state.authVersion || sequence !== state.notificationRequest) return;
    state.notificationPage = result.page;
    $('[data-unread-count]').textContent = result.unread ? '(' + result.unread + ' unread)' : '';
    $('[data-read-all]').disabled = !result.unread;
    feed.innerHTML = result.notifications.length ? result.notifications.map(n => '<article class="notification-card' + (n.read ? '' : ' unread') + '"><div><h3>' + escapeHtml(n.label) + '</h3><time datetime="' + escapeHtml(n.created_at) + '">' + escapeHtml(dateText(n.created_at,true)) + '</time>' + (!n.read ? '<span class="unread-label">Unread</span>' : '') + '</div><div class="application-actions"><button class="text-button" type="button" data-open-notification="' + escapeHtml(n.application_id) + '" data-notification-kind="' + n.kind + '">Open ' + (n.kind === 'message' ? 'conversation' : 'application') + '</button>' + (!n.read ? '<button class="text-button" type="button" data-read-notification="' + n.notification_id + '">Mark as read</button>' : '') + '</div></article>').join('') + pager('notification',result.page,result.pages) : '<div class="empty-state"><h3>You’re up to date.</h3><p>Application and message updates will appear here.</p></div>';
  } catch (error) { if (version === state.authVersion) { state.lastNotificationRefresh = 0; feed.innerHTML = '<p class="form-message error">' + escapeHtml(error.message) + '</p><button class="text-button" data-refresh-notifications>Try again</button>'; } }
  finally { if (sequence === state.notificationRequest) feed.removeAttribute('aria-busy'); }
}
function signalActivity() { storage.set('clubyclub_activity', String(Date.now()) + Math.random()); loadNotifications(true); }
window.addEventListener('focus', () => { loadNotifications(); if (state.profile?.user_type === 'candidate') refreshSavedStatus(); });
window.addEventListener('storage', event => { if (event.key === 'clubyclub_activity' && state.profile) { loadNotifications(true); if (location.hash === '#saved') loadSaved(); refreshSavedStatus(); } });
document.addEventListener('click', async event => {
  const button = event.target.closest('button'); if (!button || button.disabled) return;
  const d = button.dataset;
  if ('refreshNotifications' in d) loadNotifications(true);
  if ('refreshSaved' in d) loadSaved();
  if (d.savedPage) { state.savedPage = Number(d.savedPage); loadSaved(); }
  if (d.notificationPage) { state.notificationPage = Number(d.notificationPage); loadNotifications(true); }
  if ('allApplications' in d) { state.focusedApplication = ''; loadDashboard(); }
  if (d.saveRole) await withBusy(button, async () => {
    try {
      const result = await call('saved_role_set', { token: state.token, role_id: d.saveRole, saved: state.savedIds.has(d.saveRole) ? 'no' : 'yes' });
      if (result.saved) state.savedIds.add(d.saveRole); else state.savedIds.delete(d.saveRole);
      showToast(result.saved ? 'Role saved' : 'Role removed from saved');
      if (location.hash === '#saved') loadSaved();
      signalActivity();
    } catch (error) { showToast('Could not update saved roles',error.message,true); }
  });
  if (d.saveRole) refreshSavedStatus([d.saveRole]);
  if (d.readNotification || 'readAll' in d) await withBusy(button, async () => {
    try { await call('notifications_read',{ token:state.token, notification_id:d.readNotification || '', all:'readAll' in d ? 'yes' : 'no' }); signalActivity(); }
    catch(error) { showToast('Could not mark notifications read',error.message,true); }
  });
  if (d.openNotification) await withBusy(button, async () => {
    state.focusedApplication = d.openNotification;
    // Load the precise authorized application, even if it is outside the current page.
    history.pushState(null,'','#dashboard');
    $$('.workspace-section').forEach(section => { section.hidden = section.id !== 'dashboard'; });
    await loadDashboard();
    const card = $$('[data-application-card]').find(card => card.dataset.applicationCard === d.openNotification);
    if (!card) { showToast('Application unavailable','Refresh your workspace and try again.',true); return; }
    card.tabIndex = -1; card.focus();
    try {
      await call('application_open', { token:state.token, application_id:d.openNotification });
      if (d.notificationKind === 'message') await loadMessages(card,d.openNotification);
      signalActivity();
    } catch(error) { showToast('Could not open update',error.message,true); }
  });
});

let reportTarget = null;
let moderationPage = 1;
let moderationRequest = 0;
async function loadModeration() {
  if (!state.profile?.operator) return;
  const version = state.authVersion, sequence = ++moderationRequest, feed = $('[data-moderation-feed]');
  feed.setAttribute('aria-busy','true');
  try {
    const result = await call('moderation_list',{token:state.token,page:moderationPage,status:$('[data-report-status]').value});
    if (version !== state.authVersion || sequence !== moderationRequest) return;
    moderationPage=result.page;
    feed.innerHTML=result.reports.length ? result.reports.map(r => '<article class="saved-card"><h3>' + escapeHtml(r.type + ': ' + r.reason) + '</h3><p>' + escapeHtml(r.status + ' · ' + dateText(r.created_at,true)) + '</p><blockquote class="report-context">' + escapeHtml(r.content) + '</blockquote><p>' + escapeHtml(r.details || 'No additional details.') + '</p><p>' + escapeHtml(r.decision || 'No decision recorded.') + '</p><form class="form-grid" data-moderation-form="' + escapeHtml(r.report_id) + '"><label>Action<select name="decision">' + r.actions.map(action => '<option value="' + action + '">' + ({resolve:'Record review',hide:'Hide listing',restore:'Restore listing',restrict:'Restrict account',unrestrict:'Restore account access'}[action]) + '</option>').join('') + '</select></label><label>Decision note<textarea name="note" required maxlength="1000" rows="3"></textarea></label><button class="button button-outline" type="submit">Record decision</button><p class="form-message" data-decision-message role="status"></p></form></article>').join('') + pager('moderation',result.page,result.pages) : '<div class="empty-state"><h3>No reports in this view.</h3><p>New reports appear here for operator review.</p></div>';
  } catch(error) { if(version===state.authVersion) feed.innerHTML='<p class="form-message error">'+escapeHtml(error.message)+'</p><button class="text-button" data-refresh-moderation>Try again</button>'; }
  finally { if(sequence===moderationRequest) feed.removeAttribute('aria-busy'); }
}
async function loadBlocks(page=1) {
  const version=state.authVersion;
  try {
    const result=await call('blocks_list',{token:state.token,page}); if(version!==state.authVersion) return;
    $('[data-blocks-feed]').innerHTML=result.blocks.length ? result.blocks.map(r=>'<article class="saved-card"><p>Participant blocked '+escapeHtml(dateText(r.blocked_at,true))+'</p><button class="text-button" type="button" data-block-application="'+escapeHtml(r.application_id)+'" data-block-value="no">Unblock participant</button></article>').join('')+pager('blocks',result.page,result.pages) : '<p>No participants blocked.</p>';
  } catch(error) { if(version===state.authVersion) $('[data-blocks-feed]').textContent=error.message; }
}
$('[data-report-status]').addEventListener('change',()=>{moderationPage=1;loadModeration();});
document.addEventListener('click',async event=>{
  const button=event.target.closest('button'); if(!button || button.disabled) return; const d=button.dataset;
  if('refreshModeration' in d) loadModeration();
  if(d.moderationPage) {moderationPage=Number(d.moderationPage);loadModeration();}
  if('loadBlocks' in d || d.blocksPage) loadBlocks(Number(d.blocksPage)||1);
  if('closeReport' in d) $('[data-report-dialog]').close();
  if(d.reportRole || d.reportMessageId) {
    reportTarget={type:d.reportRole?'role':'message',target_id:d.reportRole || d.reportMessageId};
    $('[data-report-form]').reset(); message('[data-report-message]',''); $('[data-report-dialog]').showModal();
  }
  if('exportAccount' in d) await withBusy(button,async()=>{
    try {
      const result=await call('account_export',{token:state.token});
      const url=URL.createObjectURL(new Blob([JSON.stringify(result.data,null,2)],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='clubyclub-account-'+new Date().toISOString().slice(0,10)+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      message('[data-privacy-message]','Your account export is ready. Keep it somewhere private.');
    } catch(error) {message('[data-privacy-message]',error.message,true);}
  },'Preparing export…');
  if('deleteStart' in d) await withBusy(button,async()=>{
    try {const result=await call('account_delete_start',{token:state.token});$('[data-delete-form]').hidden=false;message('[data-privacy-message]',result.message);$('[data-delete-form] [name=code]').focus();}
    catch(error){message('[data-privacy-message]',error.message,true);}
  },'Sending deletion code…');
  if(d.blockApplication) {
    if(!await confirmChange(d.blockValue==='yes'?'Block this participant?':'Unblock this participant?',d.blockValue==='yes'?'This prevents new messages in both directions across your conversations. It does not cancel applications, hide public roles, or remove existing messages.':'Messaging can resume if neither participant has a block or account restriction.','Confirm')) return;
    await withBusy(button,async()=>{
      try{await call('block_set',{token:state.token,application_id:d.blockApplication,blocked:d.blockValue});const card=button.closest('[data-application-card]');if(card)await loadMessages(card,d.blockApplication);else loadBlocks();showToast(d.blockValue==='yes'?'Participant blocked':'Participant unblocked');}
      catch(error){showToast('Could not update block',error.message,true);}
    });
  }
});
$('[data-report-form]').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget;
  await withBusy(form,async()=>{try{const result=await call('report_create',{token:state.token,...reportTarget,...Object.fromEntries(new FormData(form))});$('[data-report-dialog]').close();showToast('Report received',result.message);}catch(error){message('[data-report-message]',error.message,true);}},'Submitting…');
});
$('[data-delete-form]').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget;
  if(!await confirmChange('Permanently delete your account?','Your account content will be removed and shared records anonymized as described above. This cannot be undone.','Delete permanently'))return;
  await withBusy(form,async()=>{try{await call('account_delete',{token:state.token,...Object.fromEntries(new FormData(form))});clearSession();goView('account');message('[data-account-message]','Your account was deleted. Shared records have been anonymized.');}catch(error){message('[data-privacy-message]',error.message,true);}},'Deleting account…');
});
$('[data-moderation-feed]').addEventListener('submit',async event=>{
  const form=event.target.closest('[data-moderation-form]');if(!form)return;event.preventDefault();
  const values=Object.fromEntries(new FormData(form));
  if(!await confirmChange('Record this moderation decision?','The selected action will be applied and recorded in the private audit trail.','Record decision'))return;
  await withBusy(form,async()=>{try{await call('moderation_action',{token:state.token,report_id:form.dataset.moderationForm,...values});loadModeration();loadRoles();showToast('Decision recorded');}catch(error){$('[data-decision-message]',form).textContent=error.message;}});
});
