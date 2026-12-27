# Markdown Kanban Board Standard

Use this standard to create a Markdown data bundle that opens in the LedgerBoard VS Code extension.
It is intended for people and coding agents. Following it exactly avoids boards that
look plausible in Markdown but fail to load, autosave, or produce accurate analytics.

## How the viewer works

Install LedgerBoard in VS Code, run **LedgerBoard: Open Board**, and choose the folder containing
the board data. Run **LedgerBoard: Initialize Board in Folder** to create a blank compatible bundle.

For an air-gapped browser workflow, open the self-contained `media/index.html` in a current Chrome
or Edge browser and choose the board folder. The standalone app reads and writes the same three
files without a server, installation, or network access. Use a dedicated board folder because
browser permission covers the selected directory and its subdirectories. Supported browsers may
remember only the directory handle; a later visit offers an explicit reconnect or forget action and
never copies board content into browser storage.

**New board** starts an editable tab-local draft immediately without opening a folder picker.
It uses the default five workflow columns, no people or tickets, and the same three-file Markdown
contract. **Save to folder** explains folder-wide access, opens the picker only after a separate
gesture, and creates the canonical files in a dedicated folder only when none already exist.
It validates and reads back the complete bundle before switching to direct folder editing.
A canceled or failed save leaves the draft available for retry or ZIP export. Existing files are
never overwritten. When direct directory access is unavailable, import a complete three-file bundle
or start a new draft and edit it in browser memory. Export the validated ZIP before closing;
replace any original files deliberately. That fallback is not live filesystem synchronization.

The board opens quick add in the first column when empty. **New ticket**, a column's plus button,
or <kbd>N</kbd> opens the same composer; <kbd>Enter</kbd> adds a ticket and keeps it open,
<kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line, and <kbd>Escape</kbd> closes it. New tickets
use the first configured label, P2, and no assignee. Open a ticket to edit it in the panel beside
the board; selects apply immediately, and text applies when leaving the field or after a short pause.
Focus a ticket and use <kbd>Alt</kbd>+<kbd>Left</kbd> or <kbd>Alt</kbd>+<kbd>Right</kbd> to
move it between columns. These actions use the same card IDs, order, and history events as dragging
or editing; they do not change the Markdown contract.

The selected folder can be any workspace folder, but it must contain these exact filenames at its root:

```text
<board-folder>/
  BOARD.md
  KANBAN-CONFIG.md
  KANBAN-HISTORY.md
```

Do not rename the three board data files. The extension opens those fixed names.

## Bundle format versioning

Current bundle format: **v1**.

`KANBAN-CONFIG.md` owns the bundle capability marker. Its top-level `version` applies to all three
files, not only to the configuration block. New and migrated bundles must write:

```json
"version": 1
```

The current compatibility window is deliberately small:

- Readers accept an explicit `version: 1` and an unversioned legacy bundle with the same v1 shape.
  The unversioned case is treated as an older declaration, not as a version to guess.
- New writers emit v1. A writer must preserve the existing version unless it is applying a reviewed
  migration through the process below.
- Bundle versions newer than v1 are rejected before any file is changed. The reader names the
  unsupported version and the only supported version. It never attempts a silent in-place downgrade.
- Unknown fields within v1 are extension data. Readers preserve them and report warnings because
  they do not interpret them. Unknown card grammar, history event types, or version values are
  blocking validation errors because their semantics are not safe to infer.

The v1 shape is inventoried by this standard:

| Surface | Stable identity or event shape | Compatibility rule |
| --- | --- | --- |
| `BOARD.md` | `AO-NNN` card IDs, checked state by column, stable column marker IDs, and optional Description, Assignee and Diagram picture detail lines | Card IDs and ticket references are never renumbered. Unsupported detail fields remain source-preserved with a warning. |
| `KANBAN-CONFIG.md` | `workspace`, `appearance`, `columns`, label directory `entities`, and people directory `people` | Label, person, and column IDs remain stable. Legacy `customers` is accepted only as an input alias for `entities`. |
| `KANBAN-HISTORY.md` | `baseline`, `created`, `moved`, `updated`, and `deleted` event objects keyed by card ID | History remains append-only. Unknown event fields stay in the original source; unsupported event types and malformed known fields fail validation. |

