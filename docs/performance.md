# Performance evidence

Measured against baseline `7e32831` with the same in-memory Google-service fixture, 240 roles, 120 applications, 200 messages and two accounts. Each action ran 20 warm requests. These timings measure JavaScript/fixture work, not Google network latency. Read/write counts represent spreadsheet range calls; they exclude metadata/property-service calls.

| Action | Reads before → after | Writes before → after | Median fixture ms before → after |
| --- | --- | --- | --- |
| roles | 3 → 4 | 0 → 0 | 1.48 → 1.73 |
| dashboard | 16 → 8 | 0 → 0 | 2.96 → 2.23 |
| conversation | 15 → 7 | 0 → 0 | 0.55 → 0.64 |
| notifications | new → 7 | new → 0 | new → 4.42 |
| profile_write | 10 → 3 | 6 → 2 | 0.06 → 0.13 |

The dashboard reads Roles once per request and builds ID/unread lookup maps. Adjacent profile cells are batched. Conversation reads reuse authentication and application rows. Notifications derive events from source rows and batch read receipts. Public role queries now read account availability as well as listings, so moderation/deletion checks add work; there is no claimed speedup for every endpoint. Wider new schemas also increase cells read.

All four pages plus shared text assets: 127,417 → 158,929 raw bytes; 36,789 → 44,310 estimated gzip bytes. No runtime package dependency, image library or external font was added. Browser test dependencies run only in development/CI.

## Requests and limits

- Health is checked once per page instance. Public role queries need one request, plus a private saved-state request for signed-in students. Search is debounced by 350 ms and stale results discarded.
- A dashboard navigation uses one request; concurrent identical dashboard loads are coalesced. Matching loads on demand after session restoration. Notification refresh adds at most one request per 30 seconds on navigation/focus, plus explicit read/write and cross-tab updates. There is no interval polling.
- Opening a conversation uses one page request, one acknowledgement for the displayed messages, and an activity refresh. Paging loads at most 50 messages; role/saved/application pages contain 12 items.
- Fetch timeouts are 30 seconds. Writes are never automatically retried. Stable request IDs survive failed attempts within the tab; uniqueness checks guard applications, saved roles and reports.
- We retained serialized writes and avoided shared public caching because stale eligibility would weaken immediate moderation/deletion behavior. No private rows enter a shared cache.
- Sheets remains a full-table store; notifications and exports must scan authorized source collections. Report pagination limits response size, not read size. If real production p95 requests repeatedly exceed 3 seconds, lock-busy responses exceed 1%, or quotas/timeouts affect normal use, measure at representative concurrency before considering a database. Those are review triggers, not claimed current production statistics.

## Production scope

Production checks are read-only: health, public role feed, site HTTP response and published revision. No real account was created, no real test email sent, and no destructive production test run. Authenticated latency and true Google lock contention cannot be inferred from fixture measurements. See production timing JSON for available HTTP observations; failed network probes are recorded as failures, not latency results.
