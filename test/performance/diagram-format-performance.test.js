const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const zlib = require('node:zlib');
const { largeDrawing } = require('../fixtures/diagram-fixtures.js');

const codec = import('../../src/webview/diagram-codec.mjs');
const bytes = (text) => Buffer.byteLength(text, 'utf8');
const deflated = (text) => zlib.deflateRawSync(Buffer.from(text, 'utf8'), { level: 9 }).length;

// Budgets are many times the measured cost so slow CI machines stay green; the diagnostics show real timings.
function fastest(run, repeat = 3) {
  let best = Infinity;
  let result;
  for (let index = 0; index < repeat; index++) {
    const start = performance.now();
    result = run();
    best = Math.min(best, performance.now() - start);
  }
  return { result, ms: best };
}

function roundTrip(t, label, drawing, budget) {
  return codec.then(({ decodeDiagram, encodeDiagram }) => {
    const encoded = fastest(() => encodeDiagram(drawing));
    const decoded = fastest(() => decodeDiagram(encoded.result));
    t.diagnostic(`${label}: ${bytes(encoded.result)} bytes, encode ${encoded.ms.toFixed(1)} ms, decode ${decoded.ms.toFixed(1)} ms`);
    assert.equal(encodeDiagram(decoded.result), encoded.result);
    assert.ok(encoded.ms < budget, `${label} encode exceeded ${budget} ms`);
    assert.ok(decoded.ms < budget, `${label} decode exceeded ${budget} ms`);
    return encoded.result;
  });
}

test('5,000 objects with ink encode and decode within budget', async t => {
  const drawing = largeDrawing(2500, { inkStrokes: 1, inkPoints: 2000 });
  assert.equal(drawing.pages.p1.order.length, 5000);
  await roundTrip(t, '5,000 objects', drawing, 1500);
});

test('10,000 objects, the per-drawing limit, encode and decode within budget and list in constant time', async t => {
  const { peekHeader } = await codec;
  const drawing = largeDrawing(5000, { inkStrokes: 1, inkPoints: 2000 });
  assert.equal(drawing.pages.p1.order.length, 10000);
  const text = await roundTrip(t, '10,000 objects', drawing, 3000);
  const peeked = fastest(() => peekHeader(text), 5);
  t.diagnostic(`header peek on ${bytes(text)} bytes: ${peeked.ms.toFixed(3)} ms`);
  assert.deepEqual(peeked.result, { id: 'large', title: 'Large drawing', tickets: [], version: 2 });
  assert.ok(peeked.ms < 50, 'Reading the header must not parse the drawing body');
});

test('250,000 ink points, the per-drawing limit, encode and decode within budget', async t => {
  const drawing = largeDrawing(1, { inkStrokes: 10, inkPoints: 25000 });
  await roundTrip(t, '250,000 ink points', drawing, 3000);
});

test('one transaction rewrites every object of a 10,000-object drawing within budget', async t => {
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const drawing = largeDrawing(5000);
  const { objects, order } = drawing.pages.p1;
  // Shapes move down. Bound connectors follow their ends unchanged, but are rewritten too so that the
  // transaction holds one operation per object.
  const operations = order.map((id) => {
    const object = structuredClone(objects[id]);
    if (object.box) object.box[1] += 40;
    return { op: 'putObject', page: 'p1', id, object };
  });
  assert.equal(operations.length, 9999);
  const move = fastest(() => applyTransaction(drawing, operations));
  t.diagnostic(`rewriting 9,999 objects in one transaction: ${move.ms.toFixed(1)} ms`);
  assert.equal(move.result.inverse.length, 9999);
  assert.deepEqual(move.result.document.pages.p1.objects.n4999.box, [17820, 5920, 140, 60]);
  assert.ok(move.ms < 5000, 'A large move must commit as one transaction within budget');
});

// A deterministic pen stroke: a pseudo-random walk whose points are rounded to `grid` units.
function penStroke(points, grid) {
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const stroke = [];
  let x = 1200;
  let y = 3400;
  for (let index = 0; index < points; index++) {
    x += (next() * 8 - 2) / 1.37;
    y += (next() * 6 - 3) / 1.37;
    stroke.push([Math.round(x / grid) * grid, Math.round(y / grid) * grid].map((value) => Number(value.toFixed(2))));
  }
  return stroke;
}

