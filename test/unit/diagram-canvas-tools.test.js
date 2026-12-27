'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const modules = import('../../src/webview/diagram-canvas-tools.mjs');

const key = (value, extra = {}) => ({ key: value, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });

test('the dock lists every tool with a unique key and resolves the shapes drawing tools place', async () => {
  const { canvasConnectorTool, canvasTool, canvasToolRef, canvasToolTitle, canvasTools } = await modules;
  assert.deepEqual(canvasTools.map(tool => tool.id), ['select', 'hand', 'rect', 'rounded', 'ellipse', 'diamond', 'arrow', 'line', 'text', 'pen', 'eraser']);
  assert.equal(new Set(canvasTools.map(tool => tool.key)).size, canvasTools.length);
  assert.equal(canvasTool('rect').label, 'Rectangle');
  assert.equal(canvasTool('nope'), undefined);
  assert.equal(canvasToolRef('rect'), 'rect');
  assert.equal(canvasToolRef('rounded'), 'roundedRect');
  assert.equal(canvasToolRef('text'), 'text');
  assert.equal(canvasToolRef('shape', 'flowchart.decision'), 'flowchart.decision');
  assert.equal(canvasToolRef('shape', ''), null);
  assert.equal(canvasToolRef('shape'), null);
  assert.equal(canvasToolRef('arrow'), null);
  assert.equal(canvasToolRef('unknown'), null);
  assert.equal(canvasConnectorTool('arrow'), true);
  assert.equal(canvasConnectorTool('line'), true);
  assert.equal(canvasConnectorTool('pen'), false);
  assert.equal(canvasToolTitle('ellipse'), 'Ellipse — O');
  assert.equal(canvasToolTitle('nope'), '');
});

test('plain keys pick tools, lock them, edit, nudge, zoom and step the selection', async () => {
  const { canvasKeyAction } = await modules;
  assert.deepEqual(canvasKeyAction(key('r')), { type: 'tool', tool: 'rect', lock: false });
  assert.deepEqual(canvasKeyAction(key('R', { shiftKey: true })), { type: 'tool', tool: 'rect', lock: true });
  assert.deepEqual(canvasKeyAction(key('к', { code: 'KeyV' })), { type: 'tool', tool: 'select', lock: false });
  assert.deepEqual(canvasKeyAction(key('q')), { type: 'tool-lock' });
  assert.equal(canvasKeyAction(key('Q', { shiftKey: true })), null);
  assert.deepEqual(canvasKeyAction(key('Escape')), { type: 'escape' });
  assert.deepEqual(canvasKeyAction(key('Delete')), { type: 'delete' });
  assert.deepEqual(canvasKeyAction(key('Backspace')), { type: 'delete' });
  assert.deepEqual(canvasKeyAction(key('Enter')), { type: 'edit-text' });
  assert.deepEqual(canvasKeyAction(key('F2')), { type: 'edit-text' });
  assert.deepEqual(canvasKeyAction(key('ArrowLeft')), { type: 'nudge', dx: -1, dy: 0, large: false });
  assert.deepEqual(canvasKeyAction(key('ArrowDown', { shiftKey: true })), { type: 'nudge', dx: 0, dy: 1, large: true });
  assert.deepEqual(canvasKeyAction(key('?', { shiftKey: true })), { type: 'shortcuts' });
  assert.deepEqual(canvasKeyAction(key('/')), { type: 'quick-create' });
  assert.deepEqual(canvasKeyAction(key('0')), { type: 'zoom-fit' });
  assert.deepEqual(canvasKeyAction(key('!', { code: 'Digit1', shiftKey: true })), { type: 'zoom-fit' });
  assert.deepEqual(canvasKeyAction(key(')', { code: 'Digit0', shiftKey: true })), { type: 'zoom-reset' });
  assert.deepEqual(canvasKeyAction(key('@', { code: 'Digit2', shiftKey: true })), { type: 'zoom-selection' });
  assert.deepEqual(canvasKeyAction(key('1')), { type: 'zoom-reset' });
  assert.deepEqual(canvasKeyAction(key('2')), { type: 'zoom-selection' });
  assert.deepEqual(canvasKeyAction(key('x', { code: 'Numpad2' })), { type: 'zoom-selection' });
  assert.deepEqual(canvasKeyAction(key('+', { shiftKey: true })), { type: 'zoom-in' });
  assert.deepEqual(canvasKeyAction(key('=')), { type: 'zoom-in' });
  assert.deepEqual(canvasKeyAction(key('-')), { type: 'zoom-out' });
  assert.deepEqual(canvasKeyAction(key('Unidentified', { code: 'NumpadSubtract' })), { type: 'zoom-out' });
  assert.deepEqual(canvasKeyAction(key('[')), { type: 'select-step', step: -1 });
  assert.deepEqual(canvasKeyAction(key(']')), { type: 'select-step', step: 1 });
  assert.equal(canvasKeyAction(key('3')), null);
  assert.equal(canvasKeyAction(key('b')), null);
  assert.equal(canvasKeyAction(key('r', { altKey: true })), null);
  assert.equal(canvasKeyAction(null), null);
  assert.equal(canvasKeyAction({}), null);
  assert.equal(canvasKeyAction({ key: 'é' }), null);
});

