# LedgerBoard diagram format v1

A `.ledger.json` stores an editable scene, not a rendered preview. Keep files anywhere, including
`diagrams/` beside a board. They do not change the Markdown contract or require a board.

## CLI

From a repository checkout with Node 22:

```shell
npm run diagram -- validate docs/diagrams/checkout.ledger.json
npm run diagram -- diff before.ledger.json after.ledger.json
npm run --silent diagram -- propose docs/diagrams/checkout.ledger.json p1 docs/diagrams/queue.ops.json
npm run --silent diagram -- render docs/diagrams/checkout.ledger.json > docs/diagrams/checkout.svg
npm run diagram -- check-preview docs/diagrams/checkout.ledger.json docs/diagrams/checkout.svg
```

`diff` prints a JSON comparison, `propose` prints a validated proposal and `render` prints an
inert SVG with deterministic UTF-8 bytes. `check-preview` compares a saved SVG against those
bytes and fails if it is missing or stale. Both preview commands default to the first page;
pass a page ID as their final argument to choose another. Use `--silent` if redirecting npm
output to a **different** file. The CLI never writes scene files or contacts a service. Invalid
input produces a diagnostic on stderr and a nonzero exit.

The [checkout SVG](checkout.svg) is a generated preview, not the editable source. To show a
preview in a note, explicitly add a relative Markdown image link to the SVG.

## Scene schema

See the [canonical checkout sample](checkout.ledger.json). Unknown fields are rejected unless
namespaced under `extensions`. IDs are case-sensitive, stable, and opaque to consumers; document,
page and object IDs match `[A-Za-z][A-Za-z0-9_-]{0,63}`. Generate IDs once, not from labels or
positions. Object IDs are scoped to a page, and page IDs to a document.

| Record | Required fields | Optional fields |
|---|---|---|
| Document | `version: 1`, `id`, `title`, `tickets`, `pages` (ID map), `pageOrder` | `description`, `extensions` |
| Page | `name`, `objects` (ID map), `order` | `description`, `extensions` |
| `rect`, `roundedRect`, `ellipse`, `diamond`, `text` | `kind`, `box: [x,y,width,height]` | Object options below |
| `line`, `arrow` | `kind`, `from`, `to` | `bends` (ordered points), object options |
| `ink` | `kind`, `chunks` (ordered nonempty arrays of points) | Object options |
| `group` | `kind`, `members` (ordered object IDs) | Object options |

`tickets` is a list of distinct board IDs such as `AO-002` (`AO-` followed by at least three
digits). An empty list means no ticket links;
the format does not look up a board. Each order list contains every corresponding map ID exactly
once. Object order is back to front. Groups can nest without cycles, and an object has at most one
direct group. Groups do not override paint order.

An endpoint is a free `[x,y]` point or `[nodeId,port]`, where `port` is `north`, `east`, `south`,
`west`, or `center`. References are to nodes on the same page, not another connector, ink or group.
Two bound ends on an arrow define a directed connection. Directed connection cycles and self-loops
are rejected; undirected lines and free ends are not part of this graph. `bends` are authored
waypoints, not a generated route. A missing `bends` means a straight connector.

Object options are `text`, `name`, `description`, `style`, and `extensions`. Text is always plain
data: render via text APIs, never as HTML, scripts or links. Omitted labels and descriptions have
no content. An explicit `name` can supply an accessible name independently of `text`.
Optional style fields are `fill` and `stroke` (`none` or `#RRGGBB`), `strokeWidth` (0–100),
`opacity` (0–1), `fontSize` (1–200), `dash` (`solid`, `dashed`, `dotted`), and `arrowhead`
(`none`, `end`). When omitted, use the host theme's fill and stroke, width 1, opacity 1, font size
14, solid dash and an end arrowhead for `arrow` only. Defaults are not materialized into the file.

