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
