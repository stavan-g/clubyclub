## Current v3 publication sequence

`Validate and publish Clubyclub` replaces the independent frontend-test and backend workflows. Pull requests run backend/deployment/recovery tests plus complete browser tests in light and dark. Main runs those same tests, updates or verifies the existing Apps Script deployment, checks health (`workspace_version: 3`) and public roles, then publishes only static public assets through the Pages artifact workflow. `revision.txt` confirms the exact frontend commit. Missing authorization or failed checks stop publication.

The first successful release switches Pages from branch publishing to workflow publishing through the Pages API. It changes no branch-protection/security rules. If GitHub denies that Pages setting update, the release fails at that step. The backend stays deployed and the previous frontend stays available; resolve the Pages source setting before publishing the new frontend. Existing v2 frontend clients remain compatible: `release` stays `workspace-v2.0` and the separate `workspace_version` advertises new capabilities. The new frontend requires version 3.

Backend-only rollout must precede the new frontend. Preserve the existing `/exec` URL, script owner, manifest and secrets. New sheets/headers are additive and initialized on demand. No real test email is sent by health checks. See [backup/recovery and rollback](backup-recovery.md) and [schema details](workspace-v3.md).

The historical setup instructions below describe how the existing Google authorization was established. Do not repeat setup when it is working. Manual workflow dispatch now runs the complete validated release; tooling-only or frontend-only main changes run a Google connection check instead of creating another backend version.

## Automatic Apps Script deployment

The `Deploy Apps Script` GitHub Actions workflow connects this repository to the existing Clubyclub Apps Script project. The project ID is in `apps-script.deploy.json`; the deployment ID comes from the live `/exec` URL in `config.js`. The authorized account email is supplied separately as a repository secret.

### One-time Google authorization

1. Sign in with the Google account that owns the existing deployment and enable the Google Apps Script API at <https://script.google.com/home/usersettings>.
2. Install Node.js 20 or later on your computer if needed. Run this in Terminal and complete Google's sign-in using that same account:

   ```bash
   npx --yes @google/clasp@3 login --user clubyclub --extra-scopes https://www.googleapis.com/auth/userinfo.email
   ```

3. Copy only the `clubyclub` authorization from the generated local credential file. On macOS, this command places it on the clipboard without printing it:

   ```bash
   node -e 'const fs=require("node:fs"),os=require("node:os");const c=JSON.parse(fs.readFileSync(os.homedir()+"/.clasprc.json","utf8"));if(!c.tokens?.clubyclub?.refresh_token)process.exit(1);process.stdout.write(JSON.stringify({tokens:{clubyclub:c.tokens.clubyclub}}));' | pbcopy
   ```

4. Open <https://github.com/stavan-g/clubyclub/settings/secrets/actions>. Choose **New repository secret**, name it `CLASPRC_JSON`, paste the clipboard contents, and save. Add a second secret named `APPS_SCRIPT_OWNER_EMAIL` with the email address of the account used for Google sign-in. Do not paste credentials into chat or commit them to the repository.
5. In **Actions → Deploy Apps Script → Run workflow**, choose `check`. This verifies the Google account, project, target backend file and existing deployment without changing code.
6. After `check` succeeds, run the workflow with `deploy` to publish the current repository backend. Subsequent backend or endpoint changes pushed to `main` deploy automatically. Updates limited to deployment tooling run a connection check. Changes to app.js, script.js, or backend regression tests run validation and a connection check without publishing a new Apps Script version.

Until both secrets are present, the workflow only validates code and reports that Google authorization is pending. If Google authorization is revoked or expires, repeat the login and replace the credential secret. New permissions used by future backend changes may require approval in the Apps Script editor.

### What the deployment changes

The workflow uses the credentials created by clasp to call Google's Apps Script API. It reads the existing project, identifies the single Clubyclub file containing `doPost`, and replaces that file with `google-apps-script.gs`. It preserves the remote filename, manifest, and other script files. If the editor contains changes that are not in the currently deployed version, it saves those contents as a backup version first.

Connection reads and authorization refreshes retry temporary network and HTTP 408/429/500/502/503/504 failures with bounded exponential backoff. Permission failures stop immediately. Writes are not replayed automatically. Errors identify the failed operation and HTTP status without logging credentials or raw Google responses. An HTTP 503 alone does not establish an authorization problem.

It then creates a version, updates the existing deployment, and verifies the version number. The live URL stays the same. The previous live version number is recorded in the workflow log, allowing rollback through **Deploy → Manage deployments**. Deployment does not send test emails, create test applications, or modify Sheet records. A connection check is not an end-to-end feature test.

Run the deployment tests locally with:

```bash
node --test scripts/backend.test.mjs scripts/deploy-apps-script.test.mjs
```

Official references: [Apps Script CLI and authorization](https://github.com/google/clasp), [Apps Script content API](https://developers.google.com/apps-script/api/reference/rest/v1/projects/updateContent), [deployment API](https://developers.google.com/apps-script/api/reference/rest/v1/projects.deployments/update), and [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets).


### Workspace v2 migration

The `workspace-v2.0` release appends account security and visibility columns automatically. It preserves existing account, role, application, and message records. Old sessions and verification codes must be replaced by signing in again. Candidate profiles with no visibility setting default to private until the candidate chooses discoverable and saves. No editor migration function or additional Google authorization scope is required.

The updated frontend expects the v2 backend. After deployment, verify the health response reports `workspace-v2.0` and check the public role feed before testing authenticated tools. A successful deployment check verifies publication, not delivery of a real verification email.
