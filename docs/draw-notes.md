# Draw decision note profile (v1)

The [local flowchart editor](draw-editor.md) edits this profile visually or through keyboard forms.

A Draw decision note is an optional, ordinary Markdown file that explains one design change: what
changes, why, what must stay the same, and the flow it affects as a Mermaid flowchart. GitHub
renders it in a pull request without LedgerBoard installed, and it works without a board.

Notes are not part of the board bundle. A board remains the three files `BOARD.md`,
`KANBAN-CONFIG.md`, and `KANBAN-HISTORY.md`; a note adds no card field, history event, or file to
the board ZIP, and older LedgerBoard versions open and save the same board unchanged.

- Copyable template: [`docs/draw/note-template.md`](draw/note-template.md)
- Worked example: [`docs/draw/examples/receipt-delivery/`](draw/examples/receipt-delivery/README.md)
- Reference reader: `src/webview/draw-note.js` (pure, no I/O, no dependencies)
- [Offline PR review command](draw-review.md): one command for people and local agents, with
  deterministic Markdown/JSON and explicit base verification.

## Note structure

````markdown
<!-- ledgerboard-draw-note: v1 -->
# Deliver receipts through a queue

Ticket: [AO-002](../board/BOARD.md)

## Reason

Checkout stops calling the mailer directly.

## Unchanged

Payment authorization stays synchronous.

## Flow

```mermaid
flowchart LR
    checkout["Checkout service"]
    mailer["Receipt mailer"]
    checkout -->|"send receipt"| mailer
```
````

| Part | Rule |
| --- | --- |
| Profile marker | The first line is exactly `<!-- ledgerboard-draw-note: v1 -->`. It is invisible on GitHub and opts the file in. A file without it is ordinary Markdown and is never treated as a note. |
| Title | Exactly one level-1 ATX heading (`# ...`), non-empty. |
| Ticket | Optional. At most one `Ticket:` line between the marker and the first `##` heading. |
| Reason | Exactly one `## Reason` section with visible text: what changes and why. |
| Unchanged | Exactly one `## Unchanged` section with visible text: the explicit non-change a reviewer should verify. |
| Flow | Exactly one `## Flow` section containing the note's only ```` ```mermaid ```` fenced block. |
| Other content | Any other headings, prose, lists, links, comments, and non-Mermaid code blocks are allowed anywhere and are preserved byte for byte. |

Headings are matched exactly and case-sensitively. Headings inside code blocks are ignored. Use LF
line endings and UTF-8; a byte-order mark is tolerated.

### Ticket reference

| Form | Meaning |
| --- | --- |
| `Ticket: AO-002` | A ticket on the board that opens the note. The ID is board-relative. |
| `Ticket: [AO-002](../board/BOARD.md)` | The same, with the relative path to that board's `BOARD.md`. The target must be relative and end in `BOARD.md`. |
| `Ticket: <https://github.com/owner/repo/issues/12>` | An issue URL, also accepted as a bare `https://` URL or `[text](https://...)`. It is an opaque link. |
| No `Ticket:` line | A standalone note. It is complete and valid without a ticket. |

No reader fetches a URL, opens a linked board, or creates a ticket to interpret a note. A tool that
already has a board open may check the ID against that board's card IDs: a missing ticket is
reported as not found, and the note stays valid, readable, and unchanged. A URL is only ever
displayed as a link.

### Where a ticket's note lives

LedgerBoard opens a ticket's note from one fixed location: `draw/<ticket-id>.md` beside the
board's `BOARD.md`, with the ID in lowercase (for example `draw/ao-002.md` for AO-002). A new
note created there links back with `Ticket: [AO-002](../BOARD.md)`. LedgerBoard never scans other
folders, follows links to find a note, or writes into `BOARD.md`, `KANBAN-CONFIG.md`, or
`KANBAN-HISTORY.md` for a note.

A file at that location is reported, not adopted, when it names another ticket, links to another
board, or is not a Draw note. It is never overwritten as a side effect of opening it.

### Saving a note

