# Shape packs

A shape pack is a named library of drawing shapes written as plain JSON data. The Studio ships eight
built-in packs, and teams can install further packs (cloud provider icons, network symbols, domain
notations) from local files without changing the renderer, the file format or the editor. A pack
never executes code: coordinates are bounded arithmetic expressions, and an original SVG is shown
only as an isolated image, never inline in the drawing.

`src/webview/diagram-packs.mjs` implements the registry, the validator and the geometry engine.
`src/webview/diagram-pack-basic.mjs` holds the built-in packs. `src/webview/diagram-render.mjs`
draws the result.

## Installing a pack

1. Open **Diagrams** and choose **Shapes** in the sidebar. Select **Shapes and icons**.
2. Choose **Add pack…** and select a file ending in `.ledgerpack.json`. The Studio validates it
   and shows its name, ID, version, shape count, licence, origin and destination. Nothing is copied
   until you choose **Install pack**. The first five validation errors are shown when a file is
   invalid; it is not registered or copied.
3. Confirm to copy the file, unchanged, into `diagrams/packs/` beside the diagrams. Commit that
   file with your repository to share it with the team. It loads in both VS Code and the web app
   when the Studio opens or the folder changes; the web app also refreshes on focus.

The manager lists built-in and installed sets with their name, count and a **Show** switch. Turning
it off hides a set from the category palette, library search and quick create on this device only;
drawings still render. Version, licence and origin are under **Details**. **Remove** asks for
confirmation for a manually installed pack and removes the local file (to the trash in
VS Code, permanently in the web app). Drawings that use it keep their dashed placeholders and
tooltips; install it again to restore their shapes. A missing-pack notice names every unregistered
pack an open drawing uses and opens the manager without blocking editing. The file picker can read
an explicitly chosen local file outside `diagrams/`; pack management never follows links or reaches
outside the diagrams folder.

For [Azure](packs/azure.md), [AWS](packs/aws.md) and [Google Cloud](packs/google.md), choose
**Add icons** on the cloud tab to select the vendor ZIP, or **or a folder** for an unpacked folder.
The full set stays on this device (browser storage or one file per set in VS Code global storage);
nothing is uploaded. When a drawing
uses an icon, LedgerBoard shares only that icon as a small pack in `diagrams/packs/`. Another
computer can open it without the ZIP, including in a project ZIP, a folder, OneDrive or GitHub.
**Remove icons from this device** removes only the device set and never changes a drawing. A
project's existing icon wins when a newer device set has different artwork under the same name.
If an individual picture is too large, invalid UTF-8 or unsafe, LedgerBoard skips it and reports
how many could not be used; the other icons are still added.

The root `diagrams/packs/` is reserved for pack files. It is hidden from the diagram tree when it
is empty or holds only `*.ledgerpack.json` entries. An existing folder named `packs` (in any letter
case) remains a normal diagram folder when it also holds ordinary files or subfolders; its
diagrams and folders remain usable, and pack files are hidden from the tree. Nested folders such as
`Team/packs/` are always ordinary diagram folders. Remove managed pack files in **Shapes and icons** before
renaming, moving or deleting a root `packs/` that contains them.

Files are strict UTF-8 without a byte-order mark. A project pack file is at most 4 MiB; device
icon sets may exceed that and are limited to 8 MiB of SVG artwork. The folder holds at most
2,048 pack files and 64 MiB in total. The ID must not collide with a built-in or another valid
installed pack. Built-ins always win; if external files have the same ID, the file that already
owns it keeps it, otherwise the first filename in natural order wins and the others show a conflict.
Official project fragments are the exception: one file per used icon can share a provider ID, and
two different icons cannot overwrite each other. The same icon filename is idempotent; an existing
project icon is kept if its artwork differs.
Invalid, oversized and linked entries are never registered. Loading never writes or executes data.
The host inspects at most 5,000 directory entries if a user folder named `packs` holds unrelated
files, and reports that limit instead of guessing.
There is no registry, marketplace, remote fetch or runtime dependency.

## Future proposal: pack-supplied templates

