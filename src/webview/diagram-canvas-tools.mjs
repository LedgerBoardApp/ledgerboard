// The Diagram Studio canvas's tools and keyboard shortcuts: the dock's tool table, the key-to-action
// resolver used while the canvas has focus, and the groups the shortcut sheet lists. Pure: a key event
// is any object with `key`, `code` and the modifier flags.

/** Dock tools in dock order: `{id, label, key, icon, shape?, group}`; `shape` is the ref a drawing tool draws. */
export const canvasTools = Object.freeze([
  { id: 'select', label: 'Select', key: 'V', icon: 'tool-select', group: 'pointer' },
  { id: 'hand', label: 'Hand', key: 'H', icon: 'tool-hand', group: 'pointer' },
  { id: 'rect', label: 'Rectangle', key: 'R', icon: 'tool-rect', shape: 'rect', group: 'shapes' },
  { id: 'rounded', label: 'Rounded rectangle', key: 'U', icon: 'tool-rounded', shape: 'roundedRect', group: 'shapes' },
  { id: 'ellipse', label: 'Ellipse', key: 'O', icon: 'tool-ellipse', shape: 'ellipse', group: 'shapes' },
  { id: 'diamond', label: 'Diamond', key: 'D', icon: 'tool-diamond', shape: 'diamond', group: 'shapes' },
  { id: 'arrow', label: 'Arrow', key: 'A', icon: 'tool-arrow', group: 'connectors' },
  { id: 'line', label: 'Line', key: 'L', icon: 'tool-line', group: 'connectors' },
  { id: 'text', label: 'Text', key: 'T', icon: 'tool-text', shape: 'text', group: 'draw' },
  { id: 'pen', label: 'Pen', key: 'P', icon: 'tool-pen', group: 'draw' },
  { id: 'eraser', label: 'Eraser', key: 'E', icon: 'tool-eraser', group: 'draw' },
]);

const toolsByKey = new Map(canvasTools.map(tool => [tool.key.toLowerCase(), tool.id]));
const toolsById = new Map(canvasTools.map(tool => [tool.id, tool]));
const arrows = Object.freeze({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] });
const arrowSides = Object.freeze({ ArrowLeft: 'west', ArrowRight: 'east', ArrowUp: 'north', ArrowDown: 'south' });

/** The dock entry for a tool id, or undefined. */
export function canvasTool(id) {
  return toolsById.get(id);
}

/**
 * The shape ref a drawing tool places: the classic kind for the shape tools, `text` for the text tool,
 * the chosen pack ref for the `shape` tool, else null (select, hand, connectors, pen, eraser).
 */
export function canvasToolRef(tool, toolShape) {
  if (tool === 'shape') return typeof toolShape === 'string' && toolShape ? toolShape : null;
  return toolsById.get(tool)?.shape ?? null;
}

/** True for the tools that draw a connector. */
export function canvasConnectorTool(tool) {
  return tool === 'arrow' || tool === 'line';
}

/** How long a second press of the same tool key may follow the first to keep the tool on. */
export const canvasDoubleTapMs = 400;

/**
 * One tool choice in the double-press sequence. `previous` is the pending candidate (or null);
 * `choice` is `{tool, at, repeat?, shape?}` with `at` in milliseconds. Returns `{lock, candidate}`:
 * `lock` is true only for a second, non-repeated press of the same tool within the window (never for
 * Select or Hand, or a library shape), and `candidate` is what to remember for the next press. A key
 * repeat leaves the candidate alone, and a completed double press clears it so a third press starts
 * a new sequence. Anything else that happens in between (drawing, editing) should reset it to null.
 */
export function canvasToolTap(previous, { tool, at, repeat = false, shape = null }) {
  if (repeat) return { lock: false, candidate: previous ?? null };
  const elapsed = previous ? at - previous.at : Infinity;
  const twice = !shape && previous?.tool === tool && elapsed >= 0 && elapsed < canvasDoubleTapMs;
  if (twice) return { lock: tool !== 'select' && tool !== 'hand', candidate: null };
  return { lock: false, candidate: shape ? null : { tool, at } };
}

/**
 * Everything the dock shows, in dock order: the tools, the shape picker (`shape`) after the shapes, and
 * the tool lock (`lock`) in a group of its own. Groups are separated by a divider.
 */
export const canvasDockEntries = Object.freeze([
  ...canvasTools.flatMap(tool => (tool.id === 'diamond'
    ? [{ id: tool.id, group: tool.group }, { id: 'shape', group: tool.group }]
    : [{ id: tool.id, group: tool.group }])),
  { id: 'lock', group: 'lock' },
].map(entry => Object.freeze(entry)));

