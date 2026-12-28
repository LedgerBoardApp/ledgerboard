# LedgerBoard web privacy and trust boundary

- **On your device:** Your board and diagrams stay here. A folder you choose stays on your computer.
- **OneDrive or GitHub:** Only project files you choose to keep there go to that service, and only
  after you choose it. GitHub Pages receives ordinary web requests to deliver the site, not your
  project contents.
- **Never collected:** LedgerBoard collects no telemetry or product analytics.
- **Disconnect:** Open the project menu and choose **Sign out of OneDrive** or **Sign out of
  GitHub**. It does not delete the cloud copy. For a folder, choose **Forget this folder**; it does
  not delete your files.

The host-neutral storage boundary and credential ownership for VS Code, browser folders, browser
projects, and future providers are documented in [Storage adapters](storage-adapters.md).

## Local mode

The LedgerBoard web application has two distinct pieces of data flow:

1. GitHub Pages delivers the static application shell over HTTPS. GitHub receives ordinary HTTP
   request metadata for that delivery, such as the source IP address, requested URL, user agent,
   and timing information. The hosting response is outside LedgerBoard's application controls.
2. After the application shell loads, local mode makes no application network requests. It does
   not upload `BOARD.md`, `KANBAN-CONFIG.md`, `KANBAN-HISTORY.md`, folder names, ticket content,
   people, analytics, or permission state. It does not collect telemetry or use product analytics.

The production Pages document permits only reviewed Microsoft identity/Graph origins, the reviewed
API origin, and the LedgerBoard broker for explicit GitHub project actions. The optional cloud
connector is not offered on public Pages. GitHub uses the reviewed broker origin; GitHub user tokens stay on that
broker, never in browser storage. No request is made until the user chooses to connect, select a
folder, save, or reopen. Public Pages offers whole-project storage in OneDrive and GitHub;
legacy automatic board cloud connectors remain disabled. The `media/index.html`
artifact has the same reviewed origin allowlist.
Scripts, styles, and the icon remain bundled in their self-contained documents or use data URLs.
A connector, sync service, hosted API, or analytics service is not a small exception to local mode:
it requires a separately reviewed mode, origin, scope, credential boundary, disclosure, and user
decision.

## Selected-folder permission

The File System Access API asks the user to select and approve a directory. That grant covers
the selected directory, including files and subdirectories the user has permission to inspect
through it. It is not limited to the three LedgerBoard filenames merely because LedgerBoard
reads the board files and the project's `diagrams/` tree, including shapes and links.

Use a dedicated folder for each board. Do not select a home directory, a broad documents folder,
or a repository root that contains unrelated private material. LedgerBoard validates all three
required files and their cross-file state before loading or saving, then rechecks the base source
before each write. Validation is not a security sandbox; the browser permission is the sandbox.

Remembering a directory handle is only a convenience. A persisted handle is not a durable
permission grant and must be rechecked before use. Browser revocation, expiration, a moved or
deleted folder, private browsing, browser data deletion, and unsupported APIs can require the user
to select the folder again. Permission requests must start from a user gesture, and failures must
produce an explicit reselect, retry, or disconnect state.

Disconnecting a remembered folder removes only LedgerBoard's stored handle and permission
reference. It never deletes, moves, or clears the user's Markdown files. A later cloud/storage
adapter can delete its own cached metadata only through the same explicit disconnect action and
must not imply that deleting a browser reference deletes the provider's copy.

## Content rendering

Board titles, ticket text, descriptions, labels, people, history, configuration values, and
validation messages are untrusted strings. Runtime rendering uses text nodes and element
properties rather than HTML parsing. URLs, attributes, and markup supplied by board files are
data, not instructions.

The Pages shell and the VS Code webview retain the strict Content Security Policy. In particular:

- `default-src 'none'` denies unreviewed resource classes;
- `connect-src` permits only the exact reviewed Microsoft, Google API and broker origins; local
  mode makes no request to them; personal OneDrive file contents may use the exact
  `https://my.microsoftpersonalcontent.com` origin;
- `script-src` permits only the reviewed nonce-bearing inline script;
- `style-src` permits only the reviewed nonce-bearing inline style;
- `object-src 'none'` and `form-action 'none'` block plugin and form exfiltration paths;
- `img-src data:` permits bundled data images but not remote images.

Tests reject remote application assets, unreviewed network clients, HTML-string assignment, and
injection-shaped board content that executes. Webview tests also assert that local diagram
editing makes no provider request.

## Application shell and browser storage

The Pages app shell, service worker, manifest, icons, and future cached update metadata are a
separate storage boundary from board contents. Application-shell caching can preserve the
LedgerBoard UI for offline relaunch, but it must never cache directory contents, file reads,
Markdown sources, parsed boards, analytics exports, people, or ticket text.

If a browser can serialize `FileSystemDirectoryHandle`, the app stores that handle in IndexedDB
for reconnection. When a field question is still open, a separate record keeps only the values
in both places and that field's original value; it is removed when the question is answered.
A subsequent visit queries read/write permission without prompting and automatically loads and
validates the current on-disk bundle when access is still granted. Direct landing-page and sample
entry, including reload, defer the file reads; the previous board can still be opened explicitly
from Home. If access needs review, the page asks you to open the project again; pressing its
button requests permission for the saved handle, and startup never requests it. A canceled picker or invalid
bundle leaves the remembered selection intact. Only a successfully opened folder replaces it.
**Forget this folder** forgets that folder handle and clears the in-memory reference; it
does not delete or modify files in the selected folder. Browser site-data removal and permission
revocation are additional supported removal paths.

