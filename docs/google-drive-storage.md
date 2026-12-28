# Google Drive setup

Google Drive stays hidden until somebody runs and configures its sign-in server. The public Pages
build strips both the board connector and the separate diagram controls; configuring a broker does
not show them there. VS Code offers the separate diagram connector only when a reviewed broker
address is configured. Default editing and autosave do not need it.

The Google Drive board connector is an opt-in browser connector for one LedgerBoard
`BOARD.md` / `KANBAN-CONFIG.md` / `KANBAN-HISTORY.md` bundle. Existing local-folder, ZIP, VS
Code, and OneDrive workflows remain available and unchanged. The connector stays unavailable
unless a separately reviewed token broker is configured.

The hosted Pages build strips this connector and all of its network code. A separately reviewed
non-Pages or self-contained artifact enables the connector only after explicit user consent.

## Separate diagram copies

The diagram connector uses `https://www.googleapis.com/auth/drive.file` and Google's native
picker; it does not share the board's hidden `drive.appdata` grant. It cannot browse arbitrary
Drive contents in the background. **Choose Drive folder…** asks Google to select a folder in My
Drive; new copies are visible there or at the My Drive root when no folder is selected.
**Open existing Drive file…** selects an existing `.ledger.json`. Copies are created under reserved
IDs and never replace earlier ones. Only the chosen diagram is sent; ticket IDs stay, but ticket
titles and board content are not sent. Reopening verifies the file identity, revision and digest.
Sibling copies can be compared without modifying the local diagram.

An editable diagram is a `.ledgerdraw` file (`application/vnd.ledgerboard.drawing`); an older
diagram is a `.ledger.json` file (`application/json`). A copy whose name, type and content
disagree is refused when verified.

If a create acknowledgement is lost, **Check pending version** verifies the reserved ID without
writing. **Retry same version** rechecks first and can retry only the captured snapshot with the
same ID. It never falls back to another ID or overwrites anything. Disconnect clears local access
and tries to revoke the broker grant without deleting provider files; an offline revocation remains
retryable.

An enabled browser build uses `https://api.ledgerboard.app/google-drive`; VS Code can use a trusted
HTTPS broker through `ledgerBoard.googleDriveBrokerUrl`. The broker is dependency-free:

```shell
npm run broker:google-drive
```

Configure `LEDGERBOARD_GOOGLE_CLIENT_ID`, `LEDGERBOARD_GOOGLE_CLIENT_SECRET`,
`LEDGERBOARD_GOOGLE_REDIRECT_URI` (the fixed `/google-drive/callback` path), and optionally
`LEDGERBOARD_GOOGLE_ORIGINS`, `PORT` and `HOST`. The default allowed browser origin is
`https://ledgerboard.app`. Register the exact broker callback URI in Google, enable the Drive API
and configure `drive.file`. The native picker is triggered by Google's authorization URL; no
external picker script or API key is needed. The broker accepts only `drive.file` and the
separate board `drive.appdata` scope, never a combined or broad `drive` scope. It requests
short-lived online tokens, not refresh tokens.

The browser and VS Code send a fresh session key in `X-LedgerBoard-Session-Key`; the broker
stores only its hash. `POST /sessions` creates a PKCE authorization session; the callback keeps
the code and selected IDs on the broker; `POST /sessions/{id}/token` polls for completion; and
`POST /sessions/{id}/revoke` revokes the grant. Browser requests are origin-checked. The broker
keeps state in process memory; restart or expiry requires reconnect. It does not log board data,
tokens, codes or client secrets. Reverse-proxy TLS, quotas, retention and incident response are
deployment responsibilities; no credential is committed to this repository.

Controlled live smoke tests are opt-in and never use a real board. Set
`LEDGERBOARD_GOOGLE_DRIVE_DIAGRAM_E2E=1` and `LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN` for a
synthetic Google account. They write only synthetic `.ledger.json` copies, verify reopening and
never delete provider data. Normal CI uses deterministic provider fakes.

## Least-privilege storage

The connector uses the non-sensitive Google Drive scope:

```text
https://www.googleapis.com/auth/drive.appdata
```

The scope limits Drive API access to the application's hidden `appDataFolder`. It does not grant
visibility into arbitrary Drive folders, cannot be shared with another Drive user, and cannot
discover unrelated files. A future board workflow for visible files must use `drive.file` with
Google Picker and a separate review; it must not expand this connector to the broad `drive` scope.

The app-data folder contains exactly the three canonical LedgerBoard filenames. Item IDs, Drive
versions, head revision IDs, modified times, upload URLs, account metadata, and broker session IDs
remain adapter state. They are never serialized into Markdown, history events, analytics, exports,
or parsed domain objects.

## OAuth and credential ownership

Google's secure web code model for confidential credentials requires a backend/token mediator.
This static repository does not ship one and does not contain a Google client secret.

The connector defines this reviewed boundary:

1. The browser asks the configured HTTPS LedgerBoard broker to create a Google authorization
   session for `drive.appdata`.
2. The browser opens Google's account chooser/consent page.
3. The broker hosts the OAuth redirect, validates state, exchanges the authorization code, and
   owns any long-lived refresh token.
4. The broker posts a short-lived access token to this browser tab only after session validation.
5. LedgerBoard keeps that access token in current-tab memory, makes Drive requests, and never
   persists it to the model, IndexedDB, localStorage, service-worker cache, logs, or Markdown.