Coordinates and dimensions are finite world units in increments of 0.01; coordinates, including
box right and bottom bounds, are within ±100,000. Box dimensions are positive. Source and
canonical output are each at most 4 MiB of UTF-8. Limits per scene: 1–16 pages, 5,000 objects,
100,000 points across all ink and bends, and 500 ticket IDs. A bend list or ink chunk has at most
256 points; repeat chunks to continue a stroke. Known text fields allow 4,096 UTF-16 code units.
JSON nesting is capped at 32 object/array levels. Duplicate JSON keys are rejected even when
spelled differently with escapes. `extensions` preserves opaque JSON data under dotted lowercase
namespace names such as `org.example`; consumers must not execute it or fetch anything from it.
Extension numbers use finite JSON numbers as represented by JavaScript.

### Optional editor extensions

These settings are additive v1 data. Readers that do not recognize them can still render the
basic shapes, connectors and authored waypoints and must preserve the extensions when writing.

| Where | Namespace | Value |
|---|---|---|
| Page | `app.ledgerboard.layers` | Up to 32 `{id,name,hidden,locked}` records, back to front. Layer IDs are page-local. |
| Object | `app.ledgerboard.layers` | The ID of its layer. Missing or unknown membership uses `base`. |
| Connector | `app.ledgerboard.routing` | `true` enables derived obstacle routing. `bends` still holds the authored pins only. |
| Shape | `app.ledgerboard.symbol` | A built-in symbol ID. The ordinary shape is the fallback when the ID is unknown. |

Pages without layer metadata have one visible, unlocked `base` layer, named Base. Layers change
display order while preserving object order within each layer. A connector is visible only if
its own layer and the layers of any bound ends are visible. Hiding or reordering never removes
objects or changes binding data.

## Canonical bytes and compatibility

Read UTF-8 without a BOM. Write LF, a final newline, fixed document and page field order, sorted
map keys, and one compact record or order entry per line. Record fields and nested opaque keys sort
by UTF-16 code unit. The writer preserves explicit array order and optional fields; it does not
insert timestamps, viewport state, history, prompts, storage metadata or generated routes.

An unsupported positive version is read-only: the reader returns the original source for
download, and the CLI refuses to treat it as v1. Opening never rewrites a file. Future migrations
must be explicit, validate both versions, show the proposed change, and preserve the original or a
backup before saving. Keep each version's canonical fixtures available.

## Editing and comparison API

The dependency-free ES modules in `src/webview/` run in Node and in browser modules:

- `diagram-document.mjs`: `readDiagram(source)` returns `{kind:"editable",document}` or
  `{kind:"unsupported",version,source}`. Malformed input throws. `writeDiagram(document)`
  validates and returns canonical text. Decode file bytes as strict UTF-8 before calling the reader.
- `diagram-transaction.mjs`: `applyTransaction(document, operations)` returns
  `{document,inverse}` without changing the input. Operations are `putPage` (`id,page`),
  `removePage` (`id`), `putObject` (`page,id,object`), `removeObject` (`page,id`),
  `setOrder` (`page,order`), `setPageOrder` (`order`), `setPageMetadata` (`id,metadata` containing
  `name` and optionally `description,extensions`), and `setMetadata` (`metadata` containing
  `title,tickets` and optional `description,extensions`). `put` replaces or creates one record;
  include order changes when adding/removing IDs. Use one transaction per committed edit. Up to
  500 operations are staged in order, and the final scene is validated as a unit. Apply `inverse`
  to the returned document to restore its predecessor's canonical bytes. The host owns history
  and must not apply an inverse to a different revision.
- `diagram-diff.mjs`: `diffDiagrams(before,after)` groups changes into `topology` (including
  added/removed records, groups and bound ends), `labels`, `appearance` (including paint order),
  `movement` (including free endpoints, bends and ink), and `metadata`. Changes identify the
  relevant page/object and field; `null` denotes an absent optional field. Add/remove entries
  summarize identity rather than repeating every field.

## Diagrams editor

