<!-- ledgerboard-draw-note: v1 -->
<!-- Copy this file next to the code or board it describes, then replace every placeholder.
Keep the first line and the Reason, Unchanged, and Flow headings exactly as written.
For the ticket, use a board ID such as AO-001, link it to its board as [AO-001](path/to/BOARD.md),
use an issue URL in angle brackets, or delete the line for a standalone note.
Profile reference: docs/draw-notes.md in the LedgerBoard repository. -->
# Name the design decision in one line

Ticket: AO-001

## Reason

Say what changes and why, in one or two sentences.

## Unchanged

Say what must stay the same, such as a path that remains synchronous.

## Flow

```mermaid
flowchart LR
    source["Caller"]
    target["Dependency"]
    source -->|"calls"| target
```
