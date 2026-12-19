# The `.ledgerdraw` drawing format (version 2)

A `.ledgerdraw` file stores one editable LedgerBoard drawing: its pages, shapes, text, connectors,
pen strokes and groups. It is a text format built for repositories. Each object is one line, so a
change to one object is a one-line diff, two people who edit different objects merge cleanly with
plain `git merge`, and a conflict covers only the object both people changed. Version 1
`.ledger.json` files remain fully supported; see [Compatibility and versioning](#compatibility-and-versioning).

```text
["ledgerdraw",2,{"id":"checkout","tickets":["AO-002"],"title":"Checkout"}]
["page","p1","Overview"]
["a","e","a:e","b:w",{"t":"send"}]
["s","a","rect",0,0,140,60,{"t":"Checkout"}]
["s","b","rect",260,0,140,60,{"t":"Mail"}]
```

This is [checkout.ledgerdraw](checkout.ledgerdraw), the canonical sample: a page with two labelled
rectangles and an arrow from the east side of `a` to the west side of `b`. The arrow comes first
because it is painted first, behind the shapes.

- File extension: `.ledgerdraw`
- Media type (documentation only): `application/vnd.ledgerboard.drawing`
- Character encoding: UTF-8 without a byte order mark

## Why `.ledgerdraw`

- **Small.** A drawing of 500 labelled shapes joined by 499 arrows takes 47,033 bytes. The same
  drawing takes 100,402 bytes as a version 1 `.ledger.json` file, 225,706 as draw.io XML, 485,472
  as an Excalidraw-shaped file and 598,020 as a tldraw-shaped file. Positions and sizes are plain
  numbers in a fixed order, and default values are left out.
- **Easy to merge.** Each object is one line. Two people who change different objects merge cleanly
  with ordinary `git merge`, and when both change the same object, the conflict covers only that
  object's line.
- **Cheap to list.** The ID, title, ticket links and version are on the first line, so a gallery
  reads only the start of each file instead of parsing every object.
- **Plain and safe to read.** Every line is JSON that any JSON tool can read. There is no XML, no
  compression and no binary data. The reader rejects any field this specification does not list,
  except data kept under a namespaced extension.

[Why this format](#why-this-format) compares the alternatives and describes how the numbers were
measured.

## Contents

- [Why `.ledgerdraw`](#why-ledgerdraw)
- [Structure](#structure)
- [Header](#header)
- [Pages](#pages)
- [Objects](#objects)
- [Options](#options)
- [Endpoints](#endpoints)
- [Ink](#ink)
- [Groups](#groups)
- [Layers and extensions](#layers-and-extensions)
- [Limits](#limits)
- [Canonical form](#canonical-form)
- [Reading and errors](#reading-and-errors)
- [Compatibility and versioning](#compatibility-and-versioning)
- [Security considerations](#security-considerations)
- [Tools](#tools)
- [Why this format](#why-this-format)

## Structure

A file is a sequence of lines separated by LF. Every line is one JSON array, a *record*, whose first
entry is a string that names the record type. Any JSON tool can read a single record, for example
`jq -c . drawing.ledgerdraw`.

```text
file    = header LF *( page LF *( object LF ) )
header  = '["ledgerdraw",' version ',' header-options ']'
page    = '["page",' page-id ',' page-name [ ',' page-options ] ']'
object  = shape / text / arrow / line / ink / group
```

1. Line 1 is the header.
2. Each page follows in page order as a page record, and the page's objects come immediately after it.
3. Objects are listed back to front. **File order is paint order**: the first object on a page is
   painted first and the last is on top. There is no separate order list and no sort key, so moving
   an object forward or backward is moving its line.

A record has fixed positional entries followed by one optional *options* object. Positional entries
hold the data that every record of that type has, such as an ID and a box. The options object holds
everything that is optional, under short keys, and is left out when empty.

## Header

```text
["ledgerdraw",2,{"d":"Checkout flow","id":"checkout","tickets":["AO-002"],"title":"Checkout","x":{...}}]
```

| Position or key | Required | Meaning |
|---|---|---|
| 0 | yes | The magic string `"ledgerdraw"` |
| 1 | yes | The major format version, the integer `2` |
| 2 | yes | An object with the keys below; no other key is allowed |
| `id` | yes | Drawing ID |
| `title` | yes | Drawing title, plain text, possibly empty |
| `tickets` | no | Distinct board ticket IDs such as `AO-002` (`AO-` and at least three digits). Omitted when there are none |
| `d` | no | Drawing description, plain text |
| `x` | no | Drawing extensions; see [Layers and extensions](#layers-and-extensions) |

The header holds no derived data: no object counts, bounds, timestamps, application versions or
viewport. It changes only when the drawing's own metadata changes, so it does not produce diff noise
or merge conflicts. A gallery reads only this line to list a drawing; see `peekHeader` under
[Tools](#tools).

IDs are case-sensitive opaque strings that match `[A-Za-z][A-Za-z0-9_-]{0,63}`. Generate an ID once,
not from a label or position. Page IDs are unique within a drawing; object IDs are unique within
their page, so two pages can each have an object `a`.

## Pages

```text
["page","p1","Overview",{"L":[{"id":"base","name":"Base"}],"d":"First page","x":{...}}]
```

| Position or key | Meaning |
|---|---|
| 1 | Page ID |
| 2 | Page name, plain text |
| `d` | Page description |
| `L` | The page's layer list; see [Layers and extensions](#layers-and-extensions) |
| `x` | Page extensions |

A drawing has at least one page. A page may have no objects.

## Objects

| Tag | Kind | Record |
|---|---|---|
| `s` | shape | `["s", id, ref, x, y, width, height, options?]` |
| `t` | text | `["t", id, x, y, width, height, options?]` |
| `a` | arrow | `["a", id, from, to, options?]` |
| `l` | line | `["l", id, from, to, options?]` |
| `i` | ink | `["i", id, chunks, options?]` |
| `g` | group | `["g", id, options?]` |

A shape's `ref` is one of the four classic shapes `rect`, `roundedRect`, `ellipse` and `diamond`, or
a shape-pack reference `pack.shape` that matches `[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*`, for example
`flowchart.decision`. The classic shapes are always written by their bare names and never as
`basic.rect`. A pack reference is only a name: the file never embeds a shape's geometry, so a
reader that does not know a pack draws a labelled placeholder at the saved box and keeps the
reference when it saves.

`x`, `y`, `width` and `height` describe the unrotated box in world units. Width and height are
positive. A rotation, when present, turns the box around its centre.

`text` records are free text. Arrows and lines are connectors; an arrow has a direction, a line does
not. `from` and `to` are [endpoints](#endpoints). Ink stores pen strokes as [chunks](#ink). A group
record has no geometry: its members point at it; see [Groups](#groups).

## Options

Every option is optional. A key that is not listed for a record type is an error.

| Key | Field | Applies to | Value |
|---|---|---|---|
| `t` | `text` | all objects | Label, plain text |
| `n` | `name` | all objects | Accessible name, plain text |
| `d` | `description` | all objects | Description, plain text |
| `f` | `style.fill` | all objects | `none` or `#rrggbb` |
| `s` | `style.stroke` | all objects | `none` or `#rrggbb` |
| `w` | `style.strokeWidth` | all objects | 0–100 |
| `o` | `style.opacity` | all objects | 0–1 |
| `da` | `style.dash` | all objects | `solid`, `dashed`, `dotted` |
| `fs` | `style.fontSize` | all objects | 1–200 |
| `ff` | `style.fontFamily` | all objects | `sans`, `serif`, `mono`, `hand` |
| `fw` | `style.fontWeight` | all objects | `normal`, `bold` |
| `fi` | `style.fontStyle` | all objects | `normal`, `italic` |
| `ta` | `style.textAlign` | all objects | `left`, `center`, `right` |
| `va` | `style.verticalAlign` | all objects | `top`, `middle`, `bottom` |
| `tc` | `style.textColor` | all objects | `#rrggbb` |
| `cr` | `style.cornerRadius` | all objects | 0–500 |
| `sh` | `style.shadow` | all objects | `true`, `false` |
| `ro` | `style.roughness` | all objects | `0` clean, `1` sketched, `2` rough |
| `ah` | `style.arrowhead` | all objects | `none`, `end` (the version 1 spelling) |
| `as` | `style.arrowStart` | all objects | an arrowhead name, see below |
| `ae` | `style.arrowEnd` | all objects | an arrowhead name, see below |
| `rt` | `style.routing` | all objects | `straight`, `elbow`, `curve` |
| `lp` | `style.labelPosition` | all objects | 0–1 along the connector |
| `r` | `rotation` | `s`, `t` | Degrees clockwise, at least 0 and below 360 |
| `b` | `bends` | `a`, `l` | Up to 256 `[x,y]` waypoints that the user placed |
| `lk` | `locked` | all objects | `true`; the editor does not move or change a locked object |
| `g` | group | all objects | The ID of the object's direct parent group |
| `L` | layer | all objects, pages | See [Layers and extensions](#layers-and-extensions) |
| `x` | `extensions` | all records | See [Layers and extensions](#layers-and-extensions) |

Arrowhead names are `none`, `arrow` (open V), `triangle` (filled), `triangleOpen`, `diamond`,
`diamondOpen`, `circle`, `circleOpen`, `bar` and `crowFoot`.

Numbers, including box values, rotation and style ranges, are finite and lie on a grid of 0.01.
Every style option is accepted on every object kind so that copying a style between objects never
fails; a renderer ignores options that do not apply to the kind. A missing option means the default
below. The file never spells a default out on its own: the writer stores exactly the fields that the
document has, and editors leave out fields that equal their default.

| Field | Default |
|---|---|
| fill, stroke | The host theme |
| strokeWidth, opacity | 1 |
| fontSize | 14 |
| dash | `solid` |
| fontFamily, fontWeight, fontStyle | `sans`, `normal`, `normal` |
| textAlign, verticalAlign | `center` and `middle`; `left` and `top` for `t` text records |
| textColor | The host theme's text colour |
| cornerRadius, shadow, roughness | Shape default, `false`, `0` |
| arrowStart, arrowEnd | Arrows: `none` and `triangle`. Lines: `none` and `none` |
| routing, labelPosition | `straight`, `0.5` |
| rotation | 0 |

`ah` is kept for drawings upgraded from version 1: `end` means `ae: "triangle"` and `none` means no
arrowheads. When `as` or `ae` is present it takes precedence.

## Endpoints

An endpoint is either a free point `[x,y]` or a string that binds the connector end to a node (a
shape or text) on the same page.

| Form | Example | Meaning |
|---|---|---|
| `[x,y]` | `[500.5,-40]` | A free point in world units |
| `"id:n"`, `"id:e"`, `"id:s"`, `"id:w"` | `"a:e"` | The midpoint of the north, east, south or west side |
| `"id:c"` | `"a:c"` | The centre |
| `"id:a"` | `"a:a"` | Automatic: where the line toward the other end crosses the outline |
| `"id:@fx,fy"` | `"a:@0.5,1"` | An anchor at fractions of the unrotated box, 0–1 in steps of 0.001 |
| `"id:port"` | `"b:yes"` | A named port that the shape's pack declares |

A pack port name matches `[a-z][a-z0-9]{0,15}` and cannot be one of the single letters `n`, `e`, `s`,
`w`, `c` or `a`. A reader also accepts the full port names `north`, `east`, `south`, `west`, `center`
and `auto`; the canonical form uses the letters.

An endpoint cannot bind to a connector, ink or group. Arrows whose two ends are both bound form a
directed graph, which may contain cycles and self-loops: a retry path back to an earlier step, two
arrows in opposite directions between the same shapes, or an arrow from a shape to itself. Version 1
drawings forbid both, so their rule is unchanged. Lines and free ends are not part of that graph. `b`
holds the waypoints that the user placed, never a generated route; a connector without `b` is drawn
by its `rt` routing.

## Ink

```text
["i","pen",[[1200,3400,12,-4,3.5,5.25],[-10,-10]],{"s":"#e03131","w":3}]
```

A stroke is a list of chunks, and each chunk is a flat list of numbers `[x0,y0,dx1,dy1,dx2,dy2,…]`.
The first pair is measured from `(0,0)`, which makes it the absolute first point; each later pair is
the offset from the previous point. A chunk holds 1 to 256 points, and a stroke repeats chunks to
continue. Chunks are independent: each starts again from `(0,0)`.

Points lie on the 0.01 grid. The writer computes offsets in whole hundredths, so decoding repeats the
original coordinates exactly with no floating-point drift. Offsets are written in world units, the
same unit as every other number in the file; see [Why this format](#why-this-format) for the
measurements behind that choice.

## Groups

```text
["g","frame",{"n":"Frame"}]
["g","inner",{"g":"frame"}]
["s","a","rect",0,0,140,60,{"g":"inner"}]
```

Group membership is stored on the members: each member names its direct parent with `g`, and a group
record has no member list. The reader rebuilds each group's members in paint order. A group record
can sit anywhere on its page because a group does not change paint order. Groups nest, an object has
at most one parent, the parent must be a group on the same page, and a chain of parents must not form
a cycle.

Storing the parent on the member means that grouping or ungrouping an object changes that object's
line only, so concurrent changes to the same group's membership merge.

## Layers and extensions

`x` holds extension data on the header, a page or an object. It is a JSON object whose keys are
lowercase dotted namespaces such as `org.example.tool`. Extension values are opaque JSON: readers
keep them unchanged when saving, and must not execute them, render them as markup or fetch anything
they name.

LedgerBoard's own layer metadata is common enough to have a key of its own. `L` on a page holds up to
32 `{id,name,hidden,locked}` layer records, back to front; `L` on an object holds the ID of its layer.
In the document model the same data is the `app.ledgerboard.layers` extension, so a version 1
drawing's layers carry over unchanged. Because `L` is the only spelling, `x` must not contain the
`app.ledgerboard.layers` key. Like any extension, `L` is kept as written. A page without usable layer
data has one visible, unlocked `base` layer, and an object without a known layer belongs to it.

Other `app.ledgerboard.*` extensions from version 1 remain valid inside `x`. `app.ledgerboard.routing`
set to `true` means `elbow` routing, and `app.ledgerboard.symbol` names a version 1 built-in symbol.
Version 2 editors create pack shapes instead of symbols.

## Limits

A reader rejects a drawing that exceeds any limit.

| Item | Limit |
|---|---|
| File size | 4 MiB of UTF-8, before and after canonical writing |
| Pages | 1–32 |
| Objects | 10,000 across the whole drawing |
| Points | 250,000 across all ink chunks and connector waypoints |
| Points per ink chunk, waypoints per connector | 256 |
| Text fields (`title`, names, labels, descriptions, tickets) | 4,096 UTF-16 code units |
| Tickets | 500 |
| Coordinates | ±100,000 in steps of 0.01, including a box's right and bottom edges |
| Ink offsets | ±200,000 in steps of 0.01 |
| JSON nesting | 32 levels on each line |

Editing is limited separately from reading. One transaction applies at most 20,000 operations to a
version 2 drawing, so a single undo step can move, paste or delete a large selection. Version 1
drawings and proposals keep their limit of 500 operations.

## Canonical form

The writer produces exactly one byte sequence for a given drawing, so equal drawings have equal bytes
and stable digests, and saving an unchanged drawing never changes the file.

- UTF-8 without a byte order mark, LF line endings and a final LF.
- Compact JSON with no insignificant whitespace.
- The keys of every JSON object, including options and extensions at any depth, sorted by UTF-16
  code unit. Uppercase sorts first, so `L` precedes `d`.
- Numbers in the shortest form that reads back to the same value, as JavaScript's `JSON.stringify`
  writes them: `20.5`, not `20.50` or `2.05e1`. Negative zero is written as `0`.
- Pages in page order and objects in paint order.
- Port letters instead of port names and lowercase colours.
- Optional entries written only when the document has them; `tickets` omitted when empty.
- A page's or object's `L` and `x` split from its extensions; `x` omitted when it would hold only the layer.

A reader also accepts valid input that is not canonical: CRLF line endings, a missing final newline,
whitespace inside a line, keys in any order, other number spellings, full port names, uppercase
colours and an empty `tickets` list. Writing that drawing again produces the canonical form.
Decoding the canonical form and encoding the result returns identical bytes.

## Reading and errors

A reader decodes the file strictly and reports the first problem with a 1-based line number, for
example `line 14: unknown option "zz"`. Problems with the whole file have no line number.

| Problem | Message |
|---|---|
| Over 4 MiB or not a string | `Drawing exceeds byte limit or is not text` |
| Lone surrogate code unit | `Drawing is not well-formed Unicode text` |
| Byte order mark | `line 1: byte order mark is not allowed` |
| Empty file or empty line | `line 1: empty file`, `line N: empty line` |
| Not JSON, duplicate key, too deep | `line N: invalid JSON`, `line N: Duplicate JSON key: k`, `line N: JSON nesting limit exceeded` |
| Not a typed array | `line N: expected a JSON array that starts with a record type` |
| Bad or misplaced header | `line 1: expected the ["ledgerdraw",2,{...}] header`, `line N: the header must be the first line` |
| Wrong arity or options | `line N: expected 7 or 8 entries`, `line N: options must be a JSON object`, `line N: unknown option "zz"` |
| Unknown record | `line N: unknown record type "q"`, `line N: object record before the first page record` |
| IDs | `line N: invalid page ID`, `line N: duplicate page ID "p1"`, `line N: invalid object ID`, `line N: duplicate object ID "a"` |
| Counts | `line N: too many pages`, `line N: too many objects` |
| Endpoints and ink | `line N: invalid endpoint`, `line N: invalid ink chunk`, `line N: ink values must be bounded numbers in increments of 0.01` |
| Groups | `line N: group "q" is not a group on this page`, `line N: group cycle` |
| Extensions | `line N: option "x" must be a JSON object`, `line N: option "x" must not contain app.ledgerboard.layers; use option "L"` |
| Any value outside the model | `line N: pages.p1.objects.a.box: width and height must be positive` and similar, at the record's line |

Model validation runs after every line has been read, so a dangling endpoint or an unknown style
value is reported at the line of the record that holds it.

## Compatibility and versioning

**Version 1.** A version 1 drawing is a `.ledger.json` file whose first non-space character is `{`.
Readers keep reading and writing it with unchanged bytes. Every valid version 1 document becomes a
valid version 2 document by changing only its version number, so upgrading loses nothing. An upgrade
is always explicit: `npm run diagram -- upgrade` and the editor's upgrade command write a new
`.ledgerdraw` beside the original and never change or delete the `.ledger.json`. A file list shows
only the `.ledgerdraw` when both exist in the same folder.

**Detection.** A reader treats a source whose first non-space character is `[` as `.ledgerdraw` and
any other source as version 1 JSON. The detection never depends on the file name.

**Additions within version 2.** Version 2 readers reject unknown record types and option keys, so
nothing can be silently dropped. New optional data that older readers may safely keep without
understanding goes in a namespaced `x` extension. Anything else needs a new major version.

**Newer versions.** A reader that meets a higher version number returns the file as unsupported
and read-only, with its original text, and never writes it. Every future version keeps line 1 in the
form `["ledgerdraw",N,{…}]` with `id`, `title` and `tickets` meaning what they mean here, so older
galleries can still list newer drawings. `peekHeader` accepts unknown header keys for versions above
2 for that reason. A change to the rules for any version needs updated canonical fixtures for both
versions, an explicit migration that validates its input and output, and a backup or the original
file kept before saving.

## Security considerations

Drawings arrive from repositories and workspaces that may not be trusted, so the reader assumes the
input is hostile.

- The 4 MiB limit is checked on both string length and UTF-8 length before any parsing, and
  malformed Unicode is rejected.
- Each line is parsed by the platform's `JSON.parse` with no reviver. Nothing is evaluated.
- A second pass over each line rejects duplicate keys, which `JSON.parse` would otherwise resolve
  silently, and nesting deeper than 32 levels.
- Record types, positional entries, option keys, style values and extension namespaces are checked
  against allow-lists. Pages and objects are counted while reading, and the size limit bounds the
  rest of the work before validation counts points.
- Keys such as `__proto__` cannot reach an object's prototype. Options are copied by own-property
  checks, an option named `__proto__` is unknown, and an extension key must be a dotted namespace.
- Text is plain data. Renderers set it with text APIs and never interpret it as HTML, Markdown,
  links or scripts.
- Pack references and extensions are names and inert data. A drawing cannot embed scripts, images,
  fonts, URLs or shape geometry.
- Reading a drawing never writes it. Writing validates the whole drawing first.

## Tools

`src/webview/diagram-codec.mjs` is a dependency-free ES module that runs in Node and in the browser.

| Export | Purpose |
|---|---|
| `readDiagram(source)` | Reads either format. Returns `{kind:"editable",document}` or `{kind:"unsupported",version,source}`; malformed input throws |
| `writeDiagram(document)` | Writes canonical bytes: version 1 JSON for `version: 1`, `.ledgerdraw` for `version: 2` |
| `encodeDiagram(document)` / `decodeDiagram(text)` | The version 2 writer and reader |
| `peekHeader(prefix)` | Parses only line 1 and returns `{id,title,tickets,version}`, or `null` when line 1 is incomplete or invalid |
| `upgradeDocument(document)` | Returns a version 2 copy of a valid version 1 document |

`peekHeader` parses the first line only and ignores everything after the first LF, so a tail cut off
part way through a record does not matter. It needs the **complete** first line: when the prefix
ends before the first LF and that text is not a whole header, it returns `null`. The header line is
usually under 1 KiB, and without `x` it is never longer than about 55 KiB (a 4,096-unit title and
description written entirely with six-byte `\u` escapes, plus 500 ten-character tickets). A lister
that reads only the start of a file should therefore read at least `diagramHeaderPrefix` bytes
(64 KiB, exported by `diagram-gallery-model.mjs`), decode them as UTF-8 in streaming mode so that a
character cut at the end of the prefix is not an error, and read the whole file when `peekHeader`
still returns `null`. A header with large extensions is the only reason to need that fallback.

The command line tool accepts both formats:

```shell
npm run diagram -- validate docs/diagrams/checkout.ledgerdraw
npm run --silent diagram -- info docs/diagrams/checkout.ledgerdraw
npm run --silent diagram -- upgrade docs/diagrams/checkout.ledger.json > checkout.ledgerdraw
npm run diagram -- upgrade docs/diagrams/checkout.ledger.json checkout.ledgerdraw
```

`info` prints the header as JSON without reading the rest of the file. `upgrade` prints the version 2
text, or writes it to a named output file that must not exist yet; it never writes the input.

## Why this format

### Requirements

LedgerBoard drawings live in a repository next to the board, are edited by people and by coding
agents, are reviewed in pull requests, and are opened from workspaces that may not be trusted. In
order of priority, the format must:

1. produce small, readable diffs and merge cleanly when people change different objects;
2. be small and fast to read and write;
3. let older readers recognise newer files without damaging them;
4. let a gallery list a drawing without reading all of it;
5. give every drawing a single canonical byte sequence.

### Formats considered

- **Excalidraw** (`.excalidraw`) is one JSON document with about 25 fields per element, including a
  random `seed`, a `version`, a random `versionNonce` and an `updated` timestamp. Those fields change
  on edits that do not change the drawing, so diffs are noisy, and the shared `elements` array tends
  to conflict.
- **tldraw** (`.tldr`) is one JSON document of typed store records with a versioned schema and
  migrations. Each record repeats `typeName`, `parentId`, `meta` and a full set of style props, paint
  order is a fractional index string, and each arrow binding is a separate record.
- **draw.io** (`.drawio`) is XML (`mxGraphModel`), usually deflated and Base64 encoded. The
  compressed form is small but cannot be reviewed or merged, and XML brings a larger parser surface
  with entities and namespaces. Styles are free-form strings.
- **Binary and zipped formats**, as used by Figma and Penpot, are compact but need special tools to
  review, repair or merge, and a one-object change rewrites a large blob.

### Decisions

- **JSON Lines, not one document.** Git diffs and merges by line, so one object per line makes a
  change a one-line diff and lets concurrent edits to different objects merge. Each line is parsed
  on its own, which gives precise line numbers in errors and lets the header be read alone.
- **Text, not XML or binary.** JSON parsing is built into every JavaScript runtime and has no entity
  or namespace processing. Git already compresses what it stores, so compressing inside the file
  gains nothing in a repository and makes the file unreviewable. Deflated, a `.ledgerdraw` is still
  about half the size of a compressed draw.io file (below).
- **Positional entries for data every record has.** Box values and endpoints have fixed positions
  instead of repeating names such as `"x":` on every line.
- **Short option keys, defaults left out.** Only the options an object uses are written.
- **Compact endpoints.** `"a:e"` replaces `["a","east"]`, and free points stay plain arrays.
- **Style on each object, not in a shared table.** Every line is self-contained, so restyling one
  object cannot conflict with work on another.
- **File order is paint order.** A separate order list (version 1) or fractional index (tldraw)
  makes every addition touch a second place in the file.
- **Groups as parent pointers.** A member list makes every grouping change edit the group's line;
  a parent pointer confines it to the member's line.
- **No derived or volatile data.** No counts, bounds, timestamps, random seeds or editor state, so
  bytes change only when the drawing changes.
- **Ink offsets in world units.** The editor records pen points in whole units, where offsets
  such as `12,-4` are about 41% smaller than whole hundredths such as `1200,-400`. At finer
  precision the two spellings are close, so the format keeps one unit for every number.

Concurrent additions at the same place on a page are adjacent insertions, which git reports as a
conflict like any other line-based text; resolving it means keeping both lines.

### Measurements

The numbers below come from `test/performance/diagram-format-performance.test.js`. Run it with
`node --test --test-reporter=spec test/performance/diagram-format-performance.test.js` to print them
on another machine. They were measured with Node 26 on a desktop x64 processor; timings are the
fastest of three runs, and the range covers several separate test runs.

The size comparison uses one drawing: 500 labelled shapes (a quarter rounded, a third with fill and
stroke colours) connected by 499 bound arrows, 999 objects in total. Each comparison file describes
the same objects and is minified:

- **Excalidraw**: one element per object with every base field of Excalidraw's published element
  type (`id`, `type`, `x`, `y`, `width`, `height`, `angle`, `strokeColor`, `backgroundColor`,
  `fillStyle`, `strokeWidth`, `strokeStyle`, `roughness`, `opacity`, `groupIds`, `frameId`,
  `roundness`, `seed`, `version`, `versionNonce`, `isDeleted`, `boundElements`, `updated`, `link`,
  `locked`), deterministic values in place of random seeds and timestamps, arrow `points` with start
  and end bindings, wrapped in `{type,version,source,elements,appState,files}`. Labels are stored on
  the shape element instead of the separate bound text element Excalidraw writes, which makes the
  Excalidraw file smaller than a real one.
- **tldraw**: a `geo` or `arrow` shape record per object with tldraw's default props, plus two
  binding records per arrow.
- **draw.io**: an `mxCell` per object with the style strings draw.io writes for a default rectangle
  and connector, as plain XML and as the deflated Base64 form.

| Format | Bytes | Bytes deflated | Bytes per object |
|---|---|---|---|
| `.ledgerdraw` | 47,033 | 7,502 | 47.1 |
| `.ledger.json` (version 1) | 100,402 | 10,577 | 100.5 |
| Excalidraw | 485,472 | 28,203 | 486.0 |
| tldraw | 598,020 | 20,882 | 598.6 |
| draw.io XML | 225,706 | 9,785 | 225.9 |
| draw.io compressed | 14,542 | 9,406 | 14.6 |

The `.ledgerdraw` file is 9.7% of the size of the Excalidraw file and 47% of the version 1 file. In
it, a labelled rectangle such as `["s","n1","rect",180,0,140,60,{"t":"Step 1"}]` takes 45 bytes and
a bound arrow such as `["a","e1","n0:e","n1:w"]` 24; the averages over the drawing, including
colours and the newline, are 63.6 and 30.3 bytes.

Pen strokes, 2,000 points each, recorded at three precisions:

| Point precision | Offsets in world units | Offsets in hundredths | Absolute pairs |
|---|---|---|---|
| 1 unit (as the editor records them) | 4.61 bytes per point | 7.83 | 12.01 |
| 0.1 unit | 8.33 | 7.96 | 15.61 |
| 0.01 unit | 10.56 | 7.90 | 17.78 |

Encoding and decoding, including full validation:

| Drawing | Bytes | Encode | Decode |
|---|---|---|---|
| 5,000 objects, including a 2,000-point stroke | 256,339 | 18–24 ms | 21–35 ms |
| 10,000 objects, the drawing limit | 509,938 | 31–54 ms | 30–72 ms |
| 250,000 ink points, the point limit | 1,160,505 | 70–124 ms | 113–156 ms |

Reading the header of the 10,000-object file with `peekHeader` took under 0.1 ms, because only the
first line is parsed. For the 999-object drawing, the version 1 writer took 3.4 ms and its reader
5.9 ms; the version 2 encoder took 4.3 ms and its decoder 5.9 ms (medians of seven runs).
A single transaction that rewrites all 9,999 objects of a 5,000-shape drawing, as one undo step
for a large move, took 99–123 ms including validation of the result.

`test/tooling/diagram-format-merge.test.js` checks the merge behaviour with `git merge-file`: two
branches that move, relabel, restyle and regroup different objects of the same drawing, including
adding members to the same group, merge without conflicts into a valid canonical drawing; two
branches that change the same object conflict on that object's line only.
