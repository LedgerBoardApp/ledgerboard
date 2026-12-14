# Local flowchart editor

The shared Draw editor edits the supported [Draw note profile](draw-notes.md) entirely in memory.
It provides labelled nodes and directed connectors, not a Mermaid text editor. Host entry points,
file selection and proposal persistence are separate integrations; the board files are unchanged.

Select a node or a connector in the diagram to edit it. **Add node** asks for a unique stable ID
and a display label; renaming changes only the label. **Add connection** and connection editing
provide labelled From/To selectors and an optional label. Reconnecting changes the endpoints.
Removing a node lists every affected connection before confirmation. Cancel removal returns to
the edit form; Cancel or Escape in that form discards only its pending fields, not earlier edits.

All operations are also available in the Flow outline with Tab, Enter and native form controls.
Space or Enter selects a diagram connector. Focus moves to the first edit field, to Cancel removal
in a removal prompt, and back to the invoking control on cancellation. After an applied edit it
returns to the corresponding outline item, or Add node/Add connection when that item was removed.
Validation leaves pending fields intact; apply or cancel them before selecting another item.
Selection and focus have outlines, and directed connections and changes have text descriptions.
The diagram scrolls within its own region on narrow screens.

**Resulting Markdown** exposes the exact export. Only the flow block is rewritten using
`replaceFlow`; unrelated prose and line endings remain byte-for-byte intact. Merely opening a
note, applying an unchanged label, or reverting to the originally loaded graph does not produce
formatting noise. Pixel positions are deterministic and never persisted. Unsupported or invalid
notes are read-only with diagnostics and their intact source. No note content is interpreted as
HTML or active Mermaid, and the editor loads no remote resources.

The comparison describes changes against the loaded in-memory snapshot. Its base is explicitly
**unverified** against disk: it does not establish the latest file revision, prove the design
matches code, or validate an author's stated non-changes.

## Embedding API

The offline shared webview embeds `draw-note.js`, `draw-comparison.js`, `draw-editor-model.js`,
`draw-editor.js` and `draw-editor.css`. A host provides an empty container and creates
`globalThis.LedgerBoardDrawEditor.createEditor(container, { onChange })`. Multiple containers
are independent; no IDs or host commands are installed by the editor.

| Member | Contract |
| --- | --- |
| `load(source, { discard: false })` | Synchronous load of a string. Refuses unsaved edits or pending drafts unless discard is explicitly true. Does not perform I/O. |
| `getSource()` | Exact current export including applied edits, never unapplied form fields. |
| `dirty` | True when applied source differs from the saved snapshot or pending form fields have changed/failed validation. |
| `hasDraft` | True for pending fields or a removal confirmation. A host must not treat `getSource()` as containing those fields. |
| `getDraftState()` | Returns the current selection, confirmation flag and named field values for host recovery. Does not write or apply them. |
| `markSaved()` | After the host confirms a successful write, accepts current source as the new snapshot. Refuses pending fields or confirmation. Never call before the write succeeds. |
| `focus()` | Focuses the editor heading without altering the graph. |
| `destroy()` | Removes this editor's DOM. The host must handle dirty/draft recovery before destruction. |
| `onChange({ source, dirty, hasDraft })` | Synchronous notification on load, applied edits, pending fields, cancellation and markSaved. No persistence is implied. |

The pure `LedgerBoardDrawEditorModel.createSession()` API supplies load, edit, getState,
getSource, dirty and markSaved for model consumers. Edits are transactional and validated against
the profile. Node removal can be previewed with `nodeEdges(graph, id)` before an explicit
`remove-node` operation. Invalid edits never replace the last valid source.

## Host integration

`draw-host.js` connects the editor to tickets, files and the browser. It is embedded in the same
offline webview, after `draw-link.js`, and shared by VS Code and the browser app:

- **Decision note** on a ticket's action menu or in the ticket dialog opens the note for that
  ticket. The dialog refuses while it holds unapplied ticket edits, so no ticket edit is lost.
- **Back to board** keeps the note session, its applied edits and its pending fields; the board
  shows a resume notice. Switching to another ticket's note, closing a standalone note or leaving
  the page asks before discarding unsaved note edits.
- **Save note** is disabled while the editor has pending fields or a removal confirmation, because
  `getSource()` never contains them. The editor stays mounted during a save, and `markSaved()` is
  called only after the host confirms and reads back the write.
- A refused save keeps the user's version and offers **Compare with disk**, **Reload from disk**,
  **Save as new file**, **Retry save** and **Download** (or **Export copy** in VS Code), as
  relevant. Reloading asks before discarding unsaved edits.
- The browser `/draw/` entry opens the same webview without a board. It can create a standalone
  note, import a note file, or open the built-in example, all in memory, with downloads as the
  only output.

The VS Code panel performs note I/O in `src/drawNoteStore.ts`; the browser app performs it in
`standalone.js`. Both use the pure `planNoteSave` rules in `draw-link.js`.
