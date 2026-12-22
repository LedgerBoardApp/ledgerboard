# OneDrive storage proof of concept

## Diagram versions

Diagram versions are separate from the board connector below and are available in the browser
and VS Code. The default scope is the dedicated app folder; an optional separate consent allows
the user's own OneDrive folders. The public Pages build offers diagram opt-in and explicit board
copies, while keeping the legacy automatic board connector disabled. See [diagram cloud storage](diagram-cloud-storage.md) for folder selection,
authentication setup, and recovery.

After separate opt-in, an explicit save uploads only the open diagram, including its own ticket
references but no ticket records, board files, history, or filesystem path. The default local
save and autosave never upload. Each new name identifies the diagram by a hash of its ID, an
independent version ID, its optional parent version ID, and a SHA-256 digest of the bytes, and ends
in `.ledgerdraw` or `.ledger.json` to match the diagram's format. Opening a version whose content
does not match its name fails verification.
A first save without a known parent starts a separate history. Later saves from a version that
was just saved or reopened continue that history; independent heads are called out instead of
overwritten or merged.

The transport uses the scoped app folder and requests new items with `conflictBehavior: fail`.
It does not replace a drive item or rely on an ETag at upload-session creation. An acknowledgement
alone is not success: the browser and VS Code use the same readback of the exact name, digest,
diagram ID and stable item revision. If the last upload request is interrupted, **Check
interrupted save** looks for those same bytes. An absent item does not prove that the upload
failed, and the request is never replayed. Opening a verified version creates an unsaved local
copy, not a remote editing target. Disconnecting forgets in-memory state without deleting
provider files. Closing the VS Code panel also aborts its in-flight provider session. Reconnect
and list again to rediscover committed versions.

A controlled smoke test with a separately approved app registration, the app-folder scope,
and synthetic data is available as an opt-in. In particular, verify
that a second last-fragment upload racing for the same name is rejected without changing the
first version, and that a lost response can be reconciled via independent readback.

## Board storage connector

The OneDrive connector is an opt-in browser adapter for the complete three-file LedgerBoard
bundle. Local folder, ZIP import/export, and VS Code storage remain the default workflows. The
connector does not run until a user explicitly chooses **Connect OneDrive**, enters a public
Microsoft app client ID, and completes consent in a Microsoft-controlled popup.

## Hosting boundary

`media/index.html` is a self-contained proof-of-concept artifact with the reviewed OneDrive module
and narrowly allowlisted Microsoft identity, Graph, and upload origins. It must be served from a
separate reviewed origin before use as a connector, and that exact HTTPS origin must be registered
as a Single-page application redirect URI. Opening the module does not request a token or contact
OneDrive until the explicit connect action.

The public GitHub Pages build disables the legacy automatic board connector UI. It retains the
shared public authentication helper for separate diagram opt-in and explicit board copies, and
allows only reviewed provider origins; local mode makes no request. VS Code webviews also keep
board storage in local workspace mode.

## App registration and public configuration

Register the browser client as an SPA public client in Microsoft Entra:

1. Add the exact connector origin and path as an SPA redirect URI. The request uses the same
   origin and pathname for authorization and code exchange.
2. Enable delegated `Files.ReadWrite.AppFolder` for Microsoft Graph.
3. Select the intended account types, then use `common`, `organizations`, `consumers`, or an allowed
   tenant identifier or verified domain as the connector tenant mode.
4. Supply the registered Application (client) ID in the Connect dialog. It is public
   configuration, not a credential.
5. Do not create or embed a client secret, certificate, or password. A public SPA cannot keep one
   securely.

The proof of concept fixes the authority at `https://login.microsoftonline.com`. A different
authority, national cloud, broad Graph permission, backend token mediator, or long-lived token
store requires a separate security and deployment review.

Official Microsoft guidance requires the SPA authorization-code flow and PKCE for a public
browser client. The connector uses a cryptographically random verifier and state, S256 challenge,
and authorization code redemption without a client secret. It requests only
`Files.ReadWrite.AppFolder`; it does not request `offline_access`, `Files.ReadWrite.All`, profile,
mail, or directory scopes.

