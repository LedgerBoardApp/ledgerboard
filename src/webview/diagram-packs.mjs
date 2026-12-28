// Shape packs are declarative, JSON-serialisable shape libraries. Geometry is either bounded path
// expressions or an isolated SVG image; neither is executable in the drawing or its exports.
// docs/diagrams/packs.md documents the schema.

export const packLimits = Object.freeze({
  bytes: 4 * 1024 * 1024, shapes: 2048, categories: 32, keywords: 24, label: 80, keyword: 40,
  paths: 16, commands: 160, expression: 160, depth: 12, tokens: 80, params: 8, ports: 32,
  size: 4096, icon: 16384, iconTotal: 1024 * 1024, svgTotal: 8 * 1024 * 1024, svg: 256 * 1024, svgNodes: 8192,
  svgAttributes: 128, svgDepth: 32, svgUse: 20000, outline: 64, cache: 1024, query: 200,
  files: 2048, total: 64 * 1024 * 1024,
});

export const classicShapeRefs = Object.freeze({
  rect: 'basic.rect', roundedRect: 'basic.rounded-rect', ellipse: 'basic.ellipse', diamond: 'basic.diamond',
});

const symbolNamespace = 'app.ledgerboard.symbol';
const legacySymbolPack = 'symbols';
const maxExtent = 200000;
const namePattern = /^[a-z][a-z0-9-]{0,31}$/;
const portPattern = /^[a-z][a-z0-9]{0,15}$/;
const colourPattern = /^#[0-9A-Fa-f]{6}$/;
const iconPattern = /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]*$/;
const reservedNames = new Set(['w', 'h', 'min', 'max', 'clamp']);
const reservedPorts = new Set(['center', 'auto']);
const sides = Object.freeze({ north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] });
const arity = Object.freeze({ M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7, Z: 0 });
const paintRoles = new Set(['fill', 'stroke', 'none']);
const resizePolicies = new Set(['free', 'square', 'aspect']);
const packKeys = new Set(['format', 'id', 'name', 'version', 'license', 'origin', 'description', 'categories', 'shapes', 'iconSet']);
const shapeKeys = new Set(['id', 'name', 'fullName', 'category', 'keywords', 'size', 'resize', 'params', 'geometry', 'ports',
  'textBox', 'outline', 'style', 'legacyKind', 'container', 'labelTitle']);
const pathKeys = new Set(['d', 'icon', 'svg', 'darkSvg', 'tile', 'frame', 'fill', 'stroke', 'strokeWidth', 'opacity', 'round', 'fillRule']);
const boxKeys = ['x', 'y', 'width', 'height'];
const styleKeys = new Set(['fill', 'stroke', 'textColor', 'dash', 'textAlign', 'verticalAlign']);
const dashes = new Set(['solid', 'dashed', 'dotted']);
const functions = new Map([
  ['min', { least: 2, most: 8, apply: values => Math.min(...values) }],
  ['max', { least: 2, most: 8, apply: values => Math.max(...values) }],
  ['clamp', { least: 3, most: 3, apply: ([value, low, high]) => Math.min(Math.max(value, low), high) }],
]);
const defaultTextBox = { x: 'min(8,w/4)', y: 'min(4,h/4)', width: 'w-2*min(8,w/4)', height: 'h-2*min(4,h/4)' };

const packs = new Map();
const shapes = new Map();
const geometryCache = new Map();
const deviceIconPacks = new Map();
const projectIconPacks = new Map();
const iconShapes = new Map();
const svgUrls = new Map();
let registryVersion = 0;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isLabel(value, max = packLimits.label) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max;
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function inRange(value, low, high) {
  return typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
}

function round(value, places = 100) {
  const rounded = Math.round(value * places) / places;
  return rounded === 0 ? 0 : rounded;
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const svgNamespaces = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace', 'http://www.w3.org/2000/xmlns/']);
const svgEntities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const svgName = /^[A-Za-z_][\w.:-]*/;
const svgNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function svgText(value) {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|[A-Za-z_][\w.:-]*);|&/gi, (all, name) => {
    if (name && Object.hasOwn(svgEntities, name)) return svgEntities[name];
    if (name?.startsWith('#')) {
      const hex = name[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
    }
    throw new Error('SVG contains an invalid or unsupported entity');
  });
}

function cssText(value) {
  return svgText(value).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\\([0-9a-f]{1,6})\s?|\\([^\n\r])/gi,
    (_, hex, literal) => hex ? String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(hex, 16))) : literal);
}

