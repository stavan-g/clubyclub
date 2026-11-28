const endpoint = window.CLUBYCLUB_CONFIG?.waitlistEndpoint?.trim();
const state = { token: localStorage.getItem('clubyclub_token') || '', email: localStorage.getItem('clubyclub_email') || '' };
const $ = (selector) => document.querySelector(selector);
const protectedSections = document.querySelectorAll('[data-protected]');
const toast = $('[data-toast]');
let roleCache = [];
let selectedRoleId = '';
let toastTimer;

function message(selector, text, error = false) {
  const element = $(selector);
  element.textContent = text;
  element.classList.toggle('error', error);
}
function showToast(title, text, error = false) {
  $('[data-toast-icon]').textContent = error ? '!' : '';
  $('[data-toast-title]').textContent = title;
  $('[data-toast-message]').textContent = text;
  toast.classList.toggle('error', error);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 4500);
}
async function call(action, values = {}) {
  if (!endpoint) throw new Error('The service is temporarily unavailable. Please try again later.');
  const body = new URLSearchParams({ action, ...values });
  const response = await fetch(endpoint, { method:'POST', mode:'cors', headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'}, body });
  const result = await response.json();
  if (!result.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
function setProtected(visible) {
  protectedSections.forEach((section) => { section.hidden = !visible; });
  $('[data-account-status]').textContent = visible ? 'Signed in' : 'Not signed in';
}
function fillProfile(profile) {
  if (!profile) return;
  const form = $('[data-profile-form]');
  Object.entries(profile).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value || ''; });
}
async function loadSession() {
  if (!state.token) { setProtected(false); return; }
  try {
    const result = await call('session_profile', { token: state.token });
    state.email = result.profile.email;
    fillProfile(result.profile);
    setProtected(true);
    loadMatches();
    loadDashboard();
  } catch (error) {
    localStorage.removeItem('clubyclub_token');
    localStorage.removeItem('clubyclub_email');
    state.token = '';
    setProtected(false);
  }
}

async function loadMatches() {
  const feed = $('[data-match-feed]');
  if (!feed || !state.token) return;

  try {
    const result = await call('matches_list', { token: state.token });
    const heading = $('[data-match-heading]');
    const intro = $('[data-match-intro]');

    if (result.needs_profile) {
      if (heading) heading.textContent = 'Complete your profile first.';
      if (intro) intro.textContent = 'Add your skills and a short bio to compare your profile with open roles.';
      feed.innerHTML = '<p class="empty-state">Save your profile to unlock matching.</p>';
      return;
    }

    if (result.mode === 'club') {
      if (heading) heading.textContent = 'Candidates for your roles.';
      if (intro) intro.textContent = 'Scores compare self-reported profile information with your role details. They do not verify qualifications or predict selection.';
    } else {
      if (heading) heading.textContent = 'Roles related to your profile.';
      if (intro) intro.textContent = 'Scores compare your profile with role details. They do not verify qualifications or predict selection.';
    }

    if (!result.matches || !result.matches.length) {
      feed.innerHTML = '<p class="empty-state">' + escapeHtml(result.message || 'No matches yet. Add more detail to your profile or publish an open role.') + '</p>';
      return;
    }

    feed.innerHTML = result.matches.map((match) => {
      const title = result.mode === 'club'
        ? escapeHtml(match.display_name || 'Potential candidate')
        : escapeHtml(match.title);
      const subtitle = result.mode === 'club'
        ? escapeHtml((match.school || 'Student') + ' · for ' + match.role_title)
        : escapeHtml((match.club_name || 'Club') + ' · ' + (match.category || 'Open role'));
      const description = result.mode === 'club'
        ? escapeHtml(match.bio || match.skills || 'Profile details coming soon.')
        : escapeHtml(match.description || 'Role details coming soon.');
      const tags = (match.matched_skills || []).map((term) => '<span>' + escapeHtml(term) + '</span>').join('');
      return '<article class="match-card"><div class="match-card-top"><div><h3>' + title + '</h3><div class="feed-meta">' + subtitle + '</div></div><span class="match-score">' + escapeHtml(match.score) + '/100 match score</span></div><p>' + description + '</p>' + (tags ? '<div class="match-tags">' + tags + '</div>' : '') + '</article>';
    }).join('');
  } catch (error) {
    feed.innerHTML = '<p class="empty-state">Matching is temporarily unavailable. Try refresh.</p>';
  }
}

async function loadRoles() {
  const feed = $('[data-role-feed]');
  try {
    const response = await fetch(endpoint + '?action=roles_list');
    const result = await response.json();
    if (!response.ok || !result.ok || !Array.isArray(result.roles)) throw new Error('Roles unavailable');
    roleCache = result.roles;
    renderRoles();
  } catch (error) { feed.innerHTML = '<p class="empty-state">Roles are temporarily unavailable. Try refresh.</p>'; }
}
function renderRoles() {
  const feed = $('[data-role-feed]');
  const query = String($('[data-role-search]')?.value || '').toLowerCase().trim();
  const category = $('[data-role-category]')?.value || '';
  const roles = roleCache.filter((role) => {
    const haystack = [role.title, role.club_name, role.category, role.skills, role.location, role.description].join(' ').toLowerCase();
    return (!query || haystack.includes(query)) && (!category || role.category === category);
  });
  if (!roles.length) { feed.innerHTML = '<p class="empty-state">' + (roleCache.length ? 'No roles match those filters. Try another search or category.' : 'No open roles have been posted yet. Check back later.') + '</p>'; return; }
  feed.innerHTML = roles.map((role) => {
    const deadline = role.deadline ? 'Apply by ' + escapeHtml(role.deadline) : 'Applications open';
    const skills = role.skills ? '<div class="role-tags">' + role.skills.split(',').map((skill) => '<span>' + escapeHtml(skill.trim()) + '</span>').join('') + '</div>' : '';
    return '<article class="feed-role"><div class="feed-role-top"><div><h3>' + escapeHtml(role.title) + '</h3><div class="feed-meta">' + escapeHtml(role.club_name) + ' · ' + escapeHtml(role.category) + '</div></div><span class="status-pill success">' + escapeHtml(role.status) + '</span></div><p>' + escapeHtml(role.description) + '</p><div class="feed-meta role-facts">' + escapeHtml(role.commitment || 'Commitment not specified') + ' · ' + escapeHtml(role.location || 'Location not specified') + ' · ' + deadline + '</div>' + skills + '<div class="role-actions"><button class="button button-small button-dark" type="button" data-role-details="' + escapeHtml(role.role_id) + '">View details</button><button class="button button-small button-primary" type="button" data-apply-role="' + escapeHtml(role.role_id) + '">Apply</button></div></article>';
  }).join('');
}
function showRoleDetails(roleId) {
  const role = roleCache.find((item) => item.role_id === roleId);
  if (!role) return;
  showToast(role.title, [role.club_name, role.location || 'Location not specified', role.skills || 'Skills not specified', role.deadline ? 'Deadline: ' + role.deadline : 'No deadline'].join(' · '));
}
async function applyToRole(roleId) {
  if (!state.token) { showToast('Sign in required', 'Verify your email before applying.', true); return; }
  const note = window.prompt('Add a short note for the club (optional):', '');
  if (note === null) return;
  try {
    const result = await call('application_create', { token: state.token, role_id: roleId, note });
    showToast('Application sent', result.message || 'The club received your application.');
    loadDashboard();
  } catch (error) { showToast('Application not sent', error.message, true); }
}

function applicationStatusClass(status) {
  return String(status || "Submitted").toLowerCase().replace(/[^a-z]+/g, "-");
}
function renderApplication(application, mode) {
  const title = escapeHtml(application.role_title || "Role");
  const person = mode === "club"
    ? escapeHtml(application.candidate_name || "Candidate")
    : escapeHtml(application.club_name || "Club");
  const details = mode === "club"
    ? escapeHtml(application.candidate_school || application.candidate_skills || "Candidate profile")
    : escapeHtml(application.note || "No note added.");
  const status = escapeHtml(application.status || "Submitted");
  const actions = mode === "club"
    ? '<div class="application-actions"><button class="text-button" type="button" data-app-status="Shortlisted" data-application-id="' + escapeHtml(application.application_id) + '">Shortlist</button><button class="text-button" type="button" data-app-status="Accepted" data-application-id="' + escapeHtml(application.application_id) + '">Accept</button><button class="text-button danger" type="button" data-app-status="Rejected" data-application-id="' + escapeHtml(application.application_id) + '">Reject</button>' + (application.status === "Accepted" ? '<button class="text-button" type="button" data-view-messages="' + escapeHtml(application.application_id) + '">Messages</button>' : '') + '</div>'
    : (application.status === "Accepted" ? '<button class="text-button" type="button" data-view-messages="' + escapeHtml(application.application_id) + '">Open messages</button>' : application.status === "Submitted" || application.status === "Shortlisted" ? '<button class="text-button danger" type="button" data-app-status="Withdrawn" data-application-id="' + escapeHtml(application.application_id) + '">Withdraw</button>' : '');
  return '<article class="application-card" data-application-card="' + escapeHtml(application.application_id) + '"><div class="application-card-top"><div><h4>' + title + '</h4><div class="feed-meta">' + person + '</div></div><span class="application-status status-' + applicationStatusClass(application.status) + '">' + status + '</span></div><p>' + details + '</p><div class="application-meta">Updated ' + escapeHtml(application.updated_at || application.applied_at || "") + '</div>' + actions + '<div class="application-messages" data-messages-for="' + escapeHtml(application.application_id) + '" hidden></div></article>';
}
async function loadMessagesIntoCard(card, applicationId) {
  const panel = card.querySelector('[data-messages-for]');
  if (!panel) return;
  panel.hidden = false;
  panel.innerHTML = '<p class="empty-state">Loading messages…</p>';
  try {
    const result = await call("messages_list", { token: state.token, application_id: applicationId });
    const messages = result.messages || [];
    panel.innerHTML = '<div class="message-thread">' + (messages.length ? messages.map((item) => '<div class="message-bubble ' + (item.sender_email === state.email ? 'mine' : '') + '"><p>' + escapeHtml(item.body) + '</p><small>' + escapeHtml(item.sent_at) + '</small></div>').join("") : '<p class="empty-state">No messages yet. Start the conversation.</p>') + '</div><form class="message-form" data-message-form><textarea name="body" rows="3" aria-label="Message" placeholder="Write a message…" required></textarea><button class="button button-small button-primary" type="submit">Send message</button></form>';
  } catch (error) { panel.innerHTML = '<p class="empty-state">' + escapeHtml(error.message) + '</p>'; }
}
async function updateApplicationStatus(applicationId, status) {
  try {
    await call("application_status_update", { token: state.token, application_id: applicationId, status });
    showToast("Application updated", "Status changed to " + status + ".");
    loadDashboard();
  } catch (error) { showToast("Update failed", error.message, true); }
}
async function loadDashboard() {
  const feed = $('[data-dashboard-feed]');
  if (!feed || !state.token) return;
  try {
    const result = await call('dashboard_data', { token: state.token });
    $('[data-dashboard-heading]').textContent = result.mode === 'club' ? 'Your club workspace.' : 'Your candidate workspace.';
    const applications = result.applications || [];
    const roles = result.roles || [];
    const count = result.mode === 'club' ? applications.length : applications.length;
    const applicationPanel = applications.length
      ? applications.map((application) => renderApplication(application, result.mode)).join('')
      : '<p class="empty-state">' + (result.mode === 'club' ? 'No applications yet.' : 'You have not applied to a role yet.') + '</p>';
    feed.innerHTML = '<div class="dashboard-stat"><strong>' + count + '</strong><span>' + (result.mode === 'club' ? 'applications received' : 'applications sent') + '</span></div><div class="dashboard-panel"><h3>' + (result.mode === 'club' ? 'Your roles' : 'Application tracker') + '</h3>' + (result.mode === 'club' ? (roles.length ? roles.slice(0, 5).map((role) => '<p><strong>' + escapeHtml(role.title) + '</strong><br><span class="feed-meta">' + escapeHtml(role.club_name) + ' · ' + escapeHtml(role.status) + '</span></p>').join('') : '<p class="empty-state">Publish your first role above.</p>') : '<p>Every application and status update will appear below.</p>') + '</div><div class="dashboard-panel applications-panel"><h3>' + (result.mode === 'club' ? 'Review applicants' : 'Your applications') + '</h3><div class="application-list">' + applicationPanel + '</div></div>';
  } catch (error) { feed.innerHTML = '<p class="empty-state">Dashboard is temporarily unavailable. Try refresh.</p>'; }
}
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"]/g, (character) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[character])); }

$('[data-start-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    const result = await call('account_start', data);
    state.email = data.email.trim().toLowerCase();
    $('[data-verify-form]').hidden = false;
    message('[data-account-message]', result.message || 'Check your email for the verification code.');
  } catch (error) { message('[data-account-message]', error.message, true); }
});
$('[data-verify-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = event.currentTarget.elements.code.value.trim();
  try {
    const result = await call('account_verify', { email: state.email, code });
    state.token = result.token;
    localStorage.setItem('clubyclub_token', state.token);
    localStorage.setItem('clubyclub_email', state.email);
    fillProfile(result.profile);
    setProtected(true);
    message('[data-account-message]', 'Verified. Your profile and role tools are unlocked.');
    showToast('Account ready', 'Your Clubyclub workspace is unlocked.');
    loadMatches();
    loadDashboard();
  } catch (error) { message('[data-account-message]', error.message, true); }
});
$('[data-profile-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  try { const result = await call('profile_save', { token: state.token, ...Object.fromEntries(new FormData(event.currentTarget)) }); fillProfile(result.profile); message('[data-profile-message]', 'Profile saved.'); showToast('Profile saved', 'Your information is ready for matching.'); loadMatches(); }
  catch (error) { message('[data-profile-message]', error.message, true); }
});
$('[data-role-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await call('role_create', {
      token: state.token,
      ...Object.fromEntries(new FormData(form))
    });
    form.reset();
    message('[data-role-message]', 'Role published to the open-role feed.');
    showToast('Role published', 'Clubs can now start finding candidates.');
    loadRoles();
    loadMatches();
  }
  catch (error) { message('[data-role-message]', error.message, true); }
});
$('[data-refresh-roles]').addEventListener('click', loadRoles);
$('[data-refresh-matches]').addEventListener('click', loadMatches);
$('[data-refresh-dashboard]')?.addEventListener('click', loadDashboard);
$('[data-role-search]')?.addEventListener('input', renderRoles);
$('[data-role-category]')?.addEventListener('change', renderRoles);
$('[data-role-feed]')?.addEventListener('click', (event) => {
  const details = event.target.closest('[data-role-details]');
  const apply = event.target.closest('[data-apply-role]');
  if (details) showRoleDetails(details.dataset.roleDetails);
  if (apply) applyToRole(apply.dataset.applyRole);
});

