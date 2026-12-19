import { compact, has, idPattern, limits, limitsV2, readDiagramJson, requireDiagram, scanJsonKeys, validateDiagram, writeDiagramJson } from './diagram-document.mjs';

// The .ledgerdraw format: one compact JSON array per line. Line 1 is the header, then each page record
// is followed by its objects in paint order. docs/diagrams/format.md is the full specification.
const magic = 'ledgerdraw';
const layerKey = 'app.ledgerboard.layers';
const classicShapes = new Set(['rect', 'roundedRect', 'ellipse', 'diamond']);
const portLetters = new Map([['north', 'n'], ['east', 'e'], ['south', 's'], ['west', 'w'], ['center', 'c'], ['auto', 'a']]);
const portNames = new Map([...portLetters].map(([name, letter]) => [letter, name]));
const metaOptions = [['text', 't'], ['name', 'n'], ['description', 'd']];
const styleOptions = [['fill', 'f'], ['stroke', 's'], ['strokeWidth', 'w'], ['opacity', 'o'], ['dash', 'da'],
  ['fontSize', 'fs'], ['fontFamily', 'ff'], ['fontWeight', 'fw'], ['fontStyle', 'fi'], ['textAlign', 'ta'],
  ['verticalAlign', 'va'], ['textColor', 'tc'], ['cornerRadius', 'cr'], ['shadow', 'sh'], ['roughness', 'ro'],
  ['arrowhead', 'ah'], ['arrowStart', 'as'], ['arrowEnd', 'ae'], ['routing', 'rt'], ['labelPosition', 'lp']];
const colorFields = new Set(['fill', 'stroke', 'textColor']);
const objectOptionKeys = ['t', 'n', 'd', ...styleOptions.map(([, key]) => key), 'lk', 'g', 'L', 'x'];
const headerKeys = new Set(['id', 'title', 'tickets', 'd', 'x']);
const pageKeys = new Set(['d', 'L', 'x']);
const objectRecords = new Map([
  ['s', { count: 7, keys: new Set([...objectOptionKeys, 'r']), read: record => box(record, 3, classicShapes.has(record[2])
    ? { kind: record[2] } : { kind: 'shape', shape: record[2] }) }],
  ['t', { count: 6, keys: new Set([...objectOptionKeys, 'r']), read: record => box(record, 2, { kind: 'text' }) }],
  ['a', { count: 4, keys: new Set([...objectOptionKeys, 'b']), read: (record, line) => connector('arrow', record, line) }],
  ['l', { count: 4, keys: new Set([...objectOptionKeys, 'b']), read: (record, line) => connector('line', record, line) }],
  ['i', { count: 3, keys: new Set(objectOptionKeys), read: (record, line) => ({ kind: 'ink', chunks: readInk(record[2], line) }) }],
  ['g', { count: 2, keys: new Set(objectOptionKeys), read: () => ({ kind: 'group', members: [] }) }],
]);

