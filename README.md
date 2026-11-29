# clubyclub landing page

A responsive website and recruitment workspace for **clubyclub**. Students can browse roles and apply; clubs can publish openings and manage applicants. Email verification confirms inbox access, not qualifications or school affiliation. Hosted at https://stavan-g.github.io/clubyclub/ on GitHub Pages.

## Preview locally

No installation or build step is required.

```bash
python3 -m http.server 4173
```

Then open `http://localhost:4173` in a browser.

## Files

Theme preferences are provided by `theme.js` and `theme.css` on the homepage, workspace, privacy and terms pages. Use the sun/moon switch in the header to choose light or dark. It follows your device appearance until you choose a theme. Preferences stay in the browser and synchronize between tabs; no backend changes are required. Shared page transitions use `styles.css` and `navigation.js`, respect reduced motion, and keep normal links and browser history. Get started opens the email form directly. See [the upgrade review](docs/upgrade-review.md) for the current feature inventory and next priorities.

- `index.html` — semantic page structure and content
- `styles.css` — shared responsive styles and homepage layout
- `script.js` — mobile menu and interest-list submission
- `config.js` — the deployed Google Apps Script endpoint
- `google-apps-script.gs` — server-side code that validates and saves signups
- `favicon.svg` — browser icon

## Connect the signup form to Google Sheets

1. Open `clubyclub_waitlist.xlsx` in Google Sheets, or use the imported Google Sheet supplied with this project.
2. In the Sheet, open **Extensions → Apps Script**.
3. Replace the editor contents with `google-apps-script.gs` and save.
4. Make sure you are signed in as `clubyclub.ops@gmail.com`, then select **Deploy → New deployment → Web app**.
5. Set **Execute as** to yourself and **Who has access** to anyone.
6. Deploy, approve the requested Google permissions, and copy the `/exec` web-app URL.
7. Paste that URL into `config.js` as the value of `waitlistEndpoint`.
8. In the function menu, select `authorizeEmail`, click **Run**, and approve the requested mail permission.
9. Update the existing web-app deployment with **Deploy → Manage deployments → Edit → New version → Deploy**.
10. While signed in as `clubyclub.ops@gmail.com`, select `migrateSheetStructure`, click **Run**, and confirm the header row now has `Role` and `Status` and no `Source` column.
11. Submit one test email from the website and confirm both the new Sheet row and confirmation email.
12. While signed in as `clubyclub.ops@gmail.com`, select `setupWeeklySummary`, click **Run**, and approve the trigger permission. A signup digest will be emailed to `clubyclub.ops@gmail.com` every Friday around 5 PM Pacific.

Each row records the server timestamp, email, signup intent, selected role, client timestamp, browser user agent, and status. The form includes a hidden bot-trap field, server-side validation, and a 24-hour duplicate guard keyed by email plus role. A duplicate is neither recorded nor emailed. The script reserves the last available daily MailApp slot for the weekly summary, so the 100th participant attempt is recorded as `quota_reserved_for_summary` rather than sending an email. If the quota is already exhausted, it is recorded as `quota_exceeded`.

Possible statuses include `email_sent`, `quota_reserved_for_summary`, `quota_exceeded`, `email_failed`, `sender_mismatch`, `email_invalid`, `spam_blocked`, `invalid_intent`, and `invalid_role`.

Confirmation emails are restricted to the `clubyclub.ops@gmail.com` sender account and weekly summaries are addressed to `clubyclub.ops@gmail.com`. If the script is authorized, deployed, or scheduled from a different account, the sender check stops the email instead of sending it from the wrong address. Updating the existing deployment keeps the public `/exec` URL the same.

To preview the owner digest immediately, run `sendWeeklySignupSummary` from the Apps Script editor. To stop the scheduled digest, run `disableWeeklySummary`.

Confirm the final email address, website URL, and social handle in the footer before publishing.


## Profiles and real role postings

The beta app is available at `app.html`. It adds email-code accounts, editable candidate or club profiles, a real role-posting form, and a public open-role feed.

After the next frontend deployment:

1. Open the Google Apps Script project connected to the existing Sheet.
2. Replace its code with the updated `google-apps-script.gs` from this repository.
3. Save and deploy a new version of the existing web app, keeping the same `/exec` URL.
4. Confirm the deployment still executes as `clubyclub.ops@gmail.com` and is available to anyone.
5. Visit `app.html`, request a verification code, and confirm the new `Accounts` tab appears.
6. Create a club account, save a profile, publish a test role, then check the `Roles` tab and public role feed.

The first account verification creates the `Accounts` and `Roles` tabs automatically. The passwordless email-code flow includes a one-minute resend cooldown, five code requests per email per hour, five incorrect attempts per code, a 40-request global hourly cap, hashed codes and tokens, seven-day sessions, and server-side sign-out. Old sessions require a new sign-in after the v2 release. Before a larger public launch, consider account deletion tools, moderation, and a production database/authentication provider.


## Workspace v2

- Profiles are private by default, including existing profiles with no visibility setting. Candidates must explicitly opt into discovery. “Not right now” always excludes candidates from club matching. Applying shares a snapshot of name, school, skills, and the optional note regardless of matching visibility.
- Only authenticated account settings can change workspace type. Student and club views show relevant tools; switching retains all records.
- Clubs can create, edit, close, and reopen their own roles. Expired and closed roles disappear from discovery and matching and reject new applications. Deadlines close at the end of the chosen date in America/Los_Angeles.
- Role details have shareable `app.html?role=ROLE_ID#roles` links, an accessible modal, and an application form. Duplicate applications are rejected atomically, including after withdrawal.
- Requested skills have triple weight in shared-term scores. Other title, category, and description terms have single weight. Scores are not predictions or qualification checks.
- Submitted applications can become Shortlisted, Accepted, or Rejected. Shortlisted applications can become Accepted or Rejected. Candidates can withdraw Submitted or Shortlisted applications. Accepted, Rejected, and Withdrawn are final. Accepted participants can exchange messages.
- Roles and applications paginate in groups of 12, owned roles in groups of 6, and conversations in groups of 50. Dashboard totals cover the entire accessible collection.
- New Sheet columns are added automatically without deleting existing records. Application writes use a script lock. User-entered formulas are stored as text.

Run the backend and deployment regression tests:

```bash
node --check < google-apps-script.gs
node --check app.js
node --check script.js
node --test scripts/backend.test.mjs scripts/deploy-apps-script.test.mjs
```

Optional browser checks require Playwright (`npm install --no-save playwright`, then `npx playwright install chromium`). Run `node scripts/browser-check.mjs`; set `CHROMIUM_EXECUTABLE` to use an existing Chromium binary. These checks execute the real backend against in-memory Google service substitutes and intercept all service requests. They create no live accounts, send no real emails, and write no live Sheet records. Browser checks cover public and authenticated layouts at 320, 375/390, 600, 768, 1024, and 1440 pixels, keyboard navigation, application and club management flows, pagination, messaging, and session synchronization.