### Migration and downgrade policy

A migration is allowed to advance only to the documented target version. Every migration must be
monotonic, deterministic, and independently reviewable:

1. Plan the complete change without writing. The current v1 migration preview covers the missing
   `version` declaration, the legacy `customers` to `entities` rename, and omitted canonical
   people or column defaults that become explicit with that migration.
2. Preserve `BOARD.md`, every existing history row, and all ticket, label, person, and column IDs.
   A migration must never renumber cards, infer history timestamps, or reinterpret references.
3. Preview the exact destination, write a restorable backup, apply the files, and validate the full
   three-file result before reporting success.
4. If any source changes after the preview, or if validation fails, do not apply the stale plan.
5. Restore `.ledgerboard-repair-backup.json` with **Restore Latest Board Repair Backup** when the
   editor applies a repair. Agents and other clients must create an equivalent complete
   three-file snapshot before writing.

LedgerBoard does not provide a downgrade operation. Do not remove a newer version number or strip
unknown fields to make data look old enough for a client. Use a compatible client, or make a reviewed
export from the original data model while retaining a backup.

### Contract release gate

Every bundle contract change updates the parser, serializer, compatibility fixtures and round-trip
tests, `BOARD-STANDARDS.md`, the validation command, and the generated agent prompt in one release.
`test/tooling/board-contract.test.js` checks the committed policy version against each of those
surfaces so a version-only code change cannot pass on its own.

## Non-negotiable rules

1. `BOARD.md` is authoritative for current cards and status.
2. `KANBAN-CONFIG.md` defines board labels, appearance, people, and the label color palette.
3. `KANBAN-HISTORY.md` is an append-only semantic event ledger used by Analytics.
4. Define between 1 and 10 board columns in `KANBAN-CONFIG.md` and keep `BOARD.md` in that configured order.
5. Use the exact one-line card grammar. Additional inline fields are invalid.
6. Description, Assignee and Diagram picture are the optional detail fields. Descriptions may continue
   with exactly six leading spaces; Assignees and Diagram picture must stay on one physical Markdown line.
7. Every card's `area` must match a label ID in `KANBAN-CONFIG.md`.
8. Every non-empty Assignee must match a person ID in `KANBAN-CONFIG.md`.
9. Card IDs are unique, monotonic, and never reused.
10. Never invent historical transition times. Use `baseline` when only current state is known.

## `BOARD.md` contract

### Required structure

New boards use the configured headings and stable column markers shown below:

```markdown
# Kanban Board

---

## Inbox <!-- ledgerboard-column:inbox -->
_Captured tickets awaiting triage and commitment._

<!-- empty -->

---

## Next <!-- ledgerboard-column:next -->
_Accepted and ready to pull._

<!-- empty -->

---

## Doing <!-- ledgerboard-column:doing -->
_Actively receiving attention._

<!-- empty -->

---

## Review / Blocked <!-- ledgerboard-column:blocked -->
_Waiting for acceptance or an external dependency._

<!-- empty -->

---

## Done <!-- ledgerboard-column:done -->
_Delivered or conclusively closed._

<!-- empty -->
```

The descriptive italic lines may be changed, but every H2 heading must have a matching configured
column name and ID marker. Keep the headings in the same order as `columns` and retain the `---`
section separators.

Older boards using the unmarked `Inbox`, `Next`, `Doing`, `Review / Blocked`, and `Done` headings
remain supported. LedgerBoard adds markers when a column configuration change is saved, without
changing tickets or their order.

### Exact card syntax

Open card:

```markdown
- [ ] AO-001 — Prepare architecture review · P2 · area:client-a
```

Done card:

```markdown
- [x] AO-002 — Publish final design document · P2 · area:client-b
```

Optional details:

```markdown
- [ ] AO-003 — Confirm workspace prerequisites · P1 · area:project-alpha
    - **Description:** Confirm identity, network, access, and environment prerequisites with the delivery team.
    - **Assignee:** alex-smith
    - **Diagram picture:** off
```

The grammar is exactly:

