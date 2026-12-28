# Conflict handling

Ordinary edits autosave. When another editor, script or Git operation changes a board folder,
LedgerBoard refreshes after the write settles. Filters, scroll position and focus stay put.
Changes to different fields, including fields of the same ticket, merge automatically.

If the same field has different values in both places, a dialog shows the two choices. Choose
**Mine** or **The other one**; for a description, **Keep both texts** puts yours first. When
several fields need a choice, **Use mine for all three** or **Use the others for all three**
can answer them together. Closing the dialog leaves the choice for later. The bar says
**Changed in both places** with a **Choose** action. Unrelated edits can still save.

A deletion versus an edit is an explicit decision. Two new tickets with the same number are
both kept, and the local ticket gets the next free number. Moving a ticket within its column
keeps the local position. If a diagram changed in two places, **Keep both** preserves the
other version beside the current one. It never replaces the original silently.

Malformed external content leaves the last valid board visible with an explanation. **Keep
current board** dismisses a folder recovery panel without replacing the open board.
Unresolved edits are never labelled Saved. **Export comparison** keeps the versions for review;
the comparison's **Details** exposes the raw Markdown when available.

For a folder in Git, coordinate who edits and reviews each change. See
[Git-backed collaboration](git-collaboration.md).