Choose **Diagrams** next to **Board** in the web app or the VS Code panel. Switching views never
reloads the page, and an open ticket draft or diagram stays as it was. In VS Code, **LedgerBoard:
Open Diagrams** opens the view without a board, and right-clicking a `.ledger.json` file in
Explorer opens that file directly.

- **New** starts an empty diagram; **Open…** reads a `.ledger.json` file. A newer format version
  is reported and the file is left unchanged.
- **Folder diagram gallery** lists direct `diagrams/*.ledger.json` files under the open local
  board or workspace folder. In the web app, **Choose parent folder…** also works without a
  board. The gallery does not recurse and inspects titles and ticket links in batches.
- Choose **Linked diagrams** in a ticket's action menu to find diagrams for that ticket or
  start a new one. **Save** creates the new linked file in the local board's `diagrams/` folder;
  **Save as…** can put it elsewhere. Backlinks are resolved against the open board; missing
  tickets are shown without blocking the diagram. **Back to ticket** returns to the originating
  ticket. No operation changes board Markdown or adds diagrams to the board ZIP.
- Open the web editor directly at `/diagram/`. A gallery address like `/diagram/#d=checkout`
  identifies a diagram by its document ID, never by its file name or contents. Reloading can
  reopen a unique match in an authorized folder, even offline with the installed shell. If
  access is missing, choose the folder again or open a file. An address does not store a draft.
- Draw rectangles, rounded rectangles, ellipses, diamonds and text, connect shapes with lines and
  arrows whose ends stay bound to the shapes, and sketch with the pen. Select, move, resize,
  delete, pan, zoom and fit the page.
- Use **Current page** to switch, rename, reorder, or remove pages. Add a blank page or start
  with a **Process flow**, **Service map**, **Network sketch**, **Simple sequence**, or
  **Low-fidelity wireframe**. Templates add an editable page without replacing an existing one.
- **Layers** controls paint order, visibility, and locking. New objects go to the active layer
  when it is visible and unlocked. Select objects, choose the destination layer, and choose
  **Move selection to layer** to organize existing work. Locking protects objects against editor
  moves, resizes and edits; a connector's bound ends still follow their shapes.
- Select a connector to edit **Pinned waypoints** (one `x, y` pair per line), optionally enable
  **Avoid obstacles**, and apply the changes. Routing searches a bounded area around each leg and
  never moves a shape or a pin. If a route cannot be found, including when a pin is blocked or the
  search limit is reached, a dotted path marked `!` shows the authored connection instead.
- **Undo** and **Redo** reverse one complete gesture or command at a time.
- Once a diagram is linked to a writable file, committed edits save after a brief pause. **Save**
  writes sooner. Each save rechecks the exact text before writing and verifies the result. A
  clean diagram reloads when the file changes, retaining the active page and layer if they still
  exist and keeping any selection that is still visible on that page. If access is lost, the file
  is invalid or missing, or an edit is in progress, saving pauses.
  **Compare with disk**, **Reload with discard…**, and **Save a copy…** let you decide what to
  keep. An unavailable file does not clear the open draft. These checks do not lock other apps
  out of the file: avoid editing the same diagram in two apps at once.
- **Download** copies the entire editable diagram, including hidden layers. **Export SVG** uses
  the visible layers; choose **Current page** or **All pages in one SVG**. The all-pages picture
  stacks named pages in their current order. **Export PNG** rasterizes the current page’s SVG
  on a white or transparent background at 0.5x, 1x, 2x or 3x scale. PNG is limited to 4,096 pixels
  on either side and 8,388,608 pixels total; for larger previews, choose a smaller scale or
  export SVG. When a browser cannot write files, Open falls back to a file chooser and Save to
  a download. Confirm that you kept the diagram download before applying an app update; export
  any tab-only board changes separately.
- While a diagram has unsaved changes, the web app asks before the page is closed or reloaded,
  and an installed update waits until the diagram is saved.

