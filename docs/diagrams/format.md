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

## Scope

This specification defines the version 2 file format: record structure, options, IDs, limits,
canonical bytes, versioning, extensions and security. It does not define shape geometry from packs,
connector routing, label placement, theming or rendering. The `routing` and `labelPosition` values
are stored by the format; how a renderer draws them is outside it. The LedgerBoard Studio, editor
behaviour and the version 1 `.ledger.json` upgrade path are explicitly LedgerBoard-specific below.

The capitalised words MUST, SHOULD and MAY have the meanings in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).
Each normative rule has a stable `LD-…` identifier. The [semantic rules](#semantic-rules) cover
checks that span records or are not expressed by the per-record schemas. The rationale and examples
are informative; the rule identifiers and their normative words are not.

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

- [Scope](#scope)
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
- [Semantic rules](#semantic-rules)
- [Reading and errors](#reading-and-errors)
- [Compatibility and versioning](#compatibility-and-versioning)
- [Names decision record](#names-decision-record)
- [Security considerations](#security-considerations)
- [Machine-readable files](#machine-readable-files)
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

1. **LD-STR-1:** A file MUST be UTF-8 without a byte order mark. LF MUST separate records; a
   writer MUST end the file with LF. A reader MUST accept CRLF and a missing final LF, and MUST
   reject empty lines (apart from the final line terminator).
2. **LD-STR-2:** Every line MUST be a JSON array whose first entry is a string record tag. A record
   MUST have its fixed positional entries and MAY have one options object, at the position shown
   below. Readers MUST reject unknown record types and option keys.
3. **LD-STR-3:** Line 1 MUST be the header. Each page MUST occur in page order, and its objects MUST
   immediately follow it; an object before the first page MUST be rejected. Objects MUST be listed
   back to front: **file order is paint order**. The first object on a page is painted first and
   the last is on top. There is no separate order list or sort key, so moving an object forward or
   backward is moving its line.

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

**LD-HDR-1:** The header MUST be `["ledgerdraw",2,options]`. The magic MUST be exactly `ledgerdraw`
and the major version MUST be the integer `2`; a reader MUST reject other versions for version 2
decoding. The higher-version read-only convention is separate under [Compatibility and versioning](#compatibility-and-versioning).

**LD-HDR-2:** The options MUST be an object containing `id` and `title`; `title` MUST be plain text
and MAY be empty. `tickets` MAY be omitted; when present it MUST be a list of distinct ticket IDs
matching `AO-[0-9]{3,}`, each at most 4,096 UTF-16 code units, with at most 500 entries. `d` and
`x` MAY be present, and no other header option is allowed. `d` MUST be plain text; `x` MUST be an
extension object.

**LD-HDR-3:** IDs MUST be case-sensitive opaque strings matching `[A-Za-z][A-Za-z0-9_-]{0,63}`.
Implementers SHOULD generate an ID once, not from a label or position. Page IDs MUST be unique
within a drawing; object IDs MUST be unique within their page, so two pages can each have an object
`a`.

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

**LD-PAGE-1:** A drawing MUST have 1–32 pages. The page ID and name MUST be present; the name MUST
be plain text and MAY be empty. A page MAY have no objects.

**LD-PAGE-2:** Page options MAY contain `d` (plain text), `L` (LedgerBoard layer data) and `x`
(extensions); a reader MUST reject other keys.

## Objects

| Tag | Kind | Record |
|---|---|---|
| `s` | shape | `["s", id, ref, x, y, width, height, options?]` |
| `t` | text | `["t", id, x, y, width, height, options?]` |
| `a` | arrow | `["a", id, from, to, options?]` |
| `l` | line | `["l", id, from, to, options?]` |
| `i` | ink | `["i", id, chunks, options?]` |
| `g` | group | `["g", id, options?]` |

**LD-OBJ-1:** `s`, `t`, `a`, `l`, `i` and `g` MUST use the fixed records shown above. The ID
MUST follow `LD-HDR-3`; the remaining positions MUST have the types shown.

**LD-OBJ-2:** A shape's `ref` MUST be one of the four classic shapes `rect`, `roundedRect`,
`ellipse` and `diamond`, or a shape-pack reference `pack.shape` matching
`[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*`, for example `flowchart.decision`. The writer MUST use the
bare names for classic shape kinds; an explicit pack reference such as `basic.rect` is opaque
and is not rewritten as a classic kind. A pack reference is only a name: the file MUST NOT embed
shape geometry. A reader that does not know a pack SHOULD draw a labelled placeholder at the saved
box and MUST preserve the reference when saving.

**LD-OBJ-3:** `x`, `y`, `width` and `height` MUST describe the unrotated box in world units.
Width and height MUST be positive; the right and bottom edges MUST also be in the coordinate
limit. A rotation, when present, MUST turn the box around its centre.

**LD-OBJ-4:** `text` records are free text. Arrows and lines are connectors; an arrow MUST have a
direction and a line MUST NOT. `from` and `to` MUST be [endpoints](#endpoints). Ink MUST store pen
strokes as [chunks](#ink). A group record MUST NOT have geometry: its members point at it; see
[Groups](#groups).

## Options

**LD-OPT-1:** Every option MUST be optional. A reader MUST reject a key that is not listed for
that record type. `t`, `n` and `d` MUST be plain text; style options MUST be accepted on every
object kind so that copying a style between objects never fails. A renderer MAY ignore options
that do not apply to the kind.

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

**LD-OPT-2:** `f` and `s` MUST be `none` or a six-digit `#rrggbb` colour; `tc` MUST be a
six-digit colour and MUST NOT be `none`. Hex digits MAY be uppercase or lowercase on input.

**LD-OPT-3:** A reader MUST reject style values outside the listed enums or ranges.

**LD-OPT-4:** A missing option means the default below. The writer MUST store exactly the fields
the document has, including an explicitly present default; editors SHOULD omit fields that equal
their defaults rather than spelling them out.

**LD-OPT-5:** `r` MUST be a number at least 0 and below 360, and is allowed only on `s` and `t`.
`b` MUST be an array of up to 256 `[x,y]` waypoints and is allowed only on `a` and `l`. `lk`,
when present, MUST be `true`. `g` MUST name a group on the same page; see [Groups](#groups).

**LD-OPT-6:** Numbers, including box values, rotation and style ranges, MUST be finite and lie
on a grid of 0.01. Negative zero MAY be read as zero; canonical writing MUST use `0`.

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
arrowheads. When `as` or `ae` is present it takes precedence. This is LedgerBoard's version 1
compatibility mapping, not an additional rendering rule.

## Endpoints

**LD-END-1:** An endpoint MUST be a free point `[x,y]` of finite grid numbers or a string binding
the end to a node (a shape or text) on the same page.

| Form | Example | Meaning |
|---|---|---|
| `[x,y]` | `[500.5,-40]` | A free point in world units |
| `"id:n"`, `"id:e"`, `"id:s"`, `"id:w"` | `"a:e"` | The midpoint of the north, east, south or west side |
| `"id:c"` | `"a:c"` | The centre |
| `"id:a"` | `"a:a"` | Automatic: where the line toward the other end crosses the outline |
| `"id:@fx,fy"` | `"a:@0.5,1"` | An anchor at fractions of the unrotated box, 0–1 in steps of 0.001 |
| `"id:port"` | `"b:yes"` | A named port that the shape's pack declares |

**LD-END-2:** The compact side and centre spellings MUST be `n`, `e`, `s`, `w` and `c`;
`a` MUST mean automatic attachment.

**LD-END-3:** A reader MUST also accept the full port names `north`, `east`, `south`, `west`,
`center` and `auto`; the canonical form MUST use the corresponding letters.

**LD-END-4:** An anchor MUST use `@x,y`, with each fraction in 0–1 in steps of 0.001. The
spelling MUST use digits, MAY include leading zeros and trailing decimal zeros, and MUST NOT use
signs or exponents. The fractions refer to the unrotated box.

**LD-END-5:** A named pack port MUST match `[a-z][a-z0-9]{0,15}` and MUST NOT be one of the
single letters `n`, `e`, `s`, `w`, `c` or `a`; the full standard names are reserved for their
standard meanings. A reader MUST reject an endpoint that binds to a connector, ink or group.
Version 2 arrows whose two ends are bound MAY form cycles and self-loops; lines and free ends are
not part of that graph. Version 1 drawings still forbid arrow cycles. `b` MUST hold only placed
waypoints, never a generated route.

## Ink

```text
["i","pen",[[1200,3400,12,-4,3.5,5.25],[-10,-10]],{"s":"#e03131","w":3}]
```

**LD-INK-1:** A stroke MUST be a nonempty list of chunks. Each chunk MUST be a flat list of numbers
`[x0,y0,dx1,dy1,dx2,dy2,…]`. The first pair MUST be measured from `(0,0)`, which makes it the
absolute first point; each later pair MUST be the offset from the previous point.

**LD-INK-2:** Each chunk MUST hold 1–256 points; its flat list MUST have an even length from 2 to
512. Chunks MUST be independent: each starts again from `(0,0)`.

**LD-INK-3:** Offsets MUST be finite, in world units on the 0.01 grid, and in ±200,000.

**LD-INK-4:** Decoded points MUST be in ±100,000; a writer MUST compute offsets in whole hundredths
so decoding repeats the original coordinates exactly with no floating-point drift. See
[Why this format](#why-this-format) for the measurements behind that choice.

## Groups

```text
["g","frame",{"n":"Frame"}]
["g","inner",{"g":"frame"}]
["s","a","rect",0,0,140,60,{"g":"inner"}]
```

**LD-GRP-1:** Group membership MUST be stored on members: each member MAY name its direct parent
with `g`; a group record MUST NOT have a member list. A group record MAY sit anywhere on its page
because a group does not change paint order.

**LD-GRP-2:** An object MUST have at most one parent. A named parent MUST exist and MUST be a
group on the same page.

**LD-GRP-3:** Groups MAY nest, but a chain of parents MUST NOT form a cycle. The reader MUST
rebuild each group's members in paint order.

Storing the parent on the member means that grouping or ungrouping an object changes that object's
line only, so concurrent changes to the same group's membership merge.

**LD-GRP-4 (LedgerBoard-specific):** A container is a group with
`x: {"app.ledgerboard.container": {"frame":"<id>","fit":true,"pad":24}}`. `frame` MUST be a node
ID on the same page and a direct member of that group; no node MAY be the frame of two containers.
The group record MAY be anywhere on the page. A generic reader MAY preserve the extension as opaque
data; the reference reader MUST reject it on a non-group object.

**LD-GRP-5 (LedgerBoard-specific):** The extension MUST be an object with `frame`. `fit`, when
present, MUST be a boolean and defaults to `true`. `pad`, when present, MUST be from 0 to 500 in
steps of 0.01 and defaults to 24. Unknown fields MUST be preserved as JSON; a reader MUST NOT execute
them. The frame remains an ordinary shape when the group is ungrouped.

**LD-GRP-6 (LedgerBoard-specific):** An auto-fitted frame is the union of its members, excluding
its own frame, plus `pad` on all sides and an additional 32 units for a header at the top. Nested
containers fit bottom-up; fixed-size inner frames still contribute their frame and descendants.
Hidden and locked members count. An empty auto-fitted container keeps its current frame size.
The frame paints behind its descendants; that display rule does not change file paint order.

## Layers and extensions

**LD-EXT-1:** `x` MAY hold extension data on the header, a page or an object. It MUST be a JSON
object. Extension values are opaque JSON: readers MUST keep them unchanged when saving, and MUST
NOT execute them, render them as markup or fetch anything they name.

**LD-EXT-2:** Extension keys MUST match `[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+`, for example
`org.example.tool`. The dotted namespace is required.

**LD-EXT-3:** An explicitly empty `x` object MUST be preserved when no layer is present. When a
page or object has layer data, an otherwise empty `x` MUST be omitted; a header has no `L` option
and MUST preserve `x` as supplied.

**LD-EXT-4:** Extension data MUST fit the file limit and MUST NOT exceed 32 nesting levels. The
reference reader's extension budget counts 1 per primitive or container, the UTF-16 length plus 2
per string, and the UTF-16 key length plus 3 per object key, across all extensions. Depth is
explained under [Semantic rules](#semantic-rules).

**LD-LAY-1 (LedgerBoard-specific):** `L` on a page holds up to 32 `{id,name,hidden,locked}`
layer records, back to front. LedgerBoard uses this shape and limit; a generic reader MUST preserve
`L` as opaque JSON, not reject it for application-specific shape or values.

**LD-LAY-2 (LedgerBoard-specific):** `L` on an object holds the ID of its layer. LedgerBoard
uses a visible, unlocked `base` layer when a page has no usable layer data; an object without a
known layer belongs to it. The generic format preserves the value without interpreting it.

**LD-LAY-3 (LedgerBoard-specific):** The document model represents layers as `app.ledgerboard.layers`.
On a page or object, a reader MUST reject that key inside `x`; `L` is the only spelling there.
The header has no `L` option, so a reader MUST preserve `app.ledgerboard.layers` if supplied in
header `x`. Other `app.ledgerboard.*` namespaces MAY occur inside `x`.

Other `app.ledgerboard.*` extensions from version 1 remain valid inside `x`. `app.ledgerboard.routing`
set to `true` means `elbow` routing, and `app.ledgerboard.symbol` names a version 1 built-in symbol.
Version 2 editors create pack shapes instead of symbols.

## Limits

A reader MUST reject a drawing that exceeds any version 2 limit below. The rule in each row is
normative; the separate version 1 and editing limits are LedgerBoard compatibility data.

| Item | Limit | Rule |
|---|---|---|
| File size | 4 MiB of UTF-8, before and after canonical writing | LD-LIM-1 |
| Pages | 1–32 | LD-LIM-2 |
| Objects | 10,000 across the whole drawing | LD-LIM-3 |
| Points | 250,000 across all ink chunks and connector waypoints | LD-LIM-4 |
| Points per ink chunk, waypoints per connector | 256 | LD-LIM-5 |
| Text fields (`title`, names, labels, descriptions, tickets) | 4,096 UTF-16 code units | LD-LIM-6 |
| Tickets | 500 | LD-LIM-7 |
| Coordinates | ±100,000 in steps of 0.01, including a box's right and bottom edges | LD-LIM-8 |
| Ink offsets | ±200,000 in steps of 0.01 | LD-LIM-9 |
| JSON nesting | 32 levels on each line | LD-LIM-10 |

**LD-LIM-11 (LedgerBoard-specific):** A version 1 reader MUST retain these separate limits.

| Version 1 item | Limit |
|---|---|
| File size | 4 MiB |
| Pages | 1–16 |
| Objects | 5,000 |
| Points | 100,000 |
| Points per ink chunk, waypoints per connector | 256 |
| Text fields | 4,096 UTF-16 code units |
| Tickets | 500 |
| Coordinates | ±100,000 |
| Ink offsets | n/a (version 1 stores absolute points) |
| JSON nesting | 32 |

**LD-LIM-12 (LedgerBoard-specific):** Editing MUST retain these separate transaction limits; they
are not file-reading limits.

| Editing operations | Limit |
|---|---|
| Version 2 | 20,000 |
| Version 1 and proposals | 500 |

One transaction can move, paste or delete a large selection as a single undo step.

## Canonical form

The writer produces exactly one byte sequence for a given drawing, so equal drawings have equal bytes
and stable digests, and saving an unchanged drawing never changes the file.

- **LD-CAN-1:** A writer MUST use UTF-8 without a byte order mark, LF line endings and a final LF.
- **LD-CAN-2:** A writer MUST use compact JSON with no insignificant whitespace.
- **LD-CAN-3:** A writer MUST sort the keys of every JSON object, including options and extensions
  at any depth, by UTF-16 code unit. Uppercase sorts first, so `L` precedes `d`.
- **LD-CAN-4:** A writer MUST preserve page order and object paint order.
- **LD-CAN-5:** A writer MUST use the shortest number spelling that reads back to the same value,
  as JavaScript's `JSON.stringify` writes it: `20.5`, not `20.50` or `2.05e1`. Negative zero MUST
  be written as `0`.
- **LD-CAN-6:** A writer MUST use port letters instead of full port names and lowercase colours.
- **LD-CAN-7:** Optional entries MUST be written only when the document has them; `tickets` MUST
  be omitted when empty. A page's or object's `L` and `x` MUST split from its extensions; `x`
  MUST be omitted when it would hold only the layer.
- **LD-CAN-8:** A reader MUST accept valid non-canonical input: CRLF, a missing final newline,
  whitespace inside a line, keys in any order, other number spellings, full port names, uppercase
  colours and an empty `tickets` list. Writing that drawing again MUST produce canonical form;
  decoding canonical form and encoding the result MUST return identical bytes.

## Semantic rules

The schemas validate one record, not a complete drawing. A conformance implementation MUST also
apply these rules, in addition to the record schemas:

1. **LD-SEM-1:** An object record MUST follow a page record; it belongs to the most recent page.
2. **LD-SEM-2:** Page IDs MUST be unique across the drawing.
3. **LD-SEM-3:** Object IDs MUST be unique within a page; they MAY repeat on different pages.
4. **LD-SEM-4:** A bound endpoint MUST name an existing shape or text object on the same page;
   it MUST NOT name a connector, ink or group. A pack port need not be known to a generic reader.
5. **LD-SEM-5:** A group parent MUST name an existing group on the same page, not another object
   or an ID on another page.
6. **LD-SEM-6:** Group parent chains MUST NOT cycle, including self-parenting.
7. **LD-SEM-7:** The whole drawing MUST satisfy the page, object and point limits. Objects are
   counted across all pages; points are counted across all ink chunks and connector waypoints.
8. **LD-SEM-8:** A box's right (`x + width`) and bottom (`y + height`) edges MUST be within the
   coordinate limit; decoded ink points MUST be within it after accumulating each chunk's deltas.
9. **LD-SEM-9:** JSON nesting MUST NOT exceed 32 levels on one line, including the record array.
   The extension validator also counts the root extension object: at a header it starts at depth 3,
   at a page 4, and at an object 6. An empty nested container still counts; a primitive does not
   add a model-depth level. Thus `a.b` can hold 29 nested empty arrays at a header, 28 at a page
   and 26 at an object; the next level is rejected.
10. **LD-SEM-10:** The UTF-8 input and canonical output MUST each fit 4 MiB. The extension budget
    in `LD-EXT-4` is separate from the raw line parser and applies across the drawing.
11. **LD-SEM-11:** Canonical encoding MUST preserve page and paint order, sort keys recursively
    and round-trip byte-for-byte; a file with a different byte sequence MAY still be valid input.
12. **LD-SEM-12:** Ink chunks MUST have an even, nonempty flat length and at most 256 points.
13. **LD-SEM-13:** Group members MUST be rebuilt in paint order, independent of where their group
    record is written.
14. **LD-SEM-14:** On pages and objects, `x` MUST NOT contain `app.ledgerboard.layers`; `L` is
    the reserved spelling. The header exception is in `LD-LAY-3`.
15. **LD-SEM-15:** A container frame MUST name an existing node on the same page, be a direct
    member of its group and be unique across containers; `app.ledgerboard.container` MUST occur
    only on groups. The reference reader MUST apply `LD-GRP-4` through `LD-GRP-6`.

## Reading and errors

**LD-ERR-1:** A reader MUST reject the listed problems and MUST report the first problem with a
1-based line number, for example `line 14: unknown option "zz"`. Whole-file problems have no line
number. Acceptance and the line number are normative; message text is informative and another
implementation need not copy it.

**LD-ERR-2:** A reader MUST perform whole-file checks first: non-string or oversized input and
malformed Unicode are whole-file errors; a leading byte order mark is line 1.

**LD-ERR-3:** A reader MUST process records in source order. The first immediate parsing, arity,
option, ID, count or group/endpoint spelling error MUST win over later errors, including model
validation of earlier records.

**LD-ERR-4:** After reading all records, a reader MUST resolve group parents in page order and
parent occurrence order, then validate the header and pages. Model validation MUST visit page IDs
and object IDs in UTF-16 lexicographic order, not paint order; when a cycle is reached, it MUST
report the line of the repeated parent. The line for a dangling endpoint or invalid style is the
record holding it. Within a page, missing-parent checks precede cycle checks, even when a cycle
occurs earlier in paint order.

**LD-ERR-5:** `peekHeader` MUST parse only the first line, ignore a truncated tail and return
`null` for an incomplete or invalid header. It MUST accept a complete header even without a final
LF; higher versions MAY have unknown header keys. The complete header contract is under
[Tools](#tools).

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

## Compatibility and versioning

**LD-VER-1 (LedgerBoard-specific):** A version 1 drawing is a `.ledger.json` file whose first
non-space character is `{`. LedgerBoard MUST preserve its existing reader and writer.
Readers keep reading and writing it with unchanged bytes. Every valid version 1 document becomes a
valid version 2 document by changing only its version number, so upgrading loses nothing. An upgrade
is always explicit: `npm run diagram -- upgrade` and the editor's upgrade command write a new
`.ledgerdraw` beside the original and never change or delete the `.ledger.json`. A file list shows
only the `.ledgerdraw` when both exist in the same folder.

**LD-VER-2 (LedgerBoard-specific):** Detection MUST treat a source whose first non-space
character is `[` as `.ledgerdraw` and any other source as version 1 JSON. It MUST NOT depend on
the file name.

**LD-VER-3:** Version 2 readers MUST reject unknown record types and option keys, so nothing can be
silently dropped. New optional data that older readers MAY safely keep without understanding MUST
go in a namespaced `x` extension. Anything else MUST use a new major version.

**LD-VER-4:** A reader that meets a higher integer version number MUST return the file as
unsupported and read-only, with its original text, and MUST NOT write it. Every future version
MUST keep line 1 in the form `["ledgerdraw",N,{…}]` with `id`, `title` and `tickets` meaning what
they mean here, so older galleries can still list newer drawings. `peekHeader` MUST accept unknown
header keys for versions above 2. A change to the rules for any version SHOULD update canonical
fixtures for both versions, provide an explicit migration that validates its input and output, and
keep a backup or the original file before saving.

## Names decision record

These names are fixed for version 2; version 2 files already exist in the wild. The record is
separate from the application-specific layer and upgrade behaviour:

- **LD-NAME-1:** The magic string MUST remain `ledgerdraw`; it is on line 1 for detection and
  for older galleries to recognise a drawing.
- **LD-NAME-2:** The file extension MUST remain `.ledgerdraw`; it identifies the line format in
  repositories and editor integrations.
- **LD-NAME-3:** The `app.ledgerboard.*` extension namespace MUST remain available and reserved
  for LedgerBoard-owned extensions. `app.ledgerboard.layers` is reserved as described above;
  other names in the namespace remain valid extension data.
- **LD-NAME-4:** The unregistered media type MUST remain `application/vnd.ledgerboard.drawing`.
  It is documentation only; registration with IANA is **undecided** and is not being pursued by
  this specification. No registration or standards status is claimed.

## Security considerations

Drawings arrive from repositories and workspaces that may not be trusted, so the reader assumes the
input is hostile.

- **LD-SEC-1:** A reader MUST check the 4 MiB limit on both string length and UTF-8 length before
  parsing, and MUST reject malformed Unicode.
- **LD-SEC-2:** A reader MUST parse each line as JSON without evaluating data. A second pass MUST
  reject duplicate keys, which a normal JSON parser would resolve silently, and nesting deeper than
  32 levels. The reference implementation uses `JSON.parse` with no reviver.
- **LD-SEC-3:** A reader MUST check record types, positional entries, option keys, style values and
  extension namespaces against allow-lists. It MUST count pages and objects while reading; the
  size limit bounds the rest of the work before validation counts points.
- **LD-SEC-4:** Keys such as `__proto__` MUST NOT reach an object's prototype. Options MUST be
  copied by own-property checks; an option named `__proto__` is unknown, and an extension key MUST
  be a dotted namespace.
- **LD-SEC-5:** Text MUST be plain data. Renderers MUST use text APIs and MUST NOT interpret it
  as HTML, Markdown, links or scripts. Pack references and extensions MUST be inert names and
  data; the format MUST NOT define embedded scripts, images, fonts, URL fields or shape geometry.
  An extension MAY contain an opaque string that happens to look like a URL, but it MUST NOT be
  fetched.
- **LD-SEC-6:** Reading a drawing MUST NOT write it. Writing MUST validate the whole drawing first.

## Machine-readable files

The [JSON Schema entry point](spec/schema/schema.schema.json) is draft 2020-12. The
[record schemas](spec/schema/record.schema.json) validate one line each; the shared schemas cover
IDs, options, endpoints, extension namespaces and JSON data. Relative references stay inside that
directory so it can be copied without other repository files or a network request. The
[conformance manifest](spec/conformance/manifest.json) contains language-neutral cases and
deterministic recipes for large inputs; its [byte checksums](spec/conformance/sha256.json) protect
checked-in files. The [specification directory guide](spec/README.md) explains how to run it.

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