The injected auth seam does not add `@azure/msal-browser` at runtime. This keeps the reviewed
proof of concept dependency-free and makes token ownership testable. Microsoft Graph and Entra
behavior still follows the current official MSAL Browser model. A production release that needs
MSAL's redirect bridge, broader account-management behavior, or additional resilience should
replace this seam with the reviewed MSAL Browser implementation rather than placing a secret in
static files.

Official references:

- [Using an app folder in OneDrive and SharePoint](https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/special-folders-appfolder?view=odsp-graph-online)
- [Microsoft identity authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
- [MSAL Browser sign-in and token guidance](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/login-user)
- [Create an upload session for a drive item](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0)

## Data access and token ownership

The registered app receives access only to its dedicated `special/approot` folder. That folder
normally appears under the user's OneDrive `Apps` folder and contains exactly:

```text
BOARD.md
KANBAN-CONFIG.md
KANBAN-HISTORY.md
```

Drive item IDs, ETags, upload-session URLs, operation IDs, public client configuration, and pending
recovery state are adapter-local metadata. They are never added to Markdown, parsed board objects,
history events, analytics, public configuration, or logs. Complete bundle exports contain only the
three Markdown files.

The access token exists only in current-tab JavaScript memory. It is not put in IndexedDB,
localStorage, sessionStorage, service-worker caches, save payloads, recovery data, or a downloaded
bundle. The connector reads the token's `expires_in` lifetime, blocks use when expiry is near, and
deliberately requests no refresh token. The user must reconnect explicitly. Closing, reloading, or
disconnecting the tab ends the connector session.

## Revisions, upload sessions, and save recovery

Every read returns the three sources plus the current ETag for each item. The metadata request also
selects each item's `@microsoft.graph.downloadUrl`. JavaScript fetches that short-lived,
preauthenticated HTTPS URL directly without the bearer token or an unsupported `/content` redirect.
The adapter accepts only OneDrive and SharePoint download hosts, then compares a second complete
metadata listing with the first item IDs and ETags before accepting the snapshot.

Each changed file is replaced through a resumable Graph upload session created with `If-Match` on
the reviewed ETag. Microsoft documents that precondition when the session is created. The published
v1.0 contract does not guarantee that the same condition is retained and rechecked atomically when
the final fragment publishes the replacement. The adapter therefore does not claim a conditional
write capability. A fresh complete read detects state before session creation, and readback detects
observable post-write divergence, but it cannot restore a concurrent external version already
overwritten during an upload.

Uploads retry from the last Graph-reported byte range after a connection interruption. Rate limits
and temporary 5xx responses use bounded exponential backoff and `Retry-After` when supplied. A lost
final response is reconciled by reading the complete target. An exact new content and ETag proves a
commit; an unavailable or divergent result remains `write-ambiguous` and cannot be retried
automatically.

Microsoft Graph provides no three-file transaction for the complete bundle, and the upload-session
contract does not provide a documented final-commit ETag guarantee. The descriptor therefore
reports:

| Capability | OneDrive app folder |
| --- | --- |
| Directory persistence | No |
| Live external-change detection | No |
| Revisions | Yes, per-item ETag |
| Offline queue | No |
| Provider deletion | No |
| Conditional write | No; `If-Match` is best effort at session creation only |
| Three-file transaction | No |

Every save uses `commitReviewedBundle` from the shared `StorageAdapterContract`:

1. validate the complete intended bundle before any write;
2. compare all three sources and ETags with the reviewed base;
3. write in canonical `BOARD.md`, `KANBAN-CONFIG.md`, `KANBAN-HISTORY.md` order;
4. create each upload session from the latest reviewed ETag;
5. reread and validate the complete bundle after every confirmed write; and
6. retain only a proven completed prefix plus the failed file, fixed operation ID, fixed history
   events, and original/intended snapshots.

A failed write with a confirmed non-commit result can be retried from that prefix without appending
history twice. A lost acknowledgement remains ambiguous and cannot be retried automatically.
The shared recovery dialog offers compare, export, reload, and eligible retry actions. Automatic
rollback is not used because it could overwrite a later external edit.
Reloading a provider board preserves the adapter's recovery record and shows the expected partial
bundle as pending. The host never labels a mixed result saved merely because the fresh read is
valid. If the stored bundle no longer matches the expected prefix, retry is disabled and the
observed, expected, and intended bundles remain available for comparison.

Empty app-folder creation uses the same prefix discipline. An existing partial bundle is accepted
only when it is the exact canonical prefix and every existing source byte matches the validated
initial template. Unknown, folder, duplicate, reordered, or modified items are rejected without
writes. A creation interruption records the operation ID, expected initial bundle, verified
completed prefix, failed filename, and whether the provider result is ambiguous. A reconnect writes
only the still-missing suffix; an ambiguous acknowledgement requires external comparison or
cleanup instead of an automatic retry.

## Error behavior

No provider response is rendered as **Saved** until all changed files are verified.

| Condition | Required state and user action |
| --- | --- |
| Consent denial or blocked popup | Keep OneDrive disconnected; reconnect after reviewing consent. |
| 401 or expired/revoked token | Show reconnect required; preserve pending local changes. |
| 403 permission mismatch | Show the required `Files.ReadWrite.AppFolder` scope and reconnect. |
| 404 or missing canonical file | Identify the missing file; reload, export, or repair the app folder outside a save. |
| 409 or 412 | Mark a stale/provider conflict; compare or reload before any replacement. |
| 429 or temporary 5xx | Retry with a bounded delay when safe; keep the save pending on uncertainty. |
| Upload-session 404/expiry after an interrupted request | Reconcile the target; keep the result ambiguous and non-retryable unless the new content and ETag are observed. |
| Network interruption/offline | Preserve local intent and show offline/pending; do not report success. |
| Partial independent writes | Preserve the verified prefix and fixed events; retry only if the complete state still matches. |

## Files On-Demand and a direct connector

A folder synchronized by OneDrive Files On-Demand is ordinary local filesystem storage. LedgerBoard
can open that folder through the existing browser-folder or VS Code adapter; OneDrive may download,
cache, or conflict files outside LedgerBoard's control.

The proof-of-concept connector is different. It directly calls Microsoft Graph after explicit
consent, accesses the registered app folder, and does not enumerate the user's other OneDrive
folders. A local conflict copy, cached placeholder, or synchronized folder permission never grants
this connector access or overwrite authority.

## Disconnect, deletion, and revocation

**Disconnect OneDrive** clears access-token and in-memory adapter state, including staged review and
drive-item IDs. It does not delete, move, or rename provider files, and it does not delete a
remembered local board-folder handle.

The user can remove the delegated consent through Microsoft account permission management and
delete the app-folder files or app folder in OneDrive. If the folder or a required file is removed,
the connector reports the missing item explicitly and never adopts a mixed bundle. Recreating an
empty app folder or its exact verified prefix requires the explicit creation checkbox in the
connection dialog.

The local ZIP export contains the complete three-file bundle and should be treated as the same
sensitive data class as the source files. While provider reads or writes are unavailable, the
export action packages the current pending intent and prepared history locally without making a
Graph request. Disconnecting still clears in-memory connector state and the retry record.

## Testing and limitations

Deterministic fake auth and Graph transport tests cover PKCE, consent denial, token expiry, all
required status mappings, exact three-file ETags, backoff, upload interruption/resume, session
expiry, stale writes, idempotent partial-history retry, ambiguous acknowledgements, disconnection,
and credential-free serialized state. Standalone Playwright coverage exercises connect, save,
export, reconnect, and disconnect with an injected adapter while Pages tooling proves that the
network module is absent.

An actual Graph read test is opt-in for an external synthetic tenant through
`LEDGERBOARD_ONEDRIVE_E2E=1` and `LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN`. A separate, explicitly
mutating lifecycle test additionally requires `LEDGERBOARD_ONEDRIVE_E2E_ALLOW_MUTATIONS=1`. Both
are skipped in the normal suite and are never represented as passing without that environment. The
mutation test restores the original Markdown when it succeeds. No production or user credentials,
account IDs, board data, or access tokens belong in source control, test snapshots, logs, or pull
request validation output.