```text
- [ ] AO-NNN — Ticket title · P1|P2|P3|P4 · area:<label-id>
```

Formatting rules:

- Use the Unicode em dash `—` between the ID and title.
- Use the Unicode middle dot `·` around priority and area.
- Use `[x]` only in the configured column with ID `done`; use `[ ]` in every other column.
- Do not add due dates, source fields, labels, estimates, tags, URLs, or other inline fields.
- Put essential context in the one-line description.
- Separate every pair of adjacent cards with exactly one blank physical line.

Correct adjacent cards:

```markdown
- [ ] AO-001 — First ticket · P1 · area:client-a
    - **Description:** First description.

- [ ] AO-002 — Second ticket · P2 · area:client-a
    - **Description:** Second description.
```

Incorrect: no blank physical line between cards:

```markdown
- [ ] AO-001 — First ticket · P1 · area:client-a
    - **Description:** First description.
- [ ] AO-002 — Second ticket · P2 · area:client-a
    - **Description:** Second description.
```

LedgerBoard reports both card IDs and the second card's line. Run **LedgerBoard: Normalize BOARD.md
Formatting** to fix missing or extra separator lines safely.

### Card title quality

Write an observable ticket rather than a topic or activity.

Prefer:

- `Prepare the Client A architecture review`
- `Confirm Project Alpha workspace prerequisites`
- `Publish the AKS recovery design`

Avoid:

- `Client A`
- `Follow up`
- `Meeting`
- `Look into this`

### Priorities

| Priority | Meaning |
|---|---|
| `P1` | Critical or must be handled now |
| `P2` | Important current work |
| `P3` | Useful, but not immediately urgent |
| `P4` | Someday or deliberately deferred |

Only `P1`, `P2`, `P3`, and `P4` are valid. Do not use `P?`, `P0`, `P5`, High, Medium, or Low.

### Status meanings

Status is represented only by the section containing the card:

| Default column | Meaning |
|---|---|
| `Inbox` | Captured, but not yet accepted or fully triaged |
| `Next` | Accepted, clear, and ready to start |
| `Doing` | Actively receiving attention |
| `Review / Blocked` | Waiting for review, acceptance, or an external dependency |
| `Done` | Delivered or conclusively closed |

The default workflow has five columns, but a board can configure from one to ten. The `done` column
ID remains the completion column when its display name changes. Move its tickets to another column
before removing it so their state is explicitly resolved.

### ID allocation

- Scan every card and every history event for the highest `AO-NNN` value.
- Allocate the next new ID by incrementing the highest value.
- Never renumber existing cards.
- Never reuse an ID, including after deletion.
- Use at least three digits: `AO-001`, `AO-035`, `AO-103`.

### Card details

`Description`, `Assignee` and `Diagram picture` are the supported optional card detail fields:

```markdown
    - **Description:** Document the required controls and review them with the delivery team.
    - **Assignee:** alex-smith
    - **Diagram picture:** off
```

Detail rules:

- Indent the detail line with exactly four spaces.
- Use the labels `**Description:**`, `**Assignee:**` and `**Diagram picture:**` exactly.
- A Description can span multiple physical lines. Indent each continuation line with exactly six spaces.
- Keep each Assignee value on one physical Markdown line.
- The Assignee value is a person ID from `KANBAN-CONFIG.md`; omit the line for unassigned work.
- `Diagram picture` is an optional per-ticket preference; only `off` is written, and only when a
  person turns off the picture on that ticket's card. The default is on and writes no line. Older
  versions retain it as an unknown custom detail; current versions preserve it without a custom
  badge or unsupported-field warning. It does not store diagram links: links live in the diagram
  files' ticket ID lists, and a removed link never deletes a drawing.
- Do not add `Next`, `Owner`, `Evidence`, `Artifact`, `Due`, or other detail fields.

A description's continuation lines preserve the line breaks entered in the board. This keeps longer
context readable in both Markdown and the visual editor. The visual ticket panel accepts 10,000
characters in Details and reports an oversized paste without discarding it; the file format has no
length limit. The file format does not limit ticket titles or configured names except for the
40-character column-name rule below. The visual editor retains its existing limits for new edits: 140 characters
for a ticket title, 80 for a board, person or label name, and 60 for a workspace name. Longer
text already in a file opens without being cut.

