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
- The root `packs/` is reserved for `.ledgerpack.json` pack files. It is hidden when empty or when
  it holds only pack filenames (including invalid or linked pack entries); when it also holds
  ordinary files or subfolders, it remains visible as a normal diagram folder and those contents
  keep working. Nested `Team/packs/` is always a normal folder. A root `packs/` with pack files
  cannot be renamed, moved or deleted through the diagram commands: remove its packs in the
  manager first. Names are compared without case, so an existing `Packs/` is reused as stored.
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
| `diagramPackList` | Optional `boardOnly` (web app) | `entries: [{name,size?,error?}]`, `count`, `total`, `truncated`, `rootAvailable`; optional `error` for a folder cap |
| `diagramPackRead` | Leaf `name` ending in `.ledgerpack.json` | `file: {name,source}` |
| `diagramPackWrite` | Leaf `name`, `source` | `file: {name}` |
| `diagramPackDelete` | Leaf `name` | `{}` |
| `diagramPackOpen` | None | `file: {name,source}`, or `cancelled`; `unsupported` in the web app when it needs the local file-input fallback |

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
  does not send one. Pack file content changes also send it, so installed packs can be revalidated;
  the webview refreshes packs without writing. `diagramPackList` starts the same watcher when it is
  the first request. The web app cannot watch a folder, so the view lists the tree and packs again
  when it gains focus or becomes visible, and after choosing another folder.

### Shape pack files

Pack file names use the distinct `.ledgerpack.json` extension, not `.ledger.json` or `.ledgerdraw`.
The host accepts only a single filename (not a path): names follow the portable rules above, and
absolute paths, `/`, `\`, `.` and `..` are refused. The webview sees `name`, never a host path or
handle. The explicitly authorized **Add pack…** picker may read a file outside `diagrams/`; all
subsequent list, read, write and delete requests operate only inside the root `diagrams/packs/`.
The host never follows links, including a linked `packs/` folder or linked pack file.

`diagramPackList` never creates anything. It lists recognized filenames and reports an `error` for
a linked, non-file, invalidly named or oversized entry without reading it. It stats at most 32
recognized entries, reports `truncated` when more exist, and reports `count` (33 when capped) and
`total` bytes across the checked files. The cap is 32 files and 16 MiB total; each file is at most
4 MiB. A global cap is reported as `error`; the webview does not read or register a new batch while
it is exceeded, but can still refresh previously installed files within the 16 MiB read budget.
The host also stops after 5,000 directory entries to bound work in an ordinary folder named `packs`;
it reports that limit rather than guessing about entries it did not inspect.

`diagramPackRead` checks the file name, each folder and file, and the size again before reading
strict UTF-8 without a byte-order mark. It returns raw source so the webview can show the first five
validator messages for an invalid file without registering it. `diagramPackWrite` validates before
creating anything, rejects a built-in ID, an ID in another valid file, a case-insensitive filename
collision, and a count or total cap; no existing file is overwritten. It writes a new file and reads
it back. VS Code uses a non-overwriting workspace edit; the web app uses an exclusive writable and
removes an empty or partial file it created when a write fails. `diagramPackDelete` refuses links
and removes only the named file: VS Code moves it to trash, and the web app removes it permanently
after confirmation.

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
