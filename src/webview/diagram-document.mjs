export const limits = Object.freeze({
  bytes: 4 * 1024 * 1024,
  pages: 16,
  objects: 5000,
  points: 100000,
  chunk: 256,
  text: 4096,
  coordinate: 100000,
  depth: 32,
  operations: 500,
});

export const limitsV2 = Object.freeze({
  bytes: 4 * 1024 * 1024,
  pages: 32,
  objects: 10000,
  points: 250000,
  chunk: 256,
  text: 4096,
  coordinate: 100000,
  depth: 32,
  // One undo step can move, paste or delete a large selection.
  operations: 20000,
});

export const idPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const portAliases = Object.freeze({ north: 'n', east: 'e', south: 's', west: 'w', center: 'c', auto: 'a' });
const ports = new Set(Object.keys(portAliases).filter(name => name !== 'auto'));
export const standardPortsV2 = Object.freeze(Object.keys(portAliases));
export const shapes = Object.freeze(['rect', 'roundedRect', 'ellipse', 'diamond', 'text']);
export const classicShapes = Object.freeze(shapes.filter(name => name !== 'text'));
export const nodeKinds = Object.freeze([...shapes, 'shape']);
const common = ['kind', 'text', 'name', 'description', 'style', 'extensions'];
const portsV2 = new Set(standardPortsV2);
export const packShapePattern = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
export const packPortPattern = /^[a-z][a-z0-9]{0,15}$/;
// Single letters are the compact .ledgerdraw spelling of the standard ports, so pack ports cannot use them.
export const reservedPorts = Object.freeze(Object.values(portAliases));
const reservedPortSet = new Set(reservedPorts);
export const ticketLimit = 500;
export const rotationLimit = 360;
export const unitPrecision = 2;
export const anchorPrecision = 3;
export const endpointPattern = /^([^:]+):(.+)$/;
export const anchorPattern = /^@(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/;
const heads = ['none', 'arrow', 'triangle', 'triangleOpen', 'diamond', 'diamondOpen', 'circle', 'circleOpen', 'bar', 'crowFoot'];
export const styleChoices = Object.freeze({
  dash: ['solid', 'dashed', 'dotted'],
  arrowhead: ['none', 'end'],
  fontFamily: ['sans', 'serif', 'mono', 'hand'],
  fontWeight: ['normal', 'bold'],
  fontStyle: ['normal', 'italic'],
  textAlign: ['left', 'center', 'right'],
  verticalAlign: ['top', 'middle', 'bottom'],
  arrowStart: heads,
  arrowEnd: heads,
  routing: ['straight', 'elbow', 'curve'],
  roughness: [0, 1, 2],
  shadow: [true, false],
});
export const styleRanges = Object.freeze([['strokeWidth', 0, 100], ['opacity', 0, 1], ['fontSize', 1, 200],
  ['cornerRadius', 0, 500], ['labelPosition', 0, 1]].map(Object.freeze));
const styleKeysV2 = ['fill', 'stroke', 'textColor', ...styleRanges.map(([key]) => key), ...Object.keys(styleChoices)];
export const styleOptionKeys = Object.freeze({
  fill: 'f', stroke: 's', strokeWidth: 'w', opacity: 'o', dash: 'da', fontSize: 'fs', fontFamily: 'ff',
  fontWeight: 'fw', fontStyle: 'fi', textAlign: 'ta', verticalAlign: 'va', textColor: 'tc', cornerRadius: 'cr',
  shadow: 'sh', roughness: 'ro', arrowhead: 'ah', arrowStart: 'as', arrowEnd: 'ae', routing: 'rt', labelPosition: 'lp',
});
export const namespacePattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
export const ticketPattern = /^AO-[0-9]{3,}$/;
export const colorPattern = /^#[0-9a-fA-F]{6}$/;
export const optionalColorPattern = /^(?:none|#[0-9a-fA-F]{6})$/;
export const containerExtension = 'app.ledgerboard.container';
export const containerPaddingLimit = 500;

export function requireDiagram(condition, message) {
  if (!condition) throw new Error(message);
}

export function has(record, key) {
  return Object.hasOwn(record, key);
}

function isRecord(value) {
  return value !== null && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

export function fields(value, allowed, path) {
  requireDiagram(isRecord(value), `${path}: expected an object`);
  for (const key of Object.keys(value)) {
    requireDiagram(allowed.includes(key), `${path}: unknown field ${key}`);
  }
}

function text(value, path, max = limits.text) {
  requireDiagram(typeof value === 'string' && value.length <= max, `${path}: invalid text`);
}

function tuple(value, length, path) {
  requireDiagram(Array.isArray(value) && value.length === length, `${path}: expected ${length} entries`);
}

function units(value, path) {
  requireDiagram(Number.isFinite(value) && Math.abs(value) <= limits.coordinate
    && Number(value.toFixed(unitPrecision)) === value, `${path}: expected bounded units in increments of 0.01`);
}

function point(value, path) {
  tuple(value, 2, path);
  units(value[0], path);
  units(value[1], path);
}

function extensionBudget(budget, length) {
  budget.extensionUnits += length;
  requireDiagram(budget.extensionUnits <= limits.bytes, 'Canonical diagram exceeds byte limit');
}

function extensionValue(value, path, depth, budget) {
  extensionBudget(budget, typeof value === 'string' ? value.length + 2 : 1);
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
  requireDiagram(depth <= limits.depth, `${path}: JSON nesting limit exceeded`);
  requireDiagram(Array.isArray(value) || isRecord(value), `${path}: expected JSON data`);
  if (Array.isArray(value)) {
    for (const entry of value) extensionValue(entry, path, depth + 1, budget);
  } else {
    for (const key of Object.keys(value)) {
      extensionBudget(budget, key.length + 3);
      extensionValue(value[key], path, depth + 1, budget);
    }
  }
}

function metadata(value, path, depth, budget) {
  for (const key of ['title', 'name', 'text', 'description']) {
    if (has(value, key)) text(value[key], `${path}.${key}`);
  }
  if (!has(value, 'extensions')) return;
  requireDiagram(isRecord(value.extensions), `${path}.extensions: expected an object`);
  for (const key of Object.keys(value.extensions)) {
    requireDiagram(namespacePattern.test(key), `${path}.extensions: invalid namespace ${key}`);
  }
  extensionValue(value.extensions, `${path}.extensions`, depth, budget);
}

function validateStyle(style, path) {
  fields(style, ['fill', 'stroke', 'strokeWidth', 'opacity', 'dash', 'fontSize', 'arrowhead'], path);
  for (const key of ['fill', 'stroke']) {
    if (has(style, key)) {
      requireDiagram(typeof style[key] === 'string' && optionalColorPattern.test(style[key]),
        `${path}.${key}: expected a six-digit hex color or none`);
    }
  }
  for (const [key, min, max] of [['strokeWidth', 0, 100], ['opacity', 0, 1], ['fontSize', 1, 200]]) {
    if (has(style, key)) {
      units(style[key], `${path}.${key}`);
      requireDiagram(style[key] >= min && style[key] <= max, `${path}.${key}: outside allowed range`);
    }
    if (has(style, 'dash')) requireDiagram(['solid', 'dashed', 'dotted'].includes(style.dash), `${path}.dash: unknown dash`);
    if (has(style, 'arrowhead')) requireDiagram(['none', 'end'].includes(style.arrowhead), `${path}.arrowhead: unknown arrowhead`);
  }
}

function validateStyleV2(style, path) {
  fields(style, styleKeysV2, path);
  for (const key of ['fill', 'stroke', 'textColor']) {
    if (has(style, key)) {
      const color = key === 'textColor' ? colorPattern : optionalColorPattern;
      requireDiagram(typeof style[key] === 'string' && color.test(style[key]),
        `${path}.${key}: expected a six-digit hex color${key === 'textColor' ? '' : ' or none'}`);
    }
  }
  for (const [key, min, max] of styleRanges) {
    if (has(style, key)) {
      units(style[key], `${path}.${key}`);
      requireDiagram(style[key] >= min && style[key] <= max, `${path}.${key}: outside allowed range`);
    }
  }
  for (const [key, values] of Object.entries(styleChoices)) {
    if (has(style, key)) requireDiagram(values.includes(style[key]), `${path}.${key}: unknown value`);
  }
}

function records(value, path) {
  requireDiagram(isRecord(value), `${path}: expected an ID map`);
  const ids = Object.keys(value).sort();
  for (const id of ids) requireDiagram(idPattern.test(id), `${path}: invalid ID ${id}`);
  return ids;
}

function uniqueList(list, limit, path) {
  requireDiagram(Array.isArray(list) && list.length <= limit, `${path}: invalid list length`);
  const set = new Set(list);
  requireDiagram(set.size === list.length, `${path}: duplicate entry`);
  return set;
}

function validateOrder(order, ids, path) {
  const set = uniqueList(order, ids.length, path);
  requireDiagram(set.size === ids.length && ids.every(id => set.has(id)),
    `${path}: order must contain each ID exactly once`);
}

function validateAcyclic(edges, path) {
  const incoming = new Map([...edges.keys()].map(id => [id, 0]));
  for (const targets of edges.values()) {
    for (const target of targets) incoming.set(target, (incoming.get(target) ?? 0) + 1);
  }
  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  for (let i = 0; i < ready.length; i++) {
    for (const target of edges.get(ready[i]) ?? []) {
      const count = incoming.get(target) - 1;
      incoming.set(target, count);
      if (count === 0) ready.push(target);
    }
  }
  requireDiagram(ready.length === incoming.size, `${path}: cycle`);
}

function validateContainers(objects, ids, path) {
  const frames = new Set();
  for (const id of ids) {
    const object = objects[id];
    if (!has(object.extensions ?? {}, containerExtension)) continue;
    const at = `${path}.objects.${id}.extensions.${containerExtension}`;
    requireDiagram(object.kind === 'group', `${at}: containers must be groups`);
    const data = object.extensions[containerExtension];
    requireDiagram(isRecord(data), `${at}: expected an object`);
    requireDiagram(typeof data.frame === 'string' && idPattern.test(data.frame), `${at}.frame: invalid ID`);
    requireDiagram(has(objects, data.frame) && (nodeKinds.includes(objects[data.frame]?.kind)), `${at}.frame: expected a node on this page`);
    requireDiagram(object.members.includes(data.frame), `${at}.frame: must be a direct member`);
    requireDiagram(!frames.has(data.frame), `${at}.frame: already used by a container`);
    frames.add(data.frame);
    if (has(data, 'fit')) requireDiagram(typeof data.fit === 'boolean', `${at}.fit: expected a boolean`);
    if (has(data, 'pad')) {
      units(data.pad, `${at}.pad`);
      requireDiagram(data.pad >= 0 && data.pad <= containerPaddingLimit, `${at}.pad: outside allowed range`);
    }
  }
}

function validPort(port, v2) {
  if (!v2) return ports.has(port);
  if (Array.isArray(port)) {
    return port.length === 2 && port.every(value => Number.isFinite(value) && value >= 0 && value <= 1
      && Number(value.toFixed(anchorPrecision)) === value);
  }
  return portsV2.has(port) || (typeof port === 'string' && packPortPattern.test(port) && !reservedPortSet.has(port));
}

function validatePage(page, path, budget) {
  const { v2, bounds } = budget;
  const extra = v2 ? ['locked'] : [];
  const isNode = kind => (v2 ? nodeKinds : shapes).includes(kind);
  fields(page, ['name', 'description', 'objects', 'order', 'extensions'], path);
  text(page.name, `${path}.name`);
  metadata(page, path, 4, budget);
  const ids = records(page.objects, `${path}.objects`);
  budget.objects += ids.length;
  requireDiagram(budget.objects <= bounds.objects, `${path}: too many objects`);
  validateOrder(page.order, ids, `${path}.order`);
  const groups = new Map();
  const arrows = new Map();
  const parented = new Set();
  for (const id of ids) {
    const object = page.objects[id];
    const at = `${path}.objects.${id}`;
    const kind = object?.kind;
    if (isNode(kind)) {
      fields(object, [...common, 'box', ...extra, ...(v2 ? ['rotation'] : []), ...(kind === 'shape' ? ['shape'] : [])], at);
      tuple(object.box, 4, `${at}.box`);
      for (let i = 0; i < 4; i++) units(object.box[i], `${at}.box`);
      requireDiagram(object.box[2] > 0 && object.box[3] > 0, `${at}.box: width and height must be positive`);
      units(Number((object.box[0] + object.box[2]).toFixed(2)), `${at}.box right`);
      units(Number((object.box[1] + object.box[3]).toFixed(2)), `${at}.box bottom`);
      if (kind === 'shape') {
        requireDiagram(typeof object.shape === 'string' && packShapePattern.test(object.shape),
          `${at}.shape: expected a pack.shape reference`);
      }
      if (has(object, 'rotation')) {
        units(object.rotation, `${at}.rotation`);
        requireDiagram(object.rotation >= 0 && object.rotation < rotationLimit, `${at}.rotation: outside allowed range`);
      }
    } else if (kind === 'arrow' || kind === 'line') {
      fields(object, [...common, 'from', 'to', 'bends', ...extra], at);
      for (const key of ['from', 'to']) {
        tuple(object[key], 2, `${at}.${key}`);
        const [target, port] = object[key];
        if (typeof target === 'string') {
          requireDiagram(has(page.objects, target) && isNode(page.objects[target]?.kind),
            `${at}.${key}: dangling or non-node endpoint`);
          requireDiagram(validPort(port, v2), `${at}.${key}: unknown port`);
        } else {
          point(object[key], `${at}.${key}`);
        }
      }
      const [from] = object.from;
      const [to] = object.to;
      // Version 1 arrows form a directed acyclic graph; version 2 allows loops such as a retry path.
      if (!v2 && kind === 'arrow' && typeof from === 'string' && typeof to === 'string') {
        if (!arrows.has(from)) arrows.set(from, []);
        arrows.get(from).push(to);
      }
      if (has(object, 'bends')) {
        requireDiagram(Array.isArray(object.bends) && object.bends.length <= limits.chunk, `${at}.bends: invalid length`);
        for (const bend of object.bends) point(bend, `${at}.bends`);
        budget.points += object.bends.length;
      }
    } else if (kind === 'ink') {
      fields(object, [...common, 'chunks', ...extra], at);
      requireDiagram(Array.isArray(object.chunks) && object.chunks.length > 0
        && object.chunks.length <= bounds.points, `${at}.chunks: invalid length`);
      for (const chunk of object.chunks) {
        requireDiagram(Array.isArray(chunk) && chunk.length > 0 && chunk.length <= limits.chunk, `${at}: invalid ink chunk`);
        budget.points += chunk.length;
        requireDiagram(budget.points <= bounds.points, `${at}: too many points`);
        for (const entry of chunk) point(entry, `${at}.chunks`);
      }
    } else if (kind === 'group') {
      fields(object, [...common, 'members', ...extra], at);
      uniqueList(object.members, ids.length, `${at}.members`);
      for (const member of object.members) {
        requireDiagram(typeof member === 'string' && has(page.objects, member), `${at}: dangling group member`);
        requireDiagram(!parented.has(member), `${at}: ${member} already belongs to a group`);
        parented.add(member);
      }
      groups.set(id, object.members);
    } else {
      throw new Error(`${at}: unsupported object kind`);
    }
    if (has(object, 'locked')) requireDiagram(object.locked === true, `${at}.locked: expected true`);
    metadata(object, at, 6, budget);
    if (has(object, 'style')) (v2 ? validateStyleV2 : validateStyle)(object.style, `${at}.style`);
    requireDiagram(budget.points <= bounds.points, `${at}: too many points`);
  }
  validateAcyclic(groups, `${path} groups`);
  validateAcyclic(arrows, `${path} connections`);
  validateContainers(page.objects, ids, path);
}

/** Validates a version 1 or version 2 document and returns its sorted page IDs. */
export function validateDiagram(document) {
  fields(document, ['version', 'id', 'title', 'description', 'tickets', 'pages', 'pageOrder', 'extensions'], 'diagram');
  requireDiagram(document.version === 1 || document.version === 2, 'Unsupported diagram version');
  const v2 = document.version === 2;
  const bounds = v2 ? limitsV2 : limits;
  requireDiagram(typeof document.id === 'string' && idPattern.test(document.id), 'diagram.id: invalid ID');
  text(document.title, 'diagram.title');
  const budget = { objects: 0, points: 0, extensionUnits: 0, v2, bounds };
  // A .ledgerdraw header nests its extensions one level deeper than version 1 JSON does.
  metadata(document, 'diagram', v2 ? 3 : 2, budget);
  uniqueList(document.tickets, ticketLimit, 'diagram.tickets');
  for (const ticket of document.tickets) {
    requireDiagram(typeof ticket === 'string' && ticket.length <= limits.text && ticketPattern.test(ticket),
      'diagram.tickets: invalid ticket ID');
  }
  const ids = records(document.pages, 'diagram.pages');
  requireDiagram(ids.length > 0 && ids.length <= bounds.pages, 'diagram.pages: invalid page count');
  validateOrder(document.pageOrder, ids, 'diagram.pageOrder');
  for (const id of ids) validatePage(document.pages[id], `pages.${id}`, budget);
  return ids;
}

export function compact(value) {
  if (Array.isArray(value)) return `[${value.map(compact).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${compact(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function multiline(entries, indent, open, close) {
  return entries.length ? `${open}\n${entries.map(entry => `${indent}  ${entry}`).join(',\n')}\n${indent}${close}` : open + close;
}

function entries(record, keys) {
  return keys.filter(key => has(record, key)).map(key => `"${key}": ${compact(record[key])}`);
}

/** Writes the canonical version 1 JSON bytes. Version 2 documents use encodeDiagram. */
export function writeDiagramJson(document) {
  const ids = validateDiagram(document);
  requireDiagram(document.version === 1, 'Unsupported diagram version');
  const pages = ids.map(id => {
    const page = document.pages[id];
    const objects = Object.keys(page.objects).sort().map(key => `"${key}": ${compact(page.objects[key])}`);
    return `"${id}": ${multiline([
      ...entries(page, ['name', 'description']),
      `"objects": ${multiline(objects, '      ', '{', '}')}`,
      `"order": ${multiline(page.order.map(id => JSON.stringify(id)), '      ', '[', ']')}`,
      ...entries(page, ['extensions']),
    ], '    ', '{', '}')}`;
  });
  const result = multiline([
    ...entries(document, ['version', 'id', 'title', 'description', 'tickets']),
    `"pages": ${multiline(pages, '  ', '{', '}')}`,
    `"pageOrder": ${multiline(document.pageOrder.map(id => JSON.stringify(id)), '  ', '[', ']')}`,
    ...entries(document, ['extensions']),
  ], '', '{', '}') + '\n';
  requireDiagram(new TextEncoder().encode(result).length <= limits.bytes, 'Canonical diagram exceeds byte limit');
  return result;
}

export function readDiagramJson(source) {
  requireDiagram(typeof source === 'string' && source.length <= limits.bytes
    && new TextEncoder().encode(source).length <= limits.bytes, 'Diagram JSON exceeds byte limit or is not text');
  const value = JSON.parse(source);
  scanJsonKeys(source);
  return value;
}

/** Rejects duplicate object keys and nesting deeper than the limit in text that JSON.parse accepted. */
export function scanJsonKeys(source) {
  // JSON.parse checks grammar, but discards earlier duplicate keys.
  const stack = [];
  for (let i = 0; i < source.length; i++) {
    const token = source[i];
    if (token === '{' || token === '[') {
      requireDiagram(stack.length < limits.depth, 'JSON nesting limit exceeded');
      stack.push(token === '{' ? new Set() : null);
    } else if (token === '}' || token === ']') {
      stack.pop();
    } else if (token === '"') {
      const start = i++;
      while (source[i] !== '"') i += source[i] === '\\' ? 2 : 1;
      let next = i + 1;
      while (' \r\n\t'.includes(source[next] ?? ':')) next++;
      if (source[next] === ':') {
        const key = JSON.parse(source.slice(start, i + 1));
        const keys = stack.at(-1);
        requireDiagram(!keys.has(key), `Duplicate JSON key: ${key}`);
        keys.add(key);
      }
    }
  }
}