New projects have a separate working copy in this browser's IndexedDB. It includes the board,
history, settings, diagrams, shape packs, and their links, plus a project name, selected place,
and file revisions used to avoid overwriting another computer's changes. The copy is local data,
not part of the application-shell cache. It is kept for **Continue** after a tab closes; if the
browser refuses persistent storage, the app keeps it in memory only and says it will be gone when
the tab closes. The last changes before a tab closes are kept in this browser until they are in
the working copy. Choosing OneDrive sends only project files to the chosen folder, not the entire
device. Microsoft tokens stay in the current tab's memory, never in the working copy, and are
refreshed there while the tab is open. The OneDrive project folder ID is kept in this browser to
find a renamed folder; file revisions are kept to detect conflicts. No account name or per-file
provider ID is stored.
Choosing GitHub sends only the selected repository folder's project files to the reviewed
LedgerBoard broker. The broker keeps GitHub access and renewal tokens on the server; only a
random session key is kept in the current tab's session storage, never a token or project
contents. GitHub is contacted only after the user chooses it. Repository paths are listed to
find projects; no file contents outside the chosen project folder are read or written. The
GitHub App is limited to selected repositories and their contents.
Removing a project from this device does not delete its OneDrive or GitHub copy. Safari may remove
browser-only projects if you do not return for a week; an installed app does not show that warning.

Official Azure, AWS and Google Cloud icon sets added from a vendor ZIP or folder are stored in
IndexedDB on this device only, separately from project files. They are not uploaded; a project
receives only icons used in its drawings. Remove a set under **Shapes and icons** without changing
drawings. If the browser cannot keep a set, it remains available only for the current visit.
The **Use official icons** choice for new cloud diagrams is remembered in this browser's local storage.

Opening a ZIP copy or selected project files creates a separate working copy in this browser.
Validation happens before it is stored. The copy includes only the board files and managed
diagram files; unrelated archive contents are not read or stored. The original files are not
changed or watched, and no upload is made. Downloading a ZIP copy is a local download. If the
browser refuses IndexedDB, the copy stays in memory and the app says it will be gone when the
tab closes. Archive bytes and project contents never enter the application-shell cache.

The Pages service worker uses a cache name tied to the deployed commit and caches only the index
documents for Home, Studio and `/about/`, the 404 page, the web manifest, and the two product
icons. The directory addresses use those index entries; the public picture for shared links is
not cached by the worker. The apple-touch icon embeds the same 192px PNG bytes in each shell so route changes
never mutate an external image URL under `img-src data:`; the real icon files remain available to
the manifest and service worker. The worker does not cache arbitrary requests. An update removes
the retired `/draw/` page from the cache of an earlier release. Its old offline address opens the
board shell for that earlier copy; the live address no longer exists. When a replacement shell is
ready, each tab shows a non-blocking **Update available** notice naming the incoming build when its
worker reports one, with **Later** and **Reload to update** when work is safe; **About LedgerBoard**
keeps the deferred update available. The worker activates only after the user opts in from a tab
with no pending work: if a board needs saving, the action waits for a confirmed save, including
edits made while it runs. A browser project that could not be
persisted must be downloaded before reload. A failed or declined save, an open edit, or a save that needs
review keeps the current board open and the update waiting. Activation in one tab never reloads
another tab; other tabs are told to reload when their own work is safe. Activation removes only
older LedgerBoard application-shell caches and never replaces or deletes board files. To confirm
which build loaded after an update reload, the tab keeps only the expected build identity
(channel, version, and revision) in sessionStorage until the next load; it contains no board
data. Pending in-memory edits remain under the same save and stale-base checks as the
non-installed app.

## Connectors and future hosted services

Remote connectors, cloud synchronization, and hosted APIs are outside the local trust boundary.
They must:

- use an explicit opt-in mode and visibly separate permission screen;
- use a separate reviewed origin, ideally under an API/sync subdomain rather than the local app
  origin;
- never receive a File System Access API handle, browser permission grant, or selected-folder
  credential from the local app origin;
- apply least-privilege provider scopes, per-connector revocation, and clear upload/download
  disclosures;
- preserve local-mode operation after disconnection; and
- receive their own threat model, CSP, credential handling, retention policy, and incident
  response before publication.

The OneDrive project connector is documented in [OneDrive storage](onedrive-storage.md). Its
default is the narrow app-folder scope, with a separate consent for a folder elsewhere in the
user's OneDrive. Access and refresh tokens stay in the current tab's memory only.
The [cloud connector setup](google-drive-storage.md) is not offered on public Pages. VS Code
offers it only when a reviewed broker address is explicitly configured. Its client secrets and
refresh tokens remain outside the static app.
A compromised connector must not silently inherit the local app's origin privileges. Credentials
belong in the connector's own controlled flow and must not be copied into repository files,
service-worker caches, Markdown files, or analytics exports.

## Release and supply-chain boundary

Pages deployment is manual, exact-commit, and protected. The workflow requires the same
`quality`, dependency, secret, and CodeQL evidence used for release decisions, stages the reviewed
self-contained shell, deploys through the `github-pages` environment, and smoke-tests the result.
Rollback selects a previous validated `main` ancestor through the same path.

The Pages pipeline is independent of VS Code Marketplace publication. It has no access to
`VSCE_PAT`, does not create a Marketplace publisher identity, and does not change the installed
extension ID `ricky-g.ledgerboard`.

## Future analytics

Telemetry and product analytics remain disabled. Any future opt-in analytics proposal needs a
separate product decision covering fields, purpose, retention, deletion, consent, regional
requirements, a destination, a visible control, and a test that proves local mode never sends the
data by default.