test('Alt+Shift+arrow adds a connected shape on that side, and Alt+arrow alone does nothing', async () => {
  const { canvasKeyAction } = await modules;
  const sides = { ArrowLeft: 'west', ArrowRight: 'east', ArrowUp: 'north', ArrowDown: 'south' };
  for (const [name, direction] of Object.entries(sides)) {
    assert.deepEqual(canvasKeyAction(key(name, { altKey: true, shiftKey: true })), { type: 'connect-next', direction });
  }
  assert.equal(canvasKeyAction(key('ArrowLeft', { altKey: true })), null);
  assert.equal(canvasKeyAction(key('r', { altKey: true, shiftKey: true })), null);
  assert.equal(canvasKeyAction(key('ArrowLeft', { altKey: true, shiftKey: true, ctrlKey: true })), null);
});

test('a tool locks only on a second, non-repeated press of the same key inside the window', async () => {
  const { canvasToolTap, canvasDoubleTapMs } = await modules;
  const first = canvasToolTap(null, { tool: 'rect', at: 1000 });
  assert.deepEqual(first, { lock: false, candidate: { tool: 'rect', at: 1000 } });
  // A held key repeats: nothing locks and the original press stays the candidate.
  assert.deepEqual(canvasToolTap(first.candidate, { tool: 'rect', at: 1030, repeat: true }), { lock: false, candidate: first.candidate });
  assert.deepEqual(canvasToolTap(null, { tool: 'rect', at: 1030, repeat: true }), { lock: false, candidate: null });
  // A real second press locks and ends the sequence, so a third press starts a new one.
  const second = canvasToolTap(first.candidate, { tool: 'rect', at: 1000 + canvasDoubleTapMs - 1 });
  assert.deepEqual(second, { lock: true, candidate: null });
  assert.deepEqual(canvasToolTap(second.candidate, { tool: 'rect', at: 1200 }), { lock: false, candidate: { tool: 'rect', at: 1200 } });
  // Too slow, a different tool, a clock that went backwards, Select/Hand and library shapes never lock.
  assert.equal(canvasToolTap(first.candidate, { tool: 'rect', at: 1000 + canvasDoubleTapMs }).lock, false);
  assert.deepEqual(canvasToolTap(first.candidate, { tool: 'line', at: 1100 }), { lock: false, candidate: { tool: 'line', at: 1100 } });
  assert.equal(canvasToolTap(first.candidate, { tool: 'rect', at: 900 }).lock, false);
  assert.deepEqual(canvasToolTap({ tool: 'select', at: 0 }, { tool: 'select', at: 100 }), { lock: false, candidate: null });
  assert.equal(canvasToolTap({ tool: 'hand', at: 0 }, { tool: 'hand', at: 100 }).lock, false);
  assert.deepEqual(canvasToolTap({ tool: 'shape', at: 0 }, { tool: 'shape', at: 100, shape: 'basic.cylinder' }), { lock: false, candidate: null });
});