/**
 * The dock's box model in CSS pixels, mirrored by studio-canvas.css: the padding and border around the
 * buttons, the flex gap, a divider with its margins, a tool button, and the wider buttons that open a
 * picker (the shape picker and the "More tools" button).
 */
export const canvasDockMetrics = Object.freeze({ chrome: 12, gap: 2, separator: 9, button: 36, wide: 44 });

// What stays in a narrow dock first. Select is never moved out; the rest go to "More tools" from the end.
const dockPriority = Object.freeze(['select', 'rect', 'arrow', 'ellipse', 'text', 'diamond', 'line', 'hand', 'pen',
  'shape', 'rounded', 'eraser', 'lock']);
const dockOrder = new Map(canvasDockEntries.map((entry, index) => [entry.id, index]));

/** The width of a dock showing `ids` (in any order), plus the "More tools" button when `more` is set. */
export function canvasDockWidth(ids, { more = false } = {}) {
  const { chrome, gap, separator, button, wide } = canvasDockMetrics;
  const shown = new Set(ids);
  const entries = canvasDockEntries.filter(entry => shown.has(entry.id));
  let groups = new Set(entries.map(entry => entry.group)).size;
  let children = entries.length;
  let width = chrome + entries.reduce((sum, entry) => sum + (entry.id === 'shape' ? wide : button), 0);
  if (more) {
    groups += 1;
    children += 1;
    width += wide;
  }
  const separators = Math.max(0, groups - 1);
  children += separators;
  return width + separators * separator + Math.max(0, children - 1) * gap;
}

/**
 * Which dock entries fit in `available` pixels. Everything fits on a wide stage; on a narrow one the
 * lowest-priority entries move to a "More tools" menu, keeping their dock order, and Select always stays.
 * Returns `{visible, hidden, more}` with ids in dock order.
 */
export function canvasDockLayout(available) {
  const all = canvasDockEntries.map(entry => entry.id);
  if (!(canvasDockWidth(all) > available)) return { visible: all, hidden: [], more: false };
  const keep = new Set(['select']);
  for (const id of dockPriority) {
    if (keep.has(id)) continue;
    keep.add(id);
    if (canvasDockWidth(keep, { more: true }) > available) keep.delete(id);
  }
  const byOrder = (a, b) => dockOrder.get(a) - dockOrder.get(b);
  return {
    visible: [...keep].sort(byOrder),
    hidden: all.filter(id => !keep.has(id)),
    more: true,
  };
}

// The letter a key event names: `key` for Latin layouts, else the physical key from `code`.
function letterOf({ key, code }) {
  if (typeof key === 'string' && /^[a-z]$/i.test(key)) return key.toLowerCase();
  const match = /^Key([A-Z])$/.exec(code ?? '');
  return match ? match[1].toLowerCase() : '';
}

function digitOf({ key, code }) {
  if (typeof key === 'string' && /^[0-9]$/.test(key)) return key;
  const match = /^(?:Digit|Numpad)([0-9])$/.exec(code ?? '');
  return match ? match[1] : '';
}

function bracketOf({ key, code }) {
  if (key === '[' || key === '{' || code === 'BracketLeft') return -1;
  if (key === ']' || key === '}' || code === 'BracketRight') return 1;
  return 0;
}

function zoomKey({ key, code }) {
  if (key === '+' || key === '=' || code === 'NumpadAdd') return 1;
  if (key === '-' || key === '_' || code === 'NumpadSubtract') return -1;
  return 0;
}

function modifierActions(event, letter) {
  const { shiftKey, altKey } = event;
  if (letter === 'z') return { type: shiftKey ? 'redo' : 'undo' };
  if (letter === 'y' && !shiftKey) return { type: 'redo' };
  if (letter === 's' && !shiftKey) return { type: 'save' };
  if (letter === 'c' && altKey) return { type: 'copy-style' };
  if (letter === 'v' && altKey) return { type: 'paste-style' };
  if (letter === 'g' && altKey) return { type: 'wrap-container' };
  if (letter === 'm' && altKey) return { type: 'move-into-container' };
  if (letter === 'u' && altKey) return { type: 'remove-from-container' };
  if (letter === 'l' && altKey) return { type: 'auto-layout' };
  if (letter === 't' && altKey) return { type: 'tidy' };
  if (letter === 'e' && altKey) return { type: 'clean-connectors' };
  if (altKey) return null;
  if (letter === 'f') return shiftKey ? null : { type: 'find' };
  if (letter === 'm' && shiftKey) return { type: 'minimap' };
  const plain = { c: 'copy', x: 'cut', v: 'paste', d: 'duplicate', a: 'select-all', k: 'quick-create' };
  if (!shiftKey && Object.hasOwn(plain, letter)) return { type: plain[letter] };
  if (letter === 'g') return { type: shiftKey ? 'ungroup' : 'group' };
  if (letter === 'l' && shiftKey) return { type: 'lock' };
  const bracket = bracketOf(event);
  if (bracket) return { type: 'arrange', action: bracket > 0 ? (shiftKey ? 'front' : 'forward') : (shiftKey ? 'back' : 'backward') };
  const zoom = zoomKey(event);
  if (zoom) return { type: zoom > 0 ? 'zoom-in' : 'zoom-out' };
  if (digitOf(event) === '0') return { type: 'zoom-reset' };
  return null;
}

