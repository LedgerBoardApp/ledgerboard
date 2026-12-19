# Diagram folder host protocol

The Diagrams view keeps every diagram in a `diagrams/` folder beside the board and shows it as a
folder tree. The webview never touches the file system itself. It asks its host through the
messages below, and the VS Code extension and the web app implement the same protocol. The
Playwright fake host in `test/webview/harness/client.js` implements it in memory for UI tests.

Each request is `{type, requestId, …}`, and the host answers once with
`{type: "diagramResult", requestId, ok, …}`. The [message table](README.md#editor-and-host-api)
lists the messages for opening, saving and exporting a single diagram.

## The diagrams folder

| Host | Root |
|---|---|
| VS Code | `diagrams/` in the open board's folder, or in the first workspace folder when no board is open |
| Web app | `diagrams/` in the folder chosen with **Choose folder**, or in the open board's folder with `boardOnly` |

- The host creates `diagrams/` and any missing parent folders on the first write. Listing never
  creates anything.
- The tree contains folders, `*.ledgerdraw` diagrams and older-format `*.ledger.json` diagrams.
  Other files, and names the rules below reject, are not listed.
- Links (symbolic links and Windows junctions) are never listed or followed, so a request cannot
  reach outside `diagrams/`.
- A listing reaches at most 6 levels and 5,000 entries. It reads breadth first, so a capped
  listing keeps the shallow entries, and reports `truncated: true`.

## Paths and names

A tree path is relative to `diagrams/`, uses `/` between segments, and has at most 6 segments, for
example `Azure/landing zone.ledgerdraw`. The root itself is `""`, which only `diagramMove` accepts
as its `folder`. A path with a leading `/`, a `\`, an empty segment, `.` or `..` fails with
`invalid`.

A folder or diagram name:

- has 1 to 120 characters;
- contains none of `/ \ : * ? " < > |` and no control characters;
- does not start or end with a dot or a space;
- is not a reserved Windows device name such as `CON`, `nul.txt` or `COM1`;
- for a diagram, ends in `.ledgerdraw` or `.ledger.json`, in any letter case, after a non-empty
  stem.

Names are compared without regard to letter case after Unicode NFC normalization, so `Azure` and
`azure` are the same name in every host, even on a case-sensitive file system. A path may use any
letter case; replies use the names stored on disk. `src/webview/diagram-tree-rules.js` implements
these rules once for both hosts, and `test/fixtures/diagram-name-rules.js` is the shared rule
table every implementation is tested against.

## Messages

This table lists the folder messages. Reading, saving, watching and exporting one diagram use the
messages in the [README message table](README.md#editor-and-host-api), with the `fileId` that
`diagramTree` returns.

| Message | Request fields | Successful reply |
|---|---|---|
| `diagramTree` | Optional `boardOnly` (web app) | `entries`, `truncated`, `rootAvailable` and `rootLabel` |
| `diagramCreate` | `path`, `source`, optional `unique: true`, optional `boardOnly` (web app) | `file: {fileId, name, path, source}` |
| `diagramNewFolder` | `path` | `{path}` |
| `diagramRename` | `path`, `name` | `{path}`, plus `fileId` for a diagram |
| `diagramMove` | `path`, `folder` | `{path}`, plus `fileId` for a diagram |
| `diagramDelete` | `path` | `{}` |
| `diagramTreeChanged` (host to webview, VS Code) | None | No reply; list the tree again |

- **`diagramTree`** returns entries as `{path, type: "file" | "folder", name, fileId?, size?,
  modified?}`. A diagram carries a `fileId` for `diagramRead`, `diagramSave` and `diagramWatch`,
  its `size` in bytes and its `modified` time in milliseconds since the epoch. Entries are in tree
  order: each folder is followed by its contents, folders come before diagrams, and names sort in
  natural order without regard to letter case, so `hub 9` precedes `hub 10`. A diagram keeps its
  `fileId` across listings. `rootLabel` names the folder for display, such as `my-board/diagrams`.
  `rootAvailable: false`, with no entries, means no folder is open in VS Code, or the web app has
  no authorized folder or lost access to it.
- **`diagramCreate`** writes a new diagram at `path`, creating its parent folders. When the name is
  taken it fails with `exists`; with `unique: true` it uses the first free name of the form
  `name 2.ledgerdraw`, `name 3.ledgerdraw` and so on. A request without `path` keeps the earlier
  behaviour: it creates a `.ledger.json` file with a generated name directly in `diagrams/`.
- **`diagramNewFolder`** creates a folder and any missing parents. An existing folder with the same
  name in any letter case is reused, and the reply gives its stored path.
- **`diagramRename`** renames a diagram or folder in place. `name` is a single name, not a path. A
  diagram keeps its extension when `name` has none, and a rename cannot switch between
  `.ledgerdraw` and `.ledger.json`, so an older-format diagram can be renamed and stays
  `.ledger.json`. A change of letter case alone is allowed.
- **`diagramMove`** moves a diagram or folder into `folder`, keeping its name. Moving within the same
  folder changes nothing. A folder cannot move into itself or one of its descendants, and a move
  that would nest anything deeper than 6 levels fails with `invalid`. Renaming or moving a folder
  carries everything inside it, including files the tree does not list.
- **`diagramDelete`** removes a diagram, or a folder whose contents are all diagrams and folders.
  Before deleting a folder, the host walks everything inside it, including files the tree does not
  list, hidden entries and links, and checks it twice. It deletes nothing and fails with
  `unmanaged` when the folder holds anything else, or more than 5,000 entries, or anything more
  than 6 levels deep. It also deletes nothing when part of the folder cannot be read, failing with
  `permission`, `stale` or `error`, and fails with `stale` when the folder changes between the two
  checks. `message` says why, for example "Notes also contains 1 file that LedgerBoard does not
  manage, so nothing was deleted. Remove it in your file manager first." The tree listing does not
  count unmanaged items, because a capped listing could not count them reliably; the reply to
  `diagramDelete` is authoritative. VS Code moves the entry to the operating system trash, so it
  can be restored; where the trash is unavailable, nothing is deleted and the request fails with
  `error`. VS Code applies the same refusal even though the trash is recoverable, so both hosts
  delete exactly the same folders. The web app has no trash, so the deletion is permanent and the
  view must confirm it with the user before sending the request.
- **`diagramTreeChanged`** is posted by VS Code after a `diagramTree` request, while the panel is
  open, whenever a diagram or folder appears or disappears anywhere under `diagrams/`, including
  changes made outside LedgerBoard. Events are debounced by 200 ms, and saving a diagram's content
  does not send one. The web app cannot watch a folder, so the view lists the tree again when it
  gains focus or becomes visible.

No request ever overwrites an existing diagram or folder. A renamed or moved diagram keeps its
`fileId`, including one that is open and watched, so autosave and change detection follow it.
Diagrams under a renamed or moved folder are remapped in the same way. Deleting a diagram retires
its `fileId`: a later `diagramSave` with it fails with `stale`, and a diagram created at the same
path gets a new `fileId`.

## Errors

A failed request replies with `ok: false`, a `code` and a `message` that can be shown to the user.

| Code | Meaning |
|---|---|
| `invalid` | The path or name breaks a rule above, the entry is not a diagram or folder, a link is in the way, or a move would nest too deeply or into the folder itself |
| `exists` | The name is taken, or a parent folder in the path is a file; nothing was overwritten |
| `stale` | The diagram or folder was moved or deleted since the tree was listed; list it again |
| `permission` | No folder is open in VS Code, or the web app has no authorized folder or lost access to it |
| `unmanaged` | A folder was not deleted because it holds something other than diagrams and folders, or more than the host can check; nothing was deleted |
| `unsupported` | The browser cannot perform the request, such as a capitalization-only rename, or a move of more than 64 MiB or 5,000 entries, without `FileSystemHandle.move()` |
| `error` | Anything else, such as a failed write, an unavailable trash, or a removal that stopped part way |

## Safety

- Each host runs mutations one at a time, and a listing or read waits for running mutations, so
  concurrent requests cannot race on the same names.
- Every diagram write uses the existing limits: 4 MiB, strict UTF-8, no byte-order mark, and a
  read-back check.
- A folder delete never removes anything the host did not just walk. Both hosts walk the folder,
  walk it again immediately before removing it, and refuse if the two walks differ. VS Code then
  moves the folder to the trash as one unit, so restoring it brings back everything. The web app
  removes one entry at a time, deepest first and never recursively, so a file that appears after
  the second walk keeps its folder in place. If a removal fails part way, the reply says that only
  part of the folder was deleted.
- VS Code renames with `overwrite: false`. The web app uses `FileSystemHandle.move()` where the
  browser provides it, and otherwise copies the entry without overwriting anything, reads every
  copied file back, and only then removes the original, again one entry at a time and only if it
  is still exactly what was copied. A failed copy removes only the entries it created and the
  original is kept. If the original changed, or its first entry cannot be removed, both copies are
  kept and the error says so; if only part of the original can be removed, open diagrams follow
  the complete copy and the error names what is left.
- Neither host makes a network request.
