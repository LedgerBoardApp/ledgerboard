# Retired Draw decision notes

The Draw decision-note editor, `/draw/`, the `Decision note` ticket action, the `Try an example`
sample board and the `review:draw` command have been retired. The board format is unchanged.
The `/draw/` address no longer exists on the live site. Someone with an older offline copy can
still reach the board shell there; it is not a new or maintained address.

LedgerBoard never deletes, moves or converts old note files. Any `draw/<ticket-id>.md` or other
note remains ordinary Markdown beside your board. Open it in a text editor or view it on GitHub;
GitHub still renders its fenced `mermaid` flowchart. To reuse the diagram, copy the contents of
that fence into a Mermaid-compatible tool, or use [Import Mermaid](diagrams/README.md#import-mermaid).

Before updating a browser tab running an earlier release, save or download a note you were
editing. A note that existed only in that tab is not retained when the update reloads it.
