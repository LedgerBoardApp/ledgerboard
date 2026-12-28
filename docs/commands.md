# Commands

In VS Code, open the Command Palette and choose a LedgerBoard command.

| Command | What it does |
| --- | --- |
| **LedgerBoard: Initialize Board in Folder** | Creates only missing files in a chosen folder, then opens the board. |
| **LedgerBoard: Open Board** | Finds and opens a board in the workspace. |
| **LedgerBoard: Add Ticket** | Opens the board and starts a new ticket. |
| **LedgerBoard: Validate Board Bundle** | Checks the three files together, including syntax, references and round-trip safety. |
| **LedgerBoard: Normalize BOARD.md Formatting** | Previews safe separator and line-ending fixes. |
| **LedgerBoard: Repair Board Bundle** | Previews formatting, directory and bundle-format repairs. |
| **LedgerBoard: Restore Latest Board Repair Backup** | Restores the complete bundle saved before the last repair. |
| **LedgerBoard: Open Board Standard** | Opens the complete Markdown contract. |
| **LedgerBoard: Open Diagrams** | Opens the diagram editor, with or without a board. |

Right-click a folder in Explorer and choose **Initialize Board in Folder**. Right-click a
`.ledgerdraw` or `.ledger.json` file and choose **Open Diagrams**.

The automation identifier for **LedgerBoard: Add Ticket** remains `ledgerBoard.addOutcome`.
In a multi-root workspace, LedgerBoard checks workspace roots first and asks when more than one
board is possible. Commands reuse the active board rather than rescanning every time.

See [keyboard shortcuts](shortcuts.md), [troubleshooting](troubleshooting.md) and
[repair](repair.md).
