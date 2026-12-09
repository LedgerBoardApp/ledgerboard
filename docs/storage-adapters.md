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
- `StorageAdapterDescriptor`: a stable adapter ID and six capability flags.
- `BundleSaveRequest`: the complete base snapshot, intended board/configuration sources, change
  selectors, optional duplicate-card provenance, and optional partial-save recovery state.
- `PartialSaveRecovery`: the exact base, intended next bundle, completed filenames, failed
  filename, original event timestamp, and adapter ID required to resume an incomplete save.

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
| `save` | Plan and validate the complete next bundle, compare the complete base, and commit only after both succeed. |
| `disconnect` | Forget the current adapter connection reference without deleting provider content. |
| `export` | Produce a complete local export when supported; otherwise throw an explicit unsupported-operation error. |

An adapter reports what it can actually provide:

| Capability | Meaning |
| --- | --- |
| `directoryPersistence` | The connection target or directory handle can be remembered for a later session. |
| `externalChangeDetection` | The adapter actively reports provider changes while the board is open. |
| `revisions` | The provider supplies revision or ETag tokens that a save can compare in addition to sources. |
| `offlineQueueing` | The adapter can durably queue a write while disconnected. |
| `deletion` | The adapter supports deleting provider content as an explicit operation. |
| `multiFileTransactions` | One provider operation atomically commits all three files. |

Unsupported operations and false capabilities must remain explicit. A host must not emulate
directory selection, revision comparison, deletion, queueing, or atomic persistence by silently
reporting success.

## Save and recovery rules

Every save carries the complete base bundle. If revisions are available, an adapter can compare
them in addition to the full source comparison. The shared `planBundleSave` operation:

1. compares every base file, including files the current edit did not change;
2. parses and serializes the requested model change;
3. computes semantic history events;
4. validates the complete intended three-file result; and
5. returns the deterministic file order: `BOARD.md`, `KANBAN-CONFIG.md`, then
   `KANBAN-HISTORY.md`.

No file is written until the complete intended bundle validates. Adapters that lack provider
transactions commit that ordered list one file at a time. A normalized partial-save error records
exactly the writes that completed, the original base, the intended next bundle, and the failed
filename. Provider exception text is not copied into the recovery record.

Retry is allowed only while the stored bundle still has the intended next content for completed
files and original base content for unfinished files. The retry writes only unfinished files.
If any file changed, the recovery becomes a stale-write error and the UI requires reload. Reload
discards unsaved UI state and opens the files actually present; it must not display a false
successful-save state. This protocol does not pretend that three independent writes are atomic.

## Existing reference adapters

| Host | Adapter ID | Capabilities and ownership |
| --- | --- | --- |
| VS Code | `vscode-workspace` | Uses workspace URIs and the extension file watcher. It persists workspace directories and detects external changes, but has no provider revisions, offline queue, deletion, or multi-file transaction. `BoardDiscovery` owns discovery; `BoardRepository` owns validation and file commits. The browser receives only the serializable descriptor. |
| Standalone browser folder | `browser-folder` | Uses File System Access API handles. IndexedDB can remember the handle alone when the browser supports it. It has no live external-change notifications, revisions, queue, deletion, or multi-file transaction. The browser owns permission requests and handle storage. |
| Standalone browser import | `browser-import` | Keeps the complete validated bundle only in current-tab JavaScript memory. It cannot persist a directory, watch a source, queue, delete, or commit a provider transaction. Export creates the complete local ZIP; download and replacement are explicit user actions. |

These adapters are capability-specific wiring around the shared contract. A future provider should
normally add adapter implementation code, provider-specific privacy text, and only the UI needed
for its unique permissions or recovery states.

## Privacy and credential ownership

| Adapter | Credential or permission owner | Separation rule |
| --- | --- | --- |
| `vscode-workspace` | VS Code owns workspace and filesystem-provider access. LedgerBoard reads and writes the selected workspace files. | The adapter never asks for or serializes tokens. Remote filesystem credentials remain owned by VS Code or its provider extension. |
| `browser-folder` | The browser owns the user-granted File System Access permission and serialized directory handle. | IndexedDB stores the handle alone. It never stores board text, history, parsed models, account identifiers, or credentials. |
| `browser-import` | No provider credential exists. The user owns the selected local files and downloaded archive. | Markdown and ZIP bytes stay in current-tab memory until explicit export or tab close. |
| Future cloud/provider adapter | The provider integration owns OAuth or API credentials in its separate reviewed authentication flow. | Tokens and account IDs must stay in that adapter's credential store and never enter targets, domain state, save payloads, history, or Markdown. Provider-specific scopes, retention, revocation, and incident handling require separate review. |

See [Web privacy and trust boundary](web-privacy.md) for the standalone origin and connector
boundary.