Every save rereads the note file first and writes only when the file still matches the version
the user opened. A file that changed, appeared, or disappeared since then is reported as a
conflict, and the user's version is kept in the editor for comparison, reload, saving as a new
file, or download. A new note is created only when no file exists at that moment. The reread and
the write are separate steps, so this check narrows the window for a concurrent edit but is not an
atomic conditional write. After writing, LedgerBoard reads the file back and reports any mismatch
as uncertain rather than as saved. In VS Code, a save also waits while the same file has unsaved
changes in an editor tab.

## Flowchart grammar

The canonical flowchart uses three kinds of statement, one per line:

```text
flowchart LR                              header: flowchart and one direction (TB, TD, BT, LR, RL)
    checkout["Checkout service"]          node: stable ID, quoted display label
    checkout --> mailer                   directed edge
    checkout -->|"send receipt"| mailer   directed edge with a label
```

- **Node IDs are the identity.** An ID is 1-64 characters of lowercase letters, digits, and
  underscores, starting with a letter, and is not a Mermaid keyword (`end`, `graph`, `flowchart`,
  `subgraph`, `direction`, `style`, `linkStyle`, `classDef`, `class`, `click`, `call`, `href`,
  `default`). Changing a label renames a node for display; it does not create a new node. Tools
  must keep an ID when its label changes.
- **Every node is declared** once with a label before it is used. An edge may only connect
  declared nodes.
- **An edge is identified by its ordered pair** `from --> to`. Its label is an attribute of that
  edge. `a --> b` and `b --> a` are different edges; a self-loop is allowed.
- **Labels are plain text**: 1-100 characters, no leading or trailing space, and none of
  `"` `` ` `` `<` `>` `#` `|` `\` or control characters. This keeps a label free of Mermaid
  entity codes, Markdown strings, and HTML, so the source text is exactly what renders.

### Canonical form and deterministic output

The canonical block body is the header, then every node declaration, then every edge, each on its
own line, indented with four spaces, with single spaces around `-->`, no blank lines, and no
trailing whitespace. Tools never reorder statements: nodes and edges are written in their existing
order, a new node follows the last declaration, and a new edge follows the last edge. The same
graph therefore always produces the same bytes, and opening and saving an unchanged note produces
no diff.

A valid flow that is not canonical (for example, extra blank lines or an edge before a declaration)
is reported as a `non-canonical-flow` warning. It is still supported; a tool that writes the flow
emits the canonical form and leaves the rest of the note unchanged.

When a tool rewrites a flow, it replaces only the lines between the fences. Title, ticket, prose,
other sections, comments, and line endings are preserved exactly.

## Outside this profile

These are valid Mermaid or valid Markdown, but outside v1. A note that uses them is
**unsupported**: it is displayed as source, read-only, and never rewritten, reformatted, or
partially dropped. Mermaid directives are never executed and nothing is fetched.

- Other diagram types (`sequenceDiagram`, `classDiagram`, `stateDiagram`, `erDiagram`, `gantt`,
  and the rest) and the `graph` keyword.
- Front matter (`---`) and `%%{init: ...}%%` directives in the block.
- A flowchart header without a direction.
- Subgraphs, `direction` inside the chart, `style`, `classDef`, `class`, `:::`, `click`, `linkStyle`,
  and `%%` comments. Keep explanations in the surrounding prose instead.
- Node shapes other than the rectangle `id["Label"]`, unquoted labels, and inline declarations
  such as `a["A"] --> b`.
- Other links: `---`, `-.->`, `==>`, `--o`, `--x`, `<-->`, `~~~`, longer arrows, `-- text -->`
  edge text, edge IDs (`e1@-->`), chains (`a --> b --> c`), and `&` groups.
- **Parallel edges**: the same `from --> to` pair more than once. Their identity is ambiguous, so
  they are not rewritten.
- Statement separators (`;`), IDs outside the ID rule, and labels outside the label rule.
- A profile marker with another version, such as `v2`.

A statement the reader does not recognize is also treated as unsupported and left unchanged.
LedgerBoard Draw has no custom drawing language, remote renderer, shape library, or `.drawio`
migration.

## Identifying the base