function svgReference(value) {
  const clean = cssText(value).trim();
  if (clean.startsWith('#') && /^#[^\s"'()<>]+$/.test(clean)) return;
  if (clean === '' || clean === 'none') return;
  throw new Error('SVG contains an outside reference');
}

function svgStyle(value) {
  const clean = cssText(value);
  if (/@(?:import|font-face)\b|expression\s*\(|(?:javascript|vbscript)\s*:|(?:https?|file|data)\s*:|\/\//i.test(clean)) {
    throw new Error('SVG contains an outside reference or executable style');
  }
  for (const match of clean.matchAll(/url\s*\(\s*([^)]*)\s*\)/gi)) {
    const reference = match[1].trim().replace(/^(['"])(.*)\1$/, '$2');
    svgReference(reference);
  }
}

function svgAttributes(source) {
  const attrs = Object.create(null);
  let position = 0;
  let count = 0;
  while (position < source.length) {
    if (/\s/.test(source[position])) { position++; continue; }
    const name = svgName.exec(source.slice(position))?.[0];
    if (!name) throw new Error('SVG has an invalid attribute');
    position += name.length;
    if (Object.hasOwn(attrs, name)) throw new Error(`SVG repeats attribute "${name}"`);
    if (++count > packLimits.svgAttributes) throw new Error('SVG has too many attributes');
    const assignment = /^\s*=\s*("[^"]*"|'[^']*')/.exec(source.slice(position));
    if (!assignment) throw new Error(`SVG attribute "${name}" needs a quoted value`);
    attrs[name] = assignment[1].slice(1, -1);
    position += assignment[0].length;
  }
  return attrs;
}

function svgDimensions(root) {
  const attrs = root.attrs;
  const dimension = (name, fallback) => {
    if (attrs[name] === undefined) return fallback;
    const value = svgText(attrs[name]).trim();
    const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|pt|pc|%)?$/i.exec(value);
    if (!match) throw new Error(`SVG ${name} is invalid`);
    const unit = match[2]?.toLowerCase();
    const number = Number(match[1]) * ({ in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 }[unit] ?? 1);
    return unit === '%' ? fallback : number;
  };
  if (attrs.viewBox !== undefined) {
    const value = svgText(attrs.viewBox).trim();
    const parts = value.split(/[\s,]+/);
    if (parts.length !== 4 || parts.some(part => !svgNumber.test(part)) || parts.some(part => !Number.isFinite(Number(part)) || Math.abs(Number(part)) > 200000)
      || Number(parts[2]) <= 0 || Number(parts[3]) <= 0) throw new Error('SVG viewBox must have four finite numbers and a positive size');
    return parts.map(Number);
  }
  const width = dimension('width', 300);
  const height = dimension('height', 150);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 200000 || height > 200000) {
    throw new Error('SVG width and height must be positive and within 200000');
  }
  return [0, 0, width, height];
}

function storedSvgDimensions(source) {
  if (typeof source !== 'string' || source.length > packLimits.svg) throw new Error('Stored SVG is invalid');
  const opening = /<svg\b[^>]*>/i.exec(source.slice(0, 2048));
  if (!opening) throw new Error('Stored SVG has no root');
  const value = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(opening[0]);
  if (value) return svgDimensions({ attrs: { viewBox: value[1] ?? value[2] } });
  const width = /\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(opening[0]);
  const height = /\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(opening[0]);
  return svgDimensions({ attrs: { ...(width ? { width: width[1] ?? width[2] } : {}), ...(height ? { height: height[1] ?? height[2] } : {}) } });
}

const svgHidden = new Set(['defs', 'symbol', 'clippath', 'mask', 'pattern', 'marker', 'lineargradient', 'radialgradient', 'filter']);
const svgFilters = new Set(['fecolormatrix', 'feflood', 'feblend', 'feoffset', 'femerge', 'femergenode', 'fecomposite',
  'fecomponenttransfer', 'fefuncr', 'fefuncg', 'fefuncb', 'fefunca', 'fegaussianblur']);

function svgUseCost(root, ids) {
  const memo = new Map();
  const active = new Set();
  const visit = (node, referenced = false) => {
    if (!referenced && svgHidden.has(node.tag)) return 0;
    if (active.has(node)) throw new Error('SVG has a circular use reference');
    if (memo.has(node)) return memo.get(node);
    active.add(node);
    let cost = 1;
    if (node.tag === 'use' && node.href) {
      const target = ids.get(node.href);
      if (target) cost += visit(target, true);
    }
    for (const child of node.children) {
      cost += visit(child);
      if (cost > packLimits.svgUse) throw new Error(`SVG use references would draw more than ${packLimits.svgUse} elements`);
    }
    if (cost > packLimits.svgUse) throw new Error(`SVG use references would draw more than ${packLimits.svgUse} elements`);
    active.delete(node);
    memo.set(node, cost);
    return cost;
  };
  visit(root);
}

/** Validates SVG as inert image data, preserving its exact source and allowing local SVG features. */
export function inspectIconSvg(source) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('SVG must be nonempty text');
  if (source.length > packLimits.svg || new TextEncoder().encode(source).length > packLimits.svg) throw new Error(`SVG must be at most ${packLimits.svg} bytes`);
  const input = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const stack = [];
  const ids = new Map();
  let root;
  let count = 0;
  let position = 0;
  while (position < input.length) {
    if (input[position] !== '<') {
      const end = input.indexOf('<', position);
      const value = input.slice(position, end < 0 ? input.length : end);
      if (!stack.length && value.trim()) throw new Error('SVG has text outside its root');
      if (stack.length) {
        if (stack.at(-1).tag === 'style') svgStyle(value);
        else svgText(value);
      }
      position = end < 0 ? input.length : end;
      continue;
    }
    if (input.startsWith('<!--', position)) {
      const end = input.indexOf('-->', position + 4);
      if (end < 0) throw new Error('SVG has an unclosed comment');
      position = end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', position)) {
      const end = input.indexOf(']]>', position + 9);
      if (end < 0 || !stack.length) throw new Error('SVG has invalid CDATA');
      if (stack.at(-1).tag === 'style') svgStyle(input.slice(position + 9, end));
      position = end + 3;
      continue;
    }
    if (input.startsWith('<?', position)) {
      const end = input.indexOf('?>', position + 2);
      if (end < 0 || /xml-stylesheet/i.test(input.slice(position, end))) throw new Error('SVG has an unsupported processing instruction');
      position = end + 2;
      continue;
    }
    if (input.startsWith('<!', position)) throw new Error('SVG declarations and entities are not allowed');
    let end = position + 1;
    let quote = '';
    for (; end < input.length; end++) {
      const char = input[end];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
    }
    if (end === input.length) throw new Error('SVG has an unclosed element');
    const raw = input.slice(position + 1, end);
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      if (!stack.length || stack.at(-1).name !== name) throw new Error(`SVG has an unmatched closing tag "${name}"`);
      stack.pop();
    } else {
      const match = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(raw);
      if (!match) throw new Error('SVG has an invalid element');
      const name = match[1];
      const tag = name.slice(name.lastIndexOf(':') + 1).toLowerCase();
      if (['script', 'foreignobject', 'iframe', 'object', 'embed'].includes(tag)) throw new Error(`SVG cannot contain ${tag}`);
      if (tag.startsWith('fe') && !svgFilters.has(tag)) throw new Error(`SVG cannot contain filter ${tag}`);
      if (++count > packLimits.svgNodes || stack.length >= packLimits.svgDepth) throw new Error('SVG has too many or too deeply nested elements');
      const self = /\/\s*$/.test(match[2]);
      const attrs = svgAttributes(self ? match[2].replace(/\/\s*$/, '') : match[2]);
      if (tag === 'fegaussianblur') {
        const deviation = Object.entries(attrs).find(([key]) => key.toLowerCase() === 'stddeviation')?.[1];
        if (deviation !== undefined) {
          const values = svgText(deviation).trim().split(/[\s,]+/);
          if (values.length > 2 || values.some(value => !svgNumber.test(value) || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 50)) {
            throw new Error('SVG Gaussian blur must not exceed 50');
          }
        }
      }
      const node = { tag, children: [], href: undefined };
      for (const [key, value] of Object.entries(attrs)) {
        const local = key.slice(key.lastIndexOf(':') + 1).toLowerCase();
        if (local.startsWith('on')) throw new Error('SVG event handlers are not allowed');
        if (key === 'xmlns' || key.startsWith('xmlns:')) {
          if (!svgNamespaces.has(svgText(value))) throw new Error('SVG has an outside namespace');
        } else if (['href', 'src', 'poster', 'data'].includes(local)) {
          svgReference(value);
          if (tag === 'use' && local === 'href' && svgText(value).startsWith('#')) node.href = svgText(value).slice(1);
        }
        else if (local === 'style') svgStyle(value);
        else if (/\burl\s*\(/i.test(cssText(value))) svgStyle(value);
        else if (/(?:javascript|vbscript)\s*:/i.test(cssText(value))) throw new Error('SVG contains an executable reference');
      }
      if (attrs.id && !ids.has(svgText(attrs.id))) ids.set(svgText(attrs.id), node);
      if (stack.length) stack.at(-1).node.children.push(node);
      if (!stack.length) {
        if (root || tag !== 'svg') throw new Error('SVG root must be an svg element');
        root = { attrs, node };
      }
      if (!self) stack.push({ name, tag, node });
    }
    position = end + 1;
  }
  if (!root || stack.length) throw new Error('SVG has an unclosed element or no root');
  svgUseCost(root.node, ids);
  return { viewBox: svgDimensions(root) };
}

/** The original SVG bytes, as an isolated image URL; never inline vendor markup. */
export function svgImageUrl(source) {
  if (svgUrls.has(source)) return svgUrls.get(source);
  const bytes = new TextEncoder().encode(source);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  const url = `data:image/svg+xml;base64,${globalThis.btoa(binary)}`;
  svgUrls.set(source, url);
  if (svgUrls.size > 2048) svgUrls.delete(svgUrls.keys().next().value);
  return url;
}

/** UTF-8 bytes, including surrogate pairs, without requiring a host encoder. */
export function packByteLength(text) {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
    if (bytes > packLimits.bytes) return bytes;
  }
  return bytes;
}