test('a narrow dock keeps Select and its highest-priority tools and moves the rest to "More tools"', async () => {
  const { canvasDockEntries, canvasDockLayout, canvasDockMetrics, canvasDockWidth } = await modules;
  const all = canvasDockEntries.map(entry => entry.id);
  assert.deepEqual(all, ['select', 'hand', 'rect', 'rounded', 'ellipse', 'diamond', 'shape', 'arrow', 'line', 'text', 'pen', 'eraser', 'lock']);
  // 11 tools, the wider shape picker, the lock, 4 dividers and 16 gaps inside the padding and border.
  const full = canvasDockWidth(all);
  assert.equal(full, 12 + 11 * 36 + 44 + 36 + 4 * 9 + 16 * 2);
  assert.equal(canvasDockWidth(new Set(['select'])), canvasDockMetrics.chrome + canvasDockMetrics.button);
  assert.equal(canvasDockWidth([], { more: true }), canvasDockMetrics.chrome + canvasDockMetrics.wide);
  assert.equal(canvasDockWidth(['select'], { more: true }), 12 + 36 + 9 + 44 + 2 * 2);

  assert.deepEqual(canvasDockLayout(full), { visible: all, hidden: [], more: false });
  assert.deepEqual(canvasDockLayout(Infinity), { visible: all, hidden: [], more: false });

  const tight = canvasDockLayout(full - 1);
  assert.deepEqual(tight, { visible: all.filter(id => id !== 'eraser' && id !== 'lock'), hidden: ['eraser', 'lock'], more: true });
  assert.ok(canvasDockWidth(tight.visible, { more: true }) <= full - 1);

  // A 320 px stage: room for the most-used drawing tools; everything else is one menu away.
  const narrow = canvasDockLayout(296);
  assert.deepEqual(narrow.visible, ['select', 'rect', 'ellipse', 'arrow', 'text']);
  assert.deepEqual(narrow.hidden, ['hand', 'rounded', 'diamond', 'shape', 'line', 'pen', 'eraser', 'lock']);
  assert.ok(canvasDockWidth(narrow.visible, { more: true }) <= 296);
  // A narrower item still fits after a wider one did not.
  const phone = canvasDockLayout(456);
  assert.deepEqual(phone.hidden, ['rounded', 'shape', 'eraser', 'lock']);
  assert.ok(canvasDockWidth(phone.visible, { more: true }) <= 456);
  // Select and the menu stay even when nothing fits.
  assert.deepEqual(canvasDockLayout(0), { visible: ['select'], hidden: all.slice(1), more: true });
  assert.deepEqual(canvasDockLayout(Number.NaN), { visible: all, hidden: [], more: false });
});

