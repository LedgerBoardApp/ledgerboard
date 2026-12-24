// The built-in shape packs. Every shape is original LedgerBoard geometry released under the MIT
// licence, written as data in the format docs/diagrams/packs.md documents. The helpers below only
// assemble that data; the packs themselves contain no code.
import { listPacks, registerPack } from './diagram-packs.mjs';
import services from '../../images/service-icons/services.ledgerpack.json' with { type: 'json' };

const provenance = { version: '1.0.0', license: 'MIT', origin: 'Original LedgerBoard geometry' };
const corner = 'min(r,w/2,h/2)';

const fraction = (axis, value) => (value === 0 ? 0 : value === 1 ? axis : `${axis}*${value}`);
const at = (x, y) => [fraction('w', x), fraction('h', y)];
const textBox = (x, y, width, height) => ({ x, y, width, height });
const inscribed = textBox('w*0.1464', 'h*0.1464', 'w*0.7071', 'h*0.7071');
const body = d => ({ d });
const detail = d => ({ d, fill: 'none' });
const shade = (d, opacity) => ({ d, fill: 'stroke', stroke: 'none', opacity });

function polygon(...points) {
  return [['M', ...points[0]], ...points.slice(1).map(point => ['L', ...point]), ['Z']];
}

function fractions(...points) {
  return polygon(...points.map(([x, y]) => at(x, y)));
}

function curves(start, segments) {
  return [['M', ...at(...start)], ...segments.map(points => ['C', ...points.flatMap(point => at(...point))]), ['Z']];
}

function roundedBox(r) {
  return [['M', r, 0], ['H', `w-${r}`], ['A', r, r, 0, 0, 1, 'w', r], ['V', `h-${r}`], ['A', r, r, 0, 0, 1, `w-${r}`, 'h'],
    ['H', r], ['A', r, r, 0, 0, 1, 0, `h-${r}`], ['V', r], ['A', r, r, 0, 0, 1, r, 0], ['Z']];
}

function ellipse(cx = 'w/2', cy = 'h/2', rx = 'w/2', ry = 'h/2') {
  return [['M', `(${cx})-(${rx})`, cy], ['A', rx, ry, 0, 1, 1, `(${cx})+(${rx})`, cy], ['A', rx, ry, 0, 1, 1, `(${cx})-(${rx})`, cy], ['Z']];
}

// A sheet whose bottom edge is one smooth wave of amplitude `a`: the curve dips to `bottom` near the
// left and rises to `bottom - 2a` near the right, without leaving the sheet's box.
function waveSheet(left, top, right, bottom, a) {
  const span = `(${right}-(${left}))`;
  const base = `${bottom}-${a}`;
  return [['M', left, top], ['H', right], ['V', base],
    ['C', `${left}+${span}*0.6667`, `${base}-3.464*${a}`, `${left}+${span}*0.3333`, `${base}+3.464*${a}`, left, base], ['Z']];
}

function cylinder(e) {
  return [
    body([['M', 0, e], ['A', 'w/2', e, 0, 0, 1, 'w', e], ['V', `h-${e}`], ['A', 'w/2', e, 0, 0, 1, 0, `h-${e}`], ['Z']]),
    detail([['M', 0, e], ['A', 'w/2', e, 0, 0, 0, 'w', e]]),
  ];
}

// A rounded speech bubble whose tail leaves the bottom edge between `baseLeft` and `baseRight`.
function bubble(r, bottom, baseLeft, baseRight, tipX) {
  return [['M', r, 0], ['H', `w-${r}`], ['A', r, r, 0, 0, 1, 'w', r], ['V', `${bottom}-${r}`],
    ['A', r, r, 0, 0, 1, `w-${r}`, bottom], ['H', baseRight], ['L', tipX, 'h'], ['L', baseLeft, bottom], ['H', r],
    ['A', r, r, 0, 0, 1, 0, `${bottom}-${r}`], ['V', r], ['A', r, r, 0, 0, 1, r, 0], ['Z']];
}

function foldedCorner(f) {
  return [
    shade(polygon([`w-${f}`, 0], [`w-${f}`, f], ['w', f]), 0.1),
    detail([['M', `w-${f}`, 0], ['V', f], ['H', 'w']]),
  ];
}

function shape(id, name, category, size, geometry, keywords, extra = {}) {
  return { id, name, category, keywords, size, geometry, ...extra };
}