function tokenize(source) {
  const tokens = [];
  for (const [, number, name, symbol] of source.matchAll(/\s*(?:(\d{1,9}(?:\.\d{1,6})?|\.\d{1,6})|([A-Za-z][A-Za-z0-9]{0,15})|(\S))/g)) {
    if (number !== undefined) tokens.push({ type: 'number', value: Number(number) });
    else if (name !== undefined) tokens.push({ type: 'name', value: name });
    else if ('+-*/(),'.includes(symbol)) tokens.push({ type: 'symbol', value: symbol });
    else throw new Error(`has an unsupported character "${symbol}"`);
    if (tokens.length > packLimits.tokens) throw new Error(`has more than ${packLimits.tokens} tokens`);
  }
  return tokens;
}

/**
 * Compiles a shape expression into a function of a scope `{w, h, ...params}`. The grammar is
 * numbers, names, `+ - * /`, unary minus, parentheses and `min`, `max`, `clamp`; it has no loops,
 * strings, properties or assignment, and its length, token count and nesting depth are bounded.
 * A non-finite result (such as a division by zero) evaluates to 0.
 */
function compileExpression(source, names) {
  if (typeof source === 'number') {
    if (!Number.isFinite(source)) throw new Error('must be a finite number');
    return () => source;
  }
  if (typeof source !== 'string' || source.trim() === '') throw new Error('must be a number or an expression');
  if (source.length > packLimits.expression) throw new Error(`must be at most ${packLimits.expression} characters`);
  const known = new Set(['w', 'h', ...names]);
  const tokens = tokenize(source);
  let index = 0;
  const peek = () => tokens[index]?.value;
  const expect = value => {
    if (peek() !== value) throw new Error(`expects "${value}"`);
    index++;
  };
  const sum = depth => {
    if (depth > packLimits.depth) throw new Error(`nests deeper than ${packLimits.depth} levels`);
    let left = product(depth);
    while (peek() === '+' || peek() === '-') {
      const add = tokens[index++].value === '+';
      const [a, b] = [left, product(depth)];
      left = add ? scope => a(scope) + b(scope) : scope => a(scope) - b(scope);
    }
    return left;
  };
  const product = depth => {
    let left = unary(depth);
    while (peek() === '*' || peek() === '/') {
      const multiply = tokens[index++].value === '*';
      const [a, b] = [left, unary(depth)];
      left = multiply ? scope => a(scope) * b(scope) : scope => a(scope) / b(scope);
    }
    return left;
  };
  const unary = depth => {
    if (peek() !== '-') return primary(depth);
    index++;
    if (depth + 1 > packLimits.depth) throw new Error(`nests deeper than ${packLimits.depth} levels`);
    const operand = unary(depth + 1);
    return scope => -operand(scope);
  };
  const call = (name, depth) => {
    const fn = functions.get(name);
    if (!fn) throw new Error(`uses unknown function "${name}"`);
    index++;
    const args = [sum(depth + 1)];
    while (peek() === ',') {
      index++;
      args.push(sum(depth + 1));
    }
    expect(')');
    if (args.length < fn.least || args.length > fn.most) throw new Error(`calls ${name} with ${args.length} arguments`);
    return scope => fn.apply(args.map(arg => arg(scope)));
  };
  const primary = depth => {
    const token = tokens[index++];
    if (!token) throw new Error('ends unexpectedly');
    if (token.type === 'number') return () => token.value;
    if (token.value === '(') {
      const inner = sum(depth + 1);
      expect(')');
      return inner;
    }
    if (token.type === 'name') {
      if (peek() === '(') return call(token.value, depth);
      if (!known.has(token.value)) throw new Error(`uses unknown name "${token.value}"`);
      return scope => scope[token.value];
    }
    throw new Error(`has an unexpected "${token.value}"`);
  };
  const compiled = sum(0);
  if (index < tokens.length) throw new Error(`has an unexpected "${tokens[index].value}"`);
  return scope => {
    const value = compiled(scope);
    return Number.isFinite(value) ? value : 0;
  };
}

/** Evaluates one shape expression against `variables` (`w`, `h` and parameter values). */
export function evaluateShapeExpression(source, variables = {}) {
  const scope = Object.assign(Object.create(null), { w: 0, h: 0 });
  for (const [name, value] of Object.entries(variables ?? {})) scope[name] = Number(value);
  return compileExpression(source, Object.keys(scope))(scope);
}

function cloneData(value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    return { error: 'pack: must be JSON-serialisable data' };
  }
  if (typeof text !== 'string') return { error: 'pack: must be an object' };
  if (!(value?.iconSet?.provider && value.iconSet.fragment !== true) && packByteLength(text) > packLimits.bytes) return { error: `pack: must be at most ${packLimits.bytes} bytes` };
  return { data: JSON.parse(text) };
}

function unknownKeys(record, allowed, path, fail) {
  for (const key of Object.keys(record)) if (!allowed.has(key)) fail(path, `has unknown field "${key}"`);
}

function inspectExpression(value, path, names, fail) {
  try {
    return compileExpression(value, names);
  } catch (error) {
    fail(path, error.message);
    return undefined;
  }
}

function inspectBox(value, path, names, fail) {
  if (!isRecord(value)) {
    fail(path, 'must be an object with x, y, width and height');
    return undefined;
  }
  unknownKeys(value, new Set(boxKeys), path, fail);
  return boxKeys.map(key => inspectExpression(value[key], `${path}.${key}`, names, fail));
}

function inspectParams(params, path, fail) {
  if (params === undefined) return [];
  if (!isRecord(params) || Object.keys(params).length > packLimits.params) {
    fail(path, `must be an object with at most ${packLimits.params} parameters`);
    return [];
  }
  const list = [];
  for (const [id, spec] of Object.entries(params)) {
    const at = `${path}.${id}`;
    if (!matches(id, portPattern) || reservedNames.has(id)) fail(at, 'must be a lowercase name other than w, h, min, max or clamp');
    else if (!isRecord(spec) || !inRange(spec.min, -maxExtent, maxExtent) || !inRange(spec.max, spec.min, maxExtent)
      || !inRange(spec.default, spec.min, spec.max)) fail(at, 'must declare numbers min <= default <= max');
    else {
      unknownKeys(spec, new Set(['default', 'min', 'max']), at, fail);
      list.push([id, spec]);
    }
  }
  return list;
}