Ordinary diagram editing and interchange stay local. The editor makes no network requests and
collects no telemetry unless an explicit cloud action is chosen. The optional VS Code model
request below also shares content only after explicit approval.

### Google Drive versions

The public web app and VS Code expose **Google Drive diagram versions** in the Diagrams view.
The connector is separate from the hidden board app-data connector and uses only the
`drive.file` scope. **Review consent & connect** opens Google's native authorization and
**Choose Drive folder…** opens its native picker. Choose an existing My Drive folder, or leave
the selection at the My Drive root. **Open existing Drive file…** opens a user-selected
`.ledger.json` as a verified local copy.

The panel first requires explicit per-file consent. **Create version** writes the current committed
diagram to a new visible `.ledger.json` file in My Drive; it strips ticket links and never reads or
uploads the board bundle. Only the diagram's content is sent, so review any sensitive text or
embedded diagram metadata before sharing. Creating a version does not save or replace the local
draft. **Open as local copy** verifies the stored digest, file identity, and stable revision before
opening an unlinked copy; Save writes to a local destination, never back to Drive. **Compare
versions** checks both files and shows differences only between versions of the same diagram.

If a create cannot be verified, **Check pending version** reads the original reserved file ID
without writing. **Retry same version** rechecks first and can resend only the captured snapshot
with that same ID. It never falls back to another ID or overwrites anything. Recovery stays in the
current host's memory and requires the original account. After closing the host, reconnect and
refresh the list before trying another create. Disconnect clears local access and tries to revoke
the broker grant without deleting files. If offline, retry broker revocation before reconnecting.

### OneDrive versions

**OneDrive diagram versions** uses the dedicated app folder by default. Enter a relative path
such as `Projects/Design`, then choose **Use folder** to reopen it or **Create folder if missing**
to create only missing segments. The root is the app folder when the path is empty. The browser
asks for a public Microsoft application ID; VS Code uses its Microsoft authentication provider
and can use a public application ID from settings. **Access folders anywhere in my OneDrive**
is a separate opt-in for delegated `Files.ReadWrite`, not `Files.ReadWrite.All`. It lets you
choose folders in your own OneDrive; the default `Files.ReadWrite.AppFolder` remains narrower.

**Save OneDrive version…** creates a new immutable version. **Refresh versions** lists versions
and ordinary `.ledger.json` files in the chosen folder. Opening either produces an unsaved local
copy, never a remote editing target. If an upload acknowledgement is lost, **Check interrupted
save** verifies the original name and digest without replaying the upload. Disconnect clears
local access and never deletes OneDrive files. See [diagram cloud storage](../diagram-cloud-storage.md)
for setup, privacy and provider smoke checks.

### Mermaid interchange

Choose **Paste Mermaid** and paste the contents of a Mermaid code fence, not the fence or the
Markdown note. Start with `flowchart LR`, `flowchart TD`, `flowchart RL` or `flowchart BT`.
Use one statement per line, simple non-reserved IDs and double-quoted labels:

```mermaid
flowchart LR
  A["Checkout"] -->|"send"| B("Mail")
  A -- "check" --> C{"Payment received?"}
  D(("Retry"))
```

Square brackets, parentheses, double parentheses and braces import as rectangle, rounded
rectangle, ellipse and diamond respectively. Bare IDs default to rectangles. Use `#quot;` or
decimal escapes such as `#124;` for label punctuation. The parser reports unsupported syntax
with line numbers and refuses the entire import; directives, HTML, click handlers, links,
subgraphs, chains and cycles are not supported. The limit is 512 KiB and 480 nodes and arrows
combined.

**Preview** shows the proposed page and the object changes before **Apply** places anything.
On an existing page, optionally enter `sourceId existingId` on separate lines under **Map
source IDs to existing nodes**. Only those nodes may change shape or label; their positions and
sizes stay as they were. Targets must be visible and unlocked. Unmapped nodes get new objects
on the active writable layer, even when their IDs collide. Identical visible
directed arrows and labels are reused; old objects and arrows are never automatically deleted.
Use **Undo** to reverse the whole import. The preview does not save a file or edit a note.
Once applied, the import follows the same save rules as other diagram edits. If the file
changes during review, the open draft is kept and the stale preview cannot be applied.

