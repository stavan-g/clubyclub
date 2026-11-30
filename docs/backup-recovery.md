# Private backups and recovery

These tools run only from the existing owner's Apps Script editor. They are not HTTP endpoints. Do not commit/export real Sheets data, emails, application notes, messages, credential files, or backups to this public repository.

## Backup and retention

1. Use the operations account. Run `createBackendBackup()` before a backend change that modifies data, and before recovery. It copies the bound spreadsheet and clears authentication values in the copy. The live Sheet is unchanged. The copy preserves additional columns and formulas.
2. Open the returned private URL. Verify Sharing is Restricted and only the operations owner has access. Do not move it into a shared folder or enable link sharing. If an inherited workspace policy grants broader access, stop and correct it before using the backup.
3. Keep at most 30 days of copies, with one copy immediately before a migration. Review and remove older copies weekly, including trash according to available provider controls. This is an operator procedure, not an installed timer or a guarantee of provider erasure. Record backup date, purpose, owner, backend version and frontend commit in a private operations record.
4. Keep the Script Properties deletion ledger in the original project. A spreadsheet copy is not a backup of this ledger. Do not overwrite it from old configuration. Protect any separate configuration backup as an operator secret; it must contain the newest deletion markers. If the authoritative ledger is lost, stop recovery until deletion requests can be reconciled.

## Dry run and isolated recovery

1. Set the Script Property `APP_RECOVERY_SOURCE_ID` to the private backup's spreadsheet ID. It must differ from the live Sheet ID.
2. Run `validateBackendRecovery()`. It reads the backup and current deletion ledger without writing any table. Duplicate headers/IDs, missing account/role structures, orphan applications/messages, and unknown tables stop recovery. Review unknown/custom tables separately for identifying data; do not drop them just to pass validation.
3. Run `prepareBackendRecovery()`. It repeats validation against the current ledger and creates a NEW review spreadsheet. All sessions, login codes, and deletion codes are removed. Accounts deleted since the backup and their linked content are redacted. The live spreadsheet is unchanged. Existing formulas and extra columns are preserved; inspect formula references and external data connections in the copy before use.
4. Test a copy with a separate disposable Apps Script project, fixture addresses, and mail disabled. Verify roles, application references, anonymous historical conversations, saved roles, and absence of old session access. Never run destructive tests on real accounts.

## Production cutover

Recovery is deliberately not an unattended replacement. A backup is a point-in-time record and can lose newer applications/messages, decisions, blocks, restrictions and reports. Compare the candidate with the newest live copy and reconcile those changes privately. Account deletion and session revocation are enforced by the automated sanitizer, but other post-backup changes require operator reconciliation.

Pause writes during the final reconciliation using Script Property `APP_MAINTENANCE=yes`. Run validation/preparation again while writes are paused, preserve the original deletion ledger, and use the latest sanitized candidate. After reviewing column formulas and relationships, an operator can replace the original bound Sheet's table contents with the reviewed tables. Preserve sheet names and script binding. Do not point the live site to an unrelated backup project or copy old account authentication columns. Keep maintenance on until session fields are blank, deletion markers have been applied, and post-backup restrictions/blocks/decisions are reconciled. Test read-only health/public roles after removing maintenance. All users must sign in again.

A failed preparation never reports success or changes the live tables. An incomplete new review file can be removed after inspection. If a cutover must be reversed, sanitize and reconcile the pre-cutover copy in the same way; never simply restore old sessions.

## Deployment rollback

Record the previous Apps Script version in the deployment log. For a functional regression, select that version in Deploy > Manage deployments, keeping the same `/exec` ID. A pre-v3 backend does not honor deletion/restriction controls: leave maintenance enabled and roll forward a fix, or prepare an older-compatible sanitized dataset and review its privacy implications before reverting. Never revert the backend past a security control while leaving active v3 data and sessions.

Revert the frontend commit through Git and the test-gated publication workflow. Do not restore a historical data backup merely to undo a frontend change. Additive columns are safe to leave in place.