Example: a multiline description:

```markdown
- [ ] AO-001 — Prepare architecture review · P2 · area:client-a
    - **Description:** Consolidate the current decisions and risks
      before recommending the next step.
```

LedgerBoard writes continuation lines with six spaces when a description contains line breaks.

Text is preserved with these reversible v1 rules:

- Unicode line separators U+2028/U+2029 become line breaks (a space in a single-line field).
  Tabs at the start of a line become four ordinary spaces; trailing ordinary spaces are removed.
  Names trim whitespace at both ends, including U+00A0. Details trim whitespace and blank lines
  at both ends.
- In a continuation, write leading ordinary spaces after the six-space indent as U+00A0
  (no-break spaces); readers turn those back into ordinary spaces. Write a literal leading U+00A0
  as `\u00a0`, and double an existing backslash immediately before that escape.
- If a continuation's own text is exactly `---` or starts with three backticks, prefix it with one
  backslash. Prefix an existing backslash there with one more; readers remove exactly one. This
  also applies after encoded leading whitespace.
- In JSON strings, write each literal triple backtick as `\u0060\u0060\u0060`. It is ordinary JSON
  escaping and prevents a name from closing the configuration fence.

For example, `  - Child` on a continuation is written as six ordinary spaces followed by two
U+00A0 characters and `- Child`; `---` is written as six ordinary spaces followed by `\---`.

### Line endings and normalization

- Use LF or CRLF consistently throughout `BOARD.md`.
- Mixed line endings produce a specific line-numbered diagnostic.
- **Normalize BOARD.md Formatting** can safely standardize line endings and card separators.
- Normalization never changes card IDs, titles, descriptions, assignees, priorities, areas, status, or history.
- **Repair Board Bundle** previews safe formatting repairs and missing label or person directory entries,
  writes a recoverable bundle snapshot before applying changes, and validates the result. Ambiguous
  identifiers, configuration, and history are preserved for manual correction.
- Unsupported custom detail fields are preserved and reported as warnings because the visual editor
  cannot edit them.

### Empty columns

Use this marker when a column contains no cards:

```markdown
<!-- empty -->
```

Remove the marker as soon as the column contains a card.

## `KANBAN-CONFIG.md` contract

The file must contain one fenced JSON block. The stable serialized `entities` array stores labels,
which can represent customers, projects, teams, products, or any other grouping.

````markdown
# Kanban Configuration

```json
{
  "version": 1,
  "workspace": {
    "name": "Architecture Operations",
    "boardTitle": "Delivery Board",
    "timezone": "Etc/UTC"
  },
  "appearance": {
    "accent": "#e24a35",
    "density": "comfortable"
  },
  "columns": [
    {
      "id": "inbox",
      "name": "Inbox"
    },
    {
      "id": "next",
      "name": "Next"
    },
    {
      "id": "doing",
      "name": "Doing"
    },
    {
      "id": "blocked",
      "name": "Review / Blocked"
    },
    {
      "id": "done",
      "name": "Done"
    }
  ],
  "entities": [
    {
      "id": "meta",
      "name": "Internal",
      "color": "#167d74"
    },
    {
      "id": "client-a",
      "name": "Client A",
      "color": "#7257b5"
    }
  ],
  "people": [
    {
      "id": "alex-smith",
      "name": "Alex Smith",
      "color": "#2e6ea6"
    }
  ]
}
```
````

Label rules:

- `id` uses only lowercase letters, numbers, and hyphens: `^[a-z0-9][a-z0-9-]*$`.
- IDs are unique and stable.
- `name` is the human-readable label shown on cards and charts.
- `color` is a six-digit hexadecimal color such as `#1866a3`.
- Every `area:<label-id>` in `BOARD.md` must resolve to one label.
- Add a missing label before assigning its ID to a card.
- Preserve existing IDs when updating a board because cards and history reference them.
- `density` is `comfortable` or `compact`.
- Use the IANA timezone appropriate for the board, for example `Etc/UTC`.

Column rules:

- Configure at least one and no more than ten columns.
- `id` uses only lowercase letters, numbers, and hyphens. IDs are stable because history records
  transitions by ID.
