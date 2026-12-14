# Offline Draw pull request review

A person or local agent can generate the same copyable Markdown review with one read-only
command. Run it from this checkout with **Node 22**; Git is needed only for Git inputs.
No install or build is needed. There are no runtime dependencies, network requests, tokens,
model calls, MCP servers, telemetry, or editor requirements. The command never writes notes,
board files, history, Git objects, branches, pull requests, or comments.

## Try the worked example

From the repository root:

```sh
node scripts/review-draw.js --base-file docs/draw/examples/receipt-delivery/base/receipt-delivery.md --proposed-file docs/draw/examples/receipt-delivery/proposed/receipt-delivery.md
```

Copy **stdout** into an ordinary PR description or comment. GitHub renders it without LedgerBoard.
It includes the ticket, reason, author-stated non-change, computed connections and both base
identities. The example reports removed `checkout --> mailer`, added `checkout --> receipt_queue`,
`receipt_queue --> receipt_worker`, and `receipt_worker --> mailer`, and unchanged
`checkout --> payments`. It exits **3**, not 0: two files alone cannot establish the current Git
review target. Stderr explains that result; it is not part of the copyable review.

The result is derived output, not authoritative board state, proof that the design matches code,
or permission to apply or merge. Author prose and ticket links are quoted as inert text, not
verified claims or automatically opened resources. Computed graph changes and diagnostics are
separate from those statements. The Markdown uses a dynamically sized code fence around all
untrusted content, so embedded fences, links, HTML and Mermaid cannot become active content.

## Select a local Git base

Supply the repository **root**, one repository-relative note path, and the intended local base
revision explicitly. No default branch is assumed, no remote is fetched, and no unrelated folder
is scanned. Paths may use `/` or `\`; the reported Git identity always uses `/`.

```sh
node scripts/review-draw.js --repo . --note docs/design/receipt-delivery.md --base-ref review-base
```

The proposal is that single working-tree file. `review-base` is an example of a local ref chosen
by the caller, not a ref the tool creates. The command resolves it to a full commit ID, reads the
note blob, and hashes its exact bytes before decoding UTF-8. It then independently resolves the
same ref as the observed target. The report records both full commits and SHA-256 hashes; a ref
that moves between observations is stale. Freshness is only relative to this explicitly selected
local target, never an assertion about a remote PR or its current server-side base.

For a proposal drafted against a pinned earlier commit, also select the actual target:

```sh
node scripts/review-draw.js --repo . --note docs/design/receipt-delivery.md --base-ref <full-base-commit> --target-ref review-base
```

Different commits or note bytes block the review as **stale**, even if the old graphs can still
be compared. Missing/unreadable Git objects block the command, including in partial clones:
lazy fetching is disabled. To intentionally introduce a new note, add `--new` to Git mode.
It requires verified absence at the selected base; it cannot turn a failed read into an empty
graph or accept an existing note. A confirmed new-file review exits 3 and is not a clean review.

## Explicit files and an observed target

Files are read exactly as selected, without assuming they correspond to a checkout. Without Git,
their logical comparison path is `selected-note`, explicitly not a discovered repository path.
To verify a file baseline against a known Git target, supply all three target options:

```sh
node scripts/review-draw.js --base-file saved-base.md --proposed-file proposal.md --repo . --note docs/design/receipt-delivery.md --target-ref review-base
```

The base file's exact SHA-256 must match the observed Git blob. File mode has no historical
revision claim; a matching blob verifies only that baseline's bytes at the observed full commit.
Both files are required. File mode cannot use `--base-ref` or `--new`. Absolute explicit file
paths are allowed; Git note paths cannot be absolute, traverse parents, or resolve outside the
repository through a symlink. Git note blobs must be regular files, not symlinks or directories.
Sources must be valid UTF-8, at most 1,048,576 bytes and within the profile's 262,144-character
limit. Invalid arguments and failed reads produce a blocked review, never apparent approval.

## Output and exit contract (v1)

Default `--format markdown` emits one complete review on stdout. `--format json` emits only a
JSON object plus a trailing LF. Both formats are byte-for-byte deterministic for identical
selected bytes, resolved references and options; there are no timestamps, locale-dependent
sorting, machine paths, or random fields. Git ref movement is intentionally a different input.
`--help` prints usage and exits 0. An npm alias is available as `npm run review:draw -- <options>`;
use the direct Node command for agent stdout because npm may print its own banner.

| Exit | `outcome` | Meaning |
| --- | --- | --- |
| 0 | `current` | Supported comparison against the selected current local target, with computed graph edits. Not approval. |
| 2 | `no-graph-change` | Current comparison with no node/connection edits. Author statements may still change; inspect `changeStatus` and the note diff. |
| 3 | `unverified` | No known Git target, or a confirmed new file. Edits may be shown but cannot produce a clean existing-file review. |
| 4 | `blocked` | Stale base, unsupported syntax, invalid note, argument error, unreadable file/object, or failed Git resolution. |

Nonzero exits emit one short status line on stderr directing the caller to stdout diagnostics and
identities. Errors also produce stdout in the requested format. Do not interpret a nonzero result
as success just because a review exists, and do not interpret exit 0 as a design approval.
Warnings remain visible, including non-canonical input warnings.

The JSON object contains:

| Field | Contract |
| --- | --- |
| `version` | `1`, the command output schema version. |
| `outcome`, `exitCode` | Values in the table above; `exitCode` equals the actual process exit code. |
| `proposed` | Exact-byte `sha256`, parsed `title`, `ticket`, `reason`, `statedUnchanged`; null on command/read failure. Author context is never verified. Ticket is the profile's parsed object or null, not fetched. |
| `comparison` | The [shared v1 comparison result](draw-notes.md#shared-read-only-comparison), including independent `base.status`, expected/observed identities, `changeStatus`, changes, context and diagnostics. |

Command failures use diagnostic code `command-input`, severity `error`, side `command`, and null
line. No graph is emitted on these failures. Reader diagnostics retain their codes and source
side/line. A comparison may have `base.status: current` for confirmed absence, while the command
still reports `outcome: unverified`: exact absence does not mean an existing design was reviewed.

## Local agent workflow

Given an **explicitly selected** note file and an intent such as "move receipt delivery to a queue;
keep payment authorization synchronous":

1. On an ordinary branch, draft that note using the [v1 template](draw/note-template.md), retaining
   stable node IDs. Drafting is separate from this read-only command; do not modify board files.
2. Record the exact local base commit supplied for the task. Run the Git command above with that
   commit and the explicitly selected current target, using `--format json` for structured checks.
3. Inspect the actual exit code and diagnostics. If blocked, correct the input or explicitly
   reload the target and redraft; never silently switch to a default branch or suppress warnings.
4. Run the same inputs with `--format markdown`. Let a person paste the summary, compare it with
   the code and author statements, and decide what to do. The command does not apply changes,
   create a PR, or post a review.

An agent can use the two-file example offline too, but must preserve its unverified status.
The intentionally incorrect proposal in `test/fixtures/draw/receipt-delivery-incorrect.md`
demonstrates why stated unchanged behavior is not proof: the computed review exposes removal
of `checkout --> payments` despite the author's synchronous-payment claim.
