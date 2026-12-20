function checkoutDiagram() {
  return {
    version: 1,
    id: 'checkout',
    title: 'Checkout',
    tickets: ['AO-002'],
    pages: {
      p1: {
        name: 'Overview',
        objects: {
          a: { kind: 'rect', text: 'Checkout', box: [0, 0, 140, 60] },
          b: { kind: 'rect', text: 'Mail', box: [260, 0, 140, 60] },
          e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'send' },
        },
        order: ['e', 'a', 'b'],
      },
    },
    pageOrder: ['p1'],
  };
}

function shapePackFixture(id = 'sample', overrides = {}) {
  return {
    format: 1, id, name: `Pack ${id}`, version: '1.0.0', license: 'MIT', origin: 'Fixture geometry',
    categories: [{ id: 'items', name: 'Items' }],
    shapes: [{ id: 'box', name: 'Box', category: 'items', keywords: ['fixture'], size: [80, 40],
      geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] }] }],
    ...overrides,
  };
}

function queueOperations() {
  return [
    { op: 'addNode', id: 'q', shape: 'rect', text: 'Queue', between: ['a', 'b'] },
    { op: 'removeEdge', id: 'e' },
    { op: 'connect', id: 'e1', from: ['a', 'east'], to: 'q' },
    { op: 'connect', id: 'e2', from: 'q', to: ['b', 'west'] },
  ];
}

function crossingDiagram(ids = ['across', 'down'], order = ids) {
  const [across, down] = ids;
  const connectors = {
    [across]: { kind: 'arrow', from: ['west', 'east'], to: ['east', 'west'], text: 'Process order' },
    [down]: { kind: 'arrow', from: ['north', 'south'], to: ['south', 'north'], text: 'Check stock' },
  };
  const objects = {
    west: { kind: 'rect', box: [0, 170, 80, 60] },
    east: { kind: 'rect', box: [500, 170, 80, 60] },
    north: { kind: 'rect', box: [250, 0, 80, 60] },
    south: { kind: 'rect', box: [250, 340, 80, 60] },
    ...Object.fromEntries(order.map(id => [id, connectors[id]])),
  };
  const document = drawingDiagram();
  document.pages.main = { name: 'Crossing', objects, order: ['west', 'east', 'north', 'south', ...order] };
  return document;
}

function mailDragDiagram([x, y] = [260, 0]) {
  const document = drawingDiagram();
  document.pages = {
    main: {
      name: 'Mail',
      objects: {
        a: { kind: 'rect', box: [0, 0, 140, 60], text: 'Checkout' },
        b: { kind: 'rect', box: [x, y, 140, 60], text: 'Mail' },
        e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'Send the final order details and tracking number to the recipient' },
        r: { kind: 'arrow', from: ['b', 'auto'], to: ['a', 'auto'], text: 'Send the response and retry after a temporary failure' },
      },
      order: ['a', 'b', 'e', 'r'],
    },
  };
  document.pageOrder = ['main'];
  return document;
}

function chainDiagram(length) {
  const document = checkoutDiagram();
  const page = document.pages.p1;
  page.objects = {};
  page.order = [];
  for (let i = 0; i < length; i++) {
    const node = `n${i}`;
    page.objects[node] = { kind: 'rect', box: [i % 100 * 100, Math.floor(i / 100) * 100, 60, 40] };
    page.order.push(node);
    if (i > 0) {
      const edge = `e${i}`;
      page.objects[edge] = { kind: 'arrow', from: [`n${i - 1}`, 'east'], to: [node, 'west'] };
      page.order.push(edge);
    }
  }
  return document;
}

// A version 2 drawing that uses every kind, style field, endpoint form, nesting level and metadata
// slot, so codec and model tests can round-trip the whole contract from one fixture.
function drawingDiagram() {
  return {
    version: 2,
    id: 'drawing',
    title: 'Every feature',
    description: 'Exercises every version 2 field.',
    tickets: ['AO-002', 'AO-117'],
    pages: {
      main: {
        name: 'Main',
        description: 'First page',
        objects: {
          frame: { kind: 'group', members: ['inner', 'note'], name: 'Frame', locked: true },
          inner: { kind: 'group', members: ['a', 'b'] },
          a: {
            kind: 'rect', text: 'Checkout', box: [0, 0, 140, 60],
            style: { fill: '#e7f5ff', stroke: '#1971c2', strokeWidth: 2, cornerRadius: 8, shadow: true, roughness: 1 },
          },
          b: {
            kind: 'shape', shape: 'flowchart.decision', text: 'Paid?', box: [260, -20.5, 120, 100], rotation: 15.25,
            style: {
              fontFamily: 'serif', fontWeight: 'bold', fontStyle: 'italic', textAlign: 'left', verticalAlign: 'top',
              textColor: '#212529', fontSize: 14.5, opacity: 0.75, dash: 'dashed',
            },
          },
          c: { kind: 'ellipse', box: [0, 200, 80, 80], extensions: { 'app.ledgerboard.layers': 'notes' } },
          d: { kind: 'diamond', box: [200, 200, 60, 60], locked: true, extensions: { 'com.example.tool': { weight: 2 } } },
          r: {
            kind: 'roundedRect', box: [400, 200, 100, 50], name: 'Round', description: 'Rounded box',
            extensions: { 'app.ledgerboard.layers': 'notes', 'com.example.tool': { tags: ['x', 'y'] } },
          },
          note: { kind: 'text', text: 'Sign in', box: [40, 120, 240, 36], rotation: 0, style: { fontSize: 24 } },
          e1: {
            kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'send',
            style: { arrowStart: 'circleOpen', arrowEnd: 'crowFoot', routing: 'elbow', labelPosition: 0.25 },
          },
          e2: { kind: 'arrow', from: ['a', [0.5, 1]], to: ['c', 'auto'], bends: [[40, 150]], style: { arrowhead: 'none' } },
          e3: { kind: 'line', from: ['b', 'yes'], to: [500.5, -40], bends: [], style: { routing: 'curve', stroke: 'none' } },
          e4: { kind: 'line', from: ['c', 'center'], to: ['d', 'north'], extensions: {} },
          e5: { kind: 'arrow', from: ['d', 'south'], to: ['r', [0, 0.125]] },
          pen: {
            kind: 'ink', chunks: [[[1200, 3400], [1212, 3396], [1215.5, 3401.25]], [[-10, -10]]],
            style: { stroke: '#e03131', strokeWidth: 3 },
          },
        },
        order: ['frame', 'inner', 'a', 'b', 'c', 'd', 'r', 'note', 'e1', 'e2', 'e3', 'e4', 'e5', 'pen'],
        extensions: {
          'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'notes', name: 'Notes', locked: true }],
        },
      },
      second: { name: 'Second', objects: {}, order: [], extensions: { 'com.example.tool': { pinned: true } } },
    },
    pageOrder: ['main', 'second'],
    extensions: { 'com.example.tool': { revision: 3 } },
  };
}