6. Disconnect revokes the broker session when possible and then discards all local connector state.

This build accepts only the reviewed `https://api.ledgerboard.app/google-drive` broker origin.
Deployment of that service, OAuth client registration, redirect allowlist, consent copy,
secret/token storage, revocation, rate limits, incident handling, and data retention require a
separate protected-service review before public production use. A non-production test can inject
a synthetic broker or adapter without committing credentials.

The reviewed browser-to-broker contract is intentionally narrow:

| Request | Browser payload | Successful broker response |
| --- | --- | --- |
| `POST /sessions` | `{ scope: "https://www.googleapis.com/auth/drive.appdata", redirectOrigin: "https://ledgerboard.app" }` | `{ authorizationUrl, sessionId, state }` |
| `POST /sessions/{sessionId}/token` | `{}` | `{ accessToken, expiresIn }` |
| `POST /sessions/{sessionId}/revoke` | `{}` | An acknowledged revocation response |

The broker's callback page must carry the server-validated opener origin, session ID, state, and
optional error into its URL. It posts those values back to the exact canonical
`https://ledgerboard.app` opener; the browser never inspects a cross-origin opener location. The
browser starts tracking a returned session ID before opening the popup, so a cancelled, blocked,
or failed authorization can revoke it. Starting a replacement session revokes the prior one
first.

## Save and revision model

Google Drive v3 exposes file `version`, `headRevisionId`, and modification metadata for an
app-data file. Those fields support change detection, but the Drive API reference does not
document an `If-Match`/`412` conditional replacement boundary for a resumable upload. The
connector therefore treats Drive revisions as observations, not as a compare-and-write
guarantee. LedgerBoard reports:

| Capability | Google Drive connector |
| --- | --- |
| Revisions | Yes, per-file version and head revision metadata |
| Conditional write | **No** |
| Reviewed replacement | Blocked; export instead |
| Multi-file transaction | **No** |
| Live external-change detection | No |
| Offline queue | No |
| Durable token connection | No; the broker must authorize/reconnect |
| Export | Yes, complete local ZIP |
| Deletion | No; revoke/disconnect never deletes provider content |

Every attempted save uses the shared explicit review workflow:

1. validate the complete intended bundle;
2. read all three current sources and Drive revisions;
3. compare all three with the complete base, not only changed files;
4. show original, current, and intended data for explicit approval;
5. reread the complete provider state immediately before publication;
6. report a stale conflict if the reviewed revisions changed; and
7. otherwise reject the replacement as unsafe without starting a Drive upload.

LedgerBoard does not initiate `PATCH`, `PUT`, or resumable-upload requests for an existing
app-data file. The explicit review and final reread preserve user intent and detect known changes,
but they cannot make an unconditional Drive write safe. Pending local changes remain available
for ZIP or recovery export, and the UI never reports Saved for a blocked replacement.

## Request and retry behavior

Creation uses a bounded Drive multipart request only for a missing file in the app-data folder.
Replacement requests cannot start, including when the current revision still matches the review.

`401` requires reconnect. For `403`, Drive's response reason distinguishes retryable
`rateLimitExceeded`/`userRateLimitExceeded`, quota exhaustion, and access or policy denial.
`404` identifies a missing app-data file. Known `409`/`412` responses map to revision mismatch.
`429` and temporary `5xx` responses use bounded backoff; both numeric and HTTP-date
`Retry-After` values are capped.

## Creation and recovery

An empty app-data folder can be initialized with all three files. If a previous creation stopped,
the adapter accepts only an exact prefix of the deterministic initial bundle:

```text
BOARD.md
BOARD.md + KANBAN-CONFIG.md
all three files
```

Every existing file is read and compared byte-for-byte with the intended initial source before
creating the missing suffix. A differing file, duplicate item, non-prefix state, or ambiguous last
write is rejected for comparison; it is never silently adopted or overwritten. This permits a
known non-committed failure to resume without mixing two unknown creations.

## Data, retention, and disconnect

The connector sends board Markdown to Google Drive only after explicit consent/connect. The
Google app-data folder is hidden from the Drive UI, is owned by the registered app, and cannot be
shared. Users can delete it or disconnect the app through their Google account controls.

**Disconnect Google Drive** revokes the broker session when possible and clears the current-tab
adapter, token, and pending connection state. It does not delete the provider's files. A local ZIP
export is the deliberate offline copy and remains the user's responsibility. Recovery JSON
preserves reviewed Markdown, history events, and repair evidence, but strips Drive versions, head
revision IDs, modification times, item IDs, upload URLs, broker sessions, and tokens.

## Production prerequisites

This connector intentionally does not include:

- a deployed LedgerBoard token broker;
- a Google Cloud client configuration;
- client secrets or refresh tokens;
- a production OAuth consent verification result;
- a real tenant board; or
- provider-side audit/retention operations.

A production connector needs a separately reviewed backend, HTTPS origin policy, least-privilege
consent, state/PKCE/CSRF validation, protected refresh-token storage, revocation, quota/rate-limit
handling, incident response, regional/privacy decisions, and synthetic end-to-end evidence.

Official references:

- [Store application-specific data](https://developers.google.com/workspace/drive/api/guides/appdata)
- [Choose Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Upload file data](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
- [Drive files.update](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update)
- [Google OAuth web code model](https://developers.google.com/identity/oauth2/web/guides/use-code-model)