The Studio's [reference templates](README.md#new-from-template) are built in. They use original
art by default; **Use official icons** selects device-installed cloud artwork when available and
remembers an opt-out. A future pack-format change could let an installed pack supply reference diagrams, with
validation and provenance alongside its shapes. This is a proposal only: the current format does
not accept templates, and installing a pack does not add gallery entries or fetch anything.

## How drawings refer to shapes

A v2 drawing stores a pack shape as an object of kind `shape` whose `shape` field is a *shape ref*,
`<pack>.<shape>`:

```json
{ "kind": "shape", "shape": "flowchart.document", "box": [40, 40, 140, 80], "text": "Invoice" }
```

The four classic kinds `rect`, `roundedRect`, `ellipse` and `diamond` are shapes of the `basic` pack
that keep their bare ids as refs. Version 1 symbols (`app.ledgerboard.symbol` on a classic node)
resolve to the matching shape in the `symbols` pack, so v1 drawings keep their look.

A drawing that names a shape no registered pack provides still opens and saves unchanged. The
renderer draws a dashed placeholder box with the object's text, or `?` if it has none, and a tooltip
naming the missing ref.

## Pack format

```json
{
  "format": 1,
  "id": "network",
  "name": "Network",
  "version": "1.0.0",
  "license": "MIT",
  "origin": "Original geometry",
  "description": "Optional, up to 400 characters.",
  "categories": [{ "id": "devices", "name": "Devices" }],
  "shapes": [ ]
}
```

| Field | Rule |
| --- | --- |
| `format` | Always `1`. |
| `id` | `[a-z][a-z0-9-]{0,31}`, unique among registered packs. It is the first half of every shape ref. |
| `name`, `version`, `license`, `origin` | Required text, at most 80 characters. `license` and `origin` are the provenance shown to users. |
| `description` | Optional text, at most 400 characters. |
| `categories` | 1 to 32 `{id, name}` entries with unique ids. Palettes group shapes by category. |
| `shapes` | 1 to 2,048 shapes with unique ids. |

Unknown fields are rejected at every level, so a typo fails loudly instead of being ignored.

### Shape

