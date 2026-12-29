# Git-backed board collaboration

LedgerBoard's source of truth is the Markdown bundle in one board folder:

```text
BOARD.md
KANBAN-CONFIG.md
KANBAN-HISTORY.md
```

Git can provide ownership, review, auditability, and conflict resolution around that bundle. It
does not turn LedgerBoard into a multi-user database. This guide defines a safe sequential and
asynchronous workflow for two people and a coding agent. It applies to the VS Code extension,
the standalone browser, and direct Markdown or agent edits.

The format itself is defined in [BOARD-STANDARDS.md](../BOARD-STANDARDS.md). The
[agent workflow](../BOARD-STANDARDS.md#agent-workflow) remains the authority for agent-generated
content.

## Safety model

These are the invariants of a Git-backed board repository:

- **One bundle:** review all three files as one bundle. The policy can be an atomic review and
  approval boundary even though the files are stored separately.
- **One responsible editor:** a designated board owner is responsible for accepting the result of
  each change, and only one person or process is the named responsible editor for an active
  branch. Sequential review is required.
- **No simultaneous transaction claim:** LedgerBoard does not provide transactional simultaneous
  direct writes. Two applications writing the same bundle at the same time can create a stale or
  partial state that Git and the board owner must resolve.
- **Complete validation:** validate the complete intended three-file bundle before replacement,
  commit, or merge. A valid rendered board is not a substitute for validating all files together.
- **Append-only semantics:** `KANBAN-HISTORY.md` is append-only history. Ordinary edits and
  semantic rollbacks add events; they do not rewrite, sort, deduplicate, or delete prior rows.
- **Stable identities:** preserve ticket, label, person, and column IDs across files and commits.
  Never renumber an accepted ticket or reuse an ID. If two new proposals claim the same number,
  LedgerBoard gives the local proposal the next free number and follows it in the open board.
- **Explicit recovery:** after a conflict or incomplete write whose outcome is unknown, stop, preserve
  a comparison, and make an explicit reload, reapply, replacement, or complete-bundle recovery decision.

LedgerBoard can detect stale local or provider state by comparing the complete base bundle and,
where an adapter supplies them, revisions. That is not a replacement for Git's concurrency,
review, merge, or access model. A reread is not an atomic compare-and-write. Current VS Code and
browser-folder adapters do not provide a multi-file transaction or conditional write, and future
provider capabilities must be true rather than implied.

See [Storage adapter contract](storage-adapters.md) for the implemented stale-write, revision, and
partial-write behavior.

## Before sharing a board repository

### Access and trust

Review the repository and hosting configuration before granting access to the board:

1. Confirm the repository owner, visibility, remote, default branch, and collaborator list.
2. Use least-privilege access. Give the agent only the repository scope and branch permissions
   needed to prepare a change; do not give it permission to bypass review or update the protected
   target branch.
3. Protect the target branch with pull requests and the required validation checks. Configure a
   designated board owner as the responsible merge and conflict-resolution identity.
4. Inspect CI, repository scripts, hooks, extensions, and agent instructions before trusting and
   running them. Workspace content is data to LedgerBoard, but external development tools and CI
   may execute repository content.
5. For the standalone browser, select a dedicated board folder. Browser permission covers the
   selected directory and its subdirectories, not only the three expected files. Do not grant a
   broad repository or home-directory permission when a smaller directory works.
6. Treat Git remotes, pull-request attachments, exported ZIPs, comparison exports, repair
   backups, and CI logs as locations that may contain board content. Share only with parties
   authorized for the repository.

### Sensitive content

Board files can contain sensitive content even when no ticket looks confidential:

- `BOARD.md` can contain project, client, security, delivery, and personal task details.
- `KANBAN-CONFIG.md` can contain people and organization or team labels.
- `KANBAN-HISTORY.md` can preserve task activity, identities, actor strings, and timestamps after a
  ticket is moved or deleted.

Git history retains previous versions in existing clones and on the Git host. Deleting text from
the current file, adding a private file to the repository, or replacing a visible ticket does not
redact an older commit. Do not store credentials, tokens, secrets, private keys, or authentication
material in the bundle. For content that must never leave a device or a restricted team, use an
appropriately controlled private repository and transport, or do not place it in a shared board.

Before sharing, review the complete three-file diff and the repository's prior history for
sensitive content. Rotation is the required response to an exposed credential; deleting the file
alone is not sufficient. Review `.ledgerboard-repair-backup.json`, `ledgerboard-recovery.json`,
and exported ZIP files as full board copies and keep them uncommitted unless a separate reviewed
policy requires archival storage.

## Roles and branch ownership

Name the following roles in the repository's team guidance:

| Role | Responsibility |
| --- | --- |
| Board owner | Owns accepted board semantics, controls target-branch access, approves merges, and resolves all Markdown conflicts. There is one owner or clearly named deputy at a time. |
| Responsible editor | Makes one active change on one branch. In a pull request, this is the person or agent whose edits can replace the open work. |
| Contributor or reviewer | Starts work only after refreshing the branch base, reviews the Markdown diff, checks evidence and identities, and approves or requests changes. |
| Coding agent | Works on its own branch, follows the board contract, opens reviewable changes, and never substitutes its output for owner review or a failed check. |

Use a branch-per-change. The branch name may identify the change, but it is not a board lock. Avoid
having two editors update the same three-file set on separate branches at the same time. If
concurrent work is necessary, keep the branches independent, rebase or merge the latest approved
target before final allocation of IDs, and let the board owner serialize the resolution.

### Concrete two-person and agent example

Consider one board owner, one contributor, and one coding agent:

1. The board owner creates or assigns a narrowly scoped change and makes clear that the contributor
   or agent is the responsible editor for that change.
2. The responsible editor updates from the protected target branch and creates a change branch.
   No one else edits the board on that branch.
3. The agent may prepare an evidence-backed draft on its branch, scanning existing board cards and
   history before allocating the next ID. It does not receive direct write access to the protected
   target branch.
4. The contributor reviews the source evidence, all three Markdown files, generated history, and
   validation output. Ambiguous task content remains unresolved instead of being turned into a
   fabricated ticket or timestamp.
5. The board owner performs the final identity and history review, resolves any conflict, confirms
   the complete-bundle validation, and merges the pull request.
6. The contributor and agent update from that merged commit before starting another board change.

This is a sequential or asynchronous workflow. It does not promise that both people and the agent
can safely write directly to the same files at the same moment.

## Start every change from a fresh base

For a repository whose board is at its root, a safe sequence is:

```powershell
git status --short
git switch main
git pull --ff-only
git switch -c board/describe-the-change
git status --short
```

Use the repository's actual target branch if it is not `main`. Adapt the branch name to the
repository's conventions. Before opening LedgerBoard or starting an agent, confirm that the
working tree is clean and that the board's branch base is the commit the team intends to review.

For a board in a subdirectory, keep every command and review scoped to that directory's exact
`BOARD.md`, `KANBAN-CONFIG.md`, and `KANBAN-HISTORY.md`. A pull request may change fewer than all
three files physically, but the review decision covers all three as a coherent bundle.

## Editing through VS Code

1. Refresh the target branch and switch to the responsible change branch before opening the board.
   Do not pull, rebase, merge, or switch branches while LedgerBoard has unreviewed pending edits.
2. Run **LedgerBoard: Open Board** and choose the dedicated board folder.
3. Make the intended change in the board. Ordinary edits autosave after validating the complete
   bundle. Disjoint external ticket and field edits merge automatically and append local history
   events without replacing external rows.
4. If the same field changed differently, a dialog shows the ticket, field and values in both
   places. Choose **Mine** or **The other one**; for a description, **Keep both texts** keeps
   yours first. **Details** exposes the raw comparison when available, and **Download both
   versions** retains unresolved work. **Later** leaves the question open without undoing other
   changes from outside. Unrelated edits can still save when safely rebased.
5. Malformed bundles, broken references, and rewritten or truncated history remain unresolved.
   Concurrent proposals for the same new ticket ID stay distinct; the local proposal gets the
   next free ID. A configuration-only or board-only model change does not make
   unrelated stale files safe to ignore.
6. Inspect the resulting Git diff, validate again, and commit the complete result to the change
   branch.

The VS Code adapter receives file-watcher notifications. LedgerBoard waits until a burst of writes
settles and two consecutive reads agree, so a checkout or script that is still writing is never
parsed halfway. A clean board refreshes in place. The files on disk are the source of truth, even
when a clean editor buffer has not caught up. Saves write the Markdown directly, so editor format-on-save
settings cannot rewrite the board. An editor with unsaved text is never silently overwritten:
save or revert that editor, and LedgerBoard resumes automatically with local board edits intact.

## Editing through the standalone browser

### Direct folder access

When the browser supports the File System Access API:

1. Finish all intended Git fetch, pull, rebase, or branch-switch work before granting or
   reconnecting the board folder permission.
2. Open only the dedicated board folder and let LedgerBoard validate the complete three-file
   bundle.
3. Ordinary edits autosave. Disjoint external edits merge automatically; genuine conflicts open
   a dialog for field-level decisions.
4. Leave the app or close pending edits before another process changes the checked-out Git branch.
5. Wait for the board to show the refreshed files, or reload, before resuming after external Git
   work. Browsers have no file watcher for a granted folder, so the browser folder adapter checks
   the three files about once a second while the tab is visible and on focus. A change made while
   the tab is hidden is detected when the tab becomes visible again.
6. Use Git outside the browser to inspect the three-file diff, validate the bundle, and commit it.

Direct browser writes are sequential local file replacements, not an atomic multi-file
transaction. A different process can still change a file after a reread and before a write.
If a save sees a newer file whose contents are known, LedgerBoard takes that version and retries.
If a column rename arrives in separate files, local edits wait until the three files agree and
then save automatically. The same rules apply to VS Code.

### Import and explicit re-import

When direct directory access is unavailable, use a browser copy and explicit export as a transfer boundary:

1. Open all three files from the same coherent base commit, or open a ZIP copy.
2. Edit the project in this browser. Ordinary edits autosave to its working copy; **Only in this browser**
   is not a claim that the original repository changed.
3. Download a validated ZIP copy when you are ready to transfer the work back to Git.
4. Extract the ZIP into the change branch's review location and deliberately replace the complete
   set of `BOARD.md`, `KANBAN-CONFIG.md`, and `KANBAN-HISTORY.md`.
5. Compare every file to Git, validate, and commit only if the result is coherent. Never copy only
   the file that looks changed and assume the history or configuration still matches.
6. If the repository changed while the browser copy was editing, do not re-import over the newer
   branch. Keep the downloaded copy, open the newer three-file base separately, and manually reapply or
   compare the intended changes.

Browser copies are deliberately not live filesystem synchronization. The downloaded
archive is a recovery and transfer artifact, not a successful repository update.

## Command-line and agent edits

Direct Markdown editing uses Git rather than LedgerBoard's save dialog, so the editor must create
the same safety boundary:

1. Work on a dedicated branch or isolated worktree with one responsible editor.
2. Read the complete current `BOARD.md`, `KANBAN-CONFIG.md`, and `KANBAN-HISTORY.md`, plus the
   bundle version, before planning any edit.
3. Record the branch base and verify no tracked board files are dirty before writing. If the base
   moves or any bundle file changes unexpectedly, stop and compare rather than overwriting it.
4. Apply a coherent change. Preserve unknown same-version fields by editing in a round-trip-safe
   way; a parser or model may warn about an extension field without granting permission to delete
   it.
5. Validate the complete bundle, inspect the full three-file diff, and commit only the reviewed
   result. An agent must not push a fix directly to the protected branch.

Agents must follow the linked board [agent workflow](../BOARD-STANDARDS.md#agent-workflow):

- extract evidence-backed tickets only from supplied, reviewable source material;
- use highest-ID scanning across current cards and history;
- preserve all stable IDs and append history events instead of rewriting prior events;
- use no fabricated timestamps, no inferred historical transitions, and no fabricated completion,
  priority, label, person, or actor data;
- stop on an unsupported newer bundle version without attempting a downgrade; and
- run full validation and make no claim of success unless all required checks have passed with
  recorded output.

An agent summary should identify tickets, labels, people, fields, and history events changed without
replacing the actual Markdown and validation evidence.

## Stale-save and replacement decisions

LedgerBoard's stale protection operates on the whole loaded bundle. A change to a file that the
current UI edit did not touch can still block replacement. A stale-review failure, changed history,
missing file, provider revision change, reconnect request, or offline pending state is a stop
signal.

Use this decision sequence:

1. Stop the save and preserve pending work with **Keep local** or **Export comparison** when the
   app offers those actions.
2. Exporting a comparison or recovery document preserves evidence. It does not modify, synchronize,
   or roll back the repository. Treat the export as sensitive board data.
3. After preserving local work, use **Reload** or **Review latest files** when available. Outside
   the VS Code app, close and reopen or explicitly re-import the complete base.
4. Compare original, latest, and intended states. Reapply the intended semantic change to the
   latest complete base rather than choosing one whole file solely because it is newest.
5. Revalidate the complete intended bundle and review all three files before trying replacement
   again.

LedgerBoard refuses to replace history that changed since the original base in the normal review
flow. A stale save must not be forced by repeatedly pressing save or by copying a single intended
file over the latest state.

If a partial write is reported, read the recovery result before acting. A manual, user-confirmed
retry is available only for a verified, non-ambiguous prefix after a fresh complete-bundle read
matches the recorded partial state. If the acknowledgement is unknown, the state cannot be safely
retried. Compare or export the partial state, then restore, rebase, or reapply the complete
three-file change. Do not manually finish an uncertain write by guessing that an unreported file
succeeded.

## Pull request workflow

Every board change should move through a pull request on its own branch:

1. Rebase or merge from the latest approved target and resolve the complete bundle before opening
   the pull request.
2. Update the board, configuration, and history coherently. Not every change necessarily modifies
   every file, but no file's meaning may contradict another.
3. Inspect the Markdown diff for all three files:

   ```powershell
   git diff -- BOARD.md KANBAN-CONFIG.md KANBAN-HISTORY.md
   ```

4. Run the supported validator from a LedgerBoard source checkout:

   ```powershell
   $BoardFolder = "."
   npm run validate:board -- "$BoardFolder"
   ```

   For this repository's deterministic example fixture, use:

   ```powershell
   npm run validate:board -- "test/fixtures/git-collaboration"
   ```

5. Review ticket, label, person, and column identities. Confirm IDs were not renumbered and the
   highest existing `AO-NNN` value in board and history was used before allocation.
6. Review `KANBAN-HISTORY.md` from its original prefix. Confirm each added event has an actual
   current timestamp, follows a real board transition, and preserves the original append order.
7. Review unknown same-version fields and warnings. Preserve them unless a separately reviewed
   bundle-contract migration deliberately changes the version and behavior.
8. Approve and merge only after validation and the repository's required checks pass. The board
   owner remains the authority for the accepted semantic state.

The [board standard](../BOARD-STANDARDS.md) is the format contract; a pull request must not invent
format metadata or remove current same-version extension data. Use a current, deterministic diff
instead of relying on a screenshot of the rendered board.

## Deterministic merge-conflict resolution

The designated board owner resolves Markdown conflicts. A contributor may propose a resolution, but
the owner confirms the final semantic state and merge.

For each conflicted file, use the same sequence:

1. Stop LedgerBoard, the browser, and any agent that could write to the working tree. Preserve
   pending local work in a complete export if it is not already represented by a branch.
2. Identify the common merge base and keep stable ticket, label, person, and column IDs from all
   sides. Never renumber any ID to make the conflict disappear.
3. Resolve `BOARD.md` to one intended current state. Preserve non-conflicting tickets and details.
   If two unmerged branches allocated the same new ID, stop: the collision is a board ownership
   failure, not a merge instruction. Close or abandon one unaccepted proposal without merging it,
   then create a separate proposal from the latest base after scanning the highest ID across board
   and history. Do not rename an existing ID in place or copy one branch's ticket history onto the
   other branch's ticket.
4. Resolve `KANBAN-CONFIG.md` by retaining all still-referenced directory entries, unknown
   same-version fields, and stable IDs. Do not keep a duplicate display value as a workaround for
   a duplicate ID, and do not drop an unknown field because the current UI cannot edit it.
5. Resolve `KANBAN-HISTORY.md` as append-only history. Preserve the exact common prefix. Retain
   every accepted event and the relative order inside each branch's suffix. Append the
   target-branch suffix first and the incoming-branch suffix second as the deterministic merge
   rule; do not sort, deduplicate, interleave, or rewrite the source rows. If resolving the current
   state creates a new semantic transition, append its actual event after the retained suffixes.
6. Recheck all references across the resulting three files. Every current area, person, column, and
   historical stable ID must remain interpretable under the resolved bundle.
7. Run full validation, inspect the combined three-file diff, and commit the conflict resolution
   as a reviewable merge result.

If a file declares a newer unsupported bundle version, stop rather than stripping the version or
unknown fields to imitate v1. Use a compatible client and a separately reviewed migration.

## Merge recovery and rollback

Prefer a semantic rollback for an ordinary mistake: keep history, make the corrected board or
configuration change, and append the actual corrective `created`, `moved`, `updated`, or `deleted`
event. That is an ordinary forward commit and does not remove prior history.

If a merged or local result is incomplete or corrupt, recovery must restore a known coherent
snapshot:

1. Identify the last reviewed commit or complete repair/export backup where all three files,
   history, and stable IDs are coherent.
2. Create a recovery branch. Do not edit the protected branch directly.
3. Restore the entire bundle from the same recovery point. For example:

   ```powershell
   git restore --source=<coherent-commit> -- BOARD.md KANBAN-CONFIG.md KANBAN-HISTORY.md
   ```

   Adapt paths for a nested board directory. A LedgerBoard repair recovery may instead use
   **Restore Latest Board Repair Backup**, but only after confirming that the saved backup contains
   the complete intended bundle.
4. Validate all three files, inspect the complete recovery diff, and merge the recovery through
   review. Preserve the original Git commits and pull-request record; do not rewrite shared history
   merely to hide a bad board merge.
5. After a successful restore, reapply still-required work on a new branch from the validated
   recovery base.

Restoring a known-good snapshot is an explicit incident-recovery operation, not normal history
editing. It reconstructs all three files, including `KANBAN-HISTORY.md`, at one coherent point and
keeps the prior board states auditable in Git. Never selectively delete or replace history rows as
part of an ordinary edit or conflict resolution.

No partial one-file rollback is allowed for incident recovery. A one-file change is acceptable
only as an intentional new edit after cross-file review proves the reviewed result is fully
coherent; it is not a way to avoid restoring the complete snapshot. Do not restore `BOARD.md`
alone while leaving newer config or history semantics in place, and do not paste selected old
history rows into a newer ledger.

## Optional CI validation and pull request summaries

CI can make the complete-bundle requirement repeatable. Run validation on the exact board
directory after checkout:

```powershell
$BoardFolder = "."
npm run validate:board -- "$BoardFolder"
```

An independent board repository may run the same source validator from a reviewed, pinned
LedgerBoard source checkout:

```powershell
node (Join-Path $LedgerBoardSource "scripts/validate-board.js") "$BoardFolder"
```

Do not download an unpinned validator for a merge decision. Pin the LedgerBoard source and run the
reviewed Node version. CI should fail when any bundle file is missing, a future version is
declared, IDs or references are invalid, or the three files do not validate together. This
repository currently uses Node 22.

Set `BundleDir` to the board directory and compare the pull request base and head commit with these
summary commands:

```bash
git diff --check "$BaseSha" "$HeadSha" -- "$BundleDir/BOARD.md" "$BundleDir/KANBAN-CONFIG.md" "$BundleDir/KANBAN-HISTORY.md"
git diff --stat "$BaseSha" "$HeadSha" -- "$BundleDir/BOARD.md" "$BundleDir/KANBAN-CONFIG.md" "$BundleDir/KANBAN-HISTORY.md"
git diff --numstat "$BaseSha" "$HeadSha" -- "$BundleDir/BOARD.md" "$BundleDir/KANBAN-CONFIG.md" "$BundleDir/KANBAN-HISTORY.md"
git diff --name-status "$BaseSha" "$HeadSha" -- "$BundleDir/BOARD.md" "$BundleDir/KANBAN-CONFIG.md" "$BundleDir/KANBAN-HISTORY.md"
git diff --unified=0 "$BaseSha" "$HeadSha" -- "$BundleDir/KANBAN-CONFIG.md" | grep -E '^[+-][[:space:]]*"version"' || true
```

The first command checks diff whitespace and safety. The next three summarize file and line
changes; the final command reports only an added or removed contract-version line. These checks
and summaries do not reproduce the full sensitive board content in a CI job summary. Reviewers
still need the access-controlled Markdown diff to inspect semantics, history, IDs, and unknown
fields. Do not publish a full board diff in public logs, comments, or artifacts for a private
board.

The repository includes
[`test/fixtures/git-collaboration`](../test/fixtures/git-collaboration) as a deterministic complete
bundle. Tooling tests run `validate:board` against that fixture and prove that a stale complete
base blocks replacement before any file is written.

## Git collaboration or future hosted collaboration

Choose the model by the required collaboration semantics:

| Requirement | Use |
| --- | --- |
| Sequential or asynchronous edits, explicit branches, human or agent pull requests, and an auditable Markdown diff | **Git-backed collaboration** from this guide |
| Two people and an agent preparing changes independently, with one responsible owner resolving overlap before merge | **Git-backed collaboration**, with branch-per-change and complete-bundle review |
| Live presence, simultaneous cooperative editing, server-enforced identity, online locking, low-latency shared cursors, or a provider transaction across multiple files | **Future hosted collaboration tier** |

Real-time or cooperative synchronization is a separate product requirement. It must use the
future hosted collaboration tier and the shared storage adapter and conflict contracts rather than
pretending that Git's merge model is an online editor. That future tier needs separately reviewed
permissions, identity, network, conflict semantics, retention, and recovery behavior.

## Network and data boundary

LedgerBoard itself sends no board content to an application service in this base Git workflow. The
VS Code extension and local standalone application read and write the selected local files; the
standalone application's local mode makes no application network requests with board content.

Git collaboration can transmit board content only through transport selected and operated outside
that LedgerBoard data path:

- a Git host receives commits when a person or agent explicitly pushes to that host;
- a CI runner receives checked-out content when the team enables and configures that workflow;
- a remote workspace, browser-hosting origin, connector, or future provider is a separate reviewed
  trust boundary.

Review Git hosting and CI access, retention, logs, forks, artifacts, and deployment permissions
before putting sensitive board data in the repository. A static application-shell request to the
hosted LedgerBoard origin is not an upload of `BOARD.md`, `KANBAN-CONFIG.md`, or
`KANBAN-HISTORY.md`. A future connector or sync service is not part of local mode and requires an
explicit opt-in and a separate privacy and credential review.