- `name` is the board heading shown in the editor. It must be non-empty after trimming, unique
  without regard to case, at most 40 characters, and contain no control characters or HTML comment
  markers.
- The `columns` order is the board order. Reordering does not change card order within a column.
- Rename columns through **People & labels** or directly from the board header so LedgerBoard updates
  the matching configured name and Markdown heading.
- Before removing a non-empty column, move all of its tickets to another configured column.

People rules:

- `id` follows the same lowercase letters, numbers, and hyphens rule as label IDs.
- IDs are unique and stable within the people directory.
- `name` is the person's display name in the editor, filters, and card avatar.
- `color` is a six-digit hexadecimal color used for the person's avatar.
- Every non-empty `Assignee` value in `BOARD.md` must resolve to one person.
- Existing configuration without `people` is valid and loads with an empty people directory.

Older configuration using `customers` can be read and migrated by the current parser. New board
bundles must use the stable serialized field `entities`; LedgerBoard presents those entries as labels.
The top-level `version` is required for new files and is the capability marker for the complete
bundle. A legacy file without it remains readable and produces a migration warning; apply that
change only from a previewed repair plan with a complete backup.

The analytics JSON export uses `labels` as its canonical distribution key and retains an `entities`
alias for integrations that consume the existing export shape.

## `KANBAN-HISTORY.md` contract

History is append-only. Never edit, reorder, deduplicate, or delete an existing event.

Start the file with:

```markdown
# Kanban History

Append-only semantic event ledger for the visual Kanban.

## Events
```

Each event is one compact JSON object indented by exactly four spaces.

### New board or imported current state

If cards already exist but their real transition times are unknown, append one `baseline` event per
card using the actual time the board bundle is created:

```text
    {"at":"2026-01-15T09:00:00+00:00","card":"AO-001","event":"baseline","to":"inbox","area":"client-a","priority":"P2","title":"Prepare architecture review"}
```

`baseline` means “observed in this state at this time.” It does not claim that the card was created,
started, or completed then.

### Events for later changes

Created:

```text
    {"at":"<actual ISO timestamp>","card":"AO-035","event":"created","to":"inbox","area":"client-a","priority":"P2","title":"Prepare architecture review"}
```

Duplicated:

```text
    {"at":"<actual ISO timestamp>","card":"AO-036","event":"created","to":"inbox","duplicatedFrom":"AO-035","area":"client-a","priority":"P2","title":"Prepare architecture review (Copy)"}
```

Moved:

```text
    {"at":"<actual ISO timestamp>","card":"AO-035","event":"moved","from":"inbox","to":"next","area":"client-a","priority":"P2","title":"Prepare architecture review"}
```

Reordered within a column (the Markdown ticket order changes, not the status):

```text
    {"at":"<actual ISO timestamp>","card":"AO-035","event":"moved","from":"inbox","to":"inbox","area":"client-a","priority":"P2","title":"Prepare architecture review"}
```

Updated:

```text
    {"at":"<actual ISO timestamp>","card":"AO-035","event":"updated","to":"next","changes":["title","description","priority","area"],"area":"client-a","priority":"P1","title":"Updated ticket title"}
```

Assignment changed:

```text
    {"at":"<actual ISO timestamp>","card":"AO-035","event":"updated","to":"next","changes":["assignee"],"previousAssignee":"alex-smith","assignee":"sam-lee","area":"client-a","priority":"P1","title":"Updated ticket title"}
```

For unassignment, set `assignee` to `null`. If an actor identity is available, include it as an
`actor` string. LedgerBoard does not invent an actor when the local environment does not provide one.

Deleted:

```text
    {"at":"<actual ISO timestamp>","card":"AO-035","event":"deleted","from":"next","area":"client-a","priority":"P1","title":"Updated ticket title"}
```

History rules:

- Allowed event types: `baseline`, `created`, `moved`, `updated`, and `deleted`.
- A duplicated ticket is a `created` event with `duplicatedFrom` set to its source card ID.
- A same-column reorder is a `moved` event with equal `from` and `to`; it records activity but
  does not count as a status entry, completion, or reopen.
