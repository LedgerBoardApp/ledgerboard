# LedgerBoard diagram format v1

A `.ledger.json` stores an editable scene, not a rendered preview. Keep files anywhere, including
`diagrams/` beside a board. They do not change the Markdown contract or require a board.

## CLI

From a repository checkout with Node 22:

```shell
npm run diagram -- validate docs/diagrams/checkout.ledger.json
npm run diagram -- diff before.ledger.json after.ledger.json
npm run --silent diagram -- propose docs/diagrams/checkout.ledger.json p1 docs/diagrams/queue.ops.json
```

`diff` prints a JSON comparison, and `propose` prints a validated proposal. Use `--silent` if
redirecting npm output to a **different** file. The CLI has no apply or write command; it never
contacts a service. Invalid input produces a diagnostic on stderr and a nonzero exit.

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
  `setOrder` (`page,order`), `setPageOrder` (`order`), and `setMetadata` (`metadata` containing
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
