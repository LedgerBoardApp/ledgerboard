# Diagram cloud storage

The web app and VS Code can save and reopen diagrams in OneDrive and Google Drive. The board's
three Markdown files are separate: cloud diagram operations never upload, replace, or change
them. Default diagram editing and autosave stay local; connecting, choosing a folder, saving,
and reopening are explicit actions. The public Pages app offers diagram opt-in but not board
cloud storage.

## OneDrive

The default permission is delegated `Files.ReadWrite.AppFolder`. The app folder normally appears
under `Apps` in OneDrive. Enter a folder path such as `Projects/Design`; **Use folder** verifies
an existing folder and **Create folder if missing** creates only missing segments. An empty path
selects the root. The optional **Access folders anywhere in my OneDrive** checkbox requests
`Files.ReadWrite` separately so that you can select your own OneDrive folders outside the app
folder. It does not request `Files.ReadWrite.All`, profile, email, or directory access.

For the browser, register a public Microsoft SPA application and enter its application (client)
ID in the diagram panel. Register the exact HTTPS origin and pathname as a redirect URI,
including `https://ledgerboard.app/` and `https://ledgerboard.app/diagram/` for the public app.
No client secret is used. VS Code uses its Microsoft authentication provider and supports a
public application ID through `ledgerBoard.oneDriveClientId` if an organization requires its
own registration. The default account mode supports personal and organizational accounts.

The version name contains a hash of the diagram ID, an independent version ID, an optional
parent ID, and a SHA-256 digest. New saves never replace an item. The app verifies the exact
name, stable revision and digest before reporting success or reopening a version. Ordinary
existing `.ledger.json` files can also be opened from the selected folder; their stable revision
and editable content are checked before opening an unsaved local copy. OneDrive Graph folder
and file operations use only the selected path; unrelated files are not opened or uploaded.

## Google Drive

The Google connector uses the non-sensitive `https://www.googleapis.com/auth/drive.file`
scope and Google's native picker. It cannot browse arbitrary Drive contents in the background.
**Choose Drive folder…** asks Google to select a folder in My Drive; new versions are visible
there, or in My Drive's root if no folder is selected. **Open existing Drive file…** lets you
select an existing `.ledger.json`. Versions are created under reserved IDs, never replaced.
Only the chosen diagram is sent; ticket links are removed from new versions. Reopening verifies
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
