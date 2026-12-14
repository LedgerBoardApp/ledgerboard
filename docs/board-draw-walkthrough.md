# Board + Draw: from ticket to pull request

## Quick start

Open [Board](https://ledgerboard.app/) in a supported browser and choose **Try an example**.
No install, account, or file permission is needed. The synthetic board and its notes are in
tab memory; keep changes with **Download note** or export a separate board bundle. To work
with your own files, connect a local board folder in a browser with folder access, or open that
folder in the [VS Code extension](https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard).
[Draw](https://ledgerboard.app/draw/) also opens without a board.

Board uses the same three v1 Markdown files; Draw notes are separate and optional. Edits and
analytics run locally. Neither this workflow nor its CLI requires a paid service, hosted model,
or OAuth connector. Draw is not a `.drawio` importer or replacement, and it does not support
simultaneous editing. See [browser support](browser-support.md) for folder permissions, the
download-only fallback (never a save or sync in place), and offline shell limits.

Draw supports one `flowchart` block with direction `TB`, `TD`, `BT`, `LR` or `RL`, rectangular
nodes with stable IDs and quoted labels, and directed connections with optional quoted labels.
Unsupported constructs such as subgraphs, styling, directives, and other diagram types are read-only; the
source is retained for download. See the [Draw note profile](draw-notes.md#flowchart-grammar)
for the complete grammar.

## Three-minute walkthrough (text version)

Use a fresh browser context with the public home page open. The times are targets for the demo,
excluding installation, network downloads, and human approval. For a live recording, have the
worked public PR (see below) and its local CLI command ready to show.

| Time | What to do and what to read aloud |
| --- | --- |
| 0:00–0:35 | Select **Try an example**, open **AO-002 — Deliver receipts through a queue**, and choose **Decision note**. Read **Reason** and **Unchanged** in **Resulting Markdown**: checkout must wait for payment authorization before confirming the order; only receipt delivery should move off that path. |
| 0:35–1:50 | Choose **Back to board**, open the **AO-001** decision note to start from the original flow, and add nodes `receipt_queue` (Receipt queue) and `receipt_worker` (Receipt worker). Select the direct checkout-to-mailer connection, change **From node** to `receipt_worker`, and apply. Add the checkout-to-queue and queue-to-worker connections with the labels below. With only a keyboard, Tab to the same controls, use Enter to activate, use arrow keys in the selectors, and select the original connection in **Flow outline** instead of the picture. |
| 1:50–2:25 | Read the comparison aloud using the connection table below. The base is the loaded snapshot, not a verified disk or Git revision. Choose **Download note**. The download is a separate Markdown file, not a write back to the board. |
| 2:25–3:00 | Open the worked public PR. Show the same reroute in the rendered Mermaid flowchart and the pasted CLI summary. A GitHub reader needs no LedgerBoard installation or bot to review it. |

| Change | Connection and label |
| --- | --- |
| Removed | Checkout to mailer: **send receipt** |
| Added | Checkout to receipt queue: **enqueue receipt** |
| Added | Receipt queue to receipt worker: **deliver** |
| Added | Receipt worker to mailer: **send receipt** |
| Unchanged | Checkout to payment authorizer: **authorize payment** |

The exported AO-001 note retains its original ticket link and prose. The worked PR uses the
same edited flow with the proposed AO-002 title, ticket, reason and consequences so the prose
describes the proposal rather than the baseline. Open the downloaded note in a text editor,
change a node label, and reopen it in [Draw](https://ledgerboard.app/draw/) to verify that the
edited label is visible. Try unsupported syntax on a copy: verify that Draw shows it read-only
and downloads the original text without rewriting it.

## Prepare the public worked PR

After release, use a public demo base branch and a separate proposal branch (not a PR to
`main`). Use the released sources and synthetic fixture only:

1. On the demo base branch, create
   `docs/draw/examples/receipt-delivery/review/receipt-delivery.md` as an exact copy of
   [`base/receipt-delivery.md`](draw/examples/receipt-delivery/base/receipt-delivery.md)
   and commit it. The original fixture board remains in the sibling `board` folder.
2. Branch from that commit. Replace only the review note with an exact copy of
   [`proposed/receipt-delivery.md`](draw/examples/receipt-delivery/proposed/receipt-delivery.md)
   and commit it. Verify the PR diff contains only that note; the file keeps the same path
   and both ticket links resolve relative to the fixture board.
3. Run the following from the released checkout. Confirm exit **3** (unverified because
   the command compares two files without an observed Git target). The tooling test suite
   (`test/tooling/draw-walkthrough.test.js`) compares that stdout to the copyable block below
   on every CI run, and `node scripts/check-draw-walkthrough.js` runs the same comparison on
   its own. Both fail if the CLI is absent or the output drifts.

   ```sh
   node scripts/review-draw.js --base-file docs/draw/examples/receipt-delivery/base/receipt-delivery.md --proposed-file docs/draw/examples/receipt-delivery/proposed/receipt-delivery.md
   ```

4. Open an ordinary public PR from the proposal branch into the demo base. Link the proposed
   note in GitHub's rendered file view and paste the actual CLI stdout, not stderr or a
   screenshot, into the body or a comment. In a clean browser, verify the flowchart renders
   and the prose and summary are readable. The demo PR does not need to be merged.

### Copyable CLI summary (stdout)

````markdown
## Draw PR review

```text
Outcome: unverified (exit 3)
Read-only review, not approval. Verify the design against code before deciding.
Proposed SHA-256: sha256:b8208359677db93a388a10d9a7a66decd3ed13eb1850744118e5ea71877b282a
Title (author): "Deliver receipts through a queue"
Ticket (author, not resolved): {"kind":"board","id":"AO-002","board":"../board/BOARD.md"}
Reason (author): "Checkout stops calling the mailer directly. It puts the receipt on a queue and a worker delivers\nit, so a slow or unavailable mail provider no longer delays or fails the order confirmation."
Stated unchanged (author, not verified): "Payment authorization stays synchronous: checkout still waits for the payment authorizer before it\nconfirms an order. Only receipt delivery becomes asynchronous."
Draw comparison: unverified
Base: unverified
Expected base: {"kind":"file","path":"selected-note","sha256":"sha256:3fafa3495a8a989c943f975c6e323bfea41677c5c1c180d0c3378b67a2ffb75b"}
Observed target: {"kind":"unknown","path":"selected-note","reason":"No current Git review target was supplied."}
Changes: changed
Read-only comparison, not proof that the design matches code. Stated non-changes must be checked against the actual connections.
warning: base [unverified-base] "Supply an identified base and an observed review target. Missing or unreadable files are unknown, not new files."
Node added: receipt_queue ("Receipt queue")
Node added: receipt_worker ("Receipt worker")
Node unchanged: checkout ("Checkout service")
Node unchanged: mailer ("Receipt mailer")
Node unchanged: payments ("Payment authorizer")
Connection added: checkout --> receipt_queue ("enqueue receipt")
Connection added: receipt_queue --> receipt_worker ("deliver")
Connection added: receipt_worker --> mailer ("send receipt")
Connection removed: checkout --> mailer ("send receipt")
Connection unchanged: checkout --> payments ("authorize payment")
Statement changed (title): "Checkout sends the receipt directly" -> "Deliver receipts through a queue"
Statement changed (ticket): {"kind":"board","id":"AO-001","board":"../board/BOARD.md"} -> {"kind":"board","id":"AO-002","board":"../board/BOARD.md"}
Statement changed (reason): "Record how checkout delivers a receipt today, before changing it." -> "Checkout stops calling the mailer directly. It puts the receipt on a queue and a worker delivers\nit, so a slow or unavailable mail provider no longer delays or fails the order confirmation."
Statement changed (unchanged): "Payment authorization stays synchronous: checkout waits for the payment authorizer before it\nconfirms an order." -> "Payment authorization stays synchronous: checkout still waits for the payment authorizer before it\nconfirms an order. Only receipt delivery becomes asynchronous."
Stated unchanged (author context, not verified): "Payment authorization stays synchronous: checkout still waits for the payment authorizer before it\nconfirms an order. Only receipt delivery becomes asynchronous."
```
````

## Maintainer release evidence

Use isolated synthetic copies and record actual results, not intended versions. Follow
[Releasing](releasing.md) for **Prepare release**, maintainer approval, tagged Marketplace
promotion, Pages staging and production smoke checks, and rollback. Pages and Marketplace
have separate evidence; do not infer one from the other.

| Record | Evidence to enter after release |
| --- | --- |
| Repository and tagged promotion | Merged scope; preflight, `quality` and packaging evidence; maintainer-approved Prepare release PR; tag and full tagged commit; GitHub Release and release notes URLs; tagged promotion result. |
| Marketplace | Listing identity `ricky-g.ledgerboard`, actual live version, publish result URL, and installed About/build identity. |
| Pages | Full deployed commit; staging and production workflow URLs/results, including the deployed smoke result; canonical Board and Draw URLs, direct `/draw/` navigation and refresh, and `www` redirect. |
| PWA update and offline reopen | On an isolated older installed shell, leave unexported Draw and Board edits, offer the validated update, and verify deferring keeps both edits recoverable. Keep separate exports before accepting the reload. Reopen the updated shell offline; verify board/note content is not cached by the shell. |
| Ownership and recovery | Validate an isolated copy of the three-file example with `npm run validate:board -- <board-folder>` before and after the Draw round trip, compare the three files byte-for-byte, and open local analytics. In a writable sample, change the note externally while a Draw draft is open; verify Save refuses to overwrite, Compare with disk shows both revisions' differences, and Download my version leaves the disk file intact. Also verify the browser download-only path and unsupported syntax round trip. |
| Installed VS Code | With the Marketplace version and no network, repeat the local folder, ticket-note, edit, save/export and external-change recovery round trip. Include a keyboard-only pass through the ticket, outline, forms, comparison and export. Verify Board, local analytics and note reopen offline. |
| No data egress | Record the isolated smoke result and verify no board, note, permission grant or analytics payload leaves the browser during the walkthrough or enters the app-shell cache. Do not retain sensitive request or file contents. |
| Public walkthrough | Link the worked PR, the quick start/text walkthrough, and timing for a clean-start run (at most three minutes under the exclusions above). |

Link the live app, worked PR, release notes, quick start and per-channel evidence in the
[release issue](https://github.com/LedgerBoardApp/ledgerboard/issues/201) once the shipped
workflow is reproducible. A green build alone is not release evidence.