function basicShapes() {
  const hexagon = 'min(w/4,h*0.2887)';
  const octagon = 'min(w,h)*0.2929';
  const slant = 'min(w*0.2,h*0.6)';
  const arm = 'min(w,h)/3';
  const [armLeft, armRight, armTop, armBottom] = [`(w-${arm})/2`, `(w+${arm})/2`, `(h-${arm})/2`, `(h+${arm})/2`];
  const lid = 'min(w*0.12,h/4)';
  const depth = 'min(w,h)*0.2';
  const fold = 'min(w/4,h/4,20)';
  const [tab, tabWidth] = ['min(h*0.18,14)', 'min(w*0.4,56)'];
  const band = 'min(w,h)*0.14';
  const inner = `(w-2*${band})`;
  const innerHeight = `(h-2*${band})`;
  const header = 'min(28,h/3)';
  const noteFold = 'min(w,h)*0.22';
  const tail = 'min(h*0.25,24)';
  const tailWidth = 'min(w*0.15,24)';
  const bubbleBottom = `(h-${tail})`;
  const bubbleRadius = `min(10,w/4,${bubbleBottom}/4)`;
  const tailLeft = `clamp(w*tail,${bubbleRadius},w-${bubbleRadius}-${tailWidth})`;
  const head = 'min(w/2,h*0.8)';
  const tallHead = 'min(h/2,w*0.8)';
  const doubleHead = 'min(w/3,h*0.8)';
  const tallDoubleHead = 'min(h/3,w*0.8)';
  const notch = 'min(w*0.15,h*0.3)';
  const chevron = 'min(w*0.3,h*0.5)';
  const brace = 'min(w/2,h/4)';
  const pad = 'min(6,w/8)';
  const tallPad = 'min(6,h/8)';
  return [
    shape('rect', 'Rectangle', 'shapes', [140, 60], [body(roundedBox(corner))],
      ['box', 'square', 'block', 'process', 'container'], { params: { r: { default: 0, min: 0, max: 500 } } }),
    shape('rounded-rect', 'Rounded rectangle', 'shapes', [140, 60], [body(roundedBox(corner))],
      ['round', 'box', 'card', 'button', 'pill'], { params: { r: { default: 12, min: 0, max: 500 } } }),
    shape('ellipse', 'Ellipse', 'shapes', [140, 72], [body(ellipse())], ['oval', 'circle', 'round', 'start', 'end'],
      { textBox: inscribed }),
    shape('diamond', 'Diamond', 'shapes', [140, 90], [body(fractions([0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]))],
      ['rhombus', 'decision', 'choice', 'condition'], { textBox: textBox('w/4', 'h/4', 'w/2', 'h/2') }),
    shape('circle', 'Circle', 'shapes', [90, 90], [body(ellipse())], ['round', 'dot', 'node', 'disc'],
      { resize: 'square', textBox: inscribed }),
    shape('triangle', 'Triangle', 'shapes', [110, 96], [body(fractions([0.5, 0], [1, 1], [0, 1]))],
      ['warning', 'delta', 'pyramid'], { textBox: textBox('w/4', 'h/2', 'w/2', 'h/2-min(4,h/8)') }),
    shape('right-triangle', 'Right triangle', 'shapes', [110, 96], [body(fractions([0, 0], [1, 1], [0, 1]))],
      ['angle', 'corner', 'wedge'], { textBox: textBox('min(8,w/8)', 'h/2', 'w/2-min(8,w/8)', 'h/2-min(4,h/8)') }),
    shape('pentagon', 'Pentagon', 'shapes', [110, 104],
      [body(fractions([0.5, 0], [1, 0.382], [0.809, 1], [0.191, 1], [0, 0.382]))],
      ['five', 'polygon'], { textBox: textBox('w*0.2', 'h*0.33', 'w*0.6', 'h*0.57') }),
    shape('hexagon', 'Hexagon', 'shapes', [140, 80],
      [body(polygon([hexagon, 0], [`w-${hexagon}`, 0], ['w', 'h/2'], [`w-${hexagon}`, 'h'], [hexagon, 'h'], [0, 'h/2']))],
      ['six', 'polygon', 'preparation', 'honeycomb'],
      { textBox: textBox(hexagon, 'min(4,h/4)', `w-2*${hexagon}`, 'h-2*min(4,h/4)') }),
    shape('octagon', 'Octagon', 'shapes', [110, 110],
      [body(polygon([octagon, 0], [`w-${octagon}`, 0], ['w', octagon], ['w', `h-${octagon}`], [`w-${octagon}`, 'h'],
        [octagon, 'h'], [0, `h-${octagon}`], [0, octagon]))],
      ['eight', 'polygon', 'stop'], { textBox: textBox(`${octagon}/2`, `${octagon}/2`, `w-${octagon}`, `h-${octagon}`) }),
    shape('parallelogram', 'Parallelogram', 'shapes', [150, 64],
      [body(polygon([slant, 0], ['w', 0], [`w-${slant}`, 'h'], [0, 'h']))],
      ['slant', 'data', 'input', 'output', 'skew'], { textBox: textBox(slant, 'min(4,h/4)', `w-2*${slant}`, 'h-2*min(4,h/4)') }),
    shape('trapezoid', 'Trapezoid', 'shapes', [150, 70],
      [body(polygon([slant, 0], [`w-${slant}`, 0], ['w', 'h'], [0, 'h']))],
      ['trapezium', 'funnel', 'manual'], { textBox: textBox(slant, 'min(4,h/4)', `w-2*${slant}`, 'h-2*min(4,h/4)') }),
    shape('star', 'Star', 'shapes', [110, 104],
      [body(fractions([0.5, 0], [0.618, 0.382], [1, 0.382], [0.691, 0.618], [0.809, 1], [0.5, 0.7639], [0.191, 1],
        [0.309, 0.618], [0, 0.382], [0.382, 0.382]))],
      ['favourite', 'favorite', 'rating', 'highlight'], { textBox: textBox('w*0.33', 'h*0.4', 'w*0.34', 'h*0.3') }),
    shape('cross', 'Cross', 'shapes', [96, 96],
      [body(polygon([armLeft, 0], [armRight, 0], [armRight, armTop], ['w', armTop], ['w', armBottom], [armRight, armBottom],
        [armRight, 'h'], [armLeft, 'h'], [armLeft, armBottom], [0, armBottom], [0, armTop], [armLeft, armTop]))],
      ['plus', 'add', 'medical'], { textBox: textBox('min(4,w/8)', armTop, 'w-2*min(4,w/8)', arm) }),
    shape('heart', 'Heart', 'shapes', [100, 90],
      [body(curves([0.5, 0.22], [[[0.5, 0.1], [0.4, 0], [0.27, 0]], [[0.1, 0], [0, 0.13], [0, 0.3]],
        [[0, 0.55], [0.25, 0.75], [0.5, 1]], [[0.75, 0.75], [1, 0.55], [1, 0.3]], [[1, 0.13], [0.9, 0], [0.73, 0]],
        [[0.6, 0], [0.5, 0.1], [0.5, 0.22]]]))],
      ['love', 'like', 'favourite'], { textBox: textBox('w*0.2', 'h*0.18', 'w*0.6', 'h*0.42') }),
    shape('cloud', 'Cloud', 'shapes', [150, 96],
      [body(curves([0.25, 0.92], [[[0.08, 0.92], [0, 0.76], [0.08, 0.64]], [[0.02, 0.48], [0.12, 0.34], [0.27, 0.36]],
        [[0.3, 0.16], [0.5, 0.06], [0.62, 0.18]], [[0.72, 0.06], [0.92, 0.12], [0.9, 0.32]], [[1, 0.4], [1, 0.58], [0.92, 0.66]],
        [[0.98, 0.84], [0.84, 0.96], [0.72, 0.9]], [[0.62, 1], [0.4, 1], [0.36, 0.9]], [[0.32, 0.95], [0.28, 0.94], [0.25, 0.92]]]))],
      ['internet', 'cloud', 'saas', 'weather'], { textBox: textBox('w*0.2', 'h*0.32', 'w*0.6', 'h*0.5') }),
    shape('cylinder', 'Cylinder', 'shapes', [110, 110], cylinder(lid), ['database', 'storage', 'disk', 'drum'],
      { textBox: textBox('min(8,w/4)', `2*${lid}+2`, 'w-2*min(8,w/4)', `h-3*${lid}-4`) }),
    shape('cube', 'Cube', 'shapes', [120, 110], [
      body(polygon([0, depth], [depth, 0], ['w', 0], ['w', `h-${depth}`], [`w-${depth}`, 'h'], [0, 'h'])),
      shade(polygon([0, depth], [depth, 0], ['w', 0], [`w-${depth}`, depth]), 0.06),
      shade(polygon([`w-${depth}`, depth], ['w', 0], ['w', `h-${depth}`], [`w-${depth}`, 'h']), 0.14),
      detail([['M', 0, depth], ['H', `w-${depth}`], ['L', 'w', 0], ['M', `w-${depth}`, depth], ['V', 'h']]),
    ], ['box', '3d', 'block', 'package', 'container'],
    { textBox: textBox('min(8,w/4)', `${depth}+min(4,h/4)`, `w-${depth}-2*min(8,w/4)`, `h-${depth}-2*min(4,h/4)`) }),
    shape('document', 'Document', 'shapes', [100, 130],
      [body(polygon([0, 0], [`w-${fold}`, 0], ['w', fold], ['w', 'h'], [0, 'h'])), ...foldedCorner(fold)],
      ['page', 'file', 'paper', 'sheet'], { textBox: textBox('min(8,w/4)', fold, 'w-2*min(8,w/4)', `h-${fold}-min(4,h/4)`) }),
    shape('folder', 'Folder', 'shapes', [140, 100], [
      body([['M', 0, 0], ['H', tabWidth], ['L', `${tabWidth}+${tab}`, tab], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']]),
      detail([['M', 0, tab], ['H', `${tabWidth}+${tab}`]]),
    ], ['directory', 'files', 'collection'],
    { textBox: textBox('min(8,w/4)', `${tab}+min(4,h/4)`, 'w-2*min(8,w/4)', `h-${tab}-2*min(4,h/4)`) }),
    shape('ring', 'Ring', 'shapes', [100, 100], [body(ellipse()), detail(ellipse('w/2', 'h/2', `w/2-${band}`, `h/2-${band}`))],
      ['donut', 'circle', 'target', 'badge'], {
        resize: 'square',
        textBox: textBox(`${band}+${inner}*0.1464`, `${band}+${innerHeight}*0.1464`, `${inner}*0.7071`, `${innerHeight}*0.7071`),
      }),
    shape('rounded-note', 'Rounded note', 'shapes', [140, 90], [
      body([['M', corner, 0], ['H', `w-${noteFold}`], ['L', 'w', noteFold], ['V', `h-${corner}`],
        ['A', corner, corner, 0, 0, 1, `w-${corner}`, 'h'], ['H', corner], ['A', corner, corner, 0, 0, 1, 0, `h-${corner}`],
        ['V', corner], ['A', corner, corner, 0, 0, 1, corner, 0], ['Z']]),
      ...foldedCorner(noteFold),
    ], ['note', 'memo', 'card', 'comment'], {
      params: { r: { default: 10, min: 0, max: 500 } },
      textBox: textBox('min(10,w/4)', `${noteFold}/2`, 'w-2*min(10,w/4)', `h-${noteFold}`),
    }),
    shape('callout', 'Callout', 'callouts', [160, 90],
      [body(bubble(bubbleRadius, bubbleBottom, tailLeft, `${tailLeft}+${tailWidth}`, tailLeft))],
      ['speech', 'balloon', 'comment', 'say', 'quote'], {
        params: { tail: { default: 0.2, min: 0, max: 1 } },
        ports: [{ id: 'tail', x: tailLeft, y: 'h', dir: 'south' }],
        textBox: textBox('min(10,w/4)', 'min(6,h/4)', 'w-2*min(10,w/4)', `${bubbleBottom}-2*min(6,h/4)`),
      }),
    shape('speech-bubble', 'Speech bubble', 'callouts', [160, 100],
      [body([['M', ...at(0.2132, 0.7277)], ['A', 'w/2', 'h*0.4', 0, 1, 1, ...at(0.329, 0.7759)], ['L', ...at(0.12, 1)], ['Z']])],
      ['speech', 'talk', 'chat', 'say', 'thought'], {
        ports: [{ id: 'tail', x: 'w*0.12', y: 'h', dir: 'south' }],
        textBox: textBox('w*0.1464', 'h*0.1172', 'w*0.7071', 'h*0.5657'),
      }),
    shape('arrow-right', 'Right arrow', 'arrows', [140, 70],
      [body(polygon([0, 'h*0.25'], [`w-${head}`, 'h*0.25'], [`w-${head}`, 0], ['w', 'h/2'], [`w-${head}`, 'h'],
        [`w-${head}`, 'h*0.75'], [0, 'h*0.75']))],
      ['next', 'forward', 'direction', 'block arrow'], { textBox: textBox(pad, 'h*0.25', `w-${head}/2-${pad}`, 'h*0.5') }),
    shape('arrow-left', 'Left arrow', 'arrows', [140, 70],
      [body(polygon(['w', 'h*0.25'], [head, 'h*0.25'], [head, 0], [0, 'h/2'], [head, 'h'], [head, 'h*0.75'], ['w', 'h*0.75']))],
      ['back', 'previous', 'direction', 'block arrow'], { textBox: textBox(`${head}/2`, 'h*0.25', `w-${head}/2-${pad}`, 'h*0.5') }),
    shape('arrow-up', 'Up arrow', 'arrows', [70, 140],
      [body(polygon(['w*0.25', 'h'], ['w*0.25', tallHead], [0, tallHead], ['w/2', 0], ['w', tallHead], ['w*0.75', tallHead],
        ['w*0.75', 'h']))],
      ['increase', 'raise', 'direction', 'block arrow'],
      { textBox: textBox('w*0.25', `${tallHead}/2`, 'w*0.5', `h-${tallHead}/2-${tallPad}`) }),
    shape('arrow-down', 'Down arrow', 'arrows', [70, 140],
      [body(polygon(['w*0.25', 0], ['w*0.75', 0], ['w*0.75', `h-${tallHead}`], ['w', `h-${tallHead}`], ['w/2', 'h'],
        [0, `h-${tallHead}`], ['w*0.25', `h-${tallHead}`]))],
      ['decrease', 'lower', 'direction', 'block arrow'],
      { textBox: textBox('w*0.25', tallPad, 'w*0.5', `h-${tallHead}/2-${tallPad}`) }),
    shape('arrow-left-right', 'Left-right arrow', 'arrows', [170, 70],
      [body(polygon([0, 'h/2'], [doubleHead, 0], [doubleHead, 'h*0.25'], [`w-${doubleHead}`, 'h*0.25'], [`w-${doubleHead}`, 0],
        ['w', 'h/2'], [`w-${doubleHead}`, 'h'], [`w-${doubleHead}`, 'h*0.75'], [doubleHead, 'h*0.75'], [doubleHead, 'h']))],
      ['double', 'exchange', 'sync', 'both', 'block arrow'],
      { textBox: textBox(`${doubleHead}/2`, 'h*0.25', `w-${doubleHead}`, 'h*0.5') }),
    shape('arrow-up-down', 'Up-down arrow', 'arrows', [70, 170],
      [body(polygon(['w/2', 0], ['w', tallDoubleHead], ['w*0.75', tallDoubleHead], ['w*0.75', `h-${tallDoubleHead}`],
        ['w', `h-${tallDoubleHead}`], ['w/2', 'h'], [0, `h-${tallDoubleHead}`], ['w*0.25', `h-${tallDoubleHead}`],
        ['w*0.25', tallDoubleHead], [0, tallDoubleHead]))],
      ['double', 'vertical', 'both', 'block arrow'],
      { textBox: textBox('w*0.25', `${tallDoubleHead}/2`, 'w*0.5', `h-${tallDoubleHead}`) }),
    shape('arrow-notched', 'Notched arrow', 'arrows', [150, 70],
      [body(polygon([0, 'h*0.25'], [`w-${head}`, 'h*0.25'], [`w-${head}`, 0], ['w', 'h/2'], [`w-${head}`, 'h'],
        [`w-${head}`, 'h*0.75'], [0, 'h*0.75'], [notch, 'h/2']))],
      ['next', 'forward', 'block arrow', 'flow'], { textBox: textBox(notch, 'h*0.25', `w-${head}/2-${notch}`, 'h*0.5') }),
    shape('chevron', 'Chevron', 'arrows', [140, 64],
      [body(polygon([0, 0], [`w-${chevron}`, 0], ['w', 'h/2'], [`w-${chevron}`, 'h'], [0, 'h'], [chevron, 'h/2']))],
      ['step', 'stage', 'phase', 'progress'], { textBox: textBox(chevron, 'min(4,h/4)', `w-2*${chevron}`, 'h-2*min(4,h/4)') }),
    shape('step', 'Step', 'arrows', [140, 64],
      [body(polygon([0, 0], [`w-${chevron}`, 0], ['w', 'h/2'], [`w-${chevron}`, 'h'], [0, 'h']))],
      ['pentagon arrow', 'home plate', 'stage', 'milestone'],
      { textBox: textBox('min(8,w/4)', 'min(4,h/4)', `w-${chevron}-min(8,w/4)`, 'h-2*min(4,h/4)') }),
    shape('frame', 'Frame', 'containers', [260, 180], [body(roundedBox(corner)), detail([['M', 0, header], ['H', 'w']])],
      ['container', 'group', 'panel', 'window', 'section', 'swimlane'], {
        container: true,
        params: { r: { default: 6, min: 0, max: 500 } },
        textBox: textBox('min(10,w/4)', 0, 'w-2*min(10,w/4)', header),
      }),
    shape('brace-left', 'Left brace', 'containers', [28, 140],
      [{ d: [['M', 'w', 0], ['Q', 'w/2', 0, 'w/2', brace], ['L', 'w/2', `h/2-${brace}`], ['Q', 'w/2', 'h/2', 0, 'h/2'],
        ['Q', 'w/2', 'h/2', 'w/2', `h/2+${brace}`], ['L', 'w/2', `h-${brace}`], ['Q', 'w/2', 'h', 'w', 'h']], fill: 'none', round: true }],
      ['curly', 'bracket', 'group', 'span'], { outline: 'box', textBox: textBox(0, 0, 'w', 'h') }),
    shape('brace-right', 'Right brace', 'containers', [28, 140],
      [{ d: [['M', 0, 0], ['Q', 'w/2', 0, 'w/2', brace], ['L', 'w/2', `h/2-${brace}`], ['Q', 'w/2', 'h/2', 'w', 'h/2'],
        ['Q', 'w/2', 'h/2', 'w/2', `h/2+${brace}`], ['L', 'w/2', `h-${brace}`], ['Q', 'w/2', 'h', 0, 'h']], fill: 'none', round: true }],
      ['curly', 'bracket', 'group', 'span'], { outline: 'box', textBox: textBox(0, 0, 'w', 'h') }),
    shape('bracket-left', 'Left bracket', 'containers', [20, 140], [detail([['M', 'w', 0], ['H', 0], ['V', 'h'], ['H', 'w']])],
      ['square bracket', 'group', 'span'], { outline: 'box', textBox: textBox(0, 0, 'w', 'h') }),
    shape('bracket-right', 'Right bracket', 'containers', [20, 140], [detail([['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0]])],
      ['square bracket', 'group', 'span'], { outline: 'box', textBox: textBox(0, 0, 'w', 'h') }),
  ];
}

function flowchartShapes() {
  const radius = 'min(w/2,h/2)';
  const slant = 'min(w*0.2,h*0.5)';
  const wave = 'min(h*0.08,8)';
  const offset = 'min(6,w/20,h/12)';
  const ramp = 'min(h*0.3,w*0.2)';
  const rail = 'min(w*0.1,14)';
  const curve = 'min(w*0.12,h*0.3)';
  const delay = 'min(w/2,h/2)';
  const [point, round] = ['min(w*0.18,h*0.5)', 'min(w*0.15,h/2)'];
  const lid = 'min(w*0.12,h/4)';
  const side = 'min(w*0.12,h/4)';
  const drop = 'min(h*0.35,w*0.5)';
  const strip = 'min(w*0.15,h*0.25,16)';
  const clip = 'min(w,h)*0.25';
  const bevel = 'min(w*0.15,h*0.4)';
  const tape = 'min(h*0.1,8)';
  const plain = 'h-2*min(4,h/4)';
  return [
    shape('process', 'Process', 'flowchart', [140, 60], [body(fractions([0, 0], [1, 0], [1, 1], [0, 1]))],
      ['step', 'action', 'task', 'activity', 'box']),
    shape('alternate-process', 'Alternate process', 'flowchart', [140, 60], [body(roundedBox('min(w,h)*0.2'))],
      ['rounded', 'step', 'action', 'task']),
    shape('decision', 'Decision', 'flowchart', [140, 90], [body(fractions([0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]))],
      ['diamond', 'branch', 'condition', 'if', 'question'], { textBox: textBox('w/4', 'h/4', 'w/2', 'h/2') }),
    shape('terminator', 'Terminator', 'flowchart', [140, 56], [body(roundedBox(radius))],
      ['start', 'end', 'stop', 'begin', 'stadium', 'pill'],
      { textBox: textBox(`${radius}*0.5`, 'min(4,h/4)', `w-${radius}`, plain) }),
    shape('data', 'Data', 'flowchart', [150, 64], [body(polygon([slant, 0], ['w', 0], [`w-${slant}`, 'h'], [0, 'h']))],
      ['input', 'output', 'io', 'parallelogram'], { textBox: textBox(slant, 'min(4,h/4)', `w-2*${slant}`, plain) }),
    shape('document', 'Document', 'flowchart', [140, 80], [body(waveSheet(0, 0, 'w', 'h', wave))],
      ['report', 'paper', 'output', 'print'], { textBox: textBox('min(8,w/4)', 'min(4,h/4)', 'w-2*min(8,w/4)', `h-2*${wave}-2*min(4,h/4)`) }),
    shape('multi-document', 'Multiple documents', 'flowchart', [150, 90], [
      body(waveSheet(`2*${offset}`, 0, 'w', `h-2*${offset}`, wave)),
      body(waveSheet(offset, offset, `w-${offset}`, `h-${offset}`, wave)),
      body(waveSheet(0, `2*${offset}`, `w-2*${offset}`, 'h', wave)),
    ], ['documents', 'reports', 'pages', 'stack'], {
      outline: 'box',
      textBox: textBox('min(8,w/4)', `2*${offset}+min(4,h/4)`, `w-2*${offset}-2*min(8,w/4)`, `h-2*${offset}-2*${wave}-2*min(4,h/4)`),
    }),
    shape('manual-input', 'Manual input', 'flowchart', [140, 70], [body(polygon([0, ramp], ['w', 0], ['w', 'h'], [0, 'h']))],
      ['keyboard', 'entry', 'type', 'form'], { textBox: textBox('min(8,w/4)', ramp, 'w-2*min(8,w/4)', `h-${ramp}-min(4,h/4)`) }),
    shape('preparation', 'Preparation', 'flowchart', [150, 64],
      [body(polygon([slant, 0], [`w-${slant}`, 0], ['w', 'h/2'], [`w-${slant}`, 'h'], [slant, 'h'], [0, 'h/2']))],
      ['setup', 'initialise', 'initialize', 'hexagon'], { textBox: textBox(slant, 'min(4,h/4)', `w-2*${slant}`, plain) }),
    shape('predefined-process', 'Predefined process', 'flowchart', [150, 60], [
      body(fractions([0, 0], [1, 0], [1, 1], [0, 1])),
      detail([['M', rail, 0], ['V', 'h'], ['M', `w-${rail}`, 0], ['V', 'h']]),
    ], ['subroutine', 'function', 'call', 'module'],
    { textBox: textBox(`${rail}+min(4,w/8)`, 'min(4,h/4)', `w-2*${rail}-2*min(4,w/8)`, plain) }),
    shape('stored-data', 'Stored data', 'flowchart', [140, 64],
      [body([['M', curve, 0], ['H', 'w'], ['A', curve, 'h/2', 0, 0, 0, 'w', 'h'], ['H', curve], ['A', curve, 'h/2', 0, 0, 1, curve, 0], ['Z']])],
      ['storage', 'saved', 'data'], { textBox: textBox(curve, 'min(4,h/4)', `w-2*${curve}`, plain) }),
    shape('delay', 'Delay', 'flowchart', [120, 64],
      [body([['M', 0, 0], ['H', `w-${delay}`], ['A', delay, 'h/2', 0, 0, 1, `w-${delay}`, 'h'], ['H', 0], ['Z']])],
      ['wait', 'pause', 'hold', 'd shape'], { textBox: textBox('min(8,w/4)', 'min(4,h/4)', `w-${delay}*0.4-min(8,w/4)`, plain) }),
    shape('display', 'Display', 'flowchart', [150, 64],
      [body([['M', 0, 'h/2'], ['L', point, 0], ['H', `w-${round}`], ['A', round, 'h/2', 0, 0, 1, `w-${round}`, 'h'], ['H', point], ['Z']])],
      ['screen', 'monitor', 'show', 'output'], { textBox: textBox(point, 'min(4,h/4)', `w-${point}-${round}*0.6`, plain) }),
    shape('database', 'Database', 'flowchart', [110, 110], cylinder(lid), ['storage', 'sql', 'table', 'cylinder', 'db'],
      { textBox: textBox('min(8,w/4)', `2*${lid}+2`, 'w-2*min(8,w/4)', `h-3*${lid}-4`) }),
    shape('direct-data', 'Direct access storage', 'flowchart', [150, 70], [
      body([['M', side, 0], ['H', `w-${side}`], ['A', side, 'h/2', 0, 0, 1, `w-${side}`, 'h'], ['H', side],
        ['A', side, 'h/2', 0, 0, 1, side, 0], ['Z']]),
      detail([['M', `w-${side}`, 0], ['A', side, 'h/2', 0, 0, 0, `w-${side}`, 'h']]),
    ], ['disk', 'drum', 'storage', 'horizontal cylinder'],
    { textBox: textBox(`${side}+min(4,w/8)`, 'min(4,h/4)', `w-3*${side}-2*min(4,w/8)`, plain) }),
    shape('off-page', 'Off-page connector', 'connectors', [80, 80],
      [body(polygon([0, 0], ['w', 0], ['w', `h-${drop}`], ['w/2', 'h'], [0, `h-${drop}`]))],
      ['link', 'continue', 'page', 'reference'], { textBox: textBox('min(6,w/4)', 'min(4,h/4)', 'w-2*min(6,w/4)', `h-${drop}`) }),
    shape('on-page', 'On-page connector', 'connectors', [52, 52], [body(ellipse())], ['link', 'jump', 'reference', 'circle'],
      { resize: 'square', textBox: inscribed }),
    shape('summing-junction', 'Summing junction', 'connectors', [56, 56], [
      body(ellipse()),
      detail([['M', ...at(0.1464, 0.1464)], ['L', ...at(0.8536, 0.8536)], ['M', ...at(0.8536, 0.1464)], ['L', ...at(0.1464, 0.8536)]]),
    ], ['and', 'join', 'sum', 'merge'], { resize: 'square', textBox: inscribed }),
    shape('or', 'Or', 'connectors', [56, 56], [body(ellipse()), detail([['M', 'w/2', 0], ['V', 'h'], ['M', 0, 'h/2'], ['H', 'w']])],
      ['either', 'join', 'merge', 'plus'], { resize: 'square', textBox: inscribed }),
    shape('manual-operation', 'Manual operation', 'flowchart', [150, 64],
      [body(polygon([0, 0], ['w', 0], [`w-${slant}`, 'h'], [slant, 'h']))],
      ['human', 'offline', 'manual', 'trapezoid'], { textBox: textBox(slant, 'min(4,h/4)', `w-2*${slant}`, plain) }),
    shape('internal-storage', 'Internal storage', 'flowchart', [120, 80], [
      body(fractions([0, 0], [1, 0], [1, 1], [0, 1])),
      detail([['M', strip, 0], ['V', 'h'], ['M', 0, strip], ['H', 'w']]),
    ], ['memory', 'ram', 'cache'],
    { textBox: textBox(`${strip}+min(4,w/8)`, `${strip}+min(2,h/8)`, `w-${strip}-2*min(4,w/8)`, `h-${strip}-2*min(2,h/8)`) }),
    shape('card', 'Card', 'flowchart', [120, 80], [body(polygon([clip, 0], ['w', 0], ['w', 'h'], [0, 'h'], [0, clip]))],
      ['punch card', 'record', 'ticket']),
    shape('loop-limit', 'Loop limit', 'flowchart', [140, 64],
      [body(polygon([bevel, 0], [`w-${bevel}`, 0], ['w', bevel], ['w', 'h'], [0, 'h'], [0, bevel]))],
      ['loop', 'repeat', 'iteration', 'for']),
    shape('merge', 'Merge', 'flowchart', [90, 70], [body(fractions([0, 0], [1, 0], [0.5, 1]))],
      ['combine', 'join', 'triangle'], { textBox: textBox('w/4', 'min(4,h/8)', 'w/2', 'h/2-min(4,h/8)') }),
    shape('extract', 'Extract', 'flowchart', [90, 70], [body(fractions([0.5, 0], [1, 1], [0, 1]))],
      ['split', 'triangle', 'filter'], { textBox: textBox('w/4', 'h/2', 'w/2', 'h/2-min(4,h/8)') }),
    shape('collate', 'Collate', 'flowchart', [70, 90], [body([['M', 0, 0], ['H', 'w'], ['L', 0, 'h'], ['H', 'w'], ['Z']])],
      ['hourglass', 'organise', 'organize'], { outline: 'box' }),
    shape('sort', 'Sort', 'flowchart', [90, 90], [
      body(fractions([0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5])),
      detail([['M', 0, 'h/2'], ['H', 'w']]),
    ], ['order', 'arrange', 'diamond'], { textBox: textBox('w/4', 'h/4', 'w/2', 'h/4') }),
    shape('paper-tape', 'Paper tape', 'flowchart', [140, 70], [body([
      ['M', 0, tape], ['C', 'w*0.3333', `${tape}+3.464*${tape}`, 'w*0.6667', `${tape}-3.464*${tape}`, 'w', tape],
      ['V', `h-${tape}`], ['C', 'w*0.6667', `h-${tape}-3.464*${tape}`, 'w*0.3333', `h-${tape}+3.464*${tape}`, 0, `h-${tape}`], ['Z'],
    ])], ['tape', 'punched', 'flag', 'banner'],
    { textBox: textBox('min(8,w/4)', `2*${tape}+min(2,h/8)`, 'w-2*min(8,w/4)', `h-4*${tape}-2*min(2,h/8)`) }),
  ];
}

// The v1 symbols, re-expressed as pack shapes: a classic body plus the original 20-unit icon,
// placed and scaled exactly as v1 rendered it so existing diagrams keep their look.
function symbolShapes() {
  const size = 'min(20,w/4,h/2)';
  const frame = { x: `${size}/3`, y: `(h-${size})/2`, width: size, height: size };
  return [
    ['handoff', 'process', 'Handoff', 'roundedRect', 'M2 5h10l4 4-4 4H2m0 4h16', ['transfer', 'pass', 'send']],
    ['check', 'process', 'Checkpoint', 'rect', 'M3 10l5 5 10-10M3 19h15', ['approve', 'verify', 'gate', 'tick']],
    ['service', 'systems', 'Service', 'roundedRect', 'M3 4h14v12H3zM6 8h8m-8 4h5', ['api', 'server', 'application']],
    ['store', 'systems', 'Data store', 'rect', 'M3 5l7-3 7 3v10l-7 3-7-3zm0 0 7 3 7-3m-7 3v10', ['database', 'storage', 'repository']],
    ['router', 'systems', 'Router', 'rect', 'M2 10h16m-4-4 4 4-4 4M10 2v16m-4-4 4 4 4-4', ['network', 'gateway', 'switch']],
    ['button', 'wireframe', 'Button', 'roundedRect', 'M3 6h14v8H3zm4 4h6', ['control', 'action', 'click']],
    ['input', 'wireframe', 'Text field', 'rect', 'M2 5h16v10H2zm4 2v6m4-3h5', ['field', 'form', 'text box', 'entry']],
  ].map(([id, category, name, legacyKind, d, keywords]) => shape(id, name, category, [140, 60], [
    body(roundedBox(corner)),
    { icon: { viewBox: [0, 0, 20, 20], d }, frame, fill: 'none', strokeWidth: 1.5, round: true },
  ], keywords, {
    legacyKind,
    params: { r: { default: legacyKind === 'roundedRect' ? 12 : 0, min: 0, max: 500 } },
    textBox: textBox(`${size}*4/3+4`, 'min(4,h/4)', `w-${size}*5/3-8`, 'h-2*min(4,h/4)'),
  }));
}

function annotationShapes() {
  const fold = 'min(w,h)*0.2';
  const stickyFold = 'min(w,h)*0.12';
  const tail = 'min(h*0.25,20)';
  const bottom = `(h-${tail})`;
  const tailWidth = 'min(w*0.15,20)';
  const bracket = 'min(10,w/4)';
  const pill = 'min(w/2,h/2)';
  const point = 'min(h/2,w*0.3)';
  const hole = 'min(3,h/10)';
  const notch = 'min(w*0.08,h*0.4)';
  const dogEar = f => [
    shade(polygon([`w-${f}`, 'h'], [`w-${f}`, `h-${f}`], ['w', `h-${f}`]), 0.1),
    detail([['M', `w-${f}`, 'h'], ['V', `h-${f}`], ['H', 'w']]),
  ];
  return [
    shape('note', 'Note', 'notes', [150, 90],
      [body(polygon([0, 0], ['w', 0], ['w', `h-${fold}`], [`w-${fold}`, 'h'], [0, 'h'])), ...dogEar(fold)],
      ['memo', 'annotation', 'remark', 'paper'],
      { textBox: textBox('min(10,w/4)', 'min(8,h/4)', 'w-2*min(10,w/4)', `h-min(8,h/4)-${fold}/2`) }),
    shape('sticky', 'Sticky note', 'notes', [120, 120],
      [body(polygon([0, 0], ['w', 0], ['w', `h-${stickyFold}`], [`w-${stickyFold}`, 'h'], [0, 'h'])), ...dogEar(stickyFold)],
      ['post-it', 'sticky', 'idea', 'brainstorm'], {
        style: { fill: '#FFF2A8', stroke: '#D9B828', textColor: '#17202A' },
        textBox: textBox('min(10,w/4)', 'min(10,h/4)', 'w-2*min(10,w/4)', 'h-2*min(10,h/4)'),
      }),
    shape('comment', 'Comment', 'notes', [150, 90],
      [body(bubble('min(4,w/4,h/4)', bottom, 'w*0.18', `w*0.18+${tailWidth}`, 'w*0.1'))],
      ['feedback', 'reply', 'discussion', 'speech'], {
        ports: [{ id: 'tail', x: 'w*0.1', y: 'h', dir: 'south' }],
        textBox: textBox('min(8,w/4)', 'min(6,h/4)', 'w-2*min(8,w/4)', `${bottom}-2*min(6,h/4)`),
      }),
    shape('bracket-label', 'Bracket label', 'markup', [150, 60], [detail([['M', bracket, 0], ['H', 0], ['V', 'h'], ['H', bracket]])],
      ['label', 'annotation', 'group', 'span'],
      { outline: 'box', textBox: textBox(`${bracket}+6`, 'min(4,h/4)', `w-${bracket}-6`, 'h-2*min(4,h/4)') }),
    shape('divider', 'Divider', 'markup', [240, 32], [detail([['M', 0, 'h/2'], ['H', 'w']])],
      ['separator', 'rule', 'line', 'section'], { outline: 'box', textBox: textBox(0, 0, 'w', 'h/2-2') }),
    shape('badge', 'Badge', 'markup', [80, 28], [body(roundedBox(pill))], ['status', 'pill', 'chip', 'label', 'count'],
      { textBox: textBox(`${pill}*0.6`, 0, `w-${pill}*1.2`, 'h') }),
    shape('tag', 'Tag', 'markup', [120, 44], [
      body(polygon([point, 0], ['w', 0], ['w', 'h'], [point, 'h'], [0, 'h/2'])),
      detail(ellipse(`${point}*0.75`, 'h/2', hole, hole)),
    ], ['label', 'price', 'category', 'version'],
    { textBox: textBox(point, 'min(4,h/4)', `w-${point}-min(8,w/4)`, 'h-2*min(4,h/4)') }),
    shape('highlight', 'Highlight', 'markup', [160, 40], [{ d: roundedBox('min(4,w/2,h/2)'), opacity: 0.45 }],
      ['marker', 'emphasis', 'highlighter'], { style: { fill: '#FFE066', stroke: 'none', textColor: '#17202A' } }),
    shape('banner', 'Banner', 'markup', [200, 52],
      [body(polygon([0, 0], ['w', 0], [`w-${notch}`, 'h/2'], ['w', 'h'], [0, 'h'], [notch, 'h/2']))],
      ['ribbon', 'title', 'heading', 'flag'], { textBox: textBox(notch, 'min(4,h/4)', `w-2*${notch}`, 'h-2*min(4,h/4)') }),
    shape('marker', 'Number marker', 'markup', [32, 32], [body(ellipse())], ['number', 'step', 'callout', 'circle', 'pin'],
      { resize: 'square', textBox: textBox(0, 0, 'w', 'h') }),
  ];
}

function azureBoundaryShapes() {
  const header = 'min(32,h/2)';
  const inset = 'min(12,w/4)';
  const band = 'min(4,h/8)';
  const top = 'min(8,h/4)';
  return [
    ['subscription', 'Subscription', [420, 320], '#2878BD', ['subscription', 'billing', 'scope', 'account']],
    ['resource-group', 'Resource group', [380, 280], '#2F8052', ['resource group', 'rg', 'resources', 'lifecycle']],
    ['virtual-network', 'Virtual network', [340, 240], '#8056AF', ['virtual network', 'vnet', 'network', 'address space']],
    ['subnet', 'Subnet', [280, 180], '#087F86', ['subnet', 'network', 'address range', 'segmentation']],
    ['region', 'Region', [360, 260], '#B85B1C', ['region', 'location', 'geography', 'datacenter']],
    ['availability-zone', 'Availability zone', [220, 160], '#667A8D', ['availability zone', 'az', 'zone', 'resilience']],
  ].map(([id, name, size, stroke, keywords]) => shape(id, name, 'boundaries', size, [
    { d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']], fill: 'none' },
    detail([['M', 0, header], ['H', 'w']]),
    { d: [['M', 0, 0], ['H', 'w'], ['V', band], ['H', 0], ['Z']], fill: 'stroke', stroke: 'none' },
  ], ['azure', 'boundary', 'container', ...keywords], {
    container: true, style: { fill: 'none', stroke, dash: 'dashed' },
    textBox: textBox(inset, top, `w-2*${inset}`, `${header}-${top}`),
  }));
}

function awsGroupShapes() {
  const header = 'min(32,h/2)';
  const inset = 'min(12,w/4)';
  const band = 'min(4,h/8)';
  const top = 'min(8,h/4)';
  const rule = 'min(1,h/8)';
  return [
    ['aws-cloud', 'AWS Cloud', [500, 380], '#232F3E', 'solid', ['cloud', 'account', 'outer boundary']],
    ['region', 'Region', [440, 320], '#00A4A6', 'dashed', ['region', 'location', 'geography']],
    ['availability-zone', 'Availability Zone', [260, 200], '#147EBA', 'dashed', ['availability zone', 'az', 'zone', 'resilience']],
    ['vpc', 'VPC', [400, 280], '#8C4FFF', 'solid', ['vpc', 'virtual private cloud', 'network', 'isolation']],
    ['public-subnet', 'Public subnet', [320, 220], '#7AA116', 'solid', ['public subnet', 'network', 'internet', 'routing']],
    ['private-subnet', 'Private subnet', [320, 220], '#00A4A6', 'solid', ['private subnet', 'network', 'internal', 'routing']],
    ['security-group', 'Security group', [260, 160], '#DD3522', 'dashed', ['security group', 'sg', 'firewall', 'access rules']],
    ['auto-scaling-group', 'Auto Scaling group', [280, 180], '#D86613', 'dashed', ['auto scaling', 'autoscaling', 'asg', 'capacity', 'scaling']],
  ].map(([id, name, size, stroke, dash, keywords]) => shape(id, name, 'groups', size, [
    { d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']], fill: 'none' },
    { d: [['M', 0, header], ['H', 'w'], ['V', `${header}+${rule}`], ['H', 0], ['Z']], fill: 'stroke', stroke: 'none' },
    { d: [['M', 0, 0], ['H', 'w'], ['V', band], ['H', 0], ['Z']], fill: 'stroke', stroke: 'none' },
  ], ['aws', 'boundary', 'container', 'group', ...keywords], {
    container: true, style: { fill: 'none', stroke, dash },
    textBox: textBox(inset, top, `w-2*${inset}`, `${header}-${top}`),
  }));
}

function cloudBoundaryShapes() {
  const inset = 'min(13,w/4)';
  const top = 'min(10,h/4)';
  const corner = 'min(8,w/2,h/2)';
  const boundaries = [
    ['azure-resource-group', 'Resource group', 'azure', '#85808f', 'dashed', 0.62],
    ['azure-virtual-network', 'Virtual network', 'azure', '#2b88d8', 'dashed', 1, '#0f7bd6', 0.09],
    ['azure-subnet', 'Subnet', 'azure', '#6aa8e6', 'solid', 1],
    ['aws-cloud', 'AWS Cloud', 'aws', '#85808f', 'solid', 0.78],
    ['aws-vpc', 'VPC', 'aws', '#8c4fff', 'solid', 1, '#8c4fff', 0.04],
    ['aws-public-subnet', 'Public subnet', 'aws', '#7aa116', 'solid', 1, '#7aa116', 0.15],
    ['aws-private-subnet', 'Private subnet', 'aws', '#00a4a6', 'solid', 1, '#00a4a6', 0.13],
    ['google-project', 'Project', 'google', '#b5b9c1', 'solid', 0.8],
    ['google-region', 'Region', 'google', '#4285f4', 'solid', 1, '#4285f4', 0.10],
    ['google-vpc', 'VPC network', 'google', '#4285f4', 'solid', 1],
    ['google-subnet', 'Subnet', 'google', '#34a853', 'solid', 1, '#34a853', 0.13],
  ];
  return boundaries.map(([id, name, provider, stroke, dash, surface, tint, opacity]) => {
    const outline = [['M', corner, 0], ['H', `w-${corner}`], ['Q', 'w', 0, 'w', corner],
      ['V', `h-${corner}`], ['Q', 'w', 'h', `w-${corner}`, 'h'], ['H', corner],
      ['Q', 0, 'h', 0, `h-${corner}`], ['V', corner], ['Q', 0, 0, corner, 0], ['Z']];
    const paths = [{ d: outline, fill: 'fill', stroke: 'none', opacity: surface }];
    if (tint) paths.push({ d: outline, fill: tint, stroke: 'none', opacity });
    paths.push({ d: outline, fill: 'none' });
    return shape(id, name, provider, [360, 240], paths, [provider, 'boundary', 'container', ...name.toLowerCase().split(' ')], {
      container: true, style: { stroke, dash, textAlign: 'left', verticalAlign: 'top' },
      textBox: textBox(inset, top, `w-2*${inset}`, `h-2*${top}`),
    });
  });
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** The built-in pack definitions, exactly as registered; frozen so they can be re-registered after `unregisterPack`. */
export const builtInShapePacks = deepFreeze([
  {
    format: 1, id: 'basic', name: 'Basic shapes', ...provenance,
    categories: [{ id: 'shapes', name: 'Shapes' }, { id: 'callouts', name: 'Callouts' }, { id: 'arrows', name: 'Block arrows' },
      { id: 'containers', name: 'Containers' }],
    shapes: basicShapes(),
  },
  {
    format: 1, id: 'flowchart', name: 'Flowchart', ...provenance,
    categories: [{ id: 'flowchart', name: 'Flowchart' }, { id: 'connectors', name: 'Connectors' }],
    shapes: flowchartShapes(),
  },
  {
    format: 1, id: 'symbols', name: 'Symbols', ...provenance,
    categories: [{ id: 'process', name: 'Process' }, { id: 'systems', name: 'Systems' }, { id: 'wireframe', name: 'Wireframe' }],
    shapes: symbolShapes(),
  },
  {
    format: 1, id: 'annotation', name: 'Annotation', ...provenance,
    categories: [{ id: 'notes', name: 'Notes' }, { id: 'markup', name: 'Markup' }],
    shapes: annotationShapes(),
  },
  {
    format: 1, id: 'azure-groups', name: 'Azure groups', ...provenance,
    description: 'Original Azure architecture boundary frames; contains no service icons or vendor artwork.',
    categories: [{ id: 'boundaries', name: 'Boundaries' }],
    shapes: azureBoundaryShapes(),
  },
  {
    format: 1, id: 'aws-groups', name: 'AWS groups', ...provenance,
    description: 'Original AWS architecture group frames; contains no service icons, logos or vendor artwork.',
    categories: [{ id: 'groups', name: 'Groups' }],
    shapes: awsGroupShapes(),
  },
  {
    format: 1, id: 'cloud-boundaries', name: 'Cloud boundaries', ...provenance,
    description: 'Original Azure, AWS and Google Cloud boundary frames; contains no service icons or vendor artwork.',
    categories: [{ id: 'azure', name: 'Azure' }, { id: 'aws', name: 'AWS' }, { id: 'google', name: 'Google Cloud' }],
    shapes: cloudBoundaryShapes(),
  },
  services,
]);

export function registerBuiltInShapePacks(ids) {
  const registered = new Set(listPacks().map(pack => pack.id));
  for (const pack of builtInShapePacks) {
    if ((!ids || ids.includes(pack.id)) && !registered.has(pack.id)) registerPack(pack);
  }
}

registerBuiltInShapePacks();