function inspectCommands(commands, path, names, fail) {
  if (!Array.isArray(commands) || !commands.length || commands.length > packLimits.commands) {
    fail(path, `must be a list of 1 to ${packLimits.commands} commands`);
    return undefined;
  }
  const compiled = [];
  commands.forEach((command, index) => {
    const at = `${path}[${index}]`;
    const op = Array.isArray(command) ? command[0] : undefined;
    if (!Object.hasOwn(arity, op ?? '')) return fail(at, 'must start with one of M, L, H, V, C, Q, A or Z');
    if (index === 0 && op !== 'M') return fail(at, 'must be a move (M) command');
    if (command.length !== arity[op] + 1) return fail(at, `${op} takes ${arity[op]} arguments`);
    compiled.push([op, ...command.slice(1).map((arg, position) => {
      if (op === 'A' && (position === 3 || position === 4)) {
        if (arg !== 0 && arg !== 1) fail(`${at}[${position + 1}]`, 'arc flags must be 0 or 1');
        return arg;
      }
      return inspectExpression(arg, `${at}[${position + 1}]`, names, fail);
    })]);
    return undefined;
  });
  return compiled;
}

function inspectPaint(path, at, fail) {
  const paint = { fill: path.fill ?? 'fill', stroke: path.stroke ?? 'stroke' };
  for (const key of ['fill', 'stroke']) {
    if (!paintRoles.has(paint[key]) && !matches(paint[key], colourPattern)) fail(`${at}.${key}`, 'must be fill, stroke, none or #RRGGBB');
  }
  if (path.strokeWidth !== undefined) {
    if (inRange(path.strokeWidth, 0, 100)) paint.strokeWidth = path.strokeWidth;
    else fail(`${at}.strokeWidth`, 'must be a number from 0 to 100');
  }
  if (path.opacity !== undefined) {
    if (inRange(path.opacity, 0, 1)) paint.opacity = path.opacity;
    else fail(`${at}.opacity`, 'must be a number from 0 to 1');
  }
  if (path.fillRule !== undefined) {
    if (path.fillRule === 'nonzero' || path.fillRule === 'evenodd') paint.fillRule = path.fillRule;
    else fail(`${at}.fillRule`, 'must be nonzero or evenodd');
  }
  if (path.round !== undefined) {
    if (path.round === true) paint.round = true;
    else if (path.round !== false) fail(`${at}.round`, 'must be a boolean');
  }
  return paint;
}

function inspectPath(path, at, names, fail, budget, stored = false) {
  if (!isRecord(path)) {
    fail(at, 'must be an object');
    return undefined;
  }
  unknownKeys(path, pathKeys, at, fail);
  const paint = inspectPaint(path, at, fail);
  if ([path.d, path.icon, path.svg].filter(value => value !== undefined).length !== 1) {
    fail(at, 'must declare exactly one of d or icon (or svg)');
    return undefined;
  }
  if (path.d !== undefined) {
    if (path.frame !== undefined) fail(`${at}.frame`, 'applies only to icon and svg paths');
    if (path.tile !== undefined) fail(`${at}.tile`, 'applies only to svg paths');
    if (path.darkSvg !== undefined) fail(`${at}.darkSvg`, 'applies only to svg paths');
    return { commands: inspectCommands(path.d, `${at}.d`, names, fail), paint };
  }
  if (path.tile !== undefined && typeof path.tile !== 'boolean') fail(`${at}.tile`, 'must be a boolean');
  if (path.svg !== undefined) {
    let info;
    try { info = stored ? { viewBox: storedSvgDimensions(path.svg) } : inspectIconSvg(path.svg); }
    catch (error) { fail(`${at}.svg`, error.message); return undefined; }
    if (!stored) budget.svg += packByteLength(path.svg);
    let dark;
    if (path.darkSvg !== undefined) {
      try { dark = stored ? { viewBox: storedSvgDimensions(path.darkSvg) } : inspectIconSvg(path.darkSvg); }
      catch (error) { fail(`${at}.darkSvg`, error.message); }
      if (!stored && typeof path.darkSvg === 'string') budget.svg += packByteLength(path.darkSvg);
    }
    const frame = path.frame === undefined ? undefined : inspectBox(path.frame, `${at}.frame`, names, fail);
    return { svg: path.svg, viewBox: info.viewBox, ...(dark ? { darkSvg: path.darkSvg, darkViewBox: dark.viewBox } : {}),
      tile: path.tile === true, frame, paint };
  }
  if (path.tile !== undefined) fail(`${at}.tile`, 'applies only to svg paths');
  if (path.darkSvg !== undefined) fail(`${at}.darkSvg`, 'applies only to svg paths');
  const icon = path.icon;
  const viewBox = icon?.viewBox;
  if (!isRecord(icon) || !Array.isArray(viewBox) || viewBox.length !== 4 || !viewBox.every(value => inRange(value, -maxExtent, maxExtent))
    || viewBox[2] <= 0 || viewBox[3] <= 0) {
    fail(`${at}.icon`, 'must declare a viewBox [x, y, width, height] with a positive size');
    return undefined;
  }
  unknownKeys(icon, new Set(['viewBox', 'd']), `${at}.icon`, fail);
  if (typeof icon.d !== 'string' || icon.d.length > packLimits.icon || !iconPattern.test(icon.d)) {
    fail(`${at}.icon.d`, `must be SVG path data of at most ${packLimits.icon} characters`);
    return undefined;
  }
  budget.icon += icon.d.length;
  const frame = path.frame === undefined ? undefined : inspectBox(path.frame, `${at}.frame`, names, fail);
  return { icon: { viewBox, d: icon.d }, frame, paint };
}

function inspectPort(port, at, names, fail, seen) {
  if (!isRecord(port)) return fail(at, 'must be an object');
  unknownKeys(port, new Set(['id', 'x', 'y', 'dir']), at, fail);
  if (!matches(port.id, portPattern) || reservedPorts.has(port.id)) return fail(`${at}.id`, 'must be a lowercase port id other than center or auto');
  if (seen.has(port.id)) return fail(`${at}.id`, `repeats port "${port.id}"`);
  seen.add(port.id);
  const direction = Object.hasOwn(sides, port.dir ?? '') ? sides[port.dir] : port.dir;
  if (!Array.isArray(direction) || direction.length !== 2 || !direction.every(value => inRange(value, -1, 1))
    || (direction[0] === 0 && direction[1] === 0)) return fail(`${at}.dir`, 'must be north, east, south, west or a non-zero [dx, dy]');
  const length = Math.hypot(direction[0], direction[1]);
  return {
    id: port.id, x: inspectExpression(port.x, `${at}.x`, names, fail), y: inspectExpression(port.y, `${at}.y`, names, fail),
    dx: round(direction[0] / length, 10000), dy: round(direction[1] / length, 10000),
  };
}

function inspectStyle(style, at, fail) {
  if (style === undefined) return;
  if (!isRecord(style)) return fail(at, 'must be an object');
  unknownKeys(style, styleKeys, at, fail);
  for (const [key, value] of Object.entries(style)) {
    if (key === 'dash') {
      if (!dashes.has(value)) fail(`${at}.${key}`, 'must be solid, dashed or dotted');
    } else if (key === 'textAlign') {
      if (!['left', 'center', 'right'].includes(value)) fail(`${at}.${key}`, 'must be left, center or right');
    } else if (key === 'verticalAlign') {
      if (!['top', 'middle', 'bottom'].includes(value)) fail(`${at}.${key}`, 'must be top, middle or bottom');
    } else if (!matches(value, colourPattern) && !(value === 'none' && key !== 'textColor')) {
      fail(`${at}.${key}`, 'must be a #RRGGBB colour');
    }
  }
  return undefined;
}