A proposal is reviewed against an exact base. The base is identified **outside** the canonical
note, in a review, a command argument, or a manifest such as the example's
`expected-changes.json`. A note never contains a hash of itself, so it never needs to be edited to
record its own identity, and a note's bytes are its whole content.

A base reference has one of three kinds:

| Kind | Shape | Meaning |
| --- | --- | --- |
| `file` | `{ "kind": "file", "path": "...", "sha256": "sha256:<64 hex>", "revision": "<full commit ID>" }` | A known old file. `sha256` is computed over the base note's exact bytes, with no normalization. `revision` is optional and, when present, is a full 40- or 64-character commit ID, never a branch name. |
| `new` | `{ "kind": "new", "path": "...", "revision": "<full commit ID>" }` | An explicitly confirmed new file. The base is empty: no nodes, edges, or statements. It carries no hash. |
| `unknown` | `{ "kind": "unknown", "path": "...", "reason": "..." }` | The base is missing, unreadable, or was not supplied. It carries no hash or revision and must say why. |

Rules for anyone producing or reading a base reference:

- `path` is the note's repository-relative path with `/` separators.
- Only an explicit decision makes a base `new`. A failed read, a missing file at an unverified
  revision, or an absent argument is `unknown`, never an empty base.
- Never resolve a base by silently choosing `main` or another default branch, never invent
  history, and never treat an unknown base as current.
- A matching hash says only that the reviewer compared against those exact bytes. It does not
  assert that the drawing matches the code.

## Diagnostics

The reference reader classifies a note as `supported`, `unsupported`, or `invalid`. Any `error`
makes a note invalid; otherwise any `unsupported` diagnostic makes it unsupported. Warnings never
change the status. Every diagnostic carries a code, a message, and a line number when one applies.

| Code | Severity | Meaning |
| --- | --- | --- |
| `not-a-string` | error | The input was not text. |
| `note-too-large` | error | The note is longer than 262,144 characters. |
| `missing-profile-marker` | unsupported | The first line is not a profile marker; the file is ordinary Markdown. |
| `misplaced-profile-marker` | error | A profile marker appears, but not on the first line. |
| `unsupported-profile-version` | unsupported | The marker names a version other than `v1`. |
| `missing-title` | error | No non-empty level-1 heading. |
| `multiple-titles` | error | More than one level-1 heading. |
| `invalid-ticket` | error | A `Ticket:` value matches none of the accepted forms. |
| `invalid-ticket-board-link` | error | A linked ticket points somewhere other than a relative `BOARD.md`. |
| `multiple-tickets` | error | More than one `Ticket:` line. |
| `missing-section` | error | `## Reason`, `## Unchanged`, or `## Flow` is missing. |
| `duplicate-section` | error | One of those sections appears more than once. |
| `empty-section` | error | `## Reason` or `## Unchanged` has no visible text. |
| `missing-flow` | error | The note has no Mermaid block. |
| `multiple-flows` | error | The note has more than one Mermaid block. |
| `flow-outside-section` | error | The Mermaid block is not under `## Flow`. |
| `unclosed-flow` | error | The Mermaid fence is not closed. |
| `empty-flow` | error | The Mermaid block is empty. |
| `unsupported-diagram-type` | unsupported | The block is another Mermaid diagram type. |
| `unsupported-flowchart-header` | unsupported | The header is not `flowchart` with one supported direction. |
| `diagram-configuration` | unsupported | The block starts with front matter or an init directive. |
| `unsupported-statement` | unsupported | A subgraph, style, class, click, comment, separator, or inline declaration. |
| `unsupported-node-shape` | unsupported | A node shape other than a rectangle. |
| `unsupported-edge` | unsupported | Another link type, edge text form, chain, or `&` group. |
| `unsupported-node-id` | unsupported | An ID outside the ID rule, including Mermaid keywords. |
| `unsupported-label-text` | unsupported | A label outside the label rule, or an unquoted label. |
| `parallel-edges` | unsupported | The same ordered pair appears more than once. |
| `unrecognized-statement` | unsupported | A statement outside the profile grammar. |
| `empty-label` | error | A node or edge label is `""`. |
| `duplicate-node` | error | A node ID is declared more than once. |
| `undeclared-node` | error | An edge refers to a node that is not declared. |
| `non-canonical-flow` | warning | The flow is valid but not in canonical form. |
| `non-canonical-line-endings` | warning | The note contains carriage returns. |