function fail(line, message) {
  throw new Error(`line ${line}: ${message}`);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byteLength(text) {
  return new TextEncoder().encode(text).length;
}

function requireText(source) {
  requireDiagram(typeof source === 'string' && source.length <= limitsV2.bytes && byteLength(source) <= limitsV2.bytes,
    'Drawing exceeds byte limit or is not text');
  // A lone surrogate cannot be stored as UTF-8, so it means the text was decoded from something else.
  requireDiagram(!/\p{Cs}/u.test(source), 'Drawing is not well-formed Unicode text');
  if (source.startsWith('\uFEFF')) fail(1, 'byte order mark is not allowed');
}

function writeExtensions(value, options) {
  if (!has(value, 'extensions')) return;
  const { [layerKey]: layer, ...rest } = value.extensions;
  const layered = has(value.extensions, layerKey);
  if (layered) options.L = layer;
  if (!layered || Object.keys(rest).length) options.x = rest;
}

function readExtensions(options, line) {
  if (!has(options, 'L') && !has(options, 'x')) return undefined;
  if (has(options, 'x')) {
    if (!isObject(options.x)) fail(line, 'option "x" must be a JSON object');
    if (has(options.x, layerKey)) fail(line, `option "x" must not contain ${layerKey}; use option "L"`);
  }
  // Spread defines own properties, so a "__proto__" key stays data and is rejected by validation.
  const extensions = has(options, 'x') ? { ...options.x } : {};
  if (has(options, 'L')) extensions[layerKey] = options.L;
  return extensions;
}

function writeEndpoint([target, port]) {
  if (typeof target !== 'string') return [target, port];
  if (Array.isArray(port)) return `${target}:@${port[0]},${port[1]}`;
  return `${target}:${portLetters.get(port) ?? port}`;
}

function readEndpoint(value, line) {
  if (Array.isArray(value)) {
    if (value.length !== 2 || typeof value[0] !== 'number' || typeof value[1] !== 'number') fail(line, 'invalid endpoint');
    return value;
  }
  const match = typeof value === 'string' ? /^([^:]+):(.+)$/.exec(value) : null;
  if (!match) fail(line, 'invalid endpoint');
  const [, target, port] = match;
  const anchor = /^@(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(port);
  if (anchor) return [target, [Number(anchor[1]), Number(anchor[2])]];
  return [target, portNames.get(port) ?? port];
}

// Ink points sit on the 0.01 grid, so deltas are computed in whole hundredths and stay exact.
function writeInk(chunks) {
  return chunks.map(chunk => {
    const flat = [];
    let previousX = 0;
    let previousY = 0;
    for (const [x, y] of chunk) {
      const hx = Math.round(x * 100);
      const hy = Math.round(y * 100);
      flat.push((hx - previousX) / 100, (hy - previousY) / 100);
      previousX = hx;
      previousY = hy;
    }
    return flat;
  });
}

function hundredths(value, line) {
  if (!Number.isFinite(value) || Math.abs(value) > 2 * limits.coordinate || Number(value.toFixed(2)) !== value) {
    fail(line, 'ink values must be bounded numbers in increments of 0.01');
  }
  return Math.round(value * 100);
}

function readInk(chunks, line) {
  if (!Array.isArray(chunks)) fail(line, 'ink chunks must be an array');
  return chunks.map(flat => {
    if (!Array.isArray(flat) || flat.length === 0 || flat.length % 2 || flat.length > 2 * limitsV2.chunk) {
      fail(line, 'invalid ink chunk');
    }
    const points = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < flat.length; i += 2) {
      x += hundredths(flat[i], line);
      y += hundredths(flat[i + 1], line);
      points.push([x / 100, y / 100]);
    }
    return points;
  });
}

function box(record, start, object) {
  object.box = record.slice(start, start + 4);
  return object;
}

function connector(kind, record, line) {
  return { kind, from: readEndpoint(record[2], line), to: readEndpoint(record[3], line) };
}

function writeObject(id, object, parent) {
  const options = {};
  for (const [field, key] of metaOptions) {
    if (has(object, field)) options[key] = object[field];
  }
  if (has(object, 'style')) {
    for (const [field, key] of styleOptions) {
      if (has(object.style, field)) {
        options[key] = colorFields.has(field) ? object.style[field].toLowerCase() : object.style[field];
      }
    }
  }
  if (has(object, 'rotation')) options.r = object.rotation;
  if (has(object, 'bends')) options.b = object.bends;
  if (has(object, 'locked')) options.lk = object.locked;
  if (parent !== undefined) options.g = parent;
  writeExtensions(object, options);
  const { kind } = object;
  let record;
  if (kind === 'text') record = ['t', id, ...object.box];
  else if (kind === 'arrow' || kind === 'line') record = [kind[0], id, writeEndpoint(object.from), writeEndpoint(object.to)];
  else if (kind === 'ink') record = ['i', id, writeInk(object.chunks)];
  else if (kind === 'group') record = ['g', id];
  else record = ['s', id, kind === 'shape' ? object.shape : kind, ...object.box];
  return line(record, options);
}

function line(record, options) {
  if (Object.keys(options).length) record.push(options);
  return compact(record);
}

/** Writes the canonical .ledgerdraw text of a valid version 2 document. */
export function encodeDiagram(document) {
  validateDiagram(document);
  requireDiagram(document.version === 2, 'encodeDiagram expects a version 2 document');
  const header = { id: document.id, title: document.title };
  if (document.tickets.length) header.tickets = document.tickets;
  if (has(document, 'description')) header.d = document.description;
  if (has(document, 'extensions')) header.x = document.extensions;
  const lines = [compact([magic, 2, header])];
  for (const pageId of document.pageOrder) {
    const page = document.pages[pageId];
    const options = {};
    if (has(page, 'description')) options.d = page.description;
    writeExtensions(page, options);
    lines.push(line(['page', pageId, page.name], options));
    const parents = new Map();
    for (const id of page.order) {
      if (page.objects[id].kind === 'group') {
        for (const member of page.objects[id].members) parents.set(member, id);
      }
    }
    for (const id of page.order) lines.push(writeObject(id, page.objects[id], parents.get(id)));
  }
  const text = `${lines.join('\n')}\n`;
  requireDiagram(byteLength(text) <= limitsV2.bytes, 'Canonical diagram exceeds byte limit');
  return text;
}

function recordOptions(record, count, allowed, at) {
  if (record.length === count) return {};
  if (record.length !== count + 1) fail(at, `expected ${count} or ${count + 1} entries`);
  const options = record[count];
  if (!isObject(options)) fail(at, 'options must be a JSON object');
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail(at, `unknown option ${JSON.stringify(key)}`);
  }
  return options;
}