test('command shortcuts use Ctrl, or ⌘ on macOS, and ignore the other platform modifier', async () => {
  const { canvasKeyAction } = await modules;
  const ctrl = (value, extra) => canvasKeyAction(key(value, { ctrlKey: true, ...extra }));
  assert.deepEqual(ctrl('z'), { type: 'undo' });
  assert.deepEqual(ctrl('Z', { shiftKey: true }), { type: 'redo' });
  assert.deepEqual(ctrl('y'), { type: 'redo' });
  assert.deepEqual(ctrl('s'), { type: 'save' });
  assert.deepEqual(ctrl('c'), { type: 'copy' });
  assert.deepEqual(ctrl('x'), { type: 'cut' });
  assert.deepEqual(ctrl('v'), { type: 'paste' });
  assert.deepEqual(ctrl('d'), { type: 'duplicate' });
  assert.deepEqual(ctrl('a'), { type: 'select-all' });
  assert.deepEqual(ctrl('k'), { type: 'quick-create' });
  assert.deepEqual(ctrl('f'), { type: 'find' });
  assert.deepEqual(ctrl('M', { shiftKey: true }), { type: 'minimap' });
  assert.deepEqual(canvasKeyAction(key('m')), { type: 'minimap' });
  assert.equal(ctrl('f', { shiftKey: true }), null);
  assert.equal(ctrl('f', { altKey: true }), null);
  assert.deepEqual(ctrl('g'), { type: 'group' });
  assert.deepEqual(ctrl('G', { shiftKey: true }), { type: 'ungroup' });
  assert.deepEqual(ctrl('g', { altKey: true }), { type: 'wrap-container' });
  assert.deepEqual(ctrl('m', { altKey: true }), { type: 'move-into-container' });
  assert.deepEqual(ctrl('u', { altKey: true }), { type: 'remove-from-container' });
  assert.equal(ctrl('m'), null);
  assert.equal(ctrl('u'), null);
  assert.deepEqual(ctrl('L', { shiftKey: true }), { type: 'lock' });
  assert.deepEqual(ctrl('c', { altKey: true }), { type: 'copy-style' });
  assert.deepEqual(ctrl('v', { altKey: true }), { type: 'paste-style' });
  assert.deepEqual(ctrl('l', { altKey: true }), { type: 'auto-layout' });
  assert.deepEqual(ctrl('t', { altKey: true }), { type: 'tidy' });
  assert.deepEqual(ctrl('e', { altKey: true }), { type: 'clean-connectors' });
  assert.deepEqual(ctrl(']'), { type: 'arrange', action: 'forward' });
  assert.deepEqual(ctrl('}', { shiftKey: true, code: 'BracketRight' }), { type: 'arrange', action: 'front' });
  assert.deepEqual(ctrl('['), { type: 'arrange', action: 'backward' });
  assert.deepEqual(ctrl('{', { shiftKey: true }), { type: 'arrange', action: 'back' });
  assert.deepEqual(ctrl('Dead', { code: 'BracketLeft' }), { type: 'arrange', action: 'backward' });
  assert.deepEqual(ctrl('='), { type: 'zoom-in' });
  assert.deepEqual(ctrl('-'), { type: 'zoom-out' });
  assert.deepEqual(ctrl('0'), { type: 'zoom-reset' });
  assert.equal(ctrl('y', { shiftKey: true }), null);
  assert.equal(ctrl('s', { shiftKey: true }), null);
  assert.equal(ctrl('c', { shiftKey: true }), null);
  assert.equal(ctrl('x', { altKey: true }), null);
  assert.equal(ctrl('l'), null);
  assert.equal(ctrl('q'), null);
  assert.deepEqual(canvasKeyAction(key('z', { metaKey: true }), { mac: true }), { type: 'undo' });
  assert.equal(canvasKeyAction(key('z', { ctrlKey: true }), { mac: true }), null);
  assert.equal(canvasKeyAction(key('z', { metaKey: true })), null);
});

test('only undo, redo and save are global shortcuts', async () => {
  const { canvasGlobalAction } = await modules;
  assert.deepEqual(canvasGlobalAction(key('z', { ctrlKey: true })), { type: 'undo' });
  assert.deepEqual(canvasGlobalAction(key('y', { ctrlKey: true })), { type: 'redo' });
  assert.deepEqual(canvasGlobalAction(key('s', { metaKey: true }), { mac: true }), { type: 'save' });
  assert.equal(canvasGlobalAction(key('c', { ctrlKey: true })), null);
  assert.equal(canvasGlobalAction(key('r')), null);
  assert.deepEqual(canvasGlobalAction(key('f', { ctrlKey: true })), { type: 'find' });
  assert.deepEqual(canvasGlobalAction(key('M', { ctrlKey: true, shiftKey: true })), { type: 'minimap' });
  assert.equal(canvasGlobalAction(key('m')), null);
});