// A deterministic version 2 drawing of `count` labelled shapes, one connector per shape after the first,
// and optional ink strokes of `inkPoints` points each.
function largeDrawing(count, { inkStrokes = 0, inkPoints = 0 } = {}) {
  if (!Number.isSafeInteger(count) || count < 1 || count + Math.max(0, count - 1) + inkStrokes > 10000
    || (inkStrokes > 0 && !(inkPoints >= 1)) || inkStrokes * inkPoints > 250000) {
    throw new Error(`largeDrawing cannot build ${count} shapes and ${inkStrokes} ink strokes within the drawing limits`);
  }
  const objects = {};
  const order = [];
  for (let i = 0; i < count; i++) {
    const id = `n${i}`;
    objects[id] = { kind: i % 4 === 0 ? 'roundedRect' : 'rect', text: `Step ${i}`, box: [i % 100 * 180, Math.floor(i / 100) * 120, 140, 60] };
    if (i % 3 === 0) objects[id].style = { fill: '#e7f5ff', stroke: '#1971c2' };
    order.push(id);
    if (i > 0) {
      objects[`e${i}`] = { kind: 'arrow', from: [`n${i - 1}`, 'east'], to: [id, 'west'] };
      order.push(`e${i}`);
    }
  }
  for (let s = 0; s < inkStrokes; s++) {
    const points = [];
    for (let p = 0; p < inkPoints; p++) points.push([s * 10 + p, 5000 + (p * 7 % 23)]);
    const chunks = [];
    for (let i = 0; i < points.length; i += 256) chunks.push(points.slice(i, i + 256));
    objects[`ink${s}`] = { kind: 'ink', chunks, style: { stroke: '#e03131', strokeWidth: 2 } };
    order.push(`ink${s}`);
  }
  return {
    version: 2, id: 'large', title: 'Large drawing', tickets: [],
    pages: { p1: { name: 'Page 1', objects, order } }, pageOrder: ['p1'],
  };
}

function containerDiagram() {
  return {
    version: 2, id: 'containers', title: 'Containers', tickets: [],
    pages: {
      p1: {
        name: 'Page 1',
        objects: {
          outer: { kind: 'group', name: 'Zone', members: ['frame', 'a', 'b'], extensions: {
            'app.ledgerboard.container': { frame: 'frame', fit: true, pad: 24 },
          } },
          frame: { kind: 'shape', shape: 'basic.frame', text: 'Zone', box: [0, 0, 400, 300], style: { fill: 'none' } },
          a: { kind: 'rect', text: 'Alpha', box: [50, 80, 80, 60] },
          b: { kind: 'rect', text: 'Beta', box: [220, 160, 80, 60] },
          c: { kind: 'rect', text: 'Outside', box: [600, 100, 80, 60] },
          e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], style: { routing: 'elbow' } },
        },
        order: ['frame', 'a', 'b', 'c', 'e', 'outer'],
      },
    },
    pageOrder: ['p1'],
  };
}

function containerMemberDiagram(count) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 9000) throw new Error(`containerMemberDiagram cannot build ${count} members`);
  const objects = {};
  const order = ['frame'];
  const columns = Math.min(count, 50);
  const rows = Math.ceil(count / 50);
  objects.frame = { kind: 'shape', shape: 'basic.frame', box: [-24, -56, (columns - 1) * 100 + 108, (rows - 1) * 100 + 120] };
  for (let index = 0; index < count; index++) {
    const id = `n${index}`;
    objects[id] = { kind: 'rect', box: [(index % 50) * 100, Math.floor(index / 50) * 100, 60, 40] };
    order.push(id);
  }
  objects.zone = { kind: 'group', members: [...order], extensions: { 'app.ledgerboard.container': { frame: 'frame', fit: true, pad: 24 } } };
  order.push('zone');
  return { version: 2, id: 'container-scale', title: 'Container scale', tickets: [],
    pages: { p1: { name: 'Page 1', objects, order } }, pageOrder: ['p1'] };
}

module.exports = { checkoutDiagram, shapePackFixture, queueOperations, crossingDiagram, mailDragDiagram, chainDiagram, drawingDiagram, largeDrawing, containerDiagram, containerMemberDiagram };