- Use the actual current ISO 8601 timestamp with UTC offset.
- Status values are stable IDs from the current or previous column configuration. Do not rename IDs
  in historical events.
- Include only fields that actually changed in an `updated.changes` array.
- Assignment changes include `previousAssignee` and `assignee`; either value can be `null`.
- A direct Markdown mutation must append the corresponding semantic event at the same time.
- The visual application automatically appends events when it saves changes.
- Never invent past timestamps from email dates, file dates, Git history, or narrative text.
- Unknown same-version event fields are preserved in the append-only source and reported as warnings.
  Do not silently rewrite old rows to remove them.

## Analytics calculation rules

LedgerBoard calculates analytics locally from the current board and the append-only event ledger.
It does not send cards, assignments, history, or aggregates to a remote service.

- The current board health, status, priority, label, and workload views use the current `BOARD.md`
  state after the active filters are applied.
- Date ranges use the IANA timezone configured in `workspace.timezone`. A range includes both its
  start and end local dates. The comparison period is the immediately preceding range of equal length.
- A completion is a `created` or `moved` event whose destination is `done`. Net work change is
  recorded creations minus recorded completions in the selected date range.
- A reopen is a `moved` event from `done` to any other status. It is reported as rework, not as a
  negative completion.
- Lead time runs from a recorded `created` event to the first recorded completion. Cycle time runs
  from the first recorded move to `doing` to the first recorded completion. These metrics exclude
  `baseline` observations because a baseline is not a creation or start event.
- Time in status includes only intervals with a recorded non-baseline entry and a later recorded
  exit. Aging uses the most recent recorded entry into a current active status. When that entry is a
  baseline, the displayed age is a lower bound.
- Cumulative flow contains only states known from recorded events. No state is inferred before the
  first observation for a ticket.
- Forecasts require at least 14 days and five recorded completions. They use observed weekly
  throughput percentiles and describe a range, never a promised date.
- Missing optional descriptions, unassigned active work, no recent recorded activity, repeated
  normalized titles, and internally inconsistent transitions are shown as review checks. Parse and
  validation errors remain blocking diagnostics instead of misleading analytics values.
- Drill-downs derive from the same filtered current tickets as the associated metric. Deleted or
  historical-only tickets can contribute to an aggregate but cannot be reopened from a drill-down.

## Agent workflow

For repository access, branch ownership, stale replacement decisions, review, conflicts, rollback,
and the two-person plus agent collaboration model, follow the
[Git-backed collaboration workflow](https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/git-collaboration.md).
This workflow does not change the Markdown contract or add format metadata.

When an agent creates or updates a bundle, it must follow this sequence:

1. Read all three existing files when they exist.
2. Inspect the bundle version before parsing or changing data. Stop without writes on an unsupported
   or newer version. Treat an omitted version only as the documented legacy alias for v1.
3. Parse all current cards, configuration, and history events. Preserve unknown same-version fields.
4. If a version or legacy field migration is needed, produce a complete deterministic preview and
   restore backup before writing it. Never downgrade or disguise a newer bundle as v1.
5. Determine the highest card ID across the board and history.
6. Dedupe proposed tickets against the complete board.
7. Normalize vague task text into observable ticket titles.
8. Choose a valid priority and status using explicit evidence; when uncertain, use `Inbox` and `P3`.
9. Add missing labels and people to `KANBAN-CONFIG.md` before using them.
10. Preserve existing cards, descriptions, assignees, IDs, colors, and all prior history events.
11. Separate adjacent cards with exactly one blank physical line.
12. Write the three files atomically where possible.
13. Validate the migrated destination and the complete bundle before replacing the backup boundary.
14. Do not report completion unless validation succeeds.

Do not invent work, completion, priorities, label assignments, or transition timestamps.

## Copy/paste prompt for another agent

Use this prompt as-is, then add the source material from which the agent should derive tasks.

