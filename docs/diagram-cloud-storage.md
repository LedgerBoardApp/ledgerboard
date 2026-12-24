# Diagram cloud storage

The web app and VS Code can save and reopen diagrams in OneDrive, Google Drive and GitHub. The board's
three Markdown files are separate: cloud diagram operations never upload, replace, or change
them. Default diagram editing and autosave stay local; connecting, choosing a folder, saving,
and reopening are explicit actions. The public Pages app also offers explicit board copies to
OneDrive and GitHub; it does not enable automatic board cloud synchronization.

## Board copies in the public web app

Choose **Cloud storage…** on Home or beside a board, then **Open from** or **Save to** OneDrive
or GitHub. The connector asks for your own account and a folder. A board copy contains exactly
`BOARD.md`, `KANBAN-CONFIG.md` and `KANBAN-HISTORY.md`; unrelated files are ignored. Opening a
cloud board creates a local copy in the current tab. Local edits remain local until you explicitly
save another cloud copy. Saving to an existing board asks before replacement.

GitHub saves all three files in a single commit and refuses a stale branch update. OneDrive uses
conditional writes for each file; if an upload stops partway, the UI reports the persisted files
and does not claim a complete save. The board's local folder and diagram cloud operations remain
separate. The legacy automatic board connectors are still disabled on public Pages.

## GitHub

Choose **Open from GitHub…** on the Diagrams home screen, or **More actions → Save to GitHub…**
with a diagram open. Connect with your own GitHub account, then select an installed repository,
branch and folder. Only `.ledgerdraw` and `.ledger.json` files are shown; opening a file creates
an unsaved local copy. Saving to an existing filename asks before replacement; GitHub retains
the previous content in commit history. GitHub copies keep the diagram's ticket IDs, never ticket
titles or board content. Local editing and autosave remain separate; diagram actions never upload board Markdown. The explicit
board-copy action described above is separate and requires its own selection.