test('combos render as key caps and tooltips on every platform', async () => {
  const { canvasComboKeys, canvasComboLabel } = await modules;
  assert.deepEqual(canvasComboKeys('mod+shift+g'), ['Ctrl', 'Shift', 'G']);
  assert.deepEqual(canvasComboKeys('mod+alt+c', { mac: true }), ['⌘', '⌥', 'C']);
  assert.deepEqual(canvasComboKeys('Esc'), ['Esc']);
  assert.deepEqual(canvasComboKeys('+'), ['+']);
  assert.deepEqual(canvasComboKeys('mod++'), ['Ctrl', '+']);
  assert.equal(canvasComboLabel('mod+shift+g'), 'Ctrl+Shift+G');
  assert.equal(canvasComboLabel('mod+shift+g', { mac: true }), '⇧⌘G');
  assert.equal(canvasComboLabel('alt+Drag', { mac: true }), '⌥Drag');
});

test('the shortcut sheet covers the tools, edits, view and the shell toggles', async () => {
  const { canvasShortcutSheet, canvasTools } = await modules;
  const sheet = canvasShortcutSheet();
  assert.deepEqual(sheet.map(group => group.title), ['Tools', 'Edit', 'Canvas', 'Editing text', 'Mouse', 'View']);
  const labels = sheet.flatMap(group => group.items.map(item => item.label));
  for (const tool of canvasTools) assert.ok(labels.includes(tool.label), tool.label);
  assert.ok(labels.includes('Show or hide the sidebar'));
  assert.ok(labels.includes('Show or hide Format'));
  assert.ok(labels.includes('Find in this diagram'));
  assert.ok(labels.includes('Show or hide the mini-map'));
  const combos = (title, label) => sheet.find(group => group.title === title).items.find(item => item.label === label)?.combos;
  assert.equal(combos('Editing text', 'Cancel the text edit'), undefined);
  assert.deepEqual(combos('Editing text', 'Finish the text'), ['Enter', 'Tab', 'Esc']);
  assert.deepEqual(combos('Canvas', 'Move by 10'), ['shift+Arrows']);
  assert.deepEqual(combos('Canvas', 'Add a connected shape'), ['alt+shift+Arrows']);
  assert.deepEqual(combos('Edit', 'Auto layout'), ['mod+alt+l']);
  assert.deepEqual(combos('Edit', 'Tidy up'), ['mod+alt+t']);
  assert.deepEqual(combos('Edit', 'Clean up connectors'), ['mod+alt+e']);
  assert.deepEqual(combos('Mouse', 'Turn snapping off while dragging'), ['mod+Drag']);
  assert.deepEqual(combos('Mouse', 'Duplicate while moving'), ['alt+Drag a shape']);
  assert.deepEqual(combos('Mouse', 'Select all the box touches'), ['alt+Drag on canvas']);
  assert.deepEqual(combos('Mouse', 'Resize from the centre'), ['alt+Drag a handle']);
  assert.deepEqual(combos('Mouse', 'Draw from the centre'), ['alt+Draw']);
  assert.ok(sheet.every(group => group.items.every(item => item.combos.length > 0)));
  for (const group of sheet) {
    const keys = group.items.map(item => item.combos.join(' / '));
    assert.equal(new Set(keys).size, keys.length, `${group.title} rows share key text`);
  }
});

test('the sheet\'s Shift+Arrows and Alt+Shift+Arrows rows hold for all four arrows', async () => {
  const { canvasKeyAction } = await modules;
  const arrows = { ArrowLeft: [-1, 0, 'west'], ArrowRight: [1, 0, 'east'], ArrowUp: [0, -1, 'north'], ArrowDown: [0, 1, 'south'] };
  for (const [key, [dx, dy, direction]] of Object.entries(arrows)) {
    assert.deepEqual(canvasKeyAction({ key, shiftKey: true }), { type: 'nudge', dx, dy, large: true }, key);
    assert.deepEqual(canvasKeyAction({ key, shiftKey: true, altKey: true }), { type: 'connect-next', direction }, key);
  }
});