function readHeader(record) {
  if (record[0] !== magic) fail(1, 'expected the ["ledgerdraw",2,{...}] header');
  if (record[1] !== 2) fail(1, `unsupported version ${JSON.stringify(record[1])}`);
  const options = recordOptions(record, 2, headerKeys, 1);
  const document = { version: 2, id: options.id, title: options.title };
  if (has(options, 'd')) document.description = options.d;
  document.tickets = has(options, 'tickets') ? options.tickets : [];
  document.pages = {};
  document.pageOrder = [];
  if (has(options, 'x')) document.extensions = options.x;
  return document;
}

function readPage(state, record, at) {
  const options = recordOptions(record, 3, pageKeys, at);
  const [, id, name] = record;
  if (typeof id !== 'string' || !idPattern.test(id)) fail(at, 'invalid page ID');
  if (has(state.document.pages, id)) fail(at, `duplicate page ID ${JSON.stringify(id)}`);
  if (state.document.pageOrder.length >= limitsV2.pages) fail(at, 'too many pages');
  const page = { name, objects: {}, order: [] };
  if (has(options, 'd')) page.description = options.d;
  const extensions = readExtensions(options, at);
  if (extensions) page.extensions = extensions;
  state.document.pages[id] = page;
  state.document.pageOrder.push(id);
  state.page = { page, line: at, lines: new Map(), parents: new Map() };
  state.pages.set(id, state.page);
}

function readObject(state, record, at) {
  const reader = objectRecords.get(record[0]);
  if (!reader) fail(at, `unknown record type ${JSON.stringify(record[0])}`);
  if (!state.page) fail(at, 'object record before the first page record');
  const options = recordOptions(record, reader.count, reader.keys, at);
  const id = record[1];
  if (typeof id !== 'string' || !idPattern.test(id)) fail(at, 'invalid object ID');
  const { page, lines, parents } = state.page;
  if (has(page.objects, id)) fail(at, `duplicate object ID ${JSON.stringify(id)}`);
  state.objects += 1;
  if (state.objects > limitsV2.objects) fail(at, 'too many objects');
  const object = reader.read(record, at);
  for (const [field, key] of metaOptions) {
    if (has(options, key)) object[field] = options[key];
  }
  let style;
  for (const [field, key] of styleOptions) {
    if (has(options, key)) {
      const value = options[key];
      (style ??= {})[field] = colorFields.has(field) && typeof value === 'string' ? value.toLowerCase() : value;
    }
  }
  if (style) object.style = style;
  if (has(options, 'r')) object.rotation = options.r;
  if (has(options, 'b')) object.bends = options.b;
  if (has(options, 'lk')) object.locked = options.lk;
  const extensions = readExtensions(options, at);
  if (extensions) object.extensions = extensions;
  if (has(options, 'g')) parents.set(id, options.g);
  page.objects[id] = object;
  page.order.push(id);
  lines.set(id, at);
}

function finishPage({ page, lines, parents }) {
  for (const [id, parent] of parents) {
    if (typeof parent !== 'string' || !has(page.objects, parent) || page.objects[parent].kind !== 'group') {
      fail(lines.get(id), `group ${JSON.stringify(parent)} is not a group on this page`);
    }
  }
  const settled = new Set();
  for (const start of parents.keys()) {
    const path = new Set();
    for (let id = start; id !== undefined && !settled.has(id); id = parents.get(id)) {
      if (path.has(id)) fail(lines.get(id), 'group cycle');
      path.add(id);
    }
    for (const id of path) settled.add(id);
  }
  for (const id of page.order) {
    if (parents.has(id)) page.objects[parents.get(id)].members.push(id);
  }
}

