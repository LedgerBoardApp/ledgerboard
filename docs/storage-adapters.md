# Storage adapter contract

LedgerBoard keeps Markdown parsing, board modeling, serialization, save planning, and complete
bundle validation outside storage providers. Hosts implement a small adapter around the existing
three-file bundle without importing VS Code, DOM, provider, authentication, or network types into
the domain model.

## Serializable data

The contract uses serializable records:

- `BundleSnapshot`: the complete `boardSource`, `configSource`, and `historySource`, plus an
  optional adapter revision. A revision may contain an aggregate token or one token per filename.
- `StorageTarget`: an opaque adapter-owned target ID and user-facing name. It is discovery data,
  not board content.
- `StorageAdapterDescriptor`: a stable adapter ID and capability flags.
- `BundleSaveRequest`: the complete base snapshot, intended board/configuration sources, change
  selectors, optional duplicate-card provenance, and optional partial-save recovery state.
- `BundleSaveRecovery`: the exact base, intended next bundle, completed filenames, failed
  filename, original event timestamp, adapter ID, expected and observed snapshots, ambiguity
  classification, and retry eligibility required to recover an incomplete save. Recovery state
  remains in current-host memory and is never stored with the remembered browser handle.
- `ReviewedSaveRecovery`: operation ID, original base, intended bundle, prepared events and
  their timestamp, ordered completed filenames, failed filename, expected and observed partial
  snapshots, ambiguity classification, and retry eligibility. An uncertain acknowledgement is
  marked ambiguous and cannot be retried automatically.

Adapter data must not contain access tokens, refresh tokens, cookies, provider account identifiers,
mail addresses, or credential material. The board model accepts only the three Markdown sources
listed above. Adapter credentials never belong in `BOARD.md`, `KANBAN-CONFIG.md`,
`KANBAN-HISTORY.md`, history events, or parsed model objects.

## Operations

`StorageAdapterContract` in `src/storageAdapter.ts` names the common host boundary:

| Operation | Required behavior |
| --- | --- |
| `create` | Create a complete valid bundle without overwriting existing files. |
| `discover` | Return available serializable targets without opening or modifying their content. |
| `open` | Resolve a target, read all three files, validate them together, and return one snapshot. |
| `read` / `reload` | Read the currently connected target. Reload does not merge pending UI edits. |
| `validate` | Apply the shared model validator to a complete three-file bundle. |
| `save` | Commit only when the adapter supports conditional replacement; otherwise reject unreviewed writes. |
| `stageSave` | Validate and prepare fixed events, then read the complete current bundle for review. |
| `saveReviewed` | Recheck the reviewed state and commit, or retry a verified partial prefix. |
| `discardStagedSave` | Discard session-only review and recovery state after an explicit reload. |
| `disconnect` | Forget the current adapter connection reference without deleting provider content. |
| `export` | Produce a complete local export when supported; otherwise throw an explicit unsupported-operation error. |

An adapter reports what it can actually provide:

| Capability | Meaning |
| --- | --- |
| `directoryPersistence` | The connection target or directory handle can be remembered for a later session. |
| `externalChangeDetection` | The adapter reports external changes while the board is open. Hosts feed raw notifications to the shared `createExternalChangeMonitor`, which debounces bursts, reports only content that two consecutive reads agree on, drops content matching the acknowledged bundle, and is held during the host's own writes. |
| `revisions` | The provider supplies revision or ETag tokens that a save can compare in addition to sources. |
| `offlineQueueing` | The adapter can durably queue a write while disconnected. |
| `deletion` | The adapter supports deleting provider content as an explicit operation. |
| `multiFileTransactions` | One provider operation atomically commits all three files. |
| `conditionalWrite` | Each replacement can be made conditional on the supplied provider revision. |

Unsupported operations and false capabilities must remain explicit. A host must not emulate
directory selection, revision comparison, deletion, queueing, or atomic persistence by silently
reporting success.