## Versioning

The marker names the profile version. A reader that does not support a note's version reports it
as unsupported and leaves it unchanged. A later version may add constructs; it does not change the
meaning of a valid v1 note.

## Shared read-only comparison

`src/webview/draw-comparison.js` is the pure, dependency-free comparison shared by local review
callers and Draw. In Node, require that file. In a browser, load `draw-note.js` first, then
`draw-comparison.js`; the API is `globalThis.LedgerBoardDrawComparison`. It performs no I/O,
does not render Mermaid, and never rewrites either input.

```js
const result = comparison.compareNotes({
  baseSource,       // selected old note text, or null for unknown/confirmed new
  proposedSource,   // proposed note text
  expectedBase,     // reference identifying baseSource, or null
  observedBase,     // reference identifying the actual review target, or null
});
const text = comparison.renderComparisonText(result);
comparison.renderComparison(container, result); // optional shared text-only DOM view
```

The caller must compute SHA-256 over the **exact bytes** of both the loaded base and the observed
target before decoding them as UTF-8. `expectedBase` must identify `baseSource`, not merely a hash
copied from a claim without checking the file. The pure comparison trusts these supplied identities;
it cannot verify a caller's hashing. No hashing or file discovery is hidden in the browser module.
Use `unknown` with a reason when reading or verification fails, never `new`. Omitted references
are unverified. A `new` reference requires null base content; an empty string is not a valid old
note. Each source is bounded to 262,144 UTF-16 code units (the reader's character limit); larger
input produces `note-too-large` rather than a partial comparison.

The version-1 JSON-serializable result has these fields:

| Field | Meaning |
| --- | --- |
| `status` | `current`, `stale`, `unverified`, `unsupported`, or `invalid`. Invalid input takes precedence over unsupported syntax, then base verification. |
| `base` | Independent verification `status`, and copied `expected`/`observed` identities. Different paths, kinds, hashes or supplied revisions are stale. A required revision missing from the observation is unverified. Matching references are current only as an exact-base comparison, not approval or permission to apply. |
| `changeStatus` | `changed`, `unchanged`, or `unavailable`. Base verification and the presence of edits are separate facts. |
| `changes` | Null when either note cannot be compared or the selected base is unavailable. Otherwise `nodes`, `edges`, and `statements`. Stale or unverified targets may still show edits against an available, identified selected base, prominently flagged as such. |
| `diagnostics` | Reader diagnostics plus actionable base diagnostics; each has `code`, `severity`, `message`, `line` and `side`. |
| `context` | Null without a comparison; otherwise `statedUnchanged` author prose and `unchangedEdges` computed from the actual graphs. The prose is context, never evidence that an edge stayed unchanged. |

Node and edge groups contain `added`, `removed`, `relabeled`, and `unchanged` arrays. Nodes use
`{id, label}` and edges use `{from, to, label}`; absent edge labels are null. Relabels retain that
identity and add `before` and `after` label values. Arrays sort by node ID or ordered `from`/`to`
pair using code-unit order, independent of source order or locale. Reversing an edge is removal
plus addition; changing its label is not. Formatting and flow direction are display-only and
produce no architecture edit. `statements` contains `{field, before, after}` for changed title,
ticket, reason and unchanged prose, in that order. Ticket values use the reader's parsed shape;
surrounding section whitespace is ignored by the reader. Other optional prose remains outside
the semantic comparison: consult the original note or text diff for it.

`renderComparisonText(result)` is plain text, **not Markdown or HTML**. It names each changed and
unchanged connection, quotes author-controlled data, prints both exact identities and diagnostics,
and explicitly limits the comparison's claims. `renderComparison(container, result)` uses that
same output in a wrapping, keyboard-focusable, labelled `pre` via `textContent`. It replaces only
the supplied container's children, provides no editing controls, and never creates active links,
HTML, executable Mermaid directives or resource requests. Callers must not inject the plain-text
output as HTML or interpret it as Markdown.