function locate(message, state) {
  const match = /^pages\.([A-Za-z][A-Za-z0-9_-]*)(?:\.objects\.([A-Za-z][A-Za-z0-9_-]*))?/.exec(message);
  const page = match && state.pages.get(match[1]);
  // Anything that is not about a page or its objects is about the header.
  return `line ${page ? (match[2] && page.lines.get(match[2])) || page.line : 1}: ${message}`;
}

/** Reads .ledgerdraw text into a validated version 2 document. Errors name the offending line. */
export function decodeDiagram(source) {
  requireText(source);
  const texts = source.split('\n');
  if (texts.at(-1) === '') texts.pop();
  const state = { document: undefined, page: undefined, pages: new Map(), objects: 0 };
  for (let index = 0; index < texts.length; index++) {
    const at = index + 1;
    const text = texts[index].endsWith('\r') ? texts[index].slice(0, -1) : texts[index];
    if (!text) fail(at, 'empty line');
    let record;
    try {
      record = JSON.parse(text);
      scanJsonKeys(text);
    } catch (error) {
      fail(at, error instanceof SyntaxError ? 'invalid JSON' : error.message);
    }
    if (!Array.isArray(record) || typeof record[0] !== 'string') fail(at, 'expected a JSON array that starts with a record type');
    if (at === 1) state.document = readHeader(record);
    else if (record[0] === magic) fail(at, 'the header must be the first line');
    else if (record[0] === 'page') readPage(state, record, at);
    else readObject(state, record, at);
  }
  if (!state.document) fail(1, 'empty file');
  for (const page of state.pages.values()) finishPage(page);
  try {
    validateDiagram(state.document);
  } catch (error) {
    throw new Error(locate(error.message, state));
  }
  return state.document;
}

/**
 * Reads the header from the first line of a .ledgerdraw text or prefix without parsing the rest.
 * Returns null when the first line is incomplete or is not a valid header.
 */
export function peekHeader(sourcePrefix) {
  if (typeof sourcePrefix !== 'string' || sourcePrefix.startsWith('\uFEFF')) return null;
  const end = sourcePrefix.indexOf('\n');
  const text = end < 0 ? sourcePrefix : sourcePrefix.slice(0, end);
  let header;
  try {
    header = JSON.parse(text);
    scanJsonKeys(text);
  } catch {
    return null;
  }
  if (!Array.isArray(header) || header.length !== 3 || header[0] !== magic
    || !Number.isSafeInteger(header[1]) || header[1] < 2 || !isObject(header[2])) return null;
  const [, version, options] = header;
  if (version === 2 && Object.keys(options).some(key => !headerKeys.has(key))) return null;
  const { id, title, tickets = [] } = options;
  const valid = typeof id === 'string' && idPattern.test(id)
    && typeof title === 'string' && title.length <= limits.text
    && Array.isArray(tickets) && tickets.length <= 500
    && tickets.every(ticket => typeof ticket === 'string' && ticket.length <= limits.text && /^AO-[0-9]{3,}$/.test(ticket));
  return valid ? { id, title, tickets: [...tickets], version } : null;
}

/** Returns a version 2 copy of a valid version 1 document. Every version 1 document is valid version 2. */
export function upgradeDocument(document) {
  validateDiagram(document);
  requireDiagram(document.version === 1, 'upgradeDocument expects a version 1 document');
  return { ...structuredClone(document), version: 2 };
}

function headerVersion(source) {
  const end = source.indexOf('\n');
  try {
    const header = JSON.parse(end < 0 ? source : source.slice(0, end));
    return Array.isArray(header) && header[0] === magic && Number.isSafeInteger(header[1]) ? header[1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a version 1 JSON diagram or a .ledgerdraw drawing. A newer major version is returned
 * unparsed as { kind: 'unsupported' } so it is never rewritten.
 */
export function readDiagram(source) {
  if (typeof source === 'string' && /^\uFEFF?[\t\n\r ]*\[/.test(source)) {
    requireText(source);
    const version = headerVersion(source);
    if (version > 2) return { kind: 'unsupported', version, source };
    return { kind: 'editable', document: decodeDiagram(source) };
  }
  const document = readDiagramJson(source);
  requireDiagram(isObject(document) && Number.isSafeInteger(document.version) && document.version > 0,
    'Invalid diagram version');
  if (document.version !== 1) return { kind: 'unsupported', version: document.version, source };
  writeDiagramJson(document);
  return { kind: 'editable', document };
}

/** Writes canonical bytes: version 1 JSON for version 1 documents and .ledgerdraw text for version 2. */
export function writeDiagram(document) {
  return document?.version === 2 ? encodeDiagram(document) : writeDiagramJson(document);
}