$('[data-dashboard-feed]')?.addEventListener('click', (event) => {
  const statusButton = event.target.closest('[data-app-status]');
  const messagesButton = event.target.closest('[data-view-messages]');
  if (statusButton) updateApplicationStatus(statusButton.dataset.applicationId, statusButton.dataset.appStatus);
  if (messagesButton) {
    const card = event.target.closest('[data-application-card]');
    loadMessagesIntoCard(card, messagesButton.dataset.viewMessages);
  }
});
$('[data-dashboard-feed]')?.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-message-form]');
  if (!form) return;
  event.preventDefault();
  const card = form.closest('[data-application-card]');
  const applicationId = card?.dataset.applicationCard;
  const body = form.elements.body.value.trim();
  if (!applicationId || !body) return;
  call('message_send', { token: state.token, application_id: applicationId, body })
    .then(() => { form.reset(); loadMessagesIntoCard(card, applicationId); })
    .catch((error) => showToast('Message not sent', error.message, true));
});
const params = new URLSearchParams(window.location.search);
const category = params.get('category');
if (['Leadership', 'Operations', 'Creative', 'Community'].includes(category)) $('[data-role-category]').value = category;
const accountType = params.get('type');
if (['candidate', 'club'].includes(accountType)) $('[data-start-form]').elements.user_type.value = accountType;
loadSession();
loadRoles();