test('ink deltas are smaller than coordinate pairs at every pen precision', async t => {
  const { encodeDiagram } = await codec;
  for (const grid of [1, 0.1, 0.01]) {
    const drawing = largeDrawing(1);
    const stroke = penStroke(2000, grid);
    const chunks = Array.from({ length: Math.ceil(stroke.length / 256) }, (_, index) => stroke.slice(index * 256, index * 256 + 256));
    drawing.pages.p1.objects.pen = { kind: 'ink', chunks };
    drawing.pages.p1.order.push('pen');
    const ink = encodeDiagram(drawing).split('\n').find((line) => line.startsWith('["i",'));
    const pairs = JSON.stringify(chunks);
    // The alternative this format did not adopt: deltas written as whole hundredths of a unit.
    const hundredths = JSON.stringify(chunks.map((chunk) => chunk.flatMap(([px, py], index) => (index
      ? [Math.round(px * 100) - Math.round(chunk[index - 1][0] * 100), Math.round(py * 100) - Math.round(chunk[index - 1][1] * 100)]
      : [Math.round(px * 100), Math.round(py * 100)]))));
    t.diagnostic(`2,000-point stroke on a ${grid} grid: ${(bytes(ink) / 2000).toFixed(2)} bytes per point as deltas, `
      + `${(bytes(hundredths) / 2000).toFixed(2)} as hundredth deltas, ${(bytes(pairs) / 2000).toFixed(2)} as coordinate pairs`);
    assert.ok(bytes(ink) < bytes(pairs) * (grid === 1 ? 0.5 : 0.75));
  }
});

// The comparison files below describe the same 500 shapes and 499 bound connectors as largeDrawing(500).
// They are synthetic: each is built only from fields that the other tool's published schema writes for every
// element, with deterministic values standing in for random seeds and timestamps, and every file is minified.
// Labels and connector bindings are included because they carry the same information as the .ledgerdraw file.

function connectorGeometry(objects, object) {
  const [ax, ay, aw, ah] = objects[object.from[0]].box;
  const [bx, by, , bh] = objects[object.to[0]].box;
  const x = ax + aw;
  const y = ay + ah / 2;
  return { x, y, dx: bx - x, dy: by + bh / 2 - y };
}

// Excalidraw element fields from its published element type; a label is stored on the shape element itself
// rather than as the separate bound text element Excalidraw writes, which favours Excalidraw.
function excalidrawFile({ objects, order }) {
  const elements = order.map((id, index) => {
    const object = objects[id];
    const element = {
      id, type: object.box ? 'rectangle' : 'arrow', x: 0, y: 0, width: 0, height: 0, angle: 0,
      strokeColor: object.style?.stroke ?? '#1e1e1e', backgroundColor: object.style?.fill ?? 'transparent',
      fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null,
      roundness: object.kind === 'roundedRect' ? { type: 3 } : null, seed: (index * 2654435761) % 2147483647, version: 1,
      versionNonce: (index * 40503 + 12345) % 2147483647, isDeleted: false, boundElements: null,
      updated: 1700000000000 + index, link: null, locked: false,
    };
    if (object.box) {
      const [x, y, width, height] = object.box;
      return { ...element, x, y, width, height, text: object.text };
    }
    const { x, y, dx, dy } = connectorGeometry(objects, object);
    return {
      ...element, x, y, width: Math.abs(dx), height: Math.abs(dy), points: [[0, 0], [dx, dy]],
      startBinding: { elementId: object.from[0], focus: 0, gap: 1 }, endBinding: { elementId: object.to[0], focus: 0, gap: 1 },
    };
  });
  return JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://excalidraw.com', elements,
    appState: { gridSize: null, viewBackgroundColor: '#ffffff' }, files: {} });
}