```text
Create or update a Markdown Kanban bundle that is compatible with the LedgerBoard VS Code extension.

Read and follow BOARD-STANDARDS.md as the authoritative contract. In VS Code, run
"LedgerBoard: Open Board Standard" to open the installed copy.

TARGET FOLDER
<replace with the absolute target folder>

REQUIRED OUTPUT
The target folder must contain these exact files:
- BOARD.md
- KANBAN-CONFIG.md
- KANBAN-HISTORY.md

PROCESS
1. Read all three files if they already exist. Preserve existing data and treat history as append-only.
2. Inspect `KANBAN-CONFIG.md` first. Use version 1 for a new bundle. Stop without writes if a newer
   or unsupported bundle version is declared. Preserve unknown fields at version 1.
3. Treat an omitted version as the documented legacy v1 alias. Only migrate it through a complete
   preview and restorable three-file backup; never perform or simulate a downgrade.
4. Extract only real, evidence-backed tickets from the supplied source material.
5. Dedupe against every existing board card before adding anything.
6. Rewrite vague tasks as concise observable ticket titles.
7. Use exactly P1, P2, P3, or P4.
8. Use the configured column names and order from `KANBAN-CONFIG.md`. New board headings include
   `<!-- ledgerboard-column:<id> -->` markers.
9. Use exactly this card grammar:
   - [ ] AO-NNN — Ticket title · P1|P2|P3|P4 · area:<label-id>
10. Description, Assignee and Diagram picture are optional details:
    - **Description:** Concise context.
      Additional context on a continuation line.
    - **Assignee:** <person-id>
    - **Diagram picture:** off
   Description continuations use exactly six leading spaces. Assignees must stay on one physical
   Markdown line. Diagram picture is written only when off; omit it when on.
11. Separate every pair of adjacent cards with exactly one blank physical line.
12. Use checked boxes only in Done.
13. Allocate monotonic IDs by scanning both current cards and history. Never reuse an ID.
14. Ensure every card area resolves to a stable label in KANBAN-CONFIG.md. New configuration uses
    the stable serialized field `entities`, not `customers`.
15. Ensure every Assignee value resolves to a stable person in the `people` configuration array.
16. For a new/imported board with unknown transition history, append baseline events using the actual
    current timestamp. For updates, append created, moved, updated, or deleted events. Never rewrite
    prior history and never infer historical timestamps. Record previous and new person IDs for
    assignment changes.
17. Do not add due dates, source fields, estimates, tags, or other card metadata.
18. Validate the completed bundle with the command in BOARD-STANDARDS.md.

SOURCE MATERIAL
<paste or identify the task source here>

Return a concise summary of tickets added or changed, people or labels added, history events appended,
and the validation result. Do not claim success unless validation passes.
```

## Validation

Run **LedgerBoard: Validate Board Bundle** from the VS Code Command Palette.

When working from a LedgerBoard source checkout, the equivalent terminal command is:

```powershell
$BoardFolder = "C:\path\to\board-folder"
npm run validate:board -- "$BoardFolder"
```

Expected result:

```text
Kanban bundle valid: bundle format v1, <ticket-count> tickets, <label-count> labels, <person-count> people, <event-count> history events
```

## Common failure modes

- Using a different filename such as `tasks.md` instead of `BOARD.md`.
- Omitting a configured column, using a heading with a different name, or changing its stable marker ID.
- Configuring no columns, more than ten columns, duplicate column names, or names longer than 40 characters.
- Adding fields after `area:<label-id>` on the card line.
- Indenting a Description continuation with anything other than six spaces, or using a multiline Assignee.
- Omitting the one blank physical line required between adjacent cards.
- Adding two or more blank physical lines between adjacent cards.
- Mixing LF and CRLF line endings in one `BOARD.md`.
- Using priorities other than P1–P4.
- Leaving `<!-- empty -->` in a column that contains cards.
- Assigning an area that has no matching label in the config.
- Assigning a person ID that has no matching entry in the people directory.
- Creating config with `customers` instead of canonical `entities`.
- Reusing or renumbering card IDs.
- Marking non-Done cards with `[x]` or Done cards with `[ ]`.
- Rewriting old history rows or inventing transition timestamps.
- Creating only `BOARD.md`; the viewer also requires config and history files.
- Declaring a future version with a v1 client, or removing a version and unknown fields to fake a
  downgrade.

When validation succeeds, run **LedgerBoard: Open Board** and select the generated board folder.