**Export Mermaid** writes an `.mmd` copy after you confirm the listed losses. Export preserves
supported node IDs, shapes, labels and directed topology, using `flowchart LR`. It does not
preserve layout, paint order, styling, connector ports, waypoints, metadata or other pages.
Ink, groups and hidden objects are listed as omissions. The editor refuses incompatible topology
(for example free-ended arrows or undirected lines) and verifies that the exported source can
be re-imported before offering it for download.

### Keyboard and non-pointer use

Press <kbd>Tab</kbd> to move between the file actions, the toolbar, the canvas, the outline and the
selection panel. Every pointer action has a keyboard or form equivalent.

| Where | Keys and controls |
|---|---|
| Pages | Choose a page with the native selector; Tab to rename, reorder, remove, or add a blank or template page |
| Layers | Choose a layer with the native selector; Tab to reorder, hide, lock, or move the selection into it |
| Toolbar | <kbd>←</kbd> <kbd>→</kbd>, <kbd>Home</kbd> and <kbd>End</kbd> move between tools |
| Canvas | <kbd>V</kbd> select, <kbd>R</kbd> rectangle, <kbd>U</kbd> rounded rectangle, <kbd>O</kbd> ellipse, <kbd>D</kbd> diamond, <kbd>T</kbd> text, <kbd>L</kbd> line, <kbd>A</kbd> arrow, <kbd>P</kbd> pen |
| Canvas | Arrow keys nudge the selection by 1 (<kbd>Shift</kbd> for 10) or pan when nothing is selected |
| Canvas | <kbd>[</kbd> and <kbd>]</kbd> select the previous or next object in reading order; <kbd>Enter</kbd> edits the label; <kbd>Delete</kbd> removes; <kbd>Esc</kbd> clears the selection |
| Canvas | <kbd>+</kbd> and <kbd>-</kbd> zoom; <kbd>0</kbd> fits the page |
| Anywhere in the view | <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo; <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Y</kbd> redo; <kbd>Ctrl</kbd>+<kbd>S</kbd> save |
| Outline | Lists shapes in reading order with their connections, then connectors and strokes; <kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>Enter</kbd> selects, <kbd>Delete</kbd> removes |
| Selection | Edit the label, position and size, choose the connector ends, or apply routing and pinned waypoints |
| Add a shape | Adds a basic shape or an original symbol; with a shape selected, can place it alongside and connect the two |

### Built-in symbol provenance

Every glyph below uses original geometry stored in `src/webview/diagram-catalog.mjs`. The symbol
packs use no external assets, logos or fonts and ship under the repository's MIT license.

| Symbol ID | Pack | Source | License |
|---|---|---|---|
| `handoff` | Process | Original LedgerBoard geometry | MIT |
| `check` | Process | Original LedgerBoard geometry | MIT |
| `service` | Systems | Original LedgerBoard geometry | MIT |
| `store` | Systems | Original LedgerBoard geometry | MIT |
| `router` | Systems | Original LedgerBoard geometry | MIT |
| `button` | Wireframe | Original LedgerBoard geometry | MIT |
| `input` | Wireframe | Original LedgerBoard geometry | MIT |

## Editor and host API

`diagram-editor-model.mjs` is the pure editor model, shared by the webview and tests:

- Builders return `{operations,select}` for one `applyTransaction` call: `addNodeEdit`,
  `connectEdit`, `reconnectEdit`, `moveEdit`, `resizeEdit`, `setLabelEdit`, `removeEdit` (which also
  removes connectors bound to removed shapes and empty groups), `inkEdit` and `setTitleEdit`.