function inspectShape(shape, at, categories, fail, budget, stored = false) {
  if (!isRecord(shape)) {
    fail(at, 'must be an object');
    return undefined;
  }
  unknownKeys(shape, shapeKeys, at, fail);
  if (!matches(shape.id, namePattern)) fail(`${at}.id`, 'must match [a-z][a-z0-9-]{0,31}');
  if (!isLabel(shape.name)) fail(`${at}.name`, `must be text of at most ${packLimits.label} characters`);
  if (shape.fullName !== undefined && !isLabel(shape.fullName)) fail(`${at}.fullName`, `must be text of at most ${packLimits.label} characters`);
  if (!categories.has(shape.category)) fail(`${at}.category`, 'must name a declared category');
  if (shape.keywords !== undefined && (!Array.isArray(shape.keywords) || shape.keywords.length > packLimits.keywords
    || !shape.keywords.every(keyword => isLabel(keyword, packLimits.keyword)))) {
    fail(`${at}.keywords`, `must be at most ${packLimits.keywords} words of at most ${packLimits.keyword} characters`);
  }
  if (!Array.isArray(shape.size) || shape.size.length !== 2 || !shape.size.every(value => inRange(value, 1, packLimits.size))) {
    fail(`${at}.size`, `must be [width, height] from 1 to ${packLimits.size}`);
  }
  if (shape.resize !== undefined && !resizePolicies.has(shape.resize)) fail(`${at}.resize`, 'must be free, square or aspect');
  if (shape.container !== undefined && typeof shape.container !== 'boolean') fail(`${at}.container`, 'must be a boolean');
  if (shape.labelTitle !== undefined && typeof shape.labelTitle !== 'boolean') fail(`${at}.labelTitle`, 'must be a boolean');
  if (shape.outline !== undefined && shape.outline !== 'path' && shape.outline !== 'box') fail(`${at}.outline`, 'must be path or box');
  if (shape.legacyKind !== undefined && !Object.hasOwn(classicShapeRefs, shape.legacyKind)) fail(`${at}.legacyKind`, 'must be a classic shape kind');
  inspectStyle(shape.style, `${at}.style`, fail);
  const params = inspectParams(shape.params, `${at}.params`, fail);
  const names = params.map(([id]) => id);
  if (!Array.isArray(shape.geometry) || !shape.geometry.length || shape.geometry.length > packLimits.paths) {
    fail(`${at}.geometry`, `must be a list of 1 to ${packLimits.paths} paths`);
    return undefined;
  }
  const paths = shape.geometry.map((path, index) => inspectPath(path, `${at}.geometry[${index}]`, names, fail, budget, stored));
  const seen = new Set();
  let ports = [];
  if (shape.ports !== undefined) {
    if (!Array.isArray(shape.ports) || shape.ports.length > packLimits.ports) fail(`${at}.ports`, `must be a list of at most ${packLimits.ports} ports`);
    else ports = shape.ports.map((port, index) => inspectPort(port, `${at}.ports[${index}]`, names, fail, seen));
  }
  const textBox = inspectBox(shape.textBox ?? defaultTextBox, `${at}.textBox`, names, fail);
  return { params, paths, ports, textBox, outline: shape.outline === 'box' || paths[0]?.icon || paths[0]?.svg ? 'box' : 'path' };
}

function inspectPack(input, stored = false) {
  const errors = [];
  const fail = (path, message) => {
    errors.push(`${path}: ${message}`);
  };
  const { data: pack, error } = stored ? { data: input } : cloneData(input);
  if (error) return { errors: [error] };
  if (!isRecord(pack)) return { errors: ['pack: must be an object'] };
  unknownKeys(pack, packKeys, 'pack', fail);
  if (pack.format !== 1) fail('format', 'must be 1');
  if (!matches(pack.id, namePattern)) fail('id', 'must match [a-z][a-z0-9-]{0,31}');
  for (const key of ['name', 'version', 'license', 'origin']) {
    if (!isLabel(pack[key])) fail(key, `must be text of at most ${packLimits.label} characters`);
  }
  if (pack.description !== undefined && !isLabel(pack.description, 400)) fail('description', 'must be text of at most 400 characters');
  if (pack.iconSet !== undefined) {
    if (!isRecord(pack.iconSet)) fail('iconSet', 'must declare a provider and optional fragment');
    else {
      unknownKeys(pack.iconSet, new Set(['provider', 'fragment']), 'iconSet', fail);
      if (!['azure', 'aws', 'google'].includes(pack.iconSet.provider)) fail('iconSet.provider', 'must be azure, aws or google');
      if (pack.iconSet.fragment !== undefined && typeof pack.iconSet.fragment !== 'boolean') fail('iconSet.fragment', 'must be a boolean');
    }
  }
  const categories = new Set();
  if (!Array.isArray(pack.categories) || !pack.categories.length || pack.categories.length > packLimits.categories) {
    fail('categories', `must be a list of 1 to ${packLimits.categories} categories`);
  } else {
    pack.categories.forEach((category, index) => {
      if (!isRecord(category) || !matches(category.id, namePattern) || !isLabel(category.name)) return fail(`categories[${index}]`, 'must have an id and a name');
      if (categories.has(category.id)) return fail(`categories[${index}]`, `repeats category "${category.id}"`);
      unknownKeys(category, new Set(['id', 'name']), `categories[${index}]`, fail);
      categories.add(category.id);
      return undefined;
    });
  }
  if (!Array.isArray(pack.shapes) || !pack.shapes.length || pack.shapes.length > packLimits.shapes) {
    fail('shapes', `must be a list of 1 to ${packLimits.shapes} shapes`);
    return { errors };
  }
  const budget = { icon: 0, svg: 0 };
  const ids = new Set();
  const compiled = pack.shapes.map((shape, index) => {
    if (typeof shape?.id === 'string') {
      if (ids.has(shape.id)) fail(`shapes[${index}].id`, `repeats shape "${shape.id}"`);
      ids.add(shape.id);
    }
    return inspectShape(shape, `shapes[${index}]`, categories, fail, budget, stored);
  });
  if (budget.icon > packLimits.iconTotal) fail('shapes', `icon paths must total at most ${packLimits.iconTotal} characters`);
  if (budget.svg > packLimits.svgTotal) fail('shapes', `SVG artwork must total at most ${packLimits.svgTotal} bytes`);
  return { errors, pack, compiled };
}

/** Checks a pack without registering it. Returns `{ok, errors}` with one message per problem. */
export function validatePack(pack) {
  const { errors } = inspectPack(pack);
  return { ok: errors.length === 0, errors };
}

