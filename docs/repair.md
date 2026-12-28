# Repair a board

Run **LedgerBoard: Repair Board Bundle** in VS Code, or choose **See the repair** when a
validation message offers it. LedgerBoard previews every proposed change before writing, saves
the original three-file bundle in `.ledgerboard-repair-backup.json`, and validates the repaired
bundle. If the result is unexpected, run **LedgerBoard: Restore Latest Board Repair Backup**.

Repairs can fix safe formatting, missing label or person directory entries and an older bundle's
missing format declaration. Duplicate identifiers, duplicate directory entries, malformed
configuration and malformed history are not changed automatically. The repair view names the
file and explains what still needs a manual correction.

For formatting alone, run **LedgerBoard: Normalize BOARD.md Formatting**. It previews and
confirms missing or extra blank separator lines and mixed line endings. It does not add history
events or change a ticket's content.

The current bundle format is v1. Newer unsupported versions are never downgraded. See the
[Markdown contract](../BOARD-STANDARDS.md) for the full migration rules.
