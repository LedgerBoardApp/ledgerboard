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

export const idPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ports = new Set(['north', 'east', 'south', 'west', 'center']);
export const shapes = Object.freeze(['rect', 'roundedRect', 'ellipse', 'diamond', 'text']);
const common = ['kind', 'text', 'name', 'description', 'style', 'extensions'];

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
    && Number(value.toFixed(2)) === value, `${path}: expected bounded units in increments of 0.01`);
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
  const namespace = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
  for (const key of Object.keys(value.extensions)) {
    requireDiagram(namespace.test(key), `${path}.extensions: invalid namespace ${key}`);
  }
  extensionValue(value.extensions, `${path}.extensions`, depth, budget);
}

function validateStyle(style, path) {
  fields(style, ['fill', 'stroke', 'strokeWidth', 'opacity', 'dash', 'fontSize', 'arrowhead'], path);
  for (const key of ['fill', 'stroke']) {
    if (has(style, key)) {
      requireDiagram(typeof style[key] === 'string' && /^(?:none|#[0-9a-fA-F]{6})$/.test(style[key]),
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

function validatePage(page, path, budget) {
  fields(page, ['name', 'description', 'objects', 'order', 'extensions'], path);
  text(page.name, `${path}.name`);
  metadata(page, path, 4, budget);
  const ids = records(page.objects, `${path}.objects`);
  budget.objects += ids.length;
  requireDiagram(budget.objects <= limits.objects, `${path}: too many objects`);
  validateOrder(page.order, ids, `${path}.order`);
  const groups = new Map();
  const arrows = new Map();
  const parented = new Set();
  for (const id of ids) {
    const object = page.objects[id];
    const at = `${path}.objects.${id}`;
    const kind = object?.kind;
    if (shapes.includes(kind)) {
      fields(object, [...common, 'box'], at);
      tuple(object.box, 4, `${at}.box`);
      for (let i = 0; i < 4; i++) units(object.box[i], `${at}.box`);
      requireDiagram(object.box[2] > 0 && object.box[3] > 0, `${at}.box: width and height must be positive`);
      units(Number((object.box[0] + object.box[2]).toFixed(2)), `${at}.box right`);
      units(Number((object.box[1] + object.box[3]).toFixed(2)), `${at}.box bottom`);
    } else if (kind === 'arrow' || kind === 'line') {
      fields(object, [...common, 'from', 'to', 'bends'], at);
      for (const key of ['from', 'to']) {
        tuple(object[key], 2, `${at}.${key}`);
        const [target, port] = object[key];
        if (typeof target === 'string') {
          requireDiagram(has(page.objects, target) && shapes.includes(page.objects[target]?.kind),
            `${at}.${key}: dangling or non-node endpoint`);
          requireDiagram(ports.has(port), `${at}.${key}: unknown port`);
        } else {
          point(object[key], `${at}.${key}`);
        }
      }
      const [from] = object.from;
      const [to] = object.to;
      if (kind === 'arrow' && typeof from === 'string' && typeof to === 'string') {
        if (!arrows.has(from)) arrows.set(from, []);
        arrows.get(from).push(to);
      }
      if (has(object, 'bends')) {
        requireDiagram(Array.isArray(object.bends) && object.bends.length <= limits.chunk, `${at}.bends: invalid length`);
        for (const bend of object.bends) point(bend, `${at}.bends`);
        budget.points += object.bends.length;
      }
    } else if (kind === 'ink') {
      fields(object, [...common, 'chunks'], at);
      requireDiagram(Array.isArray(object.chunks) && object.chunks.length > 0
        && object.chunks.length <= limits.points, `${at}.chunks: invalid length`);
      for (const chunk of object.chunks) {
        requireDiagram(Array.isArray(chunk) && chunk.length > 0 && chunk.length <= limits.chunk, `${at}: invalid ink chunk`);
        budget.points += chunk.length;
        requireDiagram(budget.points <= limits.points, `${at}: too many points`);
        for (const entry of chunk) point(entry, `${at}.chunks`);
      }
    } else if (kind === 'group') {
      fields(object, [...common, 'members'], at);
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
    metadata(object, at, 6, budget);
    if (has(object, 'style')) validateStyle(object.style, `${at}.style`);
    requireDiagram(budget.points <= limits.points, `${at}: too many points`);
  }
  validateAcyclic(groups, `${path} groups`);
  validateAcyclic(arrows, `${path} connections`);
}

function validateDocument(document) {
  fields(document, ['version', 'id', 'title', 'description', 'tickets', 'pages', 'pageOrder', 'extensions'], 'diagram');
  requireDiagram(document.version === 1, 'Unsupported diagram version');
  requireDiagram(typeof document.id === 'string' && idPattern.test(document.id), 'diagram.id: invalid ID');
  text(document.title, 'diagram.title');
  const budget = { objects: 0, points: 0, extensionUnits: 0 };
  metadata(document, 'diagram', 2, budget);
  uniqueList(document.tickets, 500, 'diagram.tickets');
  for (const ticket of document.tickets) {
    requireDiagram(typeof ticket === 'string' && ticket.length <= limits.text && /^AO-[0-9]{3,}$/.test(ticket),
      'diagram.tickets: invalid ticket ID');
  }
  const ids = records(document.pages, 'diagram.pages');
  requireDiagram(ids.length > 0 && ids.length <= limits.pages, 'diagram.pages: invalid page count');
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

export function writeDiagram(document) {
  const ids = validateDocument(document);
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
  return value;
}

export function readDiagram(source) {
  const document = readDiagramJson(source);
  requireDiagram(isRecord(document) && Number.isSafeInteger(document.version) && document.version > 0,
    'Invalid diagram version');
  if (document.version !== 1) return { kind: 'unsupported', version: document.version, source };
  writeDiagram(document);
  return { kind: 'editable', document };
}
