# Workspace v3 implementation

This extends the existing GitHub Pages / Apps Script / Sheets service. No new hosting service, paid dependency, domain, analytics, notification email, or real test account is introduced.

## Notifications

Events are derived from Applications and Messages, so source writes cannot succeed while silently losing their notification. IDs are stable hashes of recipient + event. New application, shortlist, acceptance, rejection, withdrawal and message events are supported. Historical applications show their current recorded decision; an earlier shortlist cannot be reconstructed if it was never recorded. New transitions retain their own timestamps. NotificationReads stores recipient-specific receipts. Mark-all records the exact present event set; it never acknowledges later events. Marking notification read does not acknowledge message delivery. The browser acknowledges only IDs in a rendered, visible conversation page, and the backend verifies recipient and application. Notification links request the precise authorized application, even beyond the first dashboard page. Read state refreshes on navigation/focus (30-second throttle) and cross-tab changes, with manual refresh and no timer polling.

## Saved roles and discovery

SavedRoles associates bookmarks with an authenticated account; saving is a desired-state operation, not a toggle. Unsave keeps an inactive row for idempotent reuse. Pages contain 12 bookmarks. Only open listings can be newly saved. Unavailable roles expose only the title/club/category saved previously; they never expose current private content. Club deletion redacts even those historical labels. Applying always validates current availability.

Roles gain optional `Work arrangement` and `Hours per week`; legacy `Location` and `Commitment` are preserved and not parsed or guessed. Keyword, category, location, arrangement, maximum weekly hours and deadline filters are combined before pagination. Missing structured fields do not match a structured filter. Sort by creation time or nearest deadline, with undated listings last. URL parameters preserve all filters and page.

## Privacy

Export is an explicit field allowlist; no code, token, hash, operator configuration, unrelated row, or other participant profile snapshot is exported. Conversation metadata and the account's authored text are included. Other participant text is omitted from bulk export but remains accessible in the conversation.

Deletion requires the existing session plus a separately scoped 10-minute email code (five attempts), the shared code-request quota/cooldown, a literal DELETE, and a final UI confirmation. It clears account values, own bookmarks/receipts/blocks/interest-list records, listing content, own authored messages, and identifying shared application fields. Owned roles become closed tombstones. Shared application IDs/status/timestamps and the other participant's records remain readable, with messaging disabled to the deleted account. Reports lose authored details and details about a deleted subject. Minimal audit metadata remains. Unknown custom fields on wholly owned rows are cleared; operator-added identifying fields in shared/unknown tables need separate review.

Before erasure, Script Properties records `APP_DELETED_<SHA256(email)>` with a deletion time. Authorization checks this ledger, so a failed later Sheet write cannot leave a usable session. Accounts stay unavailable while deletion is pending. Run `resumeAccountDeletions()` in the owner editor to complete a failed deletion. It is repeatable. Do not delete the ledger when restoring a Sheet. A new account can be created with the address after completed erasure; its creation time must be newer than the marker. The ledger is pseudonymous, not anonymous. Provider history/backups and text other people wrote are outside the automated erasure guarantee.

## Moderation

`APP_OPERATOR_EMAILS` is an optional comma-separated Script Property. If absent, only the existing configured operations address is an operator. An explicitly empty value disables operator access. UI flags do not grant access. Operators sign in with the same email-code flow. No extra operator setup is needed for the existing operations owner.

Reports require an accessible open role or a message belonging to the reporter. One report per account/target, five new reports per rolling 24 hours. No report-count punishment. The restricted interface shows target content, reason, details and decisions without distributing it to ordinary accounts. Actions: record review, hide/restore role, restrict/unrestrict account. Restriction stops profile/type changes, publishing/editing, application/decision writes and messages; export, deletion, sign-in and authorized history stay available. Hidden listings and listings owned by restricted/deleting accounts disappear immediately from discovery, matching and new applications. Restriction reversal does not reopen an explicitly closed or expired role.

The audit writes a Pending action before applying it. Retrying the identical request ID completes any interrupted action and marks it Applied. This is an audit/recovery journal, not a database transaction. A failed request may already have applied a restriction; refresh before choosing a different decision. Operators cannot change operator privileges through reports.

Blocks apply across all conversations between two participants, in both directions. Only the blocker can remove their block. Existing conversations remain readable. Blocks do not affect public listings, applications, or external contact.

## Schema and operational limits

Added sheets: `NotificationReads`, `SavedRoles`, `Reports`, `Blocks`, `ModerationAudit`.

Additive columns: Accounts deletion state/code/expiry/attempts and restriction; Roles structured arrangement/hours, moderation and request ID; Applications decision timestamps and request ID; Messages request ID. The reserved Notifications read through column is unused; exact receipts are authoritative. No migration removes custom columns, Source, formulas or records. Duplicate nonblank headers fail before edits. Legacy roles without IDs get IDs under the existing lock. All data access matches headers by name.

Writes remain serialized with the existing script lock because Sheets lacks transactional unique constraints. Contention returns a retryable message without entering the handler. New row writes use one setValues operation; updates batch adjacent changed fields and preserve unrelated formulas. Request-local row/header/role/availability caches never cross users or executions. Public shared caching is deliberately deferred: the added moderation/deletion controls need immediate eligibility checks, while measurements show larger gains from removing redundant request reads. See performance results for limits and evidence.

Browser writes use stable in-memory request IDs across failed attempts; success removes the key. Reloading loses the retry key, so after an ambiguous timeout refresh the application/conversation before resubmitting. Application uniqueness, save desired-state operations and report target uniqueness provide additional duplicate protection. There is no automatic write retry.