function plainActions(event, letter) {
  const { key, shiftKey } = event;
  if (key === 'Escape') return { type: 'escape' };
  if (key === 'Delete' || key === 'Backspace') return { type: 'delete' };
  if (key === 'Enter' || key === 'F2') return { type: 'edit-text' };
  if (Object.hasOwn(arrows, key)) {
    const [dx, dy] = arrows[key];
    return { type: 'nudge', dx, dy, large: shiftKey };
  }
  if (key === '?') return { type: 'shortcuts' };
  if (key === '/') return { type: 'quick-create' };
  if (letter === 'm' && !shiftKey) return { type: 'minimap' };
  if (toolsByKey.has(letter)) return { type: 'tool', tool: toolsByKey.get(letter), lock: shiftKey };
  if (letter === 'q' && !shiftKey) return { type: 'tool-lock' };
  const digit = digitOf(event);
  if (digit === '0') return { type: shiftKey ? 'zoom-reset' : 'zoom-fit' };
  if (digit === '1') return { type: shiftKey ? 'zoom-fit' : 'zoom-reset' };
  if (digit === '2') return { type: 'zoom-selection' };
  const zoom = zoomKey(event);
  if (zoom) return { type: zoom > 0 ? 'zoom-in' : 'zoom-out' };
  const bracket = bracketOf(event);
  if (bracket) return { type: 'select-step', step: bracket };
  return null;
}

/**
 * The canvas action for a key event, or null: `{type, ...}` where `type` is a tool switch (`tool`
 * with `tool` and `lock`), `tool-lock`, `escape`, `delete`, `edit-text`, `nudge` (`dx`, `dy`, `large`),
 * `select-step` (`step`), `shortcuts`, `quick-create`, `connect-next` (`direction`, from Alt+Shift+arrow),
 * the zoom actions (`zoom-in`, `zoom-out`, `zoom-fit`, `zoom-reset`, `zoom-selection`) or a command
 * (`undo`, `redo`, `save`, `copy`, `cut`, `paste`, `duplicate`, `select-all`, `group`, `ungroup`,
 * `lock`, `arrange` with `action`, `copy-style`, `paste-style`, `wrap-container`,
 * `move-into-container`, `remove-from-container`, `auto-layout`, `tidy`, `clean-connectors`, `find`, `minimap`). ⌘ is the command modifier on macOS
 * and Ctrl elsewhere.
 */
export function canvasKeyAction(event, { mac = false } = {}) {
  if (!event || typeof event.key !== 'string') return null;
  const command = mac ? event.metaKey : event.ctrlKey;
  const other = mac ? event.ctrlKey : event.metaKey;
  if (other) return null;
  const letter = letterOf(event);
  if (command) return modifierActions(event, letter);
  if (event.altKey) {
    return event.shiftKey && Object.hasOwn(arrowSides, event.key) ? { type: 'connect-next', direction: arrowSides[event.key] } : null;
  }
  return plainActions(event, letter);
}

/** The global shortcuts the open diagram answers outside text fields. */
export function canvasGlobalAction(event, options) {
  const action = canvasKeyAction(event, options);
  return action && ['undo', 'redo', 'save', 'find', 'minimap'].includes(action.type) && (action.type !== 'minimap' || event.shiftKey) ? action : null;
}

const keyNames = Object.freeze({
  mac: { mod: '⌘', shift: '⇧', alt: '⌥', separator: '' },
  other: { mod: 'Ctrl', shift: 'Shift', alt: 'Alt', separator: '+' },
});

/** The key labels of a combo such as `mod+shift+g`, for `<kbd>` rendering: `['Ctrl', 'Shift', 'G']`. */
export function canvasComboKeys(combo, { mac = false } = {}) {
  const names = mac ? keyNames.mac : keyNames.other;
  // A `+` that ends the combo is the plus key itself, not a separator.
  return String(combo).split(/\+(?!$)/).map(part => {
    if (part === 'mod' || part === 'shift' || part === 'alt') return names[part];
    return part.length === 1 ? part.toUpperCase() : part;
  });
}

