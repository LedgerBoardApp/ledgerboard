# LedgerBoard

LedgerBoard is a Kanban board and a diagram studio. Use either one on its own, or link the two so a ticket shows its drawing.

![LedgerBoard board with a flowchart on the Map launch flow ticket](images/board.png)

## Start here

**In your browser**

1. Open [LedgerBoard](https://ledgerboard.app/).
2. Choose **Try the sample board** to explore without saving anything.
3. Choose **New board** or **New diagram** to start your own.

**In VS Code**

1. Install [LedgerBoard from the Marketplace](https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard).
2. Open a folder in VS Code.
3. Run **LedgerBoard: Initialize Board in Folder** from the Command Palette, then **LedgerBoard: Open Board**.

No account is needed for local use. The extension needs VS Code 1.103 or later.

## What it does

### Board

Move tickets through Inbox, Next, Doing, Review / Blocked and Done. Add people, labels and
priorities; search and filter; and see your work in Analytics. Ordinary edits save automatically.
History records what changed without a database.

### Diagrams

Draw flowcharts, system maps and wireframes with shapes, connected lines, text and pages. Add
the official Azure, AWS and Google Cloud icons from the vendors' own downloads; they are used
exactly as drawn, and everything works without them.

![Diagram Studio with a selected decision shape and connected flowchart](images/diagram.png)

### Put a diagram on a ticket

Open a ticket and choose **Choose a diagram** or **Draw a new one**. The ticket shows the current
drawing, and a link opens it in the Studio. The board and diagrams can also be used independently.

![Ticket editor with the diagram picker open for Connect the sign-up form](images/ticket-diagram.png)

## Your files, your choice

Keep a project in a folder on this computer, in OneDrive or in a GitHub repository. The board
uses `BOARD.md`, `KANBAN-CONFIG.md` and `KANBAN-HISTORY.md`; diagrams are `.ledgerdraw` text files
in `diagrams/`. They are ordinary files: read them in an editor, back them up or keep them in Git.
GitHub sign-in needs its sign-in server to be running; when it is unavailable, your work stays
on this device. OneDrive and GitHub are opt-in.

A ticket is readable Markdown:

```markdown
- [ ] AO-001 — Prepare the launch · P2 · area:product
    - **Description:** Check the plan and write down the next step.
```

## Privacy, free and open source

LedgerBoard collects no telemetry or product analytics. The site is served by GitHub Pages, which
receives ordinary web request metadata, not your project contents. Local files stay on your device
unless you choose OneDrive or GitHub; only the project files you choose to keep there go to that
service. The extension has no runtime dependencies. See [web privacy](docs/web-privacy.md).

LedgerBoard is free and [open source under the MIT licence](LICENSE). [Contribute](CONTRIBUTING.md),
[ask a question or suggest a change](https://github.com/LedgerBoardApp/ledgerboard/discussions),
[report a problem](https://github.com/LedgerBoardApp/ledgerboard/issues), or [report a security
issue privately](https://github.com/LedgerBoardApp/ledgerboard/security/advisories/new).
[Source and releases](https://github.com/LedgerBoardApp/ledgerboard) are on GitHub.

## Guides

- [Commands](docs/commands.md) and [keyboard shortcuts](docs/shortcuts.md)
- [Board file format](docs/board-format.md) and [the full Markdown contract](BOARD-STANDARDS.md)
- [Troubleshooting](docs/troubleshooting.md), [repair](docs/repair.md) and [conflict handling](docs/conflicts.md)
- [Analytics definitions](docs/analytics.md) and [Git-backed collaboration](docs/git-collaboration.md)
- [Standalone browser file](docs/standalone.md) and [browser support](docs/browser-support.md)
- [Diagram Studio](docs/diagrams/README.md), [shape packs](docs/diagrams/packs.md) and [the diagram format](docs/diagrams/format.md)
- [OneDrive projects](docs/onedrive-storage.md) and [GitHub and diagram cloud storage](docs/diagram-cloud-storage.md)
- [Retired Draw notes](docs/retired-draw.md) and [support](SUPPORT.md)

The canonical application URL is `https://ledgerboard.app/`. The [product-origin runbook](docs/product-origin.md)
records how that address is maintained.