/** Reads an untrusted file as strict JSON data, limiting validator feedback to the first five errors. */
export function parsePackSource(source) {
  if (typeof source !== 'string') return { ok: false, errors: ['pack: must be text'], totalErrors: 1 };
  if (source.charCodeAt(0) === 0xfeff) return { ok: false, errors: ['pack: must not have a byte-order mark'], totalErrors: 1 };
  if (packByteLength(source) > packLimits.bytes) {
    return { ok: false, errors: [`pack: must be at most ${packLimits.bytes} bytes (4 MiB)`], totalErrors: 1 };
  }
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    return { ok: false, errors: ['pack: must be valid JSON'], totalErrors: 1 };
  }
  const result = validatePack(data);
  const id = typeof data?.id === 'string' && data.id.length <= 32 && namePattern.test(data.id) ? data.id : undefined;
  return { ok: result.ok, errors: result.errors.slice(0, 5), totalErrors: result.errors.length, ...(id ? { id } : {}),
    ...(result.ok ? { pack: data } : {}) };
}

function canonicalRef(packId, shapeId) {
  const ref = `${packId}.${shapeId}`;
  return Object.keys(classicShapeRefs).find(kind => classicShapeRefs[kind] === ref) ?? ref;
}

/** Validates, copies and deep-freezes a pack, then makes its shapes resolvable. */
export function registerPack(pack) {
  const { errors, pack: data, compiled } = inspectPack(pack);
  if (errors.length) {
    const label = typeof pack?.id === 'string' ? `"${pack.id.slice(0, 32)}"` : 'pack';
    const more = errors.length > 5 ? `; and ${errors.length - 5} more` : '';
    throw new Error(`Invalid shape pack ${label}: ${errors.slice(0, 5).join('; ')}${more}`);
  }
  if (packs.has(data.id) || deviceIconPacks.has(data.id) || projectIconPacks.has(data.id)) throw new Error(`Shape pack "${data.id}" is already registered`);
  const entries = data.shapes.map((shape, index) => {
    const ref = canonicalRef(data.id, shape.id);
    const resolved = deepFreeze({ ...shape, ref, pack: data.id });
    shapes.set(`${data.id}.${shape.id}`, { ref, shape: resolved, compiled: compiled[index] });
    return resolved;
  });
  const record = deepFreeze({ ...data, shapes: entries });
  packs.set(data.id, record);
  geometryCache.clear();
  registryVersion += 1;
  return record;
}

/** Removes a registered pack. Returns whether a pack was removed. */
export function unregisterPack(id) {
  const record = packs.get(id);
  if (!record) return false;
  packs.delete(id);
  for (const shape of record.shapes) shapes.delete(`${id}.${shape.id}`);
  geometryCache.clear();
  registryVersion += 1;
  return true;
}

function registeredIconPack(pack, stored = false) {
  const { errors, pack: data, compiled } = inspectPack(pack, stored);
  if (errors.length) throw new Error(`Invalid icon set: ${errors.slice(0, 5).join('; ')}`);
  if (!data.iconSet || packs.has(data.id)) throw new Error(`Icon set "${data.id}" needs iconSet metadata and an unoccupied pack ID`);
  const entries = data.shapes.map((shape, index) => ({ ref: `${data.id}.${shape.id}`, shape: deepFreeze({ ...shape, ref: `${data.id}.${shape.id}`, pack: data.id }), compiled: compiled[index] }));
  return { source: data, pack: deepFreeze({ ...data, shapes: entries.map(entry => entry.shape) }), entries };
}

function iconRegistry() {
  iconShapes.clear();
  for (const id of new Set([...deviceIconPacks.keys(), ...projectIconPacks.keys()])) {
    const device = deviceIconPacks.get(id);
    const project = projectIconPacks.get(id);
    const base = device?.pack ?? project.pack;
    for (const entry of [...(device?.entries ?? []), ...(project?.entries ?? [])]) iconShapes.set(entry.ref, entry);
    if (device && project) {
      const categories = new Map(device.pack.categories.map(category => [category.id, category]));
      for (const category of project.pack.categories) if (!categories.has(category.id)) categories.set(category.id, category);
      const shapes = new Map(device.pack.shapes.map(shape => [shape.id, shape]));
      for (const shape of project.pack.shapes) shapes.set(shape.id, shape);
      iconShapes.set(id, { pack: deepFreeze({ ...base, categories: [...categories.values()], shapes: [...shapes.values()] }) });
    } else iconShapes.set(id, { pack: base });
  }
  geometryCache.clear();
  registryVersion++;
}

/** Device sets are global to this host; project fragments can overlay matching refs without removing them. */
export function registerDeviceIconPack(pack, { stored = false } = {}) {
  const registered = registeredIconPack(pack, stored);
  deviceIconPacks.set(registered.pack.id, registered);
  iconRegistry();
  return registered.pack;
}

export function unregisterDeviceIconPack(id) {
  if (!deviceIconPacks.delete(id)) return false;
  iconRegistry();
  return true;
}

export function registerProjectIconPack(pack, { stored = false } = {}) {
  const registered = registeredIconPack(pack, stored);
  projectIconPacks.set(registered.pack.id, registered);
  iconRegistry();
  return registered.pack;
}

export function projectIconPack(id) {
  return projectIconPacks.get(id)?.source ?? null;
}

export function unregisterProjectIconPack(id) {
  if (!projectIconPacks.delete(id)) return false;
  iconRegistry();
  return true;
}

/** Changes when a pack is registered or removed, so geometry caches can invalidate without copying a drawing. */
export function packRegistryVersion() {
  return registryVersion;
}

/** Registered packs in registration order; each shape carries its canonical `ref`. */
export function listPacks() {
  return [...packs.values(), ...[...new Set([...deviceIconPacks.keys(), ...projectIconPacks.keys()])].map(id => iconShapes.get(id).pack)];
}

export function listDeviceIconPacks() {
  return [...deviceIconPacks.values()].map(entry => entry.pack);
}

function entryOf(ref) {
  if (typeof ref !== 'string') return undefined;
  const key = Object.hasOwn(classicShapeRefs, ref) ? classicShapeRefs[ref] : ref;
  if (shapes.has(key)) return shapes.get(key);
  return iconShapes.get(key)?.shape ? iconShapes.get(key) : undefined;
}

/** The frozen shape definition for a ref such as `rect` or `flowchart.document`, or undefined. */
export function resolveShape(ref) {
  return entryOf(ref)?.shape;
}

/**
 * The shape ref an object renders: a classic kind's own id, a `shape` object's `shape` field, or the
 * pack shape that re-expresses a legacy v1 symbol. Other kinds have no shape ref.
 */
export function shapeRef(object) {
  if (!isRecord(object)) return undefined;
  if (object.kind === 'shape') return typeof object.shape === 'string' ? object.shape : undefined;
  if (typeof object.kind !== 'string' || !Object.hasOwn(classicShapeRefs, object.kind)) return undefined;
  const symbol = object.extensions?.[symbolNamespace];
  const legacy = matches(symbol, namePattern) ? shapes.get(`${legacySymbolPack}.${symbol}`) : undefined;
  return legacy?.shape.legacyKind === object.kind ? legacy.ref : object.kind;
}