/** A combo as one string for tooltips and menus: `Ctrl+Shift+G`, or `⇧⌘G` on macOS. */
export function canvasComboLabel(combo, options = {}) {
  const keys = canvasComboKeys(combo, options);
  if (!options.mac) return keys.join('+');
  const order = ['⌃', '⌥', '⇧', '⌘'];
  const modifiers = keys.filter(key => order.includes(key)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...modifiers, ...keys.filter(key => !order.includes(key))].join('');
}

/** A tool's tooltip: its name and key, such as `Rectangle — R`. */
export function canvasToolTitle(tool) {
  const entry = toolsById.get(tool);
  return entry ? `${entry.label} — ${entry.key}` : '';
}

/**
 * The shortcut sheet: `[{title, items: [{label, combos: [combo...]}]}]`; each combo is rendered with
 * `canvasComboKeys`. It also lists the sidebar and inspector toggles the shell provides.
 */
export function canvasShortcutSheet() {
  return [
    { title: 'Tools', items: [
      ...canvasTools.map(tool => ({ label: tool.label, combos: [tool.key.toLowerCase()] })),
      { label: 'Keep the tool after use', combos: ['q', 'shift+R'] },
      { label: 'Pan while held', combos: ['Space'] },
      { label: 'Back to Select / cancel', combos: ['Esc'] },
    ] },
    { title: 'Edit', items: [
      { label: 'Undo', combos: ['mod+z'] },
      { label: 'Redo', combos: ['mod+shift+z', 'mod+y'] },
      { label: 'Copy, cut, paste', combos: ['mod+c', 'mod+x', 'mod+v'] },
      { label: 'Duplicate', combos: ['mod+d'] },
      { label: 'Delete', combos: ['Delete', 'Backspace'] },
      { label: 'Select all', combos: ['mod+a'] },
      { label: 'Group / ungroup', combos: ['mod+g', 'mod+shift+g'] },
      { label: 'Wrap in container', combos: ['mod+alt+g'] },
      { label: 'Move into / remove from container', combos: ['mod+alt+m', 'mod+alt+u'] },
      { label: 'Auto layout', combos: ['mod+alt+l'] },
      { label: 'Tidy up', combos: ['mod+alt+t'] },
      { label: 'Clean up connectors', combos: ['mod+alt+e'] },
      { label: 'Lock or unlock', combos: ['mod+shift+l'] },
      { label: 'Bring forward / to front', combos: ['mod+]', 'mod+shift+]'] },
      { label: 'Send backward / to back', combos: ['mod+[', 'mod+shift+['] },
      { label: 'Copy style / paste style', combos: ['mod+alt+c', 'mod+alt+v'] },
      { label: 'Save now', combos: ['mod+s'] },
    ] },
    { title: 'Canvas', items: [
      { label: 'Move selection, or pan', combos: ['←', '→', '↑', '↓'] },
      { label: 'Move by 10', combos: ['shift+Arrows'] },
      { label: 'Previous / next object', combos: ['[', ']'] },
      { label: 'Add a connected shape', combos: ['alt+shift+Arrows'] },
      { label: 'Edit text or label', combos: ['Enter', 'F2'] },
      { label: 'Quick create', combos: ['/', 'mod+k'] },
      { label: 'Find in diagram', combos: ['mod+f'] },
      { label: 'Keyboard shortcuts', combos: ['?'] },
    ] },
    { title: 'Editing text', items: [
      { label: 'New line', combos: ['shift+Enter'] },
      { label: 'Commit the text edit', combos: ['Enter', 'Tab'] },
      { label: 'Cancel the text edit', combos: ['Esc'] },
    ] },
    { title: 'Mouse', items: [
      { label: 'Add to or remove from the selection', combos: ['shift+Click'] },
      { label: 'Duplicate while moving', combos: ['alt+Drag a shape'] },
      { label: 'Resize from the centre', combos: ['alt+Drag a handle'] },
      { label: 'Draw from the centre', combos: ['alt+Draw'] },
      { label: 'Select all the box touches', combos: ['alt+Drag on canvas'] },
      { label: 'Lock axis, square, 15° steps', combos: ['shift+Drag'] },
      { label: 'Turn snapping off while dragging', combos: ['mod+Drag'] },
      { label: 'Zoom', combos: ['mod+Wheel'] },
    ] },
    { title: 'View', items: [
      { label: 'Zoom in / out', combos: ['+', '-'] },
      { label: 'Fit everything', combos: ['0', 'shift+1'] },
      { label: 'Zoom to 100%', combos: ['1', 'shift+0'] },
      { label: 'Zoom to selection', combos: ['2', 'shift+2'] },
      { label: 'Toggle the mini-map', combos: ['m', 'mod+shift+m'] },
      { label: 'Toggle the sidebar', combos: ['mod+\\'] },
      { label: 'Toggle the inspector', combos: ['mod+shift+\\'] },
    ] },
  ];
}
