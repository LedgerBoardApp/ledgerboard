# Troubleshooting

## The board does not open

In VS Code, run **LedgerBoard: Validate Board Bundle**. The error names the first actionable
issue. The folder must contain `BOARD.md`, `KANBAN-CONFIG.md` and `KANBAN-HISTORY.md` at its
root. In a browser, choose a folder containing all three; missing files are never created or
repaired automatically. Choose another folder, or keep the current board when one is open.

Check for duplicate ticket, person or label IDs; missing label or person references; malformed
configuration or history; and invalid column markers. If the problem is safe formatting, a
missing directory entry, or an older format declaration, use [repair](repair.md).

## The save has not finished

Ordinary edits save automatically. The top bar says **Saving**, then **Saved** when the write is
confirmed. If it cannot confirm a write, edits stay visible and are not called Saved. Review
the message before trying another replacement. Use **Export comparison** when offered, or
reload after reviewing what changed. Browser projects are kept on this device and found under
**Continue**; only if the browser refuses to store them does the bar say they will be gone when
the tab closes. Download a copy if that warning appears.

## A folder or a large workspace is slow

LedgerBoard checks workspace roots before recursive discovery, reads candidates in parallel and
bounds slow filesystem probes. In a multi-root workspace, choose the intended folder when asked.
For browser folder permissions, use a dedicated directory and see [browser support](browser-support.md).

## A diagram does not open

See [changes outside the Studio](diagrams/README.md#changes-made-outside-the-studio) and
[older diagrams](diagrams/README.md#older-ledgerjson-diagrams). The Studio does not overwrite
a file changed elsewhere. For a separate `.ledgerdraw` file, use **Open a file…** on Diagrams.

If a problem remains, [report it](../SUPPORT.md).