## Save and recovery rules

Every save carries the complete base bundle. Adapters with revisions compare them as well as file
sources. The shared `planBundleSave` operation:

1. compares every base file, including files the current edit did not change;
2. parses and serializes the requested model change;
3. computes semantic history events;
4. validates the complete intended three-file result; and
5. returns the deterministic file order: `BOARD.md`, `KANBAN-CONFIG.md`, then
   `KANBAN-HISTORY.md`.

No file is written until the complete intended bundle validates. The VS Code workspace and
standalone browser-folder adapters can also request `merge: true`. `planBundleMergeSave` compares
the acknowledged base, local draft and current bundle by ticket ID and field, configuration entry
ID, stable order neighbors, and append-only history. Disjoint changes are committed automatically;
the host rereads before each write and aborts if the reviewed state no longer matches. The webview
can rebase a safe automatic save a bounded number of times if another edit arrives before a write.
It never retries an ambiguous partial write. A genuine conflict excludes only its affected field
from an automatic save, retaining that local value for an explicit decision. History rewrites or
truncations and broken references stop the save. Imported bundles use the same validation and
autosave only in tab memory; explicit export remains necessary. An explicit manual save can still
open a comparison for unchanged storage, and provider adapters retain their own reviewed rules.

When independent writes cannot be atomic, the shared commit logic records the verified prefix and
the failed file. Hosts reread the complete bundle before and after each write. A rejected
acknowledgement is retryable only when readback proves that the intended file did not commit; a
proven commit is continued without replaying that file's write. A lost acknowledgement or
mismatched result is ambiguous and non-retryable. Recovery records include the exact expected and
observed snapshots without provider exception text or credentials.

Hosts retain retryable and ambiguous recovery state across an in-session disconnect and display the
restored intended bundle as incomplete, never as `Up to date`. A fresh complete-bundle read must
still match the recorded partial state before any remaining files are written. The comparison can
be exported before an explicit reload discards in-memory work. Unknown provider errors are reduced
to a stable storage message before they enter the UI. This protocol does not pretend that three
independent writes are atomic.

Conflict errors preserve both expected and observed snapshots with labels. For the VS Code
adapter, a comparison that differs between stored files and open editor buffers retains both
representations and blocks reload or discard until the editor state and disk have been reconciled.
Recovery export includes those snapshots plus the pending local model state.
Automatic rollback is unavailable for these adapters because it could overwrite a later edit.
Revisions for the intended files are not invented: the adapter records the revisions it observes
after confirmed writes.

Provider integrations normalize revision changes, conflict copies, disconnection, and offline
state into recoverable adapter events. The shared records contain no provider credentials or
account identifiers. Offline edits stay pending; a pending status does not mean server sync.

| Provider behavior | Unreviewed save | Reviewed replacement | Atomic stale-write protection |
| --- | --- | --- | --- |
| Revision-conditional write | Requires a future adapter implementation | Available to an implementing adapter | Per conditional write |
| Atomic multi-file transaction | Requires a future adapter implementation | Available to an implementing adapter | Complete transaction |
| Neither capability | Unavailable; changes remain pending | Explicit confirmation after complete-bundle review | Unavailable |

A reread is not an atomic compare-and-write. Even after review, non-cooperating applications can
change files between a reread and replacement. Absolute stale-write prevention requires a
provider-supported conditional write or transaction. VS Code and browser folder adapters do not
offer that guarantee. Imported bundles are in-memory only and require an explicit export.

## Existing reference adapters