/** Shape parameters an object's style implies: `cornerRadius` drives a shape's `r` parameter. */
export function shapeParams(object) {
  const radius = object?.style?.cornerRadius;
  if (inRange(radius, 0, maxExtent)) return { r: radius };
  if (object?.kind === 'roundedRect' && Array.isArray(object.box)) return { r: Math.min(12, object.box[2] / 4, object.box[3] / 4) };
  return undefined;
}

function extent(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(maxExtent, Math.max(0, value)) : 0;
}

function pathData(commands) {
  const parts = [];
  let current = [0, 0];
  let start = current;
  for (const [op, ...args] of commands) {
    const values = args.map(value => round(value));
    const end = op === 'H' ? [values[0], current[1]] : op === 'V' ? [current[0], values[0]] : op === 'Z' ? start : values.slice(-2);
    const still = end[0] === current[0] && end[1] === current[1];
    // A zero-radius arc is a straight line in SVG, and an arc to the current point draws nothing.
    if (op === 'A' && (still || values[0] === 0 || values[1] === 0)) {
      if (!still) parts.push(`L${end.join(' ')}`);
    } else parts.push(op + values.join(' '));
    current = end;
    if (op === 'M') start = end;
  }
  return parts.join(' ');
}

function cubicPoint([x0, y0], [x1, y1, x2, y2, x3, y3], t) {
  const u = 1 - t;
  return [
    u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
    u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
  ];
}

function quadraticPoint([x0, y0], [x1, y1, x2, y2], t) {
  const u = 1 - t;
  return [u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2];
}

function vectorAngle(ux, uy, vx, vy) {
  return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
}

// Endpoint-to-centre conversion from the SVG specification, sampled every 15 degrees.
function arcPoints([x1, y1], [rxIn, ryIn, rotation, large, sweep, x2, y2]) {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!rx || !ry) return [[x2, y2]];
  const phi = rotation * Math.PI / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const [dx, dy] = [(x1 - x2) / 2, (y1 - y2) / 2];
  const x = cos * dx + sin * dy;
  const y = -sin * dx + cos * dy;
  const lambda = (x * x) / (rx * rx) + (y * y) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const numerator = rx * rx * ry * ry - rx * rx * y * y - ry * ry * x * x;
  const factor = Math.sqrt(Math.max(0, numerator / (rx * rx * y * y + ry * ry * x * x))) * (large === sweep ? -1 : 1);
  const [cx, cy] = [factor * rx * y / ry, -factor * ry * x / rx];
  const start = vectorAngle(1, 0, (x - cx) / rx, (y - cy) / ry);
  let delta = vectorAngle((x - cx) / rx, (y - cy) / ry, (-x - cx) / rx, (-y - cy) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 12)));
  const [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2];
  const points = [];
  for (let step = 1; step <= steps; step++) {
    const angle = start + delta * step / steps;
    const [px, py] = [rx * Math.cos(angle), ry * Math.sin(angle)];
    points.push(step === steps ? [x2, y2] : [cos * (px + cx) - sin * (py + cy) + mx, sin * (px + cx) + cos * (py + cy) + my]);
  }
  return points;
}

function flattenCommands(commands) {
  const subpaths = [];
  let current = [0, 0];
  let start = current;
  let points = null;
  const push = point => {
    if (!points) {
      points = [current];
      subpaths.push(points);
    }
    points.push(point);
    current = point;
  };
  for (const [op, ...args] of commands) {
    if (op === 'M') {
      current = start = [args[0], args[1]];
      points = [current];
      subpaths.push(points);
    } else if (op === 'L') push([args[0], args[1]]);
    else if (op === 'H') push([args[0], current[1]]);
    else if (op === 'V') push([current[0], args[0]]);
    else if (op === 'C' || op === 'Q') {
      const from = current;
      const steps = op === 'C' ? 12 : 8;
      for (let step = 1; step <= steps; step++) push(op === 'C' ? cubicPoint(from, args, step / steps) : quadraticPoint(from, args, step / steps));
    } else if (op === 'A') for (const point of arcPoints(current, args)) push(point);
    else {
      current = start;
      points = null;
    }
  }
  return subpaths;
}

/**
 * Flattens path data written with absolute `M L H V C Q A Z` commands (the form `shapeGeometry`
 * produces) into subpaths of points, so sketch rendering and hit testing can follow curves.
 */
export function flattenPathData(d) {
  const commands = [];
  for (const [, op, rest] of String(d).matchAll(/([MLHVCQAZ])([^MLHVCQAZ]*)/g)) {
    const args = rest.trim() ? rest.trim().split(/[\s,]+/).map(Number) : [];
    if (args.length === arity[op] && args.every(Number.isFinite)) commands.push([op, ...args]);
  }
  return flattenCommands(commands);
}