The public registration is [LedgerBoard Diagrams](https://github.com/apps/ledgerboard-diagrams),
owned by `LedgerBoardApp`. Its only requested repository permission is **Contents: Read and
write**; users can install it on selected repositories, and their own GitHub access still limits
what the app can do. No webhook, organization permissions or account-wide repository access is
required. The app is public so users can install it on their own accounts or organizations.

The browser and VS Code use `https://api.ledgerboard.app/github`. The broker keeps GitHub access
and refresh tokens on the server and never returns them to the browser. It uses a separate
session key for each connection, PKCE, origin checks and expiring sessions. The public GitHub
client ID is `Iv23li8uvqIhLuNYvYJ6`; it is safe to ship. The **client secret** is private and
must be stored only in the broker host, never in GitHub repository secrets, source, or the VSIX.
The broker does not require a private key for user authorization; GitHub separately requires a
key pair before the registration can be installed. Keep that private key outside the repository;
it is not needed by this broker.

For production, deploy `wrangler.github.jsonc` to Cloudflare Workers. The Worker routes
`api.ledgerboard.app/github/*`; if the hostname has no DNS record yet, add a proxied DNS record
for `api` in the `ledgerboard.app` zone (Cloudflare can use a reserved address for a Worker
route), then deploy. The Worker and SQLite-backed Durable Objects are separate from Google
Drive; they do not change the Google broker. Configure `LEDGERBOARD_GITHUB_CLIENT_SECRET` as a
**Secret** in the Worker. The client ID and exact callback URL are public configuration in
`wrangler.github.jsonc`. The GitHub App callback is
`https://api.ledgerboard.app/github/callback`. Set a Cloudflare spending alert if desired;
Worker and Durable Object usage are subject to the account plan.

To set the private value without putting it in source control, run
`npx wrangler secret put LEDGERBOARD_GITHUB_CLIENT_SECRET --config wrangler.github.jsonc`
and paste it only into the hidden prompt, or use **Worker → Settings → Variables and Secrets**
in the Cloudflare dashboard.

For a local broker, run `npm run broker:github` with `LEDGERBOARD_GITHUB_CLIENT_ID`,
`LEDGERBOARD_GITHUB_CLIENT_SECRET` and `LEDGERBOARD_GITHUB_REDIRECT_URI`. The production
callback must still be registered in GitHub; local tests use a fake provider and do not need
credentials. The default local port is `8788`. For a live loopback test, register
`http://127.0.0.1:8788/github/callback` and set that value in the broker; VS Code can point
`ledgerBoard.githubBrokerUrl` at `http://127.0.0.1:8788/github`. The public web app only uses
the fixed LedgerBoard HTTPS broker origin.

## OneDrive

The default permission is delegated `Files.ReadWrite.AppFolder`. The app folder normally appears
under `Apps` in OneDrive. In the web app, **Open from OneDrive…** and **Save to OneDrive…**
open a folder browser and ask for `Files.ReadWrite` to reach folders in the user's own OneDrive.
Use the folder buttons or the breadcrumbs to navigate, then **Use this folder**; **Save to
OneDrive…** can save there in the same flow. The **Version history** panel also offers **Choose a
folder in my OneDrive…**. You can still enter a path such as `Projects/Design`; **Use folder**
verifies an existing folder and **Create folder if missing** creates only missing segments.
An empty path selects the root. The general **Connect to OneDrive** action defaults to the app
folder; the optional checkbox requests access to other folders separately. The connector does
not request `Files.ReadWrite.All`, profile, email, or directory access.

The public browser uses the LedgerBoard Microsoft SPA registration; visitors sign in with their
own account and never enter an application ID or create their own registration. The application
ID is public, not a secret. For the registration, configure the exact HTTPS origin and pathname
as redirect URIs, including `https://ledgerboard.app/` and `https://ledgerboard.app/diagram/`.
No client secret is used. VS Code uses its Microsoft authentication provider and supports a
public application ID through `ledgerBoard.oneDriveClientId` if an organization requires its own
registration. The default account mode supports personal and organizational accounts.

The version name contains a hash of the diagram ID, an independent version ID, an optional
parent ID, and a SHA-256 digest. New saves never replace an item. The app verifies the exact
name, stable revision and digest before reporting success or reopening a version. Ordinary
existing `.ledgerdraw` and `.ledger.json` files can also be opened from the selected folder; their
stable revision and editable content are checked before opening an unsaved local copy. The cloud
folder browser lists folder names; it does not open unrelated files. Local folder selection
remains separate and is not a OneDrive picker.

## Google Drive

The Google connector uses the non-sensitive `https://www.googleapis.com/auth/drive.file`
scope and Google's native picker. It cannot browse arbitrary Drive contents in the background.
**Choose Drive folder…** asks Google to select a folder in My Drive; new versions are visible
there, or in My Drive's root if no folder is selected. **Open existing Drive file…** lets you
select an existing `.ledger.json`. Versions are created under reserved IDs, never replaced.
Only the chosen diagram is sent; its ticket IDs stay in new versions, but ticket titles and board
content are never sent. Reopening verifies
the file identity, revision and digest. Sibling versions can be compared without modifying the
local diagram.

## Version file formats

A version is named and typed by the format of the diagram it holds. A current diagram is saved as a
`.ledgerdraw` file (`application/vnd.ledgerboard.drawing` in Google Drive); a diagram in the older
format is saved as a `.ledger.json` file (`application/json`). OneDrive version names end with the
same extension. A version whose name, type and content disagree is refused when it is verified, so
a download always opens as what it is. See [the `.ledgerdraw` format](diagrams/format.md).

Google OAuth secrets are owned only by the separately deployed LedgerBoard broker. The public
browser uses `https://api.ledgerboard.app/google-drive`; VS Code can use a trusted HTTPS broker
through `ledgerBoard.googleDriveBrokerUrl`. The broker is dependency-free and can be run with:

```shell
npm run broker:google-drive
```

Configure `LEDGERBOARD_GOOGLE_CLIENT_ID`, `LEDGERBOARD_GOOGLE_CLIENT_SECRET`,
`LEDGERBOARD_GOOGLE_REDIRECT_URI` (the fixed `/google-drive/callback` path), and optionally
`LEDGERBOARD_GOOGLE_ORIGINS`, `PORT`, and `HOST`. The default allowed browser origin is
`https://ledgerboard.app`. The Google OAuth client must register the exact broker callback URI.
Enable the Drive API and configure the `drive.file` scope; the native picker is triggered by
Google's authorization URL, so no external picker script or API key is needed. The broker
accepts only the reviewed `drive.file` and separate board `drive.appdata` scopes, never a
combined or broad `drive` scope. It requests short-lived online tokens, not refresh tokens.

The browser and VS Code send a fresh session key in `X-LedgerBoard-Session-Key`; the broker
stores only its hash. `POST /sessions` creates a PKCE authorization session; the callback keeps
the code and selected IDs on the broker; `POST /sessions/{id}/token` polls for completion; and
`POST /sessions/{id}/revoke` revokes the grant. Browser requests are origin-checked. The broker
keeps state only in process memory; restart or expiry requires reconnect. It does not log board
data, tokens, codes, or client secrets. Reverse-proxy TLS, quota protection, retention and
incident response are deployment responsibilities; no credential is committed to this repo.

## Recovery and privacy

If a Google create acknowledgement is lost, **Check pending version** verifies the reserved ID
without writing. **Retry same version** rechecks first and can retry only the captured snapshot
with the same ID. If a OneDrive upload acknowledgement is lost, **Check interrupted save** reads
the exact immutable name and digest; it never replays the upload. Recovery is bound to the
original account and folder in the current host session. Reconnect and list again after closing
the host. Offline failures preserve the local diagram and never report Saved.

Disconnect clears local access and does not delete provider files. Google also tries to revoke
its broker grant; an offline revocation remains retryable. OneDrive tokens stay in current-tab
memory in the browser; VS Code manages Microsoft sessions through its authentication provider.
No cloud metadata or token is added to diagram JSON, Markdown, history, analytics, or ZIPs.
Provider content is not cached by the web service worker.

Controlled live smoke tests are opt-in and never use a real board. Set
`LEDGERBOARD_ONEDRIVE_DIAGRAM_E2E=1` and `LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN` for a
synthetic OneDrive tenant; set `LEDGERBOARD_GOOGLE_DRIVE_DIAGRAM_E2E=1` and
`LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN` for a synthetic Google account. The tests write only
synthetic `.ledger.json` versions, verify reopening, and never delete provider data. Normal CI
uses deterministic provider fakes and does not claim these live checks passed.