| Field | Rule |
| --- | --- |
| `id` | `[a-z][a-z0-9-]{0,31}`, unique in the pack. |
| `name` | Required text, at most 80 characters. |
| `fullName` | Optional non-empty text, at most 80 characters. The palette uses it for the tooltip and search when a short name is clearer. |
| `category` | The id of one of the pack's categories. |
| `keywords` | Optional, at most 24 words of at most 40 characters, used by search. |
| `size` | Default `[width, height]` for a new object, each from 1 to 4096. |
| `resize` | Optional `free` (default), `square` (keep width equal to height) or `aspect` (keep the default proportions): the constraint an editor applies while resizing. |
| `container` | Optional boolean, default `false`. `true` inserts an empty, auto-fitted container with this shape as its frame. The built-in `basic.frame`, `azure-groups`, `aws-groups` and `cloud-boundaries` shapes set it. The flag does not change an existing ungrouped shape. |
| `params` | Optional, at most 8 named numbers: `{ "r": { "default": 12, "min": 0, "max": 500 } }`. Names follow `[a-z][a-z0-9]{0,15}` and cannot be `w`, `h`, `min`, `max` or `clamp`. |
| `geometry` | 1 to 16 paths, painted in order. The first path is the shape's body. |
| `ports` | Optional, at most 32 connection points. |
| `textBox` | Optional `{x, y, width, height}` of expressions: where the label is laid out. |
| `labelTitle` | Optional boolean, default `false`. `true` defaults to top-aligned, centred text with 1.35 line spacing. The first authored paragraph is bold and 1 px larger, including when it wraps; later paragraphs are regular. The built-in `services` shapes use it. |
| `outline` | Optional `path` (default) or `box`; see [Outline](#outline). |
| `style` | Optional defaults: `fill`, `stroke` and `textColor` (`#RRGGBB`; `fill` and `stroke` also accept `none`), `dash` (`solid`, `dashed` or `dotted`), `textAlign` (`left`, `center` or `right`) and `verticalAlign` (`top`, `middle` or `bottom`). Used when the object's own style leaves them unset. |
| `legacyKind` | Only for shapes that re-express a v1 symbol: the classic kind the symbol was drawn on. |

### Paths

A path is a command path, an icon path or an original SVG image.

A **command path** is `{ "d": [command, ...] }` with 1 to 160 commands. Each command is an array that
starts with an absolute SVG command letter. Arguments are numbers or expressions:

| Command | Arguments |
| --- | --- |
| `["M", x, y]` | Move. Every path starts with one. |
| `["L", x, y]` | Line. |
| `["H", x]`, `["V", y]` | Horizontal or vertical line. |
| `["C", x1, y1, x2, y2, x, y]` | Cubic Bézier curve. |
| `["Q", x1, y1, x, y]` | Quadratic Bézier curve. |
| `["A", rx, ry, rotation, largeArc, sweep, x, y]` | Elliptical arc. The two flags must be the literal numbers `0` or `1`. |
| `["Z"]` | Close the subpath. |

Coordinates are local to the object's box: `(0, 0)` is its top-left corner and `(w, h)` its bottom
right. Results are rounded to two decimal places. An arc with a zero radius becomes a straight line,
as SVG specifies.

An **icon path** carries literal SVG path data drawn in its own coordinate space and scaled
uniformly into a frame:

```json
{ "icon": { "viewBox": [0, 0, 24, 24], "d": "M4 4h16v16H4z" },
  "frame": { "x": "w/2-12", "y": 8, "width": 24, "height": 24 },
  "fill": "none", "strokeWidth": 1.5, "round": true }
```

The icon is centred in `frame` (the whole box when omitted) at the largest scale that fits, keeping
its aspect ratio. Icon data may only use path command letters, digits, signs, decimal points,
exponents, commas and spaces, and is at most 16,384 characters (1 MiB in total per pack). Its stroke
width is in icon units and is not overridden by the object's stroke width, so pictograms stay crisp.

An **original SVG image** uses `{ "svg": "<svg ...>...</svg>", "frame": { ... }, "tile": false }`.
The source is preserved as supplied, including gradients, clipping, masks, `use` and styles. It is
always rendered as an isolated SVG image, never inline; scripts cannot run and external resources
cannot load. Scripts, event handlers, `foreignObject`, external references, executable styles and
custom entities are refused. Standard XML entities, repeated IDs and a style element are accepted.
The allowed filters are `feColorMatrix`, `feFlood`, `feBlend`, `feOffset`, `feMerge`,
`feMergeNode`, `feComposite`, `feComponentTransfer` with its functions, and `feGaussianBlur` with
standard deviation at most 50; expensive filters such as `feTurbulence` are refused.
An optional `tile: true` places a light tile behind dark artwork on a dark canvas. SVG source is at
most 256 KiB per image and 8 MiB in total per pack; the 4 MiB cap applies to project pack files,
not to device icon sets.
Official imports choose a tile for dark-only Azure and Google artwork; paired AWS artwork uses its
vendor-supplied dark companion without a tile.
Local `use` references may draw at most 20,000 expanded elements; cycles and larger expansions are refused.
An optional `darkSvg` holds the vendor's companion artwork for dark canvases. It is validated and
rendered as a separate isolated image; the base `svg` remains the light-canvas artwork.

Both kinds accept paint options:

| Option | Meaning |
| --- | --- |
| `fill`, `stroke` | A paint role: `fill` and `stroke` take the object's (or theme's) colours, `none` paints nothing, `#RRGGBB` is a fixed colour. Defaults: `fill` and `stroke`. |
| `strokeWidth` | 0 to 100. The object's own `strokeWidth` overrides it on command paths. |
| `opacity` | 0 to 1. |
| `round` | `true` for round line caps. Joins are always round. |
| `fillRule` | Optional `nonzero` (default) or `evenodd`; `evenodd` alternates filled and empty regions when a path crosses itself or contains nested subpaths. |