| Host | Adapter ID | Capabilities and ownership |
| --- | --- | --- |
| VS Code | `vscode-workspace` | Uses workspace URIs and the extension file watcher. It persists workspace directories and detects external changes, but has no provider revisions, offline queue, deletion, or multi-file transaction. `BoardDiscovery` owns discovery; `BoardRepository` owns validation and file commits. The browser receives only the serializable descriptor. |
| Standalone browser folder | `browser-folder` | Uses File System Access API handles. IndexedDB can remember the handle and unanswered field values when the browser supports and successfully stores them; a persistence failure changes the reported capability. It detects external changes by polling file metadata about once a second while the tab is visible, and has no revisions, queue, deletion, or multi-file transaction. The browser owns permission requests and handle storage. |
| Standalone browser draft | `browser-draft` | Keeps a new valid bundle only in current-tab JavaScript memory; it cannot persist a directory, watch a source, queue, delete, or commit a provider transaction. Edits autosave in memory, and ZIP export is explicit. **Save to folder** checks all three filenames before creation, never overwrites existing files, and reads back exact content and bundle validation before adopting direct folder storage. Cancel or failure preserves the draft; a partial failure reports left-behind files without claiming folder success. |
| Standalone browser import | `browser-import` | Keeps the complete validated bundle only in current-tab JavaScript memory. It cannot persist a directory, watch a source, queue, delete, or commit a provider transaction. Export creates the complete local ZIP; download and replacement are explicit user actions. |
| Standalone browser project | `browser-project` | Keeps the whole project in IndexedDB and can save it to OneDrive. The working copy stores the board, history, settings, diagrams, packs and links together; sync uses per-file ETags and a shared provider interface. Microsoft Graph has no three-file transaction, so the working copy owns atomic local saves. Tokens exist only in current-tab memory. See [OneDrive storage](onedrive-storage.md). |
| Google Drive app data | `google-drive-appdata` | Opt-in Drive v3 connector for the hidden app-data folder using `drive.appdata`. It supports deterministic creation, read, and export, but blocks replacement because Drive revisions are not a documented conditional-write guarantee for app-data uploads. OAuth secrets belong to a separate broker. See [Google Drive storage](google-drive-storage.md). |

These adapters are capability-specific wiring around the shared contract. A future provider should
normally add adapter implementation code, provider-specific privacy text, and only the UI needed
for its unique permissions or recovery states.

## Privacy and credential ownership

| Adapter | Credential or permission owner | Separation rule |
| --- | --- | --- |
| `vscode-workspace` | VS Code owns workspace and filesystem-provider access. LedgerBoard reads and writes the selected workspace files. | The adapter never asks for or serializes tokens. Remote filesystem credentials remain owned by VS Code or its provider extension. |
| `browser-folder` | The browser owns the user-granted File System Access permission and serialized directory handle. | IndexedDB stores the handle and, only while a question waits, the values in both places and the field's original value. It never stores an entire board, history, parsed model, account identifier or credential for a folder. |
| `browser-import` | No provider credential exists. The user owns the selected local files and downloaded archive. | Markdown and ZIP bytes stay in current-tab memory until explicit export or tab close. |
| `browser-project` | Microsoft identity owns the account chooser, authorization grant, and token issuance. The connector owns only a current-tab access token for the explicit session. | The working copy stores project data and revisions locally. Tokens, account details and per-file provider IDs never enter Markdown, history, analytics, domain models, logs, or public configuration. |
| `google-drive-appdata` | A separately reviewed token broker owns the OAuth client secret and any long-lived Google refresh token. The connector owns only a short-lived current-tab access token. | Client secrets, account identifiers, broker sessions, item IDs, and revisions never enter Markdown, history, analytics, domain models, logs, or public configuration. The Pages build strips this board connector; separate diagram opt-in uses reviewed provider origins. |
| Future cloud/provider adapter | The provider integration owns OAuth or API credentials in its separate reviewed authentication flow. | Tokens and account IDs must stay in that adapter's credential store and never enter targets, domain state, save payloads, history, or Markdown. Provider-specific scopes, retention, revocation, and incident handling require separate review. |

See [Web privacy and trust boundary](web-privacy.md) for the standalone origin and connector
boundary.
