# LedgerBoard

[![CI](https://github.com/LedgerBoardApp/ledgerboard/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/LedgerBoardApp/ledgerboard/actions/workflows/ci.yml)

Your Kanban board should survive the tool that displays it.

LedgerBoard is a local-first VS Code board whose source of truth is three readable Markdown files.
It adds a polished drag-and-drop workflow, named task assignees, flexible label palettes,
reviewed bundle replacement, and append-only analytics without an account, database, server,
or proprietary export.

![LedgerBoard board](images/board.png)

## Highlights

- Exact, line-numbered diagnostics for card separators, malformed description continuations, mixed line endings,
  missing labels, malformed checkboxes, and first source/serialized differences.
- Guided **Repair Board Bundle** workflow that previews safe changes, validates the result, and keeps a restore point.
- Faster cold starts and multi-root discovery: board actions no longer wait for hidden Diagram
  Studio assets or analytics, and file discovery uses parallel reads, bounded probes, and visible progress.

## What LedgerBoard does

- **Markdown stays authoritative.** Review every change in Git and edit the files with any text editor.
- **Local-first by design.** No telemetry or automatic cloud sync. Optional project and diagram cloud storage
  is separate from the board and requires explicit consent.
- **Useful beyond software teams.** Labels can represent projects, clients, products, teams, or workstreams.
- **History without a database.** Semantic create, move, update, and delete events append to a readable ledger.
- **Quiet, field-level conflict recovery.** Ordinary edits autosave. Disjoint external changes merge
  automatically; overlapping ticket fields stay visible for an explicit decision without blocking
  unrelated edits.
- **Fast at runtime.** The extension has no runtime package dependencies.

## Quick Start

1. Open a folder in VS Code.
2. Run **LedgerBoard: Initialize Board in Folder** from the Command Palette.
3. Add people and labels, assign tickets, and drag cards between columns.
4. Open a ticket to edit it beside the board; selects apply immediately, and text applies when
   you leave the field or pause for about a second. Ordinary changes save automatically. The top
   bar briefly says **Saving**, then **Saved**. Column changes in Settings save the same way;
   removing a column that still has tickets asks where to move them. Commit the resulting
   Markdown diff when ready.

Save preparation has a deadline and bounded retries for transient read failures. If a confirmed
write stops responding, LedgerBoard keeps the local edits visible, marks the outcome as unknown, and
requires review, export, or reload before another replacement can be attempted.

When another editor, script, background process, or Git operation changes the board files, the
open board refreshes on its own shortly after the write settles, keeping your filters, scroll
position, and focus. A quiet, clickable notice describes the ticket or configuration change.
Disjoint edits, including changes to different fields of the same ticket, merge and save automatically.
If the same field was changed differently, a nonmodal panel keeps both values and offers **Keep mine**
or **Use on-disk**; descriptions can also be combined. Delete-versus-edit and concurrent ticket ID
proposals remain explicit decisions. Unrelated edits can still save while a field decision is pending.
An open ticket panel keeps your typing and shows a notice inside it. Malformed external content
leaves the last valid board on screen with an explanation until the file is fixed.

Moves and edits made while an external refresh is loading are kept, including changes saved before
the refresh finishes. A refresh arriving during a drag or ticket edit waits until that action ends.
Unresolved work stays in the session, is never labelled **Saved**, and can be exported through
**Export recovery** before closing. Raw Markdown is available under **Show Markdown**.

Initialization creates only missing files and never overwrites an existing one:

```text
BOARD.md
KANBAN-CONFIG.md
KANBAN-HISTORY.md
```

Run **LedgerBoard: Open Board** whenever you want to return. In a multi-root workspace, LedgerBoard
checks workspace roots first, validates candidates in parallel, and lets you choose when needed.

Before sharing a board repository, follow the
[Git-backed collaboration workflow](docs/git-collaboration.md) for access, branch ownership,
stale saves, pull requests, conflicts, rollback, and command-line or agent edits. It keeps two
people and an agent on a reviewed sequential path without promising transactional simultaneous
direct writes.

### Existing Draw decision notes

The Draw decision-note editor, the `/draw/` web address, the **Decision note** ticket action, the
**Try an example** sample board, and the `review:draw` command have been retired. The board format
is unchanged.

LedgerBoard never deletes, moves, or converts note files. Any `draw/<ticket-id>.md` or other note
you saved remains an ordinary Markdown file beside your board. Open it in any text editor, or view
it on GitHub, which still renders its fenced `mermaid` flowchart. To reuse a diagram, copy the
contents of that `mermaid` block into any Mermaid-compatible tool.

Before updating a browser tab that still runs an earlier release, save or download any note you
were editing there. A note that existed only in that tab is not kept after the update reloads it.

### Standalone browser app

`media/index.html` is also a complete offline application. Copy that one file into an air-gapped
environment and open it in a current Chrome or Edge browser. The landing page lets you create a
board or a diagram, or open a project from this browser, OneDrive, GitHub or a folder. A folder
with only diagrams opens too; adding the first ticket creates `BOARD.md`, `KANBAN-CONFIG.md` and
`KANBAN-HISTORY.md` there without replacing existing files. The app reads and writes local files
directly, includes all styles and scripts inside the HTML file, and makes no network requests
unless you explicitly choose a cloud place.

Use the mark for **Home** and the **Board** and **Diagrams** tabs in the shared top bar to switch
without losing work in the current tab. The first board joins an open diagram project; a second
board starts a new project. Home offers **Continue** for that tab's project, or the last one used
when a new tab opens. A draft or imported file still needs to be saved or exported before closing
or reloading.
The project menu contains **Quick guide**, which explains folder permissions and keyboard shortcuts.
The landing page shows the board and diagrams together:
explore the board, linked diagram and sample analytics, or move a sample ticket in the Markdown
example. **About this build** in the footer and **Quick guide** still open build information.
The theme button switches between light and dark mode; the choice stays in this browser. The
hosted app keeps `/about/` as an alias for the landing page and opens Diagram Studio at
`/diagram/`; the standalone HTML uses `#about` and `#diagrams`.

The hosted start page and its sample pictures are visible before the editor starts, and stay
readable without JavaScript. An early action is remembered while the app opens; a browser that
needs a fresh press for a file or folder picker offers one. The editor and VS Code show a quiet
waiting state on direct entry, and only announce a completed load to screen readers. The hosted
diagram address explains how to return Home when JavaScript is off. A returning project name is
kept only in that browser, follows a rename, and clears when the project is gone.

The site and VS Code share a theme and bundled, open-licensed fonts; no font network requests
are made. The font licences are available in the landing-page footer.

Choose **Try the sample board** on Home or an empty board, or the
same action in **Quick guide** for the editable `Website launch` sample. Its `Map launch flow`
ticket opens the real Diagram Studio at `#flow`; **Back to ticket AO-007** returns to that ticket
and restores keyboard focus. The sample and its diagram are isolated in memory, make no file or
network requests, and are reset on reload. The project menu offers **Back to** the board or draft
that was open before trying it. **Continue** also restores unfinished ticket edits; valid text
applies before switching views or boards. For direct entry, use `#example` for the board, `#flow` for the
linked diagram, and `#example/analytics` for the sample overview (on the hosted app: `/#example`,
`/#flow`, and `/#example/analytics`). The standalone `#together` address opens the linked board and diagram example.

Browser folder access requires the File System Access API. The VS Code extension remains the
compatible option for browsers that do not provide it. Browsers without that API can instead
start with **New board**, or import all three Markdown files, edit the bundle in memory, and
export a validated ZIP with the canonical filenames. New boards start immediately as **Untitled
project** with the five default columns and no people or tickets. A draft stays only in
the current tab; edits autosave there and the save status says **Saved in this tab**. This does not
claim that VS Code or a source folder received those edits. Reloading or closing the tab discards
an unexported draft; **Save to folder** or **Export board bundle** keeps it.

The top bar shows the current project and its real save status. Open the project menu to rename
the board, open **Board settings**, or find reload, new board, export, and folder controls.
**Board settings** opens a side drawer without replacing the current view. Its **General**,
**People & labels**, and **Columns** tabs hold the board name, directory, columns, and appearance
configuration. **Close** returns to the current view without undoing autosaved edits. **Analytics**
opens a separate view of the same board; **Back to tickets** returns to the board.
Search by ticket ID, title, or details with <kbd>/</kbd>. The faces filter by person; **Filters**
combines label, person, and priority with removable chips. On narrow screens, use the column
tabs or swipe the board to reach another lane. **About LedgerBoard** is in the project menu.

**Save to folder** explains the folder-wide permission first, then opens the browser picker only
after **Choose folder**. Pick a dedicated folder without existing board files. LedgerBoard writes
the three canonical files only after validation, rereads them, and then switches to direct folder
editing. It never overwrites existing board files; a canceled picker, denied permission, or failed
save leaves the draft recoverable in this tab. If a partial save leaves new files, the message
identifies them as partial and the draft remains exportable. Import/export is deliberately not
live filesystem synchronization.

Use a dedicated folder for each board. The permission covers that directory and its
subdirectories, not only the three expected filenames. Supported browsers may remember the
directory handle. After a refresh or browser restart in the same profile, LedgerBoard automatically
reopens and validates the current files when read/write access is still granted; Home stays visible
and **Continue** returns to that board. Direct landing and sample entry, including reload,
leave those files untouched; **Home > open your own** opens them explicitly.
If permission needs review, the page asks you to open the project again without selecting the folder.
Permission requests only start from a click. A different folder is remembered only after it opens successfully.
**Forget this folder** clears only LedgerBoard's saved handle and never deletes the Markdown files.

If a chosen folder is empty or incomplete, LedgerBoard names the missing files.
All three must be at the folder root. Choose another folder; missing files are never repaired
or created automatically. An open board and its
edits stay active until a replacement validates; **Keep current board** dismisses the recovery panel.

GitHub Pages receives the normal request metadata needed to deliver the application shell. In
local mode, LedgerBoard then makes no application network requests: board files, folder handles,
people, tickets, and analytics remain on the selected device. See the
[web privacy and trust boundary](docs/web-privacy.md) before granting folder access.
The [browser support matrix](docs/browser-support.md) distinguishes direct folder access from
fallback import/export and PWA installation support.

The public web app can keep a whole project in OneDrive or GitHub: the board, its history and
settings, diagrams, shape packs and ticket links. Choose **Where it is saved** or **Choose where
to save**, then select a place. **Open a project** reuses a working copy on this device or
downloads one on another computer. OneDrive uses delegated `Files.ReadWrite.AppFolder` by
default; its tokens stay in current-tab memory. GitHub keeps changes together in one commit
after a pause and uses only the selected repository folder. See [OneDrive projects](docs/onedrive-storage.md)
for the shared working-copy and conflict rules, and [diagram cloud storage](docs/diagram-cloud-storage.md)
for GitHub permissions and setup.

The parallel Google Drive proof of concept uses the hidden app-data folder and the non-sensitive
`drive.appdata` scope. A separately reviewed token broker owns Google OAuth secrets and refresh
tokens; this static app keeps only a short-lived current-tab access token. See the
[Google Drive storage proof of concept](docs/google-drive-storage.md) for the broker boundary,
revision/review behavior, privacy, and disconnect details. The public Pages build strips this mode
along with its network code.

Diagrams also offer separate, opt-in **Google Drive** controls in the public web app and VS
Code. VS Code retains separate OneDrive diagram versions; a project in a cloned GitHub
repository uses ordinary files and has no GitHub buttons. Google uses per-file access and its
native picker. Separate diagram cloud operations never upload the three board Markdown files.
See [diagram cloud storage](docs/diagram-cloud-storage.md) for setup and recovery.

The canonical application URL is `https://ledgerboard.app/`. The Pages release workflow deploys
the reviewed self-contained `media/index.html` plus an allowlisted manifest, icons, and
service worker from an exact, validated `main` commit and provides the same path for rollback.
Supported browsers can install the hosted shell and reopen it offline; board files and directory
permission never enter the application-shell cache. **About LedgerBoard**, on the welcome screen
and in the toolbar, shows the exact build that is running and links a release to its **What's
new** notes on GitHub. When a new web build is ready, LedgerBoard offers **Later** or a reload that
first saves pending edits, or asks for an export of an imported bundle, so an update never
discards local work. After a reload, a confirmation names the running build and links to release
notes when available; **Dismiss** closes it. The [product-origin runbook](docs/product-origin.md)
records the ownership, DNS, HTTPS, and release checks behind the public origin. This origin is
not a hosted-launch announcement for folder permissions. The offline file and VS Code extension
remain available independently, including before a hosted deployment.

## Features

### Board

- Inbox, Next, Doing, Review / Blocked, and Done columns
- Unlimited tickets in every column
- P1-P4 priorities
- Search and label, person, and priority filters
- Responsive desktop and narrow-editor layouts
- **New ticket**, a column's plus button, or <kbd>N</kbd> opens quick add in that column.
  <kbd>Enter</kbd> adds a ticket and keeps the composer open; <kbd>Shift</kbd>+<kbd>Enter</kbd>
  starts a new line, and <kbd>Escape</kbd> or **Cancel** closes it. New tickets use the first
  label, P2, and no one yet. A new empty board opens with the composer ready. Each new ticket
  appears in its column and is announced to screen readers without covering the board.
- Clear destination and insertion indicators while dragging tickets; cancelling leaves cards
  unchanged, with readable hover and keyboard focus in light and dark themes
- Automatic ticket moves and ordinary edits; safe semantic merges for disjoint external changes
- Field-level conflict decisions, raw Markdown comparison, and recovery export for incomplete writes
- Left-click card editing and a right-click action menu for editing, duplication, linked diagrams,
  and confirmed deletion. The nonmodal ticket panel edits existing tickets beside the board;
  it has no Save or Cancel button and applies text before opening linked diagrams. Choose
  **Move to top** or **Move to bottom** from **More actions** in the panel
  to reprioritize the ticket in its current column without dragging. Focus a ticket and press
  <kbd>Shift</kbd>+<kbd>F10</kbd> or the <kbd>ContextMenu</kbd> key for the same actions.
  <kbd>Alt</kbd>+<kbd>Left</kbd> and <kbd>Alt</kbd>+<kbd>Right</kbd> move the focused ticket
  to a neighboring column and announce the move.
- Append-only deletion history that remains visible in analytics activity without affecting current board totals

### People, labels, and appearance

Add people by name in the **People & labels** settings tab, then optionally assign a ticket in its editor.
Assigned people appear on cards with compact avatars and can be used to filter the board. On phones,
extra people stay reachable in **Filters** without crowding **New ticket**. Assigning, reassigning,
and clearing an assignee writes the previous and new person IDs to the history ledger.
While entering people or labels, Tab moves from the name to the ID. Automatic saves keep the active
field and any unfinished text in place.

Every card has an `area` linked to a label. A label can represent a project, account, product,
team, department, or any grouping that makes the board useful. Names and colors live in
`KANBAN-CONFIG.md`, alongside the people directory, board title, timezone, accent, and density.
Reassign current cards before removing their label so every card keeps a valid area.

### Analytics

- A board-scoped overview opens first: completion progress, every configured column, open workload
  by assignee (including unassigned), and open P1 tickets. Select a chart to jump to its exact tickets
  with removable filters, or open a critical ticket in the editor. The overview always uses all current
  tickets, independently of any detailed-report filters.
- Select **Detailed reports** for the full local-only analytics workspace with date, search, status,
  priority, label, and assignee filters. **Back to overview** returns to the current-board summary.
- Board health metrics for open, blocked, aging, completed, reopened, and net-changing work, with comparison to the preceding equivalent period.
- Separate work-in-progress status, priority, and label views from completed-work throughput, so historical completed volume does not obscure current work. Both have keyboard-accessible drill-downs to their supporting tickets. A selection clears when board data or report filters change; select a chart again to inspect current supporting tickets.
- Daily, weekly, or monthly completed-work throughput from recorded arrivals in the configured completion column, with preceding-period comparison, lead and cycle-time ranges, and time-in-status summaries that state their data coverage.
- Aging, unassigned-work, duplicate-looking-title, missing-description, stale-activity, and inconsistent-history checks.
- Cautious throughput forecasting after sufficient history, expressed as a range rather than a promised delivery date.
- Locally saved filter settings and a local JSON export of filtered, non-sensitive aggregate data and metric definitions.

Existing boards begin with honest baseline observations. LedgerBoard never invents old creation or
completion dates. Baseline observations are displayed as lower bounds and are excluded from
lead-time, cycle-time, and time-in-status calculations.

## Commands

| Command | Purpose |
|---|---|
| **LedgerBoard: Initialize Board in Folder** | Create the missing Markdown bundle files |
| **LedgerBoard: Open Board** | Discover and open a board in the workspace |
| **LedgerBoard: Add Ticket** | Open the board directly in the new-ticket dialog |
| **LedgerBoard: Validate Board Bundle** | Validate syntax, labels, history, and round-trip safety |
| **LedgerBoard: Normalize BOARD.md Formatting** | Safely fix card separators and mixed line endings |
| **LedgerBoard: Repair Board Bundle** | Preview and apply safe formatting, directory, and bundle-format migrations |
| **LedgerBoard: Restore Latest Board Repair Backup** | Restore the bundle saved before the most recent repair |
| **LedgerBoard: Open Board Standard** | Open the complete format and agent-generation contract |
| **LedgerBoard: Open Diagrams** | Open the Diagram Studio to draw and organize `.ledgerdraw` diagrams, with or without a board |

You can also right-click a folder in Explorer and choose **Initialize Board in Folder**, or right-click a
`.ledgerdraw` or `.ledger.json` file and choose **Open Diagrams**.

The command is displayed as **LedgerBoard: Add Ticket** while its existing
`ledgerBoard.addOutcome` identifier remains stable for automation.

## Markdown Contract

A card is deliberately small:

```markdown
- [ ] AO-001 — Prepare the architecture review · P2 · area:project-alpha
    - **Description:** Consolidate the decisions, risks, and recommended next steps.
    - **Assignee:** alex-smith
```

The column is the section containing the card. Description and Assignee are optional details. The full,
versioned contract is in [BOARD-STANDARDS.md](BOARD-STANDARDS.md), including a ready-to-paste prompt
for coding agents that generate compatible boards. The current bundle format is v1. Legacy v1
bundles without a declaration remain readable, same-version extension fields are preserved, and
newer unsupported formats are rejected without changing any file.

Adjacent cards require exactly one blank physical line:

```markdown
- [ ] AO-001 — First ticket · P1 · area:project-alpha
    - **Description:** First description.

- [ ] AO-002 — Second ticket · P2 · area:project-alpha
    - **Description:** Second description.
```

Descriptions can span multiple lines. LedgerBoard stores each continuation with six spaces in
Markdown and preserves the same line breaks in the card editor. It reports exact card IDs and line
numbers for separator, description-continuation, mixed-line-ending, and first-difference errors.

```markdown
    - **Description:** First line of context.
      Additional context on the next line.
```

## Troubleshooting

### Board does not open

Run **LedgerBoard: Validate Board Bundle**. The error identifies the first actionable issue. If the
issue is formatting-only, a ticket references a missing label or person, or a legacy bundle needs a
format declaration, choose **Review repair**. LedgerBoard shows every proposed change before
writing, saves the original three-file bundle in
`.ledgerboard-repair-backup.json`, and validates the repaired result. Restore that snapshot with
**LedgerBoard: Restore Latest Board Repair Backup** if the repaired board is unexpected.

Ambiguous data such as duplicate identifiers, duplicate directory entries, malformed configuration,
or malformed history is never changed automatically. The repair view identifies the affected file
and explains the manual correction that is still required.

### Formatting normalization

**Normalize BOARD.md Formatting** previews the issues and asks for confirmation. It fixes only safe,
non-semantic formatting: missing/extra blank separator lines and mixed line endings. It does not add
history events or modify card content.

### Large or multi-root workspaces

LedgerBoard checks root bundles before recursive discovery, probes roots in parallel, reads candidate
files directly, and bounds slow filesystem probes. Common commands reuse the active board rather than
rescanning the workspace.

## Intentional limitations

LedgerBoard deliberately does not provide subtasks, due dates, estimates, cloud synchronization, or
a mobile client. Those constraints keep the Markdown contract
small, deterministic, reviewable in Git, and durable without the extension.

## Privacy and Trust

LedgerBoard does not collect telemetry and does not make network requests. It reads and writes only
the three Markdown files in the board folder selected through the workspace, and the diagram files
you open, create or save in the Diagram Studio. Webview scripts use a
strict Content Security Policy, and every save is validated again in the extension host.

The extension supports untrusted and virtual workspaces because it never executes workspace content.
As always, review source-control changes before sharing a board that may contain private information.

## Requirements

- VS Code 1.103 or later
- A writable workspace for editing (read-only virtual workspaces can still be inspected)

There are no external runtime dependencies.

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and
[SUPPORT.md](SUPPORT.md) before opening a pull request or security report.

## Diagram Studio

Choose **Diagrams** beside **Board** in the web app or VS Code to open the Diagram Studio. Draw
flowcharts, system maps and wireframes with a shape library, connectors that stay attached to their
shapes, text, a pen, layers and pages. Diagrams are `.ledgerdraw` files in a `diagrams/` folder
beside the board, organized in folders and saved automatically. Export SVG, PNG or Mermaid text,
import a Mermaid flowchart, and link a diagram to tickets. The Studio works with the keyboard alone,
refuses to overwrite a file that changed elsewhere, and makes no network requests. Diagram files are
independent of the Markdown board.

Add official Azure, AWS and Google Cloud icon ZIPs in the Studio, or choose their unpacked folders.
The artwork stays exactly as supplied. Sets stay on this device; a drawing shares only the icons it
uses with its project, so other people can open it without downloading the sets.

The [Diagram Studio guide](docs/diagrams/README.md) covers every feature and keyboard shortcut, and
the [`.ledgerdraw` format](docs/diagrams/format.md) describes the compact, merge-friendly file
format. Older `.ledger.json` diagrams open read-only until you upgrade them. Validate, compare,
render and upgrade diagram files offline with the `npm run diagram` command line.

## Project links

- [Source, releases, and pull requests](https://github.com/LedgerBoardApp/ledgerboard)
- [Issues](https://github.com/LedgerBoardApp/ledgerboard/issues)
- [Discussions](https://github.com/LedgerBoardApp/ledgerboard/discussions)
- [Private security reports](https://github.com/LedgerBoardApp/ledgerboard/security/advisories/new)
- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard)
- [LedgerBoard web application](https://ledgerboard.app/)

## License

[MIT](LICENSE)