function signedArea(points) {
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const [a, b] = [points[index], points[(index + 1) % points.length]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function triangleArea(a, b, c) {
  return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
}

// Drops repeated and collinear points, then removes the least significant vertex (smallest
// triangle) until the polygon fits the outline limit, keeping corners and silhouette intact.
function simplifyOutline(input) {
  const points = input.filter((point, index) => {
    const next = input[(index + 1) % input.length];
    return point[0] !== next[0] || point[1] !== next[1];
  });
  while (points.length > 3) {
    let weakest = 0;
    let weakestArea = Infinity;
    points.forEach((point, index) => {
      const area = triangleArea(points[(index - 1 + points.length) % points.length], point, points[(index + 1) % points.length]);
      if (area < weakestArea) [weakest, weakestArea] = [index, area];
    });
    if (points.length <= packLimits.outline && weakestArea > 1e-6) break;
    points.splice(weakest, 1);
  }
  return points;
}

function boxOutline(width, height) {
  return [[0, 0], [width, 0], [width, height], [0, height]];
}

// `commands` is the shape's first path, which always starts with a move, so it has a first subpath.
function outlineOf(commands, width, height) {
  const points = simplifyOutline(flattenCommands(commands)[0]);
  if (points.length < 3 || Math.abs(signedArea(points)) < 1e-6) return boxOutline(width, height);
  const ordered = signedArea(points) < 0 ? points.reverse() : points;
  return ordered.map(([x, y]) => [round(x), round(y)]);
}

// The farthest point where a ray from the box centre leaves the outline.
function rayExit(outline, [cx, cy], [dx, dy]) {
  let best = 0;
  outline.forEach((a, index) => {
    const b = outline[(index + 1) % outline.length];
    const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
    const denominator = dx * ey - dy * ex;
    if (Math.abs(denominator) < 1e-12) return;
    const [ax, ay] = [a[0] - cx, a[1] - cy];
    const distance = (ax * ey - ay * ex) / denominator;
    const along = (ax * dy - ay * dx) / denominator;
    if (along >= -1e-9 && along <= 1 + 1e-9 && distance > best) best = distance;
  });
  return best > 0 ? [cx + dx * best, cy + dy * best] : undefined;
}

// The outline point closest to `point`, used when the box centre lies on or outside the outline.
function nearestOnOutline(outline, [px, py]) {
  let best = { distance: Infinity, point: outline[0] };
  outline.forEach((a, index) => {
    const b = outline[(index + 1) % outline.length];
    const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
    const length = ex * ex + ey * ey;
    const t = length ? Math.min(1, Math.max(0, ((px - a[0]) * ex + (py - a[1]) * ey) / length)) : 0;
    const point = [a[0] + ex * t, a[1] + ey * t];
    const distance = Math.hypot(point[0] - px, point[1] - py);
    if (distance < best.distance) best = { distance, point };
  });
  return best.point;
}

function scopeOf(compiled, width, height, params) {
  const scope = Object.assign(Object.create(null), { w: width, h: height });
  for (const [id, spec] of compiled.params) {
    const value = isRecord(params) && Object.hasOwn(params, id) && Number.isFinite(params[id]) ? params[id] : spec.default;
    scope[id] = Math.min(spec.max, Math.max(spec.min, value));
  }
  return scope;
}

function evaluateGeometry(compiled, width, height, scope) {
  const numeric = [];
  const paths = compiled.paths.map(path => {
    const output = { d: '', ...path.paint };
    if (path.svg) {
      const [fx, fy, fw, fh] = path.frame ? path.frame.map(fn => fn(scope)) : [0, 0, width, height];
      const [, , vw, vh] = path.viewBox;
      const scale = Math.max(0, Math.min(fw / vw, fh / vh));
      output.svg = path.svg;
      if (path.darkSvg) {
        output.darkSvg = path.darkSvg;
        const [, , dw, dh] = path.darkViewBox;
        const darkScale = Math.max(0, Math.min(fw / dw, fh / dh));
        output.darkImage = { x: round(fx + (fw - dw * darkScale) / 2), y: round(fy + (fh - dh * darkScale) / 2),
          width: round(dw * darkScale), height: round(dh * darkScale) };
      }
      output.tile = path.tile;
      output.image = { x: round(fx + (fw - vw * scale) / 2), y: round(fy + (fh - vh * scale) / 2),
        width: round(vw * scale), height: round(vh * scale) };
      return output;
    }
    if (path.icon) {
      const [fx, fy, fw, fh] = path.frame ? path.frame.map(fn => fn(scope)) : [0, 0, width, height];
      const [vx, vy, vw, vh] = path.icon.viewBox;
      const scale = Math.max(0, Math.min(fw / vw, fh / vh));
      output.d = path.icon.d;
      output.transform = {
        x: round(fx + (fw - vw * scale) / 2 - vx * scale), y: round(fy + (fh - vh * scale) / 2 - vy * scale),
        scale: round(scale, 10000),
      };
      return output;
    }
    const commands = path.commands.map(([op, ...args]) => [op, ...args.map(arg => typeof arg === 'function' ? arg(scope) : arg)]);
    numeric.push(commands);
    output.d = pathData(commands);
    return output;
  });
  const outline = compiled.outline === 'box' || !numeric[0] ? boxOutline(width, height) : outlineOf(numeric[0], width, height);
  const centre = [width / 2, height / 2];
  const explicit = new Map(compiled.ports.map(port => [port.id, port]));
  const ports = Object.entries(sides).map(([id, direction]) => {
    if (explicit.has(id)) return explicit.get(id);
    const [x, y] = rayExit(outline, centre, direction)
      ?? nearestOnOutline(outline, [centre[0] + direction[0] * width / 2, centre[1] + direction[1] * height / 2]);
    return { id, x: round(x), y: round(y), dx: direction[0], dy: direction[1] };
  });
  for (const port of compiled.ports) if (!Object.hasOwn(sides, port.id)) ports.push(port);
  const resolvedPorts = ports.map(port => (typeof port.x === 'function'
    ? { id: port.id, x: round(port.x(scope)), y: round(port.y(scope)), dx: port.dx, dy: port.dy } : port));
  const [bx, by, bw, bh] = compiled.textBox.map(fn => fn(scope));
  const x = Math.min(width, Math.max(0, bx));
  const y = Math.min(height, Math.max(0, by));
  const textBox = {
    x: round(x), y: round(y),
    width: round(Math.min(width - x, Math.max(0, bw))), height: round(Math.min(height - y, Math.max(0, bh))),
  };
  return deepFreeze({ paths, ports: resolvedPorts, textBox, outline });
}

/**
 * Geometry for a shape drawn in a `width`×`height` box, in the box's local coordinates (origin top
 * left): `{paths, ports, textBox, outline}`. Paths use paint roles (`fill`, `stroke`, `none` or a
 * literal colour); icon paths keep their source data and carry a uniform `transform`
 * `{x, y, scale}`. Results are frozen and memoised. Unknown refs return undefined.
 */
export function shapeGeometry(ref, width, height, params) {
  const entry = entryOf(ref);
  if (!entry) return undefined;
  const [w, h] = [extent(width), extent(height)];
  const scope = scopeOf(entry.compiled, w, h, params);
  const key = `${entry.ref}|${w}|${h}|${entry.compiled.params.map(([id]) => scope[id]).join(',')}`;
  let geometry = geometryCache.get(key);
  if (geometry) geometryCache.delete(key);
  else geometry = evaluateGeometry(entry.compiled, w, h, scope);
  geometryCache.set(key, geometry);
  if (geometryCache.size > packLimits.cache) geometryCache.delete(geometryCache.keys().next().value);
  return geometry;
}

/** Geometry for a node object's box, using `shapeRef` and `shapeParams`; undefined without a shape. */
export function shapeGeometryOf(object) {
  const ref = shapeRef(object);
  return ref && Array.isArray(object.box) ? shapeGeometry(ref, object.box[2], object.box[3], shapeParams(object)) : undefined;
}

function searchScore(shape, packName, categoryName, token) {
  const name = shape.name.toLowerCase();
  const keywords = [...(shape.keywords ?? []), ...(shape.fullName ? [shape.fullName] : [])].map(keyword => keyword.toLowerCase());
  if (name === token || shape.id === token) return 100;
  if (name.startsWith(token) || shape.id.startsWith(token)) return 70;
  if (name.split(/[^a-z0-9]+/).some(word => word.startsWith(token))) return 55;
  if (keywords.includes(token)) return 50;
  if (keywords.some(keyword => keyword.startsWith(token))) return 35;
  if (name.includes(token)) return 25;
  if (keywords.some(keyword => keyword.includes(token))) return 15;
  return categoryName.includes(token) || packName.includes(token) ? 8 : 0;
}

/**
 * Shape refs matching every word of `query`, best match first (exact names, then prefixes, then
 * keywords, then substrings); ties keep registration order. An empty query lists every shape.
 */
export function searchShapes(query, { limit = Infinity, packs: allowed = listPacks() } = {}) {
  const tokens = String(query ?? '').toLowerCase().slice(0, packLimits.query).split(/\s+/).filter(Boolean).slice(0, 8);
  const ranked = [];
  for (const pack of allowed) {
    const categories = new Map(pack.categories.map(category => [category.id, category.name.toLowerCase()]));
    for (const shape of pack.shapes) {
      const scores = tokens.map(token => searchScore(shape, pack.name.toLowerCase(), categories.get(shape.category), token));
      if (scores.every(score => score > 0)) ranked.push({ ref: shape.ref, score: scores.reduce((sum, score) => sum + score, 0), order: ranked.length });
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.slice(0, Math.max(0, limit)).map(entry => entry.ref);
}
