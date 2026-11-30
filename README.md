# Clubyclub

Student-club recruitment workspace at https://stavan-g.github.io/clubyclub/.

HTML/CSS/JavaScript on GitHub Pages, with the existing Google Apps Script endpoint and Google Sheets storage. Email verification establishes inbox access, not affiliation or qualifications.

## Current features

- Email-code accounts, private-by-default profiles, discovery preferences, role matching and interest list.
- Club-owned role editing/closing, application decisions, candidate withdrawal and accepted-participant messaging.
- Per-recipient notifications and unread counts, individual/all-read actions and direct application/conversation links.
- Account-backed saved roles and keyword/category/location/work-arrangement/hours/deadline filters with shareable URLs.
- Explicit account export and fresh-code account deletion, with anonymized shared history and revoked access.
- Role/message reports, participant blocking and restricted operator moderation with reversible actions and an audit trail.
- Light/dark sun/moon switch, accessible dialogs, responsive layouts, smooth page/section navigation and reduced-motion support.

See [implementation and schema](docs/workspace-v3.md), [backup and recovery](docs/backup-recovery.md), [performance evidence](docs/performance.md), and [deployment](docs/apps-script-deployment.md). UI/content constraints are in [AGENTS.md](AGENTS.md).

## Local checks

```sh
python3 -m http.server 4173
node --check < google-apps-script.gs
node --check app.js
node --test scripts/*.test.mjs
```

Browser tests require Playwright and Chromium. Install `playwright@1.56.1` for development; run `node scripts/browser-check.mjs`, optionally setting `CHROMIUM_EXECUTABLE` and `TEST_COLOR_SCHEME=light` or `dark`. These tests intercept all backend requests and use in-memory fixtures. They send no real mail and modify no live Sheet data. `TEST_V3_ONLY=1` runs only the new feature flows while debugging; CI always runs the complete suite.

## Publication

The Validate and publish Clubyclub workflow tests both themes and all backend/deployment/recovery tests before deployment. On main it verifies or updates the existing Apps Script deployment, checks the live v3 capability, then publishes only public site assets to GitHub Pages and checks the exact revision. The existing `CLASPRC_JSON` and `APPS_SCRIPT_OWNER_EMAIL` secrets are reused. No copied Apps Script file or new endpoint is needed.

The workflow changes Pages' publishing source from automatic branch publication to GitHub Actions so failed tests cannot publish. It does not change branch protections or repository security rules. Source activation requires the existing GitHub workflow token to have Pages permission; an API denial stops publication and must be resolved in repository Pages settings.

Backups and interrupted-deletion recovery are operator-run tools. Do not put private production data in this repository. Custom domains remain postponed.