- `createHistory`, `commitEdit(history, document, operations)`, `undoEdit` and `redoEdit` keep one
  transaction inverse per committed edit, up to `historyLimit` entries.
- `outlineEntries(page)` and `describeEntry(entry)` produce the accessible outline;
  `readingOrder(page)` orders shapes by rows, then left to right.
- `sceneElements(page, theme, {interactive})` describes a page as `{tag,attrs,text?,children?}`
  records whose text is never parsed as markup, and `sceneSvg(document, pageId)` serializes a
  standalone SVG with no scripts or external references.
- Geometry helpers: `portPoint`, `endPoint`, `facingPort`, `objectBounds`, `pageBounds`, `fitView`,
  `normalizeBox` and `placeNode`.

The shared webview build (`scripts/build-webview.js`) bundles the diagram modules into one
nonce-bearing classic script that publishes `window.LedgerBoardDiagram`, because the content
security policy admits no module URLs. `diagram-editor.js` defines
`window.LedgerBoardDiagramEditor.create({postMessage, standalone, showToast, confirm, onStateChange})`,
which returns `show`, `save`, `openFile`, `openProposalReview`, `request`, `confirmDiscard`,
`createNew`, `current`, `handleHostMessage`, `hasUnsavedWork`, `hasOpenGesture`, `updateSafety`
and `isOpen`. `openProposalReview(proposal,
{protectedIds})` opens the same local review as **Paste proposal**. Its result tells the caller
whether it prepared a preview; it never applies or saves the proposal.

`diagram-mermaid.mjs` provides `parseMermaid(source)` → `{graph,diagnostics}`; diagnostics contain
`{line,message}` and `graph` is `null` on refusal. Pass a successful graph to
`previewMermaidImport(document,pageId,graph,mapping?,{layerId}?)` for a candidate `document`, transaction
`operations`, a `nodeIds` map and a before/after `changes` list. A mapping is a record of source
node IDs to existing node IDs. Apply the operations only to the same revision, after review.
`exportMermaid(document,pageId)` returns `{source,losses}` or throws for incompatible topology.

The webview and its host exchange these messages. Each request carries a `requestId`, and every
reply is a `diagramResult` with the same `requestId`:

| Message | Fields | Result |
|---|---|---|
| `diagramOpen` | None | `file: {fileId,name,source}`, or `cancelled` |
| `diagramSave` | `fileId`, `expectedSource`, `source` | `file`, or `code: "stale"` when the file no longer equals `expectedSource` |
| `diagramSaveAs` | `suggestedName`, `source`, optional open `fileId` | `file`, or `cancelled` |
| `diagramExport` (VS Code) | `suggestedName`, `source`, `format: "json"`, `"svg"`, `"mermaid"` or `"png"`, optional open `fileId`; PNG uses bare base64 | `file: {name}`, or `cancelled` |
| `diagramList` | Optional `boardOnly` (web app) | `entries: [{fileId,name}]`, `truncated` |
| `diagramRead` | `fileId` | `file` |
| `diagramWatch` (VS Code) | Optional `fileId` | Watches that one file and emits `diagramChanged {fileId}`; omit to stop watching |
| `diagramCreate` | `source`, `boardOnly` (web app) | A new `file` in the local diagram gallery |
| `diagramChooseFolder` (web app) | None | Authorizes the parent folder, or `cancelled` |
| `diagramModelPropose` (VS Code only) | `payload`, the exact approved user-message text | `source`, or a recoverable error; suppressed if cancelled |
| `diagramModelCancel` (VS Code only) | Same `requestId` as the model request | No reply |
| `showDiagrams` (host to webview) | Optional `file` | Reveals the view and opens the file |

A failed request replies with `ok: false`, a `code` of `stale`, `invalid`, `unsupported` or
`error`, and a `message`. `fileId` is an opaque handle owned by the host; the webview never sees a
file path. Both hosts decode files as strict UTF-8, keep a byte-order mark so the reader rejects
it, read each write back, and compare the file with `expectedSource` before saving. The web app
replies `unsupported` when the browser cannot open or save files, and the editor falls back to a
file chooser or a download.

