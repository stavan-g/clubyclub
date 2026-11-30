# Clubyclub upgrade review

Reviewed November 28, 2026 against repository main at 6b9dd26.
This is a source-code review, not an inspection of private production Sheet data.

## Implemented

| Area | Files | Current functionality |
| --- | --- | --- |
| Public website | index.html, styles.css, script.js | Responsive homepage, mobile navigation, interest list, visible submit states, restrained button feedback, smooth section scrolling with reduced-motion support |
| Recruitment workspace | app.html, app.js, app.css | Student/club views, role search, details and share links, applications and tracking, club decisions, accepted-participant messaging, pagination and accurate totals |
| Accounts and backend | google-apps-script.gs | Code/request limits, hashed codes and sessions, session expiry and sign-out, private-by-default discovery, availability filtering, owner-only role editing/closing/reopening, deadlines and application state rules |
| Matching | app.js, google-apps-script.gs | Shared-term scoring with requested skills weighted higher, no zero-overlap suggestions, role detail links |
| Policies and identity | privacy.html, terms.html, favicon assets, robots.txt, sitemap.xml | Policy disclosures, linked legal pages, favicon, GitHub Pages URLs |
| Deployment | config.js, apps-script.deploy.json, scripts/deploy-apps-script.*, .github/workflows/deploy-apps-script.yml | Existing endpoint, owner verification, versioned deployment, concurrent-editor checks and deployment verification |
| Regression coverage | scripts/backend*, scripts/browser-check.mjs | Isolated backend/deployment tests plus responsive and application-flow browser checks without live records or emails |

## Theme update

theme.js and theme.css provide an icon-only sun/moon switch on all four HTML pages. Its circular thumb slides left for light and right for dark. Device appearance is the default until a user chooses. The preference is applied in the head, stored locally, synchronized between tabs, and remains usable when browser storage is blocked. Dark surfaces include workspace cards, forms, dialogs, status labels and message threads. Privacy discloses the local preference and the temporary navigation marker used by older browsers. Get started opens the email form directly, with a brief native cross-document fade and vertical slide. navigation.js provides a fallback for browsers without cross-document transitions. Both page and switch animations honor reduced motion. Browser tests cover both themes and retain the existing application flows.

## Six-upgrade implementation

The next priorities from the November 28 review are implemented in workspace v3: recipient-scoped activity, account-backed saved roles and structured filtering, data export/deletion, reporting/blocking/operator moderation, additive migrations and recovery validation, and measured request-local performance improvements. See [the implementation](workspace-v3.md), [recovery procedure](backup-recovery.md), and [measurements](performance.md) for exact behavior and limitations. This document describes source functionality; release workflow results establish publication status.

The next highest-value improvement is realistic multi-user load testing against a separate staging Sheet, followed by better indexed storage only if measured latency or quota pressure warrants it.

## Constraints retained

Keep GitHub Pages and the existing github.io address. Preserve AGENTS.md: navy/neutral/muted-green colors, rectangular controls, factual copy and metrics, no generated decoration or exaggerated motion. No backend deployment or new Google authorization is needed for the theme update.