Use the `fill` role for the body and `fill: "none"` for interior details such as the lid of a
cylinder or the fold of a note, so recolouring an object recolours the whole shape consistently.
When the board is drawn in forced colours (the renderer's `forcedTheme`), every visible stroke,
including a fixed `#RRGGBB` one, uses the system text colour so outlines stay legible; fixed fills
keep their colour, and shadows, opacity and custom text colours are dropped. Exported SVG and PNG
files never use system colours: the Studio and the command line export in the light theme, and an
export that asks for `forcedTheme` gets the light theme instead.

Icon paths are glyphs, so their `stroke` role takes the same ink as the object's label rather than
the outline colour: the object's stroke while it keeps a 4.5:1 contrast with a `#RRGGBB` body fill,
otherwise near-black or white, whichever contrasts more. A pale gear on a light blue service shape
therefore draws dark. In forced colours a glyph on an authored fill takes near-black or white the same
way, and one on an unfilled body takes the system text colour.

## Building a pack from SVG files

From a repository checkout with Node 22, convert a folder of SVG icons you have permission to use:

```shell
npm run diagram -- pack-from-svg INPUT_DIR OUT_DIR --id PREFIX --name TEXT --license TEXT --origin TEXT
    [--map MAPPING.json] [--size 64] [--split category|count] [--strict] [--paths]
```

`--id` is the lowercase pack prefix (for example `cloud`). `--name`, `--license` and `--origin`
are required, nonempty text, up to 80 characters each. State the licence and origin yourself: the
tool does not infer them or verify redistribution rights. The input is scanned recursively for
regular `.svg` files; symlinks are ignored. The output directory must not exist and cannot be inside
the input directory; an output parent that is a regular file is refused with a directory diagnostic.
The command never changes the input or overwrites anything, and never contacts a service. It reads
at most 4,096 SVG files, 20,000 directory entries and 32 directory levels; each
SVG or mapping file is at most 256 KiB, with at most 8,192 XML elements, 128 attributes per element
and 32 levels of nesting.

An optional mapping is a JSON object keyed by filename pattern, or an array of objects with a
`pattern` field:

```json
{
  "compute/*.svg": { "category": "compute", "keywords": ["cloud"] },
  "compute/server.svg": { "id": "server", "name": "Cloud Server", "category": "compute" }
}
```

The optional `mapping` wrapper may also carry `version` and `packId` metadata, as in the
[Azure mapping](packs/azure.map.json) and [AWS mapping](packs/aws.map.json). Both are optional
strings; `packId` must be a valid lowercase pack ID. They document the icon-set version and
suggested prefix without changing the converter's explicit `--id`.

Patterns match relative paths; patterns without `/` also match basenames. `*`, `?`, `**/` and
simple character classes such as `[ab]` are supported. An exact filename wins over a wildcard
filename; otherwise the most literal pattern wins, and ties keep mapping order. IDs must match
`[a-z][a-z0-9-]{0,31}` and mapped IDs must be unique. Without a
mapping, names come from filenames (`network-router.svg` becomes `Network Router`), IDs use a
lowercase slug with a numeric suffix for collisions, and the category is `Icons`. Categories are
grouped by their lowercase slug; a mapped category label is shown as supplied or title-cased from
its slug. The official Azure filename prefix (digits, `-icon-service-`) and AWS `Arch_`/`Res_`
prefixes and size suffixes are removed before deriving fallback names and IDs; explicit mappings
still win. AWS fallback names preserve filename case, including `DynamoDB` and `GameLift`.
Keywords are optional, up to 24 words of at most 40 characters each.

`--size` is the nominal artwork side (default `64`, from `1` to `4096`). Each shape keeps its
aspect ratio in a square artwork frame above a 24-unit label box; at the default size the shape is
`64 × 88`. The artwork is centred in the frame, keeps the SVG aspect ratio, and has four side
ports. Recolouring an object never changes the fixed artwork colours.

The output is canonical sorted JSON with LF endings: `<id>.ledgerpack.json` and `report.json`.
The report has `summary` counts and an `icons` list with each relative `file`, `id`, `status`,
`reasons` and (when converted) `pack`; `packs` lists output IDs, filenames and shape counts.
Each icon is one of:

| Status | Meaning |
| --- | --- |
| `exact` | The original SVG was preserved without a known loss. |
| `approximated` | With the optional `--paths` legacy mode, the icon is included and the report gives each loss: gradients use a solid stop; non-uniform arcs and strokes may be approximated. |
| `skipped` | The whole icon is excluded, and the report gives the reason: for example, no drawable geometry or, with `--paths`, unsupported features. Active or external SVG content fails validation rather than being fetched. |

By default, the converter preserves safe SVG source exactly, including gradients, masks, clipping,
styles, entities in titles and repeated IDs. `--paths` opts into the legacy converter: it supports
`svg` view boxes and dimensions, groups, paths, rectangles, circles, ellipses,
lines, polylines and polygons; translate, scale, rotate and matrix transforms; fixed colours (hex,
named or RGB), `fill`, `stroke`, `fill-rule`, simple class selectors and inline style. Internal
`use` references are supported; external references are never fetched. Adjacent paths with identical
paint merge into one `d` without changing paint order. With `--strict`, any approximated or skipped
icon fails the command and nothing is written. Without it, skipped icons are reported and omitted;
if none can be converted, only `report.json` is written.

By default, or with `--split count`, a pack is split only when it would exceed 2,048 shapes, 8 MiB
of original SVG data (1 MiB in `--paths` mode), 32 categories or the 4 MiB pack file cap. Count
packs keep filename order and use IDs such as `cloud-1`,
`cloud-2`. With `--split category`, each mapped category gets its own pack when there is more than
one category (for example `cloud-compute`); a category that exceeds a cap is split further
(`cloud-compute-1`, `cloud-compute-2`). The pack's own `validatePack` runs on every output before
anything is written. Install the generated files through [Shapes and icons](#installing-a-pack); the Studio
still limits its folder to 2,048 packs and 64 MiB.

## Expression language

Wherever a coordinate, size or port position is expected, a pack may give a number or an
expression string:

```text
expression := sum
sum        := product (("+" | "-") product)*
product    := unary (("*" | "/") unary)*
unary      := "-" unary | primary
primary    := number | name | call | "(" sum ")"
call       := ("min" | "max") "(" sum ("," sum){1,7} ")" | "clamp" "(" sum "," sum "," sum ")"
number     := digits with an optional fraction of up to six digits
```

- `w` and `h` are the object's width and height; parameters are available by name.
- `clamp(value, low, high)` limits `value` to the range.
- A result that is not finite, such as a division by zero, evaluates to `0`.
- An expression is at most 160 characters and 80 tokens and nests at most 12 levels deep.
- There are no strings, properties, comparisons, loops, assignments or user-defined functions, and
  nothing is ever passed to a JavaScript evaluator: the module parses each expression into a tree of
  arithmetic closures once, when the pack is registered.

Examples:

| Expression | Purpose |
| --- | --- |
| `min(r,w/2,h/2)` | A corner radius that never exceeds half the box. |
| `w-min(w/2,h*0.8)` | Where a block arrow's head starts: proportional, but never longer than half the shape. |
| `clamp(w*tail,10,w-34)` | A callout tail position, adjustable through the `tail` parameter but kept off the corners. |
| `min(w,h)*0.2` | A fold that scales with the smaller side, so thin shapes stay tidy. |

`evaluateShapeExpression(source, variables)` evaluates one expression, which is useful when
authoring and testing a pack.

## Geometry

`shapeGeometry(ref, width, height, params)` returns frozen geometry in local box coordinates:

```js
{
  paths: [{ d: 'M0 0 H140 ...', fill: 'fill', stroke: 'stroke' }, ...],
  ports: [{ id: 'north', x: 70, y: 0, dx: 0, dy: -1 }, ...],
  textBox: { x: 8, y: 4, width: 124, height: 52 },
  outline: [[0, 0], [140, 0], [140, 60], [0, 60]],
}
```

Icon paths keep their source `d` and add `transform: {x, y, scale}`. Results are memoised per ref,
size and parameter values in a bounded cache of 1,024 entries, and registering or unregistering a
pack clears it. `shapeGeometryOf(object)` does the same for a node object, taking its ref from
`shapeRef(object)` and its parameters from `shapeParams(object)`. Unknown refs return `undefined`.

### Parameters

A parameter value comes from the object, falls back to the declared `default` and is always clamped
to `min`..`max`. An object's `style.cornerRadius` drives the parameter `r`, which the rectangle,
rounded rectangle, rounded note and v1 symbol shapes use for their corners.

### Ports

Every shape has the four side ports `north`, `east`, `south` and `west`. Unless the pack declares one
explicitly, each sits where a ray from the box centre in that direction leaves the outline, so
connectors attach to the visible edge of a triangle or a cloud rather than to its bounding box.

Extra ports need an id, a position and a direction:

```json
{ "id": "tail", "x": "w*0.1", "y": "h", "dir": "south" }
```

`dir` is `north`, `east`, `south`, `west` or a non-zero `[dx, dy]` vector, which is normalised. It is
the direction a connector leaves the port. `center` and `auto` are reserved for connector ends.

### Text box

The text box is where the renderer wraps and aligns the object's label. Without one, a shape uses an
inset of `min(8, w/4)` horizontally and `min(4, h/4)` vertically. The result is clamped to the
object's box. Shapes whose interior is smaller than the box declare their own, such as the inscribed
square of an ellipse or the space above a document's wave.

### Outline

The outline is a polygon of at most 64 points used for hit testing, connector attachment and
side ports. It is derived from the first subpath of the first path: curves are flattened (12 steps
per cubic, 8 per quadratic, one point every 15 degrees of an arc), then the least significant
vertices are removed until 64 remain, which keeps the corners and silhouette. Points run in a
consistent winding order. A shape whose body is an icon, an open stroke (a bracket or divider) or a
degenerate path uses its box, as does any shape that sets `"outline": "box"`.

## Registering and using packs

| Function | Purpose |
| --- | --- |
| `validatePack(pack)` | `{ok, errors}` with one message per problem, such as `shapes[2].geometry[0].d[3]: L takes 2 arguments`. Nothing is registered. |
| `parsePackSource(source)` | Reads strict UTF-8 JSON text without registering it; returns `{ok, errors, totalErrors, id?, pack?}` with only the first five validator errors. |
| `packByteLength(text)` | UTF-8 bytes, bounded once the 4 MiB pack limit is exceeded. |
| `registerPack(pack)` | Validates, deep-copies and deep-freezes the pack and makes its shapes resolvable. Throws an `Error` listing the first five problems, or if the id is already registered. Returns the frozen record. |
| `unregisterPack(id)` | Removes a pack. Drawings that use its shapes show placeholders until it returns. |
| `listPacks()` | Frozen pack records in registration order; each shape carries its canonical `ref` and `pack`. |
| `packRegistryVersion()` | Increments when a pack is registered or removed, so geometry caches can invalidate without editing a drawing. |
| `resolveShape(ref)` | The frozen shape definition, or `undefined`. |
| `shapeRef(object)` | The ref an object draws: a classic kind, a `shape` object's ref, or the `symbols` shape for a v1 symbol. |
| `searchShapes(query, {limit, packs})` | Refs matching every word of the query, best first; `packs` optionally limits the registry records searched. |
| `packLimits` | Every limit above, as a frozen object. |

Search scores each query word against the shape's name, id, keywords, category and pack. An exact
name or id ranks first, then a prefix, then a word in the name, then keywords, then substrings.
Ties keep registration order, and an empty query lists every shape.

### Bundling a built-in pack (contributors)

The eight built-ins are registered in `src/webview/diagram-pack-basic.mjs`. Only add a built-in
when it is intended to ship with the extension: record `license` and `origin` truthfully, confirm
redistribution rights, add provenance below, and test every shape's geometry at several sizes.
Users and teams should install local packs instead; do not bundle a team-specific pack.

## Security model

- Packs are data. Validation copies the input through JSON, so only plain values reach the
  registry (functions, prototypes and accessors are not kept), and the stored copy is deep-frozen.
- Expressions are parsed by a small bounded parser into arithmetic closures. Nothing is evaluated as
  JavaScript, and identifiers are limited to `w`, `h`, declared parameters and three functions.
- Icon data is limited to path command letters and numbers, so it cannot carry markup, links or
  references. The renderer serialises every value through text APIs and escapes it in exported SVG.
- Size limits bound every list, string and expression, and the geometry cache is bounded.
- A pack cannot change other packs, the file format, the theme or the editor; unregistering it only
  turns its shapes into placeholders.

## Limits

| Limit | Value |
| --- | --- |
| Pack file size as JSON | 4 MiB (4,194,304 bytes of serialised UTF-8); device icon sets use the artwork limit instead |
| Shapes per pack, categories per pack | 2,048, 32 |
| Paths per shape, commands per path | 16, 160 |
| Ports, parameters | 32, 8 |
| Keywords per shape, characters per keyword | 24, 40 |
| Expression length, tokens, nesting depth | 160 characters, 80 tokens, 12 levels |
| Icon data per path, per pack | 16,384 characters, 1 MiB |
| Original SVG data per image, per pack | 256 KiB, 8 MiB |
| Default size per side | 1 to 4096 |
| Outline points | 64 |
| Cached geometries | 1,024 |

## Built-in packs

| Pack | Shapes | Categories | Origin | License |
| --- | --- | --- | --- | --- |
| `basic` (Basic shapes) | 38: rectangle, rounded rectangle, ellipse, diamond, circle, triangles, polygons, star, cross, heart, cloud, cylinder, cube, document, folder, ring, note, callouts, block arrows, chevron, step, frame, braces and brackets | Shapes, Callouts, Block arrows, Containers | Original LedgerBoard geometry | MIT |
| `flowchart` (Flowchart) | 28: the common flowchart symbols, including process, decision, terminator, data, documents, stored data, database, delay, display, off-page and on-page connectors, summing junction and or | Flowchart, Connectors | Original LedgerBoard geometry | MIT |
| `symbols` (Symbols) | 7: the v1 symbols handoff, check, service, store, router, button and input | Process, Systems, Wireframe | Original LedgerBoard geometry | MIT |
| `annotation` (Annotation) | 10: note, sticky note, comment, bracket label, divider, badge, tag, highlight, banner and number marker | Notes, Markup | Original LedgerBoard geometry | MIT |
| `azure-groups` (Azure groups) | 6: subscription, resource group, virtual network, subnet, region and availability zone; container boundaries without service icons | Boundaries | Original LedgerBoard geometry | MIT |
| `aws-groups` (AWS groups) | 8: AWS Cloud, Region, Availability Zone, VPC, public subnet, private subnet, security group and Auto Scaling group; container frames without vendor artwork | Groups | Original LedgerBoard geometry | MIT |
| `cloud-boundaries` (Cloud boundaries) | 11: Azure resource group, virtual network and subnet; AWS Cloud, VPC, public and private subnet; Google Cloud project, region, VPC network and subnet. Thin, tinted frames with top-left names | Azure, AWS, Google Cloud | Original LedgerBoard geometry | MIT |
| `services` (Services) | 20 vendor-neutral icons: people, web page, gateway, container, database, queue, email, events, function, cache, cluster, server, storage, security, secret, monitoring, internet, phone, load balancer and AI model | Services | Original LedgerBoard artwork | MIT |

`builtInShapePacks` exports these definitions exactly as registered. The v1 symbols also keep their
own provenance rows in [the diagram README](README.md#built-in-symbol-provenance).
The original service SVGs and their [pack data](../../images/service-icons/services.ledgerpack.json)
are committed under `images/service-icons/`; no vendor artwork or external assets are used.
`cloud-boundaries` provides the current cloud frames; `azure-groups` and `aws-groups` stay unchanged
for existing diagrams. The new frames have 8 px corners, top-left names and a separate surface path
under each tint. The surface and tint use `opacity` so the boundary and label remain legible in
both themes; the Azure subnet uses only the surface.

The [Azure architecture import guide](packs/azure.md) explains how to build local icon packs from
Microsoft's official download and its current terms. The [mapping](packs/azure.map.json) records
service names and categories, not artwork; it is not bundled as a pack. The
[sample drawing](packs/azure-sample.ledgerdraw) uses only original boundaries and basic shapes.

The [AWS architecture import guide](packs/aws.md) explains how to build local icon packs from
Amazon's official download and its current terms. The [mapping](packs/aws.map.json) records service
and resource names, categories and keywords, not artwork; it is not bundled as a pack. The
[sample drawing](packs/aws-sample.ledgerdraw) uses only original group frames and basic shapes.