// tldraw store records: one shape record per object plus two binding records per connector.
function tldrawFile({ objects, order }) {
  const records = [];
  order.forEach((id, index) => {
    const object = objects[id];
    const base = { rotation: 0, isLocked: false, opacity: 1, meta: {}, id: `shape:${id}`, parentId: 'page:p1',
      index: `a${index.toString(36)}`, typeName: 'shape' };
    const look = { color: 'black', labelColor: 'black', fill: object.style ? 'solid' : 'none', dash: 'draw', size: 'm',
      font: 'draw', scale: 1 };
    if (object.box) {
      const [x, y, w, h] = object.box;
      records.push({ ...base, x, y, type: 'geo', props: { ...look, w, h, geo: 'rectangle', text: object.text,
        align: 'middle', verticalAlign: 'middle', growY: 0, url: '' } });
      return;
    }
    const { x, y, dx, dy } = connectorGeometry(objects, object);
    records.push({ ...base, x, y, type: 'arrow', props: { ...look, bend: 0, start: { x: 0, y: 0 }, end: { x: dx, y: dy },
      arrowheadStart: 'none', arrowheadEnd: 'arrow', text: '', labelPosition: 0.5 } });
    for (const [terminal, end, anchor] of [['start', object.from, { x: 1, y: 0.5 }], ['end', object.to, { x: 0, y: 0.5 }]]) {
      records.push({ meta: {}, id: `binding:${id}-${terminal}`, type: 'arrow', fromId: `shape:${id}`, toId: `shape:${end[0]}`,
        props: { isPrecise: false, isExact: false, normalizedAnchor: anchor, terminal }, typeName: 'binding' });
    }
  });
  return JSON.stringify({ tldrawFileFormatVersion: 1, schema: { schemaVersion: 2, sequences: {} }, records });
}

// draw.io (mxGraph) cells with the style strings draw.io writes for a default rectangle and connector.
function drawioFile({ objects, order }) {
  const escape = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const cells = order.map((id) => {
    const object = objects[id];
    if (object.box) {
      const [x, y, width, height] = object.box;
      const colors = object.style ? `fillColor=${object.style.fill};strokeColor=${object.style.stroke};` : '';
      return `<mxCell id="${id}" value="${escape(object.text)}" style="rounded=${object.kind === 'roundedRect' ? 1 : 0};`
        + `whiteSpace=wrap;html=1;${colors}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${width}" `
        + `height="${height}" as="geometry"/></mxCell>`;
    }
    return `<mxCell id="${id}" style="edgeStyle=none;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;exitX=1;exitY=0.5;`
      + `exitDx=0;exitDy=0;entryX=0;entryY=0.5;entryDx=0;entryDy=0;" edge="1" parent="1" source="${object.from[0]}" `
      + `target="${object.to[0]}"><mxGeometry relative="1" as="geometry"/></mxCell>`;
  });
  const model = `<mxGraphModel grid="1" gridSize="10"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}`
    + '</root></mxGraphModel>';
  const compressed = zlib.deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64');
  const file = (content) => `<mxfile host="app.diagrams.net"><diagram id="p1" name="Page 1">${content}</diagram></mxfile>`;
  return { plain: file(model), compressed: file(compressed) };
}

test('a 500-shape drawing is at most a quarter of the size of the same Excalidraw scene', async t => {
  const [{ encodeDiagram }, { writeDiagramJson }] = await Promise.all([
    codec, import('../../src/webview/diagram-document.mjs'),
  ]);
  const drawing = largeDrawing(500);
  const page = drawing.pages.p1;
  assert.equal(page.order.length, 999);
  const ours = encodeDiagram(drawing);
  const excalidraw = excalidrawFile(page);
  const tldraw = tldrawFile(page);
  const drawio = drawioFile(page);
  const legacy = writeDiagramJson({ ...drawing, version: 1 });
  const sizes = {
    '.ledgerdraw': ours, '.ledger.json (version 1)': legacy, Excalidraw: excalidraw, tldraw,
    'draw.io XML': drawio.plain, 'draw.io compressed': drawio.compressed,
  };
  for (const [name, text] of Object.entries(sizes)) {
    t.diagnostic(`${name}: ${bytes(text)} bytes, ${deflated(text)} bytes deflated, `
      + `${(bytes(text) / page.order.length).toFixed(1)} bytes per object`);
  }
  t.diagnostic(`.ledgerdraw is ${(100 * bytes(ours) / bytes(excalidraw)).toFixed(1)}% of Excalidraw`);
  assert.ok(bytes(ours) <= bytes(excalidraw) / 4, 'The drawing must be at most 25% of the Excalidraw scene');
  for (const other of [legacy, tldraw, drawio.plain]) assert.ok(bytes(ours) < bytes(other) / 2);
  assert.ok(deflated(ours) < bytes(drawio.compressed), 'Deflated drawing must be smaller than compressed draw.io');
});
