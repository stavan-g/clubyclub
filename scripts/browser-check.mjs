// Optional browser checks: install playwright, then run node scripts/browser-check.mjs.
// Google services are replaced by an isolated, in-memory execution of our real backend.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createBackend } from './backend-fixture.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const filename = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!filename.startsWith(root) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type', mime[path.extname(filename)] || 'text/plain');
  res.end(fs.readFileSync(filename));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const executablePath = process.env.CHROMIUM_EXECUTABLE || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
const errors = [];
const contexts = [];
let assertions = 0;
function check(condition, message) { assert.ok(condition, message); assertions++; }
async function visible(locator, message) { await locator.waitFor({ state: 'visible' }); check(await locator.isVisible(), message); }
async function waitText(locator, text) { await locator.filter({ hasText: text }).waitFor({ state: 'visible' }); }
async function setup(backend, token = '') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: process.env.TEST_COLOR_SCHEME || 'dark' }); contexts.push(context);
  if (token) await context.addInitScript((value) => localStorage.setItem('clubyclub_token', value), token);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/config.js') { await route.fulfill({ contentType: 'text/javascript', body: 'window.CLUBYCLUB_CONFIG = {waitlistEndpoint:"https://clubyclub.test/api"};' }); return; }
    if (url.hostname === 'clubyclub.test') {
      if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'Content-Type' } }); return; }
      const params = Object.fromEntries(route.request().method() === 'POST' ? new URLSearchParams(route.request().postData()) : url.searchParams);
      const result = route.request().method() === 'POST' ? backend.post(params.action, params) : backend.get(params.action, params);
      await route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(result) }); return;
    }
    if (url.origin === base) { await route.continue(); return; }
    errors.push('Unexpected external request: ' + url.origin); await route.abort();
  });
  context.setDefaultTimeout(15000);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => { errors.push('Unexpected browser dialog: ' + dialog.type()); dialog.dismiss(); });
  return { context, page };
}
async function setTheme(page, theme) {
  if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) {
    await page.getByRole('switch', { name: 'Dark mode', exact: true }).click();
  }
}
async function signIn(page, b, email, type = 'candidate') {
  await page.goto(base + '/app.html#account');
  await page.locator('[data-start-form] [name=email]').fill(email);
  await page.locator('[data-start-form] [name=user_type]').selectOption(type);
  await page.locator('[data-start-form] button').click();
  await visible(page.locator('[data-verify-form]'), 'verification form opens');
  check(await page.locator('[data-start-form] button').isDisabled(), 'resend cooldown is visible');
  const code = b.emails.at(-1).body.match(/code is (\d{6})/)[1];
  await page.locator('[data-verify-form] input').fill(code);
  await page.locator('[data-verify-form] button').click();
  await visible(page.locator('[data-auth-nav]').first(), 'verified account tools are visible');
}
try {
  if (!process.env.TEST_V3_ONLY) {
  // Public navigation, empty states, legal pages and responsive layouts.
  const publicBackend = createBackend(); const { page: publicPage } = await setup(publicBackend);
  for (const width of [320, 375, 600, 768, 1024, 1440]) {
    await publicPage.setViewportSize({ width, height: 960 });
    for (const pathname of ['/index.html', '/app.html', '/privacy.html', '/terms.html']) {
      await publicPage.goto(base + pathname);
      if (pathname === '/app.html') await waitText(publicPage.locator('[data-role-count]'), '0 open roles');
      for (const theme of ['light', 'dark']) {
        await setTheme(publicPage, theme);
        check(await publicPage.evaluate((value) => document.documentElement.dataset.theme === value, theme), 'theme applied');
        check(await publicPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal overflow: ${pathname} at ${width} in ${theme}`);
        check(await publicPage.getByRole('switch', { name: 'Dark mode', exact: true }).isVisible(), 'theme control visible');
      }
      check(await publicPage.locator('link[rel=icon]').count() > 0, 'favicon remains present');
      check(await publicPage.locator('footer a[href="privacy.html"]').count() === 1, 'privacy linked in footer');
      check(await publicPage.locator('footer a[href="terms.html"]').count() === 1, 'terms linked in footer');
    }
  }
  await setTheme(publicPage, 'light');
  await publicPage.reload();
  check(await publicPage.evaluate(() => document.documentElement.dataset.theme) === 'light', 'explicit theme survives reload');
  await publicPage.goto(base + '/app.html');
  check(await publicPage.evaluate(() => document.documentElement.dataset.theme) === 'light', 'theme persists between pages');
  await publicPage.evaluate(() => localStorage.removeItem('clubyclub_theme'));
  await publicPage.reload();
  await publicPage.emulateMedia({ colorScheme: 'light' });
  await publicPage.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  check(await publicPage.evaluate(() => document.documentElement.dataset.theme) === 'light', 'system follows light');
  await publicPage.emulateMedia({ colorScheme: 'dark' });
  await publicPage.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  check(true, 'system responds to device changes');
  const themeSwitch = publicPage.getByRole('switch', { name: 'Dark mode', exact: true });
  await themeSwitch.focus();
  await publicPage.keyboard.press('Space');
  check(await themeSwitch.getAttribute('aria-checked') === 'false', 'Space switches dark mode off');
  check((await themeSwitch.textContent()).trim() === '', 'switch has no visible text labels');
  await publicPage.keyboard.press('Enter');
  check(await themeSwitch.getAttribute('aria-checked') === 'true', 'Enter switches dark mode on');
  check(await themeSwitch.evaluate((element) => element === document.activeElement), 'switch retains keyboard focus');
  const secondTab = await publicPage.context().newPage();
  await secondTab.goto(base + '/privacy.html');
  await setTheme(secondTab, 'light');
  await publicPage.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  check(true, 'theme synchronizes across tabs');
  await secondTab.close();
  const { page: blockedPage } = await setup(createBackend());
  await blockedPage.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new Error('Storage blocked'); };
    Storage.prototype.setItem = () => { throw new Error('Storage blocked'); };
  });
  await blockedPage.goto(base + '/privacy.html');
  await setTheme(blockedPage, 'light');
  check(await blockedPage.evaluate(() => document.documentElement.dataset.theme) === 'light', 'toggle works with blocked storage');
  await blockedPage.close();
  await publicPage.setViewportSize({ width: 390, height: 844 }); await publicPage.goto(base + '/index.html');
  await publicPage.locator('[data-menu-toggle]').click();
  await visible(publicPage.locator('[data-mobile-menu]'), 'mobile menu opens');
  await publicPage.keyboard.press('Escape'); check(await publicPage.locator('[data-mobile-menu]').isHidden(), 'Escape closes menu');
  check(await publicPage.locator('[data-menu-toggle]').evaluate((element) => element === document.activeElement), 'mobile menu restores keyboard focus');
  await publicPage.setViewportSize({ width: 1440, height: 1100 }); await publicPage.goto(base + '/index.html');
  await publicPage.screenshot({ path: '/tmp/clubyclub-home-desktop.png', fullPage: true });
  console.log('Public pages: responsive layouts, footers, favicon, navigation, and empty states passed.');

  // Cross-document navigation, reduced motion and the older-browser fallback.
  const navigationUI = await setup(createBackend()); const navigationPage = navigationUI.page;
  await navigationPage.addInitScript(() => {
    window.addEventListener('pagereveal', (event) => {
      window.transitionObserved = Boolean(event.viewTransition);
      event.viewTransition?.finished.then(() => { window.transitionFinished = true; });
    });
  });
  await navigationPage.goto(base + '/index.html');
  await navigationPage.getByRole('link', { name: 'Get started', exact: true }).click();
  await navigationPage.waitForURL('**/app.html#account');
  await visible(navigationPage.locator('[data-start-form]'), 'Get started opens the email form');
  await navigationPage.waitForFunction(() => window.transitionFinished);
  check(await navigationPage.evaluate(() => window.transitionObserved), 'native page transition runs after Get started');
  await navigationPage.goBack();
  await navigationPage.waitForURL('**/index.html');
  await navigationPage.waitForFunction(() => window.transitionFinished);
  check(await navigationPage.locator('body').evaluate((element) => getComputedStyle(element).opacity === '1'), 'Back restores a visible homepage');
  await navigationPage.emulateMedia({ reducedMotion: 'reduce' });
  await navigationPage.getByRole('link', { name: 'Get started', exact: true }).click();
  await navigationPage.waitForURL('**/app.html#account');
  await visible(navigationPage.locator('[data-start-form]'), 'reduced-motion navigation reaches the email form');
  check(!await navigationPage.evaluate(() => window.transitionObserved), 'reduced motion disables the page transition');
  check(await navigationPage.locator('.theme-thumb').evaluate((element) => getComputedStyle(element).transitionDuration === '0s'), 'reduced motion disables switch animation');

  const fallbackUI = await setup(createBackend()); const fallbackPage = fallbackUI.page;
  await fallbackPage.addInitScript(() => {
    Object.defineProperty(window, 'PageSwapEvent', { value: undefined });
    window.addEventListener('pagereveal', (event) => {
      event.viewTransition?.ready.catch(() => {});
      event.viewTransition?.skipTransition();
    });
    document.addEventListener('animationstart', (event) => { if (event.animationName === 'page-enter') window.fallbackEntered = true; });
  });
  await fallbackPage.goto(base + '/index.html');
  await fallbackPage.getByRole('link', { name: 'Get started', exact: true }).click();
  await fallbackPage.waitForURL('**/app.html#account');
  await visible(fallbackPage.locator('[data-start-form]'), 'fallback navigation reaches the email form');
  await fallbackPage.waitForFunction(() => window.fallbackEntered && !document.documentElement.classList.contains('page-entering'));
  check(await fallbackPage.evaluate(() => sessionStorage.getItem('clubyclub_page_transition')) === null, 'fallback consumes its navigation marker');
  await fallbackPage.goBack();
  await fallbackPage.waitForURL('**/index.html');
  check(await fallbackPage.locator('body').evaluate((element) => getComputedStyle(element).opacity === '1'), 'fallback Back restores the page');
  await fallbackPage.setViewportSize({ width: 375, height: 844 });
  await fallbackPage.locator('[data-menu-toggle]').click();
  await fallbackPage.locator('[data-mobile-menu]').getByRole('link', { name: 'Get started', exact: true }).click();
  await fallbackPage.waitForURL('**/app.html#account');
  await visible(fallbackPage.locator('[data-start-form]'), 'mobile Get started opens the email form');
  console.log('Theme keyboard controls and native/fallback navigation, Back, mobile signup and reduced motion passed.');

  // Real account code and profile actions against the in-memory backend.
  const b = createBackend(); const clubToken = b.account('club@example.com', 'club');
  const roleId = b.role('club@example.com', { 'Role title': 'Design & development lead', Description: 'Build club tools. <script>throw new Error("injected")</script>', Skills: 'Python, design' });
  const { context, page } = await setup(b);
  await signIn(page, b, 'student@example.com');
  await visible(page.locator('#profile:not([hidden])'), 'new accounts land on profile');
  check(await page.locator('[data-club-nav]').isHidden(), 'students do not see club posting tools');
  await page.locator('[name=display_name]').fill('Browser test student');
  await page.locator('[data-profile-form] [name=skills]').fill('Python, design');
  await page.locator('[data-profile-form] [name=profile_visibility]').selectOption('discoverable');
  await page.locator('[data-profile-form] button').click();
  await waitText(page.locator('[data-profile-message]'), 'Profile saved');
  await page.locator('[data-view-link=matches]').click();
  await visible(page.locator('.match-card').first(), 'matches load after profile save');
  await page.locator('.match-card [data-role-details]').first().click();
  await visible(page.locator('[data-role-dialog][open] [data-application-form]'), 'match opens role details and application form');
  await page.locator('[data-application-form] textarea').fill('I would like to help. <img src=x onerror=alert(1)>');
  await page.locator('[data-application-form] button').click();
  await waitText(page.locator('[data-application-message]'), 'Application sent');
  check(await page.locator('[data-detail-application]').isHidden(), 'successful application cannot be resubmitted');
  await page.keyboard.press('Escape'); check(await page.locator('[data-role-dialog]').isHidden(), 'Escape closes role dialog');
  await page.locator('[data-view-link=dashboard]').click();
  await visible(page.locator('[data-app-status=Withdrawn]'), 'student sees withdrawal option');
  await page.locator('[data-app-status=Withdrawn]').click();
  await visible(page.locator('[data-confirm-dialog][open]'), 'withdrawal asks for confirmation');
  await page.locator('[data-confirm-button]').click();
  await visible(page.locator('.status-withdrawn'), 'withdrawal updates tracker');
  const studentToken = await page.evaluate(() => localStorage.getItem('clubyclub_token'));
  await page.locator('[data-view-link=account]').click(); await page.locator('[data-signout]').click();
  await visible(page.locator('[data-signed-out]'), 'sign-out returns to account form');
  check(b.post('session_profile', { token: studentToken }).ok === false, 'browser signout revoked server token');
  console.log('Student flow: email code, profile visibility, matching, application, withdrawal and sign-out passed.');

  // Club management and status rules, including the student withdrawal above.
  const clubUI = await setup(b, clubToken); const clubPage = clubUI.page;
  await clubPage.goto(base + '/app.html#dashboard');
  await visible(clubPage.locator('.owned-role').first(), 'club roles load');
  check(await clubPage.locator('[data-app-status=Accepted]').count() === 0, 'withdrawn applications cannot be accepted through UI');
  await clubPage.locator('[data-edit-role]').first().click();
  await visible(clubPage.locator('#post-role:not([hidden])'), 'role editor opens');
  await clubPage.locator('[data-role-form] [name=title]').fill('Updated design lead');
  await clubPage.locator('[data-role-form] button[type=submit]').click();
  await waitText(clubPage.locator('.owned-role'), 'Updated design lead');
  await clubPage.locator('[data-role-status=Closed]').first().click(); await clubPage.locator('[data-confirm-button]').click();
  await waitText(clubPage.locator('.owned-role'), 'Closed');
  check(b.get('roles_list').total === 0, 'closing removes role from public discovery');
  await clubPage.locator('[data-role-status=Open]').first().click(); await clubPage.locator('[data-confirm-button]').click();
  await visible(clubPage.locator('[data-role-status=Closed]').first(), 'reopened role shows a close action');
  check(b.get('role_detail', { role_id: roleId }).role.title === 'Updated design lead', 'edits persist when reopened');
  await clubPage.locator('[data-view-link=post-role]').click();
  const form = clubPage.locator('[data-role-form]');
  await form.locator('[name=club_name]').fill('Browser test club'); await form.locator('[name=title]').fill('New community lead'); await form.locator('[name=description]').fill('Coordinate weekly events.');
  await form.locator('[type=submit]').click();
  await waitText(clubPage.locator('.owned-role').first(), 'New community lead');
  check(b.get('roles_list').total === 2, 'new role creation works after editing');
  await clubPage.locator('[data-view-link=account]').click(); await clubPage.locator('[data-type-form] select').selectOption('candidate'); await clubPage.locator('[data-type-form] button').click();
  await waitText(clubPage.locator('[data-account-message]'), 'Workspace updated');
  check(await clubPage.locator('[data-club-nav]').isHidden(), 'authenticated workspace switch updates available tools');
  console.log('Club flow: edit, close, reopen, publish, withdrawn status, and authenticated workspace switching passed.');

  // Paginated dashboards and conversations, populated only in this test fixture.
  const populated = createBackend(); const populatedClub = populated.account('club@example.com', 'club'); const candidate = populated.account('candidate@example.com');
  const populatedRole = populated.role('club@example.com');
  for (let i = 0; i < 27; i++) populated.role('club@example.com', { 'Role title': 'Test opening ' + i });
  for (let i = 0; i < 61; i++) populated.seed('Applications', { 'Applied at': new Date(), 'Updated at': new Date(), 'Application ID': `app-${i}`, 'Role ID': populatedRole, 'Candidate email': i === 60 ? 'candidate@example.com' : `person${i}@example.com`, 'Candidate name': 'Test applicant ' + i, 'Club email': 'club@example.com', Note: 'Application note ' + i, Status: 'Submitted' });
  const populatedUI = await setup(populated, populatedClub); const populatedPage = populatedUI.page;
  await populatedPage.goto(base + '/app.html#dashboard');
  await waitText(populatedPage.locator('.dashboard-stat'), '61');
  check(await populatedPage.locator('.application-card').count() === 12, 'application page size respected');
  check(await populatedPage.locator('.owned-role').count() === 6, 'role management page size respected');
  await populatedPage.locator('[data-dashboard-page="2"]').click();
  await waitText(populatedPage.locator('.applications-panel .pagination'), 'Page 2');
  check(await populatedPage.locator('.dashboard-stat strong').textContent() === '61', 'total stays accurate on later pages');
  await populatedPage.locator('[data-dashboard-page="1"]').click();
  await waitText(populatedPage.locator('.applications-panel .pagination'), 'Page 1');
  await populatedPage.locator('[data-application-id="app-60"][data-app-status=Accepted]').click(); await populatedPage.locator('[data-confirm-button]').click();
  await visible(populatedPage.locator('[data-view-messages="app-60"]'), 'acceptance unlocks messaging');
  await populatedPage.locator('[data-view-messages="app-60"]').click();
  await populatedPage.locator('[data-message-form] textarea').fill('Hello from the club.');
  await populatedPage.locator('[data-message-form] button').click();
  await waitText(populatedPage.locator('.message-bubble'), 'Hello from the club.');
  check(populated.post('messages_list', { token: candidate, application_id: 'app-60' }).messages[0].body === 'Hello from the club.', 'message visible to accepted candidate');
  await populatedPage.locator('[data-view-link=roles]').click();
  await waitText(populatedPage.locator('[data-role-count]'), '28 open roles');
  await populatedPage.locator('[data-role-next]').click(); await waitText(populatedPage.locator('[data-role-page]'), 'Page 2');
  await populatedPage.locator('[data-role-search]').fill('Test opening 0');
  await waitText(populatedPage.locator('[data-role-count]'), '1 open role');
  check(await populatedPage.locator('.feed-role').count() === 1, 'search covers roles outside the loaded page');
  await populatedPage.locator('[data-clear-search]').click();
  await waitText(populatedPage.locator('[data-role-count]'), '28 open roles');
  for (const width of [320, 390, 600, 768, 1024, 1440]) {
    await populatedPage.setViewportSize({ width, height: 950 });
    for (const view of ['roles', 'dashboard', 'matches', 'profile', 'post-role', 'account']) {
      await populatedPage.locator(`[data-view-link="${view}"]`).click();
      check(await populatedPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `signed-in ${view} does not overflow at ${width}`);
    }
  }
  await populatedPage.setViewportSize({ width: 1440, height: 1050 }); await populatedPage.locator('[data-view-link=roles]').click();
  await populatedPage.screenshot({ path: '/tmp/clubyclub-workspace-desktop.png', fullPage: true });
  await populatedPage.setViewportSize({ width: 390, height: 844 });
  await populatedPage.screenshot({ path: '/tmp/clubyclub-workspace-mobile.png', fullPage: true });
  await populatedPage.locator('[data-role-details]').first().click();
  await visible(populatedPage.locator('[data-role-dialog][open] #detail-title'), 'role opens on mobile');
  check(await populatedPage.locator('[data-role-dialog]').evaluate((element) => element.scrollWidth <= element.clientWidth), 'mobile role details do not overflow');
  await populatedPage.keyboard.press('Tab');
  check(await populatedPage.evaluate(() => Boolean(document.activeElement.closest('[data-role-dialog]'))), 'keyboard focus remains in modal');
  await populatedPage.keyboard.press('Escape');
  check(await populatedPage.locator('[data-role-details]').first().evaluate((element) => element === document.activeElement), 'role modal restores trigger focus');
  console.log('Pagination, counts, messaging, all workspace views at six widths, and modal keyboard behavior passed.');

  // Cross-tab changes should synchronize without erasing the newly stored session.
  const tab2 = await context.newPage(); await tab2.goto(base + '/app.html#account');
  const newSession = b.account('new@example.com');
  await tab2.evaluate((token) => localStorage.setItem('clubyclub_token', token), newSession);
  await waitText(page.locator('[data-account-email]'), 'new@example.com');
  check(await page.evaluate(() => localStorage.getItem('clubyclub_token')) === newSession, 'cross-tab login preserves the new token');

  // Transient errors preserve user input and credentials and expose a working retry.
  const recovery = createBackend(); const recoveryClub = recovery.account('recoveryclub@example.com', 'club');
  const recoveryStudent = recovery.account('recoverystudent@example.com');
  const recoveryRole = recovery.role('recoveryclub@example.com');
  const recoveryUI = await setup(recovery, recoveryStudent); const recoveryPage = recoveryUI.page;
  let failRestore = true;
  let failRoles = true;
  let failApplication = true;
  await recoveryPage.route('https://clubyclub.test/api**', async (route) => {
    const params = route.request().method() === 'POST' ? new URLSearchParams(route.request().postData()) : new URL(route.request().url()).searchParams;
    const action = params.get('action');
    if ((action === 'session_profile' && failRestore) || (action === 'roles_list' && failRoles) || (action === 'application_create' && failApplication)) {
      if (action === 'session_profile') failRestore = false;
      if (action === 'roles_list') failRoles = false;
      if (action === 'application_create') failApplication = false;
      await route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ ok: false }) }); return;
    }
    await route.fallback();
  });
  await recoveryPage.goto(base + '/app.html#account');
  await waitText(recoveryPage.locator('[data-account-message]'), 'Could not restore');
  check(await recoveryPage.evaluate(() => localStorage.getItem('clubyclub_token')) === recoveryStudent, 'network failure keeps a valid session token');
  await recoveryPage.locator('[data-view-link=roles]').click();
  await visible(recoveryPage.locator('[data-retry-roles]'), 'role service failure offers retry');
  await recoveryPage.locator('[data-retry-roles]').click();
  await waitText(recoveryPage.locator('[data-role-count]'), '1 open role');
  await recoveryPage.reload();
  await visible(recoveryPage.locator('[data-auth-nav]').first(), 'session restores after connection recovery');
  await recoveryPage.locator('[data-role-feed] [data-role-details]').click();
  await visible(recoveryPage.locator('[data-detail-application]'), 'application form opens after recovery');
  await recoveryPage.locator('[data-application-form] textarea').fill('Please preserve this note.');
  await recoveryPage.locator('[data-application-form] button').click();
  await waitText(recoveryPage.locator('[data-application-message]'), 'could not complete');
  check(await recoveryPage.locator('[data-application-form] textarea').inputValue() === 'Please preserve this note.', 'failed application preserves its note');
  check(await recoveryPage.locator('[data-application-form] button').isEnabled(), 'failed application re-enables submission');
  await recoveryPage.locator('[data-application-form] button').click();
  await waitText(recoveryPage.locator('[data-application-message]'), 'Application sent');
  check(recovery.post('applications_list', { token: recoveryClub }).total === 1, 'retry creates exactly one application');
  await recoveryPage.keyboard.press('Escape');
  await recoveryPage.locator('[data-view-link=dashboard]').click();
  recovery.advance(8 * 86400000);
  await recoveryPage.locator('[data-refresh-dashboard]').click();
  await waitText(recoveryPage.locator('[data-account-message]'), 'session expired');
  check(await recoveryPage.locator('[data-auth-nav]').first().isHidden(), 'expired session removes protected navigation');
  check(await recoveryPage.evaluate(() => localStorage.getItem('clubyclub_token')) === null, 'expired token removed from browser');
  check(await recoveryPage.locator('.application-card').count() === 0, 'expired session clears protected application data');
  console.log('Recovery checks: service retries, preserved drafts, session restoration and session expiry passed.');


  const updating = createBackend(); updating.role('club@example.com');
  const updateUI = await setup(updating); let oldRelease = true;
  await updateUI.page.route('https://clubyclub.test/api', async (route) => {
    if (oldRelease) { oldRelease = false; await route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: true, release: 'applications-messaging-v1.1' }) }); return; }
    await route.fallback();
  });
  await updateUI.page.goto(base + '/app.html');
  await waitText(updateUI.page.locator('[data-role-feed]'), 'workspace is being updated');
  check(updating.emails.length === 0, 'old backend release does not receive account writes');
  await updateUI.page.locator('[data-retry-roles]').click();
  await waitText(updateUI.page.locator('[data-role-count]'), '1 open role');
  check(await updateUI.page.locator('.feed-role').count() === 1, 'retry recovers once the matching backend is ready');

  }
  // v3 controls exercise the same backend fixtures, never real accounts or email.
  const v3 = createBackend(); const v3Club = v3.account('v3club@example.com','club');
  const v3Student = v3.account('v3student@example.com'); const v3Operator = v3.account('clubyclub.ops@gmail.com');
  const v3Role = v3.role('v3club@example.com', { 'Work arrangement':'remote', 'Hours per week':4 });
  v3.post('application_create',{token:v3Student,role_id:v3Role});
  const v3App = v3.post('applications_list',{token:v3Student}).applications[0].application_id;
  v3.post('application_status_update',{token:v3Club,application_id:v3App,status:'Accepted'});
  v3.post('message_send',{token:v3Club,application_id:v3App,body:'Welcome to the fixture conversation.'});
  const v3UI = await setup(v3,v3Student), vp=v3UI.page;
  await vp.goto(base+'/app.html#roles');
  await visible(vp.locator('[data-role-feed] [data-save-role]'),'role card has authenticated save control');
  await vp.locator('[data-role-feed] [data-save-role]').click();
  await waitText(vp.locator('[data-role-feed] [data-save-role]'),'Unsave');
  await vp.locator('[data-search-form] [name=work_arrangement]').selectOption('campus');
  await waitText(vp.locator('[data-role-count]'),'0 open roles');
  check(new URL(vp.url()).searchParams.get('work_arrangement')==='campus','filter is shareable');
  await vp.reload();await waitText(vp.locator('[data-role-count]'),'0 open roles');
  await vp.locator('[data-clear-search]').click();await waitText(vp.locator('[data-role-count]'),'1 open role');
  await vp.locator('[data-view-link=saved]').click();await visible(vp.locator('.saved-card'),'saved section persists across reload');
  console.log('v3: saves and filters passed');
  await vp.locator('[data-view-link=notifications]').click();
  await visible(vp.locator('[data-open-notification][data-notification-kind=message]'),'recipient sees message notification');
  await vp.locator('[data-open-notification][data-notification-kind=message]').click();
  await visible(vp.locator('.message-bubble'),'notification opens correct conversation');
  await vp.waitForFunction(()=>document.querySelector('[data-unread-count]').textContent==='');
  check(v3.post('notifications_list',{token:v3Student}).unread===0,'opening the conversation acknowledges its application and displayed message');
  console.log('v3: notifications opened and acknowledged');
  await vp.locator('[data-block-application]').click();await vp.locator('[data-confirm-button]').click();
  await visible(vp.locator('[data-block-value=no]'),'block can be reversed');
  check(v3.post('message_send',{token:v3Club,application_id:v3App,body:'Cannot send'}).ok===false,'block enforced on server');
  await vp.locator('[data-block-application]').click();await vp.locator('[data-confirm-button]').click();
  await visible(vp.locator('[data-message-form]'),'unblock restores composing');
  await vp.locator('[data-report-message-id]').click();
  await visible(vp.locator('[data-report-dialog][open]'),'message reporting dialog opens');
  await vp.locator('[data-report-form] [name=reason]').selectOption('spam');
  await vp.locator('[data-report-form] [name=details]').fill('<img src=x onerror=alert(1)>');
  await vp.locator('[data-report-form] button[type=submit]').click();
  await waitText(vp.locator('[data-toast-title]'),'Report received');
  await vp.locator('[data-view-link=roles]').click();await vp.locator('[data-role-feed] [data-role-details]').click();
  await vp.locator('[data-report-role]').click();await vp.locator('[data-report-form] button[type=submit]').click();
  await vp.locator('[data-report-dialog]').waitFor({state:'hidden'});await vp.locator('[data-close-dialog]').click();
  const operatorUI=await setup(v3,v3Operator),op=operatorUI.page;
  await op.goto(base+'/app.html#moderation');await visible(op.locator('[data-moderation-form]').first(),'server-configured operator sees reports');
  check(await op.locator('[data-moderation-feed] img').count()===0,'report details are escaped');
  const mf=op.locator('.saved-card').filter({hasText:'role: misleading'}).locator('form');
  await mf.locator('[name=decision]').selectOption('hide');await mf.locator('[name=note]').fill('Fixture listing review.');
  await mf.locator('button[type=submit]').click();await op.locator('[data-confirm-button]').click();await waitText(op.locator('[data-toast-title]'),'Decision recorded');
  check(v3.get('roles_list').total===0,'moderation removes public listing');
  await vp.locator('[data-view-link=saved]').click();await waitText(vp.locator('[data-saved-feed]'),'Applications are disabled');
  check(await vp.locator('[data-saved-feed] [data-role-details]').count()===0,'closed saved item cannot open private details');
  await vp.locator('[data-view-link=account]').click();
  const downloadPromise=vp.waitForEvent('download');await vp.locator('[data-export-account]').click();const download=await downloadPromise;
  const exportData=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
  check(exportData.profile.email==='v3student@example.com','export downloads own data');
  check(!JSON.stringify(exportData).includes('v3club@example.com'),'export omits other participant email');
  for(const width of [320,390,768,1440]){
    await vp.setViewportSize({width,height:950});
    for(const view of ['notifications','saved','account']){await vp.locator('[data-view-link='+view+']').click();check(await vp.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'new '+view+' fits '+width);}
    await op.setViewportSize({width,height:950});check(await op.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'moderation fits '+width);
  }
  await vp.setViewportSize({width:390,height:950});await vp.locator('[data-view-link=notifications]').click();
  await vp.screenshot({path:'/tmp/clubyclub-v3-notifications.png',fullPage:true});
  await vp.locator('[data-view-link=account]').click();await vp.locator('summary').click();
  await vp.locator('[data-delete-start]').click();await visible(vp.locator('[data-delete-form]'),'deletion code form opens');
  const dc=v3.emails.at(-1).body.match(/code is (\d{6})/)[1];
  await vp.locator('[data-delete-form] [name=code]').fill(dc);await vp.locator('[data-delete-form] [name=confirm]').fill('DELETE');
  await vp.locator('[data-delete-form] button').click();await vp.locator('[data-confirm-button]').click();
  await waitText(vp.locator('[data-account-message]'),'Your account was deleted');
  check(v3.post('session_profile',{token:v3Student}).ok===false,'deletion revokes token');
  check(await vp.evaluate(()=>localStorage.getItem('clubyclub_token'))===null,'deletion clears local session');
  console.log('v3 browser flows: saves, filters, notifications, read receipts, block/unblock, reports, moderation, export and deletion passed.');

  assert.deepEqual(errors, []);
  console.log(`Browser checks passed: ${assertions} assertions. No uncaught errors or live external requests.`);
} catch (error) {
  // Expose the assertion in CI annotations without needing authenticated log downloads.
  if (process.env.GITHUB_ACTIONS) console.error('::error::' + String(error.message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
  throw error;
} finally {
  await Promise.all(contexts.map((context) => context.close()));
  await browser.close(); await new Promise((resolve) => server.close(resolve));
}
