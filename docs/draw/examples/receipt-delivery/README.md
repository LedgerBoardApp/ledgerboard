# Worked example: deliver receipts through a queue

This synthetic example shows a Draw decision note as a reviewer meets it in an ordinary pull
request. Open each file on GitHub: the flowchart renders without LedgerBoard, an extension, or an
account with another service. The format is described in the
[Draw decision note profile](../../../draw-notes.md).

| File | What it is |
| --- | --- |
| [`base/receipt-delivery.md`](base/receipt-delivery.md) | The note before the change: checkout calls the mailer directly. |
| [`proposed/receipt-delivery.md`](proposed/receipt-delivery.md) | The proposed note: a queue and a worker deliver the receipt. |
| [`board/`](board/BOARD.md) | A small synthetic board. Both notes link to a ticket on it. |
| [`expected-changes.json`](expected-changes.json) | The intended semantic changes, for tools and tests. |

In a real repository, the base and the proposal are the same file at two revisions, so a pull
request diff shows the change in place. This example keeps both versions side by side so each one
can be opened and rendered on its own.

## How to review it

Generate a copyable review from the repository root, without installing dependencies:

```sh
node scripts/review-draw.js --base-file docs/draw/examples/receipt-delivery/base/receipt-delivery.md --proposed-file docs/draw/examples/receipt-delivery/proposed/receipt-delivery.md
```

This two-file example exits 3 and explicitly reports unverified Git freshness. It still computes
the connections below. See the [offline review command](../../../draw-review.md) for the local
Git mode, JSON schema, exit codes and agent workflow.

1. Open the [proposed note](proposed/receipt-delivery.md) and read its **Reason** and
   **Unchanged** sections. The author says receipt delivery moves to a queue and payment
   authorization stays synchronous.
2. Compare its flowchart with the [base note](base/receipt-delivery.md). Nodes keep the same IDs
   in both files, so a connection is identified by its two node IDs and not by the drawing.
3. Confirm that the graph supports the statements:

| Change | Connection |
| --- | --- |
| Removed | `checkout` → `mailer` ("send receipt"): checkout no longer calls the mailer directly. |
| Added | `checkout` → `receipt_queue` ("enqueue receipt") |
| Added | `receipt_queue` → `receipt_worker` ("deliver") |
| Added | `receipt_worker` → `mailer` ("send receipt") |
| Unchanged | `checkout` → `payments` ("authorize payment"): the stated synchronous path is still a direct edge with the same label. |

The ticket moves from [AO-001](board/BOARD.md), which documented the current flow, to
[AO-002](board/BOARD.md), which is in progress. The ticket reference is a board-relative ID; no
tool fetches the board or any linked page to read the note.

## Base identity

The proposal does not contain a hash of itself or of its base. The base is identified outside the
note: [`expected-changes.json`](expected-changes.json) records it as a known file with the SHA-256
of its exact bytes. In a Git repository a reviewer or tool records the same thing as the note's
path at an exact commit. See
[Identifying the base](../../../draw-notes.md#identifying-the-base).

## Keeping the example honest

`npm run test:tooling` parses both notes against the profile, checks that they are canonical,
validates the board with the same validator as `npm run validate:board`, resolves both ticket
links, verifies the recorded base hash, and checks that `expected-changes.json` matches the two
graphs. A change to any of these files that breaks the profile fails the build.

An intentionally incorrect variant, `test/fixtures/draw/receipt-delivery-incorrect.md`, keeps the
same prose but routes payment authorization through the queue. It is a test fixture for future
comparison tools, not an example to copy.