## Proposals

The [sample operations](queue.ops.json) insert a queue without moving any existing object.
`makeProposal(document,page,ops)` emits `{version:1,base:"sha256:<64 lowercase hex digits>",page,ops}`.
The hash covers the UTF-8 **canonical** scene; equivalent whitespace does not make it stale.
`diagramDigest(document)` computes the same identity. These asynchronous APIs, and
`applyProposal(document,proposal)`, use local Web Crypto (a secure browser context or Node 22).

| Operation | Fields beyond `op` and `id` |
|---|---|
| `addNode` | `shape`, optional `text`, and exactly one of `box` or `between: [nodeA,nodeB]` |
| `connect` | `from`, `to`, optional `text`; a bare node ID abbreviates `[id,"center"]` |
| `removeEdge` | None; requires a line or arrow |
| `addObject`, `replaceObject` | `object` (complete v1 object record) |
| `removeObject` | None; requires an existing object |

Operations address only the named page. New objects go to the end of its order; replacement
retains position. `between` tries a midpoint and then fixed nearby positions for a 100×50 node
without changing another box; if none fits, supply a deliberate `box` instead. `applyProposal`
checks the exact canonical base, stages at most 499 operations and returns the same
`{document,inverse}` as a transaction. No stale, malformed or partially valid proposal can modify
the input. `makeProposal` and `applyProposal` both accept host-supplied `{protectedIds}` for the
selected page; protected records and any group or edge that refers to them cannot change.
Protection is not sourced from the proposal: pass the same trusted IDs at preview and apply.
Preview and save are separate host decisions; applying only returns a new in-memory scene.

Choose **Paste proposal**, paste the JSON from `diagram propose`, then choose **Preview**.
The editor shows the proposed page and lists the before and after records for each addition,
replacement or removal. Review on the proposal’s page; it must not change hidden or locked objects.
**Apply** commits all the reviewed operations as one undoable edit.
Use **Cancel** or <kbd>Esc</kbd> to leave the scene untouched. Editing the input clears the
preview, and an outdated proposal or changed scene must be reviewed again.

`reviewProposal(document,proposal,{protectedIds})` validates the same base and constraints as
`applyProposal`, but returns `{document,pageId,operations,changes,orderChange}` for review. Each
object change contains `{id,before,after}`; a missing record is `null`. `orderChange` lists the
before and after order of retained objects when their relative order changes, or is `null`.

### Optional VS Code model

In the VS Code panel, choose **Propose with VS Code**, describe an edit, then choose
**Review payload**. Select shapes first to share just those editable shapes and the editable
connectors between them. With no selection, the payload covers editable shapes and their
connectors on the current page. It includes their IDs, types, labels and positions or endpoints,
but excludes other pages, hidden and locked objects, ink, groups, file and board content,
ticket links, and metadata. To narrow a payload, cancel and change the selection.

Read **Exact payload to send**, including the model instructions, before choosing **Approve
and send**. Only this text goes to the VS Code Copilot model; the provider may process it
outside the device. LedgerBoard adds no workspace context, uses no model tools or fallback,
and does not save prompts. The web app and CLI do not have a model option.

**Cancel** or <kbd>Esc</kbd> stops waiting and discards late results; it cannot retract text
already sent. If the model is unavailable, blocked by quota or access, or produces an invalid
reply, nothing changes. Check access and review a fresh request, or use **Paste proposal**
offline. The editor discards a reply if the open scene or page changed while waiting.

A model can suggest adding, removing, connecting and relabeling objects; it cannot move or
restyle existing objects. Read the text diff and proposed diagram before choosing **Apply**.
Linked diagrams autosave after **Apply**, just like any other edit. **Undo** reverses the whole
proposal, including after an autosave.
The host must apply the operations as one transaction on the reviewed revision only.
