import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { scanJsonKeys } from '../src/webview/diagram-document.mjs';
import { inspectIconSvg, packByteLength, packLimits, validatePack } from '../src/webview/diagram-packs.mjs';

export const svgLimits = Object.freeze({ fileBytes: 256 * 1024, files: 4096, entries: 20000, depth: 32, nodes: 8192, attributes: 128, tokens: 32768 });

const identity = [1, 0, 0, 1, 0, 0];
const idPattern = /^[a-z][a-z0-9-]{0,31}$/;
const numberPattern = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const svgElements = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const containers = new Set(['svg', 'g', 'symbol', 'a']);
const metadata = new Set(['title', 'desc', 'metadata']);
const unsupported = new Set(['image', 'text', 'filter', 'mask', 'clipPath', 'foreignObject', 'script', 'pattern', 'marker', 'animate', 'animateMotion', 'animateTransform', 'set']);
const paintKeys = new Set(['fill', 'stroke', 'fill-rule', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'opacity', 'fill-opacity', 'stroke-opacity', 'color', 'display', 'visibility', 'stop-color', 'stop-opacity']);
const colourNames = new Map(('aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 '
  + 'blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 '
  + 'cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 '
  + 'darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a '
  + 'darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 '
  + 'deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff '
  + 'gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 hotpink:ff69b4 '
  + 'indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 '
  + 'lightcoral:f08080 lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a '
  + 'lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 '
  + 'linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 '
  + 'mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 '
  + 'moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6 '
  + 'palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd '
  + 'powderblue:b0e0e6 purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 '
  + 'seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f '
  + 'steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 '
  + 'yellow:ffff00 yellowgreen:9acd32').split(' ').map(pair => pair.split(':')));

const compare = (left, right) => left < right ? -1 : Number(left > right);
const fail = message => { throw new Error(message); };
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const localName = name => name.slice(name.lastIndexOf(':') + 1);
const blank = value => typeof value !== 'string' || value.trim() === '';

function text(value, field, max = packLimits.label) {
  if (blank(value) || value.trim().length > max) fail(`${field} must be nonempty text of at most ${max} characters`);
  return value.trim();
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort(compare).map(key => [key, canonical(value[key])]));
  return value;
}

function json(value) {
  return `${JSON.stringify(canonical(value))}\n`;
}

function number(value, field) {
  if (blank(value)) fail(`${field} must be a number`);
  const match = numberPattern;
  match.lastIndex = 0;
  const found = match.exec(value.trim());
  if (!found || found[0].length !== value.trim().length || !Number.isFinite(Number(found[0]))) fail(`${field} must be a finite number`);
  return Number(found[0]);
}

function numbers(source, field) {
  const result = [];
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /[\s,]/.test(source[index])) index++;
    if (index === source.length) break;
    numberPattern.lastIndex = index;
    const match = numberPattern.exec(source);
    if (!match) fail(`${field} has an invalid number`);
    const value = Number(match[0]);
    if (!Number.isFinite(value)) fail(`${field} must be finite`);
    result.push(value);
    index = numberPattern.lastIndex;
    if (result.length > svgLimits.tokens) fail(`${field} has too many numbers`);
  }
  return result;
}

function format(value) {
  if (!Number.isFinite(value) || Math.abs(value) > 200000) fail('SVG coordinates exceed the pack coordinate limit');
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? '0' : String(rounded);
}

function multiply([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function point(matrix, x, y) {
  return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
}

function transform(source) {
  if (!source?.trim()) return identity;
  let result = identity;
  let at = 0;
  let count = 0;
  const pattern = /([A-Za-z]+)\s*\(([^()]*)\)/gy;
  while (at < source.length) {
    if (/[\s,]/.test(source[at])) { at++; continue; }
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (!match) fail(`Invalid SVG transform at ${at}`);
    if (++count > 128) fail('SVG transform has too many operations');
    const [, name, body] = match;
    const values = numbers(body, `SVG transform ${name}`);
    let matrix;
    if (name === 'translate' && [1, 2].includes(values.length)) matrix = [1, 0, 0, 1, values[0], values[1] ?? 0];
    if (name === 'scale' && [1, 2].includes(values.length)) matrix = [values[0], 0, 0, values[1] ?? values[0], 0, 0];
    if (name === 'rotate' && [1, 3].includes(values.length)) {
      const angle = values[0] * Math.PI / 180;
      const [x, y] = [values[1] ?? 0, values[2] ?? 0];
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      matrix = [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y];
    }
    if (name === 'matrix' && values.length === 6) matrix = values;
    if (!matrix) fail(`Unsupported or invalid SVG transform "${name}"`);
    result = multiply(result, matrix);
    at = pattern.lastIndex;
  }
  if (result.some(value => !Number.isFinite(value))) fail('SVG transform must be finite');
  return result;
}

function length(value, field, fallback) {
  const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|pt|pc|%)?\s*$/i.exec(value);
  if (!match) fail(`${field} must be a finite SVG dimension`);
  const units = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 };
  const unit = match[2]?.toLowerCase();
  if (unit === '%' && fallback === undefined) fail(`${field} must not be a percentage`);
  const parsed = unit === '%' ? Number(match[1]) * fallback / 100 : Number(match[1]) * (units[unit] ?? 1);
  if (!Number.isFinite(parsed)) fail(`${field} must be a finite SVG dimension`);
  return parsed;
}

function viewBox(node) {
  const width = node.attrs.width === undefined ? undefined : length(node.attrs.width, 'SVG width', 300);
  const height = node.attrs.height === undefined ? undefined : length(node.attrs.height, 'SVG height', 150);
  if ((width !== undefined && (width <= 0 || width > 200000)) || (height !== undefined && (height <= 0 || height > 200000))) fail('SVG width and height must be positive and within 200000');
  if (node.attrs.viewBox !== undefined) {
    const box = numbers(node.attrs.viewBox, 'SVG viewBox');
    if (box.length !== 4 || box.some(value => Math.abs(value) > 200000) || box[2] <= 0 || box[3] <= 0) fail('SVG viewBox must have four finite values and positive width and height');
    return box;
  }
  return [0, 0, width ?? 300, height ?? 150];
}

function xml(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > svgLimits.fileBytes) fail(`SVG must be text of at most ${svgLimits.fileBytes} bytes`);
  const input = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const stack = [];
  let root;
  let nodes = 0;
  let index = 0;
  const attrs = (raw) => {
    const values = Object.create(null);
    let at = 0;
    let count = 0;
    while (at < raw.length) {
      while (at < raw.length && /\s/.test(raw[at])) at++;
      if (at === raw.length) break;
      const attr = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
      attr.lastIndex = at;
      const match = attr.exec(raw);
      if (!match) fail(`Invalid SVG attribute at ${index + at}`);
      if (++count > svgLimits.attributes) fail('SVG element has too many attributes');
      const name = match[1];
      if (Object.hasOwn(values, name)) fail(`Duplicate SVG attribute "${name}"`);
      const value = match[2] ?? match[3];
      if (/[&<>]/.test(value)) fail('SVG entities and markup in attributes are not allowed');
      values[name] = value;
      at = attr.lastIndex;
    }
    return values;
  };
  while (index < input.length) {
    if (input[index] !== '<') {
      const end = input.indexOf('<', index);
      const value = input.slice(index, end < 0 ? input.length : end);
      if (/&(?:#(?:x[0-9a-f]+|\d+)|[A-Za-z_:][\w.:-]*);/i.test(value) || value.includes('&')) fail('SVG entities are not allowed');
      if (stack.length) stack.at(-1).text += value;
      else if (value.trim()) fail('SVG has text outside its root');
      index = end < 0 ? input.length : end;
      continue;
    }
    if (input.startsWith('<!--', index)) {
      const end = input.indexOf('-->', index + 4);
      if (end < 0) fail('Unclosed SVG comment');
      index = end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', index)) {
      const end = input.indexOf(']]>', index + 9);
      if (end < 0 || !stack.length) fail('Invalid SVG CDATA');
      stack.at(-1).text += input.slice(index + 9, end);
      index = end + 3;
      continue;
    }
    if (input.startsWith('<?', index)) {
      const end = input.indexOf('?>', index + 2);
      if (end < 0) fail('Unclosed SVG processing instruction');
      if (/xml-stylesheet/i.test(input.slice(index, end))) fail('External SVG stylesheets are not allowed');
      index = end + 2;
      continue;
    }
    if (input.startsWith('<!', index)) {
      if (/^<!\s*(?:doctype|entity)\b/i.test(input.slice(index))) fail('SVG DOCTYPE and entities are not allowed');
      fail('Unsupported SVG declaration');
    }
    let end = index + 1;
    let quote = '';
    for (; end < input.length; end++) {
      const character = input[end];
      if (quote) { if (character === quote) quote = ''; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === '>') break;
    }
    if (end === input.length) fail('Unclosed SVG element');
    const raw = input.slice(index + 1, end);
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      if (!stack.length || stack.at(-1).name !== name) fail(`Unmatched SVG closing tag "${name}" (unclosed element)`);
      stack.pop();
    } else {
      const head = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(raw);
      if (!head) fail('Invalid SVG element');
      const name = head[1];
      const selfClosing = /\/\s*$/.test(head[2]);
      const node = { name, tag: localName(name), attrs: attrs(selfClosing ? head[2].replace(/\/\s*$/, '') : head[2]), children: [], text: '' };
      if (++nodes > svgLimits.nodes) fail(`SVG has more than ${svgLimits.nodes} elements`);
      if (stack.length >= svgLimits.depth) fail(`SVG nests deeper than ${svgLimits.depth} elements`);
      if (stack.length) stack.at(-1).children.push(node);
      else {
        if (root) fail('SVG has more than one root');
        root = node;
      }
      if (!selfClosing) stack.push(node);
    }
    index = end + 1;
  }
  if (stack.length) fail(`Unclosed SVG element "${stack.at(-1).name}"`);
  if (!root || root.tag !== 'svg') fail('SVG root must be an svg element');
  return root;
}

function declarations(source) {
  const values = {};
  for (const entry of source.split(';')) {
    const colon = entry.indexOf(':');
    if (colon < 0) continue;
    const key = entry.slice(0, colon).trim().toLowerCase();
    if (paintKeys.has(key)) values[key] = entry.slice(colon + 1).trim().replace(/\s*!important$/i, '');
  }
  return values;
}

function rules(root) {
  const found = [];
  function visit(node) {
    if (node.tag === 'style') {
      if (/@import\b/i.test(node.text)) fail('External SVG stylesheets are not allowed');
      const source = node.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@[^{}]+\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
      for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (match[1].includes('@')) continue;
        for (const selector of match[1].split(',')) {
          const clean = selector.trim();
          const parts = /^(?:(\*|[A-Za-z][\w-]*))?(?:#([A-Za-z_][\w-]*))?(?:\.([A-Za-z_][\w-]*))*$/.exec(clean);
          if (!parts || !clean) continue;
          const classes = [...clean.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(value => value[1]);
          found.push({ tag: parts[1] && parts[1] !== '*' ? parts[1] : '', id: parts[2] ?? '', classes, declarations: declarations(match[2]), order: found.length });
        }
      }
    }
    node.children.forEach(visit);
  }
  visit(root);
  return found;
}

function styleOf(node, base, ruleset) {
  const attrs = { ...base };
  const classes = new Set((node.attrs.class ?? '').split(/\s+/).filter(Boolean));
  const matching = ruleset.filter(rule => (!rule.tag || rule.tag === node.tag) && (!rule.id || rule.id === node.attrs.id)
    && rule.classes.every(name => classes.has(name)));
  matching.sort((a, b) => (Number(Boolean(a.id)) * 100 + a.classes.length * 10 + Number(Boolean(a.tag)))
    - (Number(Boolean(b.id)) * 100 + b.classes.length * 10 + Number(Boolean(b.tag))) || a.order - b.order);
  for (const rule of matching) Object.assign(attrs, rule.declarations);
  for (const key of paintKeys) if (node.attrs[key] !== undefined) attrs[key] = node.attrs[key].trim();
  Object.assign(attrs, declarations(node.attrs.style ?? ''));
  for (const [key, value] of Object.entries(attrs)) {
    if (value === 'inherit' || value === 'unset') {
      if (base[key] !== undefined) attrs[key] = base[key];
      else delete attrs[key];
    } else if (value === 'initial') delete attrs[key];
  }
  return attrs;
}

function channel(value) {
  if (value.endsWith('%')) return Math.round(Math.min(100, Math.max(0, Number(value.slice(0, -1)))) * 255 / 100);
  return Math.round(Math.min(255, Math.max(0, Number(value))));
}

function opacity(value, field) {
  const parsed = value.endsWith('%') ? number(value.slice(0, -1), field) / 100 : number(value, field);
  if (parsed < 0 || parsed > 1) fail(`${field} must be from 0 to 1`);
  return parsed;
}

function colour(value, current = '#000000') {
  const input = value.trim().toLowerCase();
  if (input === 'none' || input === 'transparent') return { value: 'none', alpha: 1 };
  if (input === 'currentcolor') return { value: current, alpha: 1 };
  if (/^#[0-9a-f]{3,4}$/.test(input)) return { value: `#${[...input.slice(1, 4)].map(character => character.repeat(2)).join('')}`, alpha: input.length === 5 ? parseInt(input[4], 16) / 15 : 1 };
  if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(input)) return { value: input.slice(0, 7), alpha: input.length === 9 ? parseInt(input.slice(7), 16) / 255 : 1 };
  if (colourNames.has(input)) return { value: `#${colourNames.get(input)}`, alpha: 1 };
  const rgb = /^(rgb|rgba)\(([^()]*)\)$/.exec(input);
  if (rgb) {
    const values = rgb[2].trim().split(/[\s,/]+/);
    if (![3, 4].includes(values.length) || values.slice(0, 3).some(part => !/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(part))) return undefined;
    const alpha = values.length === 4 ? (values[3].endsWith('%') ? Number(values[3].slice(0, -1)) / 100 : Number(values[3])) : 1;
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) return undefined;
    return { value: `#${values.slice(0, 3).map(part => channel(part).toString(16).padStart(2, '0')).join('')}`, alpha };
  }
  return undefined;
}

function gradient(node) {
  const stops = node.children.filter(child => child.tag === 'stop').map(child => {
    const style = { ...child.attrs, ...declarations(child.attrs.style ?? '') };
    const value = style['stop-color'] ?? 'black';
    const parsed = colour(value);
    if (!parsed || parsed.value === 'none') return undefined;
    if (style['stop-opacity'] !== undefined) parsed.alpha *= opacity(style['stop-opacity'], 'SVG stop-opacity');
    const offset = style.offset ?? '0';
    const position = offset.endsWith('%') ? number(offset.slice(0, -1), 'SVG gradient offset') / 100 : number(offset, 'SVG gradient offset');
    if (position < 0 || position > 1) fail('SVG gradient offset must be from 0 to 1');
    return { position, colour: parsed };
  }).filter(Boolean).sort((a, b) => a.position - b.position);
  return stops[0]?.colour;
}

function paint(style, key, context) {
  const raw = style[key] ?? (key === 'fill' ? 'black' : 'none');
  if (raw.startsWith('url(')) {
    const ref = /^url\(\s*(['"]?)#([^)'"]+)\1\s*\)\s*(.*)$/.exec(raw);
    if (!ref) return { skipped: `Unsupported external ${key} reference` };
    const node = context.ids.get(ref[2]);
    if (!node || !['linearGradient', 'radialGradient'].includes(node.tag)) {
      const fallback = ref[3] ? colour(ref[3]) : undefined;
      if (fallback) {
        context.approximations.add(`Unknown ${key} reference #${ref[2]} reduced to its fallback colour`);
        return fallback;
      }
      return { skipped: `Unsupported ${key} reference #${ref[2]}` };
    }
    const resolved = gradient(node);
    if (!resolved) return { skipped: `Gradient #${ref[2]} has no usable solid colour` };
    context.approximations.add(`Gradient #${ref[2]} reduced to its first solid colour`);
    return resolved;
  }
  const current = style.color ? colour(style.color) : undefined;
  if (raw.toLowerCase() === 'currentcolor' && style.color && (!current || current.value === 'none')) return { skipped: `Unsupported SVG color "${style.color}"` };
  const parsed = colour(raw, current?.value ?? '#000000');
  return parsed ?? { skipped: `Unsupported ${key} colour "${raw}"` };
}

function effectivePaint(style, matrix, context) {
  const fill = paint(style, 'fill', context);
  const stroke = paint(style, 'stroke', context);
  if (fill.skipped) context.skipped.add(fill.skipped);
  if (stroke.skipped) context.skipped.add(stroke.skipped);
  const fillOpacity = style['fill-opacity'] === undefined ? 1 : opacity(style['fill-opacity'], 'SVG fill-opacity');
  const strokeOpacity = style['stroke-opacity'] === undefined ? 1 : opacity(style['stroke-opacity'], 'SVG stroke-opacity');
  if (fillOpacity !== strokeOpacity && fill.value !== 'none' && stroke.value !== 'none') {
    context.approximations.add('Separate fill and stroke opacity reduced to a single path opacity');
  }
  if (fill.alpha !== undefined && fill.alpha !== 1) context.approximations.add('Alpha in fill colour reduced to path opacity');
  if (stroke.alpha !== undefined && stroke.alpha !== 1) context.approximations.add('Alpha in stroke colour reduced to path opacity');
  const alpha = (fill.value !== 'none' ? (fill.alpha ?? 1) * fillOpacity : (stroke.alpha ?? 1) * strokeOpacity);
  const overall = opacity(style.opacity, 'SVG opacity');
  const output = { fill: fill.value ?? 'none', stroke: stroke.value ?? 'none' };
  if (overall * alpha < 1) output.opacity = Number((overall * alpha).toFixed(6));
  if (style['fill-rule'] && !['nonzero', 'evenodd'].includes(style['fill-rule'])) fail('SVG fill-rule must be nonzero or evenodd');
  if (style['fill-rule'] === 'evenodd') output.fillRule = 'evenodd';
  const [a, b, c, d] = matrix;
  const [sx, sy] = [Math.hypot(a, b), Math.hypot(c, d)];
  if (output.stroke !== 'none') {
    const width = style['stroke-width'] === undefined ? 1 : length(style['stroke-width'], 'SVG stroke-width');
    if (width < 0) fail('SVG stroke-width cannot be negative');
    if (width > 0 && Math.abs(sx - sy) > 1e-9) context.approximations.add('Non-uniform transform approximates stroke width');
    const scaled = width * Math.sqrt(sx * sy);
    if (scaled > 100) context.skipped.add('Transformed SVG stroke-width exceeds the pack limit of 100');
    output.strokeWidth = Number(scaled.toFixed(6));
    if (style['stroke-linecap'] === 'round') output.round = true;
    if (style['stroke-linecap'] && !['butt', 'round', 'square'].includes(style['stroke-linecap'])) fail('Unsupported SVG stroke-linecap');
    if (style['stroke-linecap'] === 'square') context.approximations.add('Square stroke caps reduced to butt caps');
    if (style['stroke-linejoin'] && !['miter', 'round', 'bevel'].includes(style['stroke-linejoin'])) fail('Unsupported SVG stroke-linejoin');
    if (style['stroke-linejoin'] && style['stroke-linejoin'] !== 'round') context.approximations.add('Stroke joins reduced to round joins');
  }
  return output;
}

const arities = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

function pathCommands(source) {
  const input = source.trim();
  if (!input) return [];
  let at = 0;
  let op = '';
  let current = [0, 0];
  let start = [0, 0];
  let prior = '';
  let control = null;
  const result = [];
  function push(command, values) {
    if (result.length >= svgLimits.tokens) fail('SVG path has too many commands');
    result.push([command, ...values]);
  }
  function take() {
    while (at < input.length && /[\s,]/.test(input[at])) at++;
    if (at === input.length) return undefined;
    numberPattern.lastIndex = at;
    const match = numberPattern.exec(input);
    if (!match) return undefined;
    at = numberPattern.lastIndex;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) fail('Invalid SVG path number');
    return value;
  }
  while (at < input.length) {
    while (at < input.length && /[\s,]/.test(input[at])) at++;
    if (at === input.length) {
      if (input.at(-1) === ',') fail('SVG path ends with a comma');
      break;
    }
    if (/[A-Za-z]/.test(input[at])) {
      if (!Object.hasOwn(arities, input[at].toUpperCase())) fail(`Unsupported SVG path command "${input[at]}"`);
      op = input[at++];
      if (op.toUpperCase() === 'Z') {
        push('Z', []);
        current = start;
        prior = 'Z';
        control = null;
        op = '';
        continue;
      }
    } else if (!op) fail('SVG path must start with a move command');
    const upper = op.toUpperCase();
    const relative = op !== upper;
    const values = [];
    for (let index = 0; index < arities[upper]; index++) {
      if (upper === 'A' && (index === 3 || index === 4)) while (at < input.length && /[\s,]/.test(input[at])) at++;
      if (upper === 'A' && (index === 3 || index === 4) && /[01]/.test(input[at] ?? '')) {
        values.push(Number(input[at++]));
      } else {
        const value = take();
        if (value === undefined) fail(`Invalid SVG path arguments for ${op}`);
        values.push(value);
      }
    }
    if (upper === 'A' && (values[3] !== 0 && values[3] !== 1 || values[4] !== 0 && values[4] !== 1)) fail('SVG arc flags must be 0 or 1');
    const position = (x, y) => relative ? [current[0] + x, current[1] + y] : [x, y];
    if (upper === 'M') {
      if (!result.length && relative) current = [0, 0];
      current = position(values[0], values[1]);
      start = current;
      push('M', current);
      op = relative ? 'l' : 'L';
    } else if (upper === 'L') {
      current = position(values[0], values[1]);
      push('L', current);
    } else if (upper === 'H') {
      current = [relative ? current[0] + values[0] : values[0], current[1]];
      push('L', current);
    } else if (upper === 'V') {
      current = [current[0], relative ? current[1] + values[0] : values[0]];
      push('L', current);
    } else if (upper === 'C' || upper === 'S') {
      const one = upper === 'C' ? position(values[0], values[1]) : prior === 'C' || prior === 'S' ? [2 * current[0] - control[0], 2 * current[1] - control[1]] : current;
      const offset = upper === 'C' ? 2 : 0;
      const two = position(values[offset], values[offset + 1]);
      const end = position(values[offset + 2], values[offset + 3]);
      push('C', [...one, ...two, ...end]);
      control = two;
      current = end;
    } else if (upper === 'Q' || upper === 'T') {
      const one = upper === 'Q' ? position(values[0], values[1]) : prior === 'Q' || prior === 'T' ? [2 * current[0] - control[0], 2 * current[1] - control[1]] : current;
      const offset = upper === 'Q' ? 2 : 0;
      const end = position(values[offset], values[offset + 1]);
      push('Q', [...one, ...end]);
      control = one;
      current = end;
    } else if (upper === 'A') {
      const end = position(values[5], values[6]);
      push('A', [Math.abs(values[0]), Math.abs(values[1]), ...values.slice(2, 5), ...end]);
      current = end;
    }
    if (!['C', 'S', 'Q', 'T'].includes(upper)) control = null;
    prior = upper;
    if (!result.length || result[0][0] !== 'M') fail('SVG path must start with a move command');
  }
  return result;
}

function arcGeometry([x1, y1], [rxIn, ryIn, rotation, large, sweep, x2, y2]) {
  let rx = rxIn;
  let ry = ryIn;
  const phi = rotation * Math.PI / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const [dx, dy] = [(x1 - x2) / 2, (y1 - y2) / 2];
  const x = cos * dx + sin * dy;
  const y = -sin * dx + cos * dy;
  const lambda = x * x / (rx * rx) + y * y / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const numerator = rx * rx * ry * ry - rx * rx * y * y - ry * ry * x * x;
  const denominator = rx * rx * y * y + ry * ry * x * x;
  const factor = Math.sqrt(Math.max(0, numerator / denominator)) * (large === sweep ? -1 : 1);
  const [cx, cy] = [factor * rx * y / ry, -factor * ry * x / rx];
  const center = [cos * cx - sin * cy + (x1 + x2) / 2, sin * cx + cos * cy + (y1 + y2) / 2];
  const start = Math.atan2((y - cy) / ry, (x - cx) / rx);
  let delta = Math.atan2((-y - cy) / ry, (-x - cx) / rx) - start;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  return { rx, ry, phi, center, start, delta };
}

function arcToCubics(from, args, matrix, context) {
  const arc = arcGeometry(from, args);
  const { rx, ry, phi, center, start, delta } = arc;
  const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 4)));
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const at = angle => [center[0] + rx * cos * Math.cos(angle) - ry * sin * Math.sin(angle), center[1] + rx * sin * Math.cos(angle) + ry * cos * Math.sin(angle)];
  const derivative = angle => [-rx * cos * Math.sin(angle) - ry * sin * Math.cos(angle), -rx * sin * Math.sin(angle) + ry * cos * Math.cos(angle)];
  const segments = [];
  for (let index = 0; index < count; index++) {
    const a = start + delta * index / count;
    const b = start + delta * (index + 1) / count;
    const factor = 4 / 3 * Math.tan((b - a) / 4);
    const p1 = at(a);
    const p2 = at(b);
    const d1 = derivative(a);
    const d2 = derivative(b);
    const end = index === count - 1 ? args.slice(5) : p2;
    segments.push(['C', ...point(matrix, p1[0] + factor * d1[0], p1[1] + factor * d1[1]),
      ...point(matrix, p2[0] - factor * d2[0], p2[1] - factor * d2[1]), ...point(matrix, ...end)]);
  }
  context.approximations.add('Non-uniform SVG arc converted to cubic curves');
  return segments;
}

function transformed(commands, matrix, context) {
  const [a, b, c, d] = matrix;
  const [sx, sy] = [Math.hypot(a, b), Math.hypot(c, d)];
  const uniform = Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy, 1) && Math.abs(a * c + b * d) <= 1e-9 * Math.max(sx * sy, 1);
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < 1e-12) {
    if (commands.length > 1) context.approximations.add('Singular SVG transform collapses geometry');
  }
  let current = [0, 0];
  let start = [0, 0];
  const output = [];
  for (const [op, ...values] of commands) {
    if (op === 'Z') {
      output.push(['Z']);
      current = start;
    } else if (op === 'A') {
      if (!values[0] || !values[1]) {
        output.push(['L', ...point(matrix, values[5], values[6])]);
      } else if (current[0] === values[5] && current[1] === values[6]) continue;
      else if (uniform && sx) {
        const angle = Math.atan2(b, a) * 180 / Math.PI;
        const raw = determinant < 0 ? angle - values[2] : angle + values[2];
        const rotation = raw > 90 ? raw - 180 : raw < -90 ? raw + 180 : raw;
        output.push(['A', values[0] * sx, values[1] * sx, rotation, values[3], determinant < 0 ? 1 - values[4] : values[4],
          ...point(matrix, values[5], values[6])]);
      } else output.push(...arcToCubics(current, values, matrix, context));
      current = values.slice(5);
    } else {
      const converted = [];
      for (let index = 0; index < values.length; index += 2) converted.push(...point(matrix, values[index], values[index + 1]));
      output.push([op, ...converted]);
      current = values.slice(-2);
      if (op === 'M') start = current;
    }
  }
  return output;
}

function primitive(node) {
  const attr = (key, fallback = 0) => node.attrs[key] === undefined ? fallback : number(node.attrs[key], `SVG ${key}`);
  const [x, y] = [attr('x'), attr('y')];
  if (node.tag === 'path') return pathCommands(node.attrs.d ?? '');
  if (node.tag === 'line') return [['M', attr('x1'), attr('y1')], ['L', attr('x2'), attr('y2')]];
  if (node.tag === 'polyline' || node.tag === 'polygon') {
    const points = numbers(node.attrs.points ?? '', 'SVG points');
    if (points.length % 2) fail('SVG points must be coordinate pairs');
    if (!points.length) return [];
    const result = [['M', points[0], points[1]]];
    for (let index = 2; index < points.length; index += 2) result.push(['L', points[index], points[index + 1]]);
    if (node.tag === 'polygon') result.push(['Z']);
    return result;
  }
  if (node.tag === 'rect') {
    const [w, h] = [attr('width'), attr('height')];
    if (w < 0 || h < 0) fail('SVG rect width and height cannot be negative');
    if (!w || !h) return [];
    const rx = Math.min(w / 2, attr('rx', node.attrs.ry === undefined ? 0 : attr('ry')));
    const ry = Math.min(h / 2, attr('ry', node.attrs.rx === undefined ? 0 : attr('rx')));
    if (rx < 0 || ry < 0) fail('SVG rect radii cannot be negative');
    if (!rx || !ry) return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
    return [['M', x + rx, y], ['L', x + w - rx, y], ['A', rx, ry, 0, 0, 1, x + w, y + ry],
      ['L', x + w, y + h - ry], ['A', rx, ry, 0, 0, 1, x + w - rx, y + h],
      ['L', x + rx, y + h], ['A', rx, ry, 0, 0, 1, x, y + h - ry],
      ['L', x, y + ry], ['A', rx, ry, 0, 0, 1, x + rx, y], ['Z']];
  }
  const [cx, cy] = [attr('cx'), attr('cy')];
  const rx = attr(node.tag === 'circle' ? 'r' : 'rx');
  const ry = attr(node.tag === 'circle' ? 'r' : 'ry');
  if (rx < 0 || ry < 0) fail('SVG ellipse radii cannot be negative');
  if (!rx || !ry) return [];
  return [['M', cx + rx, cy], ['A', rx, ry, 0, 0, 1, cx, cy + ry], ['A', rx, ry, 0, 0, 1, cx - rx, cy],
    ['A', rx, ry, 0, 0, 1, cx, cy - ry], ['A', rx, ry, 0, 0, 1, cx + rx, cy], ['Z']];
}

function data(commands) {
  return commands.map(([op, ...values]) => op + values.map(format).join(' ')).join(' ');
}

function geometryPaths(root, box) {
  const context = { ids: new Map(), skipped: new Set(), approximations: new Set(), paths: [] };
  const ruleset = rules(root);
  function index(node) {
    if (node.attrs.id) {
      if (context.ids.has(node.attrs.id)) fail(`Duplicate SVG id "${node.attrs.id}"`);
      context.ids.set(node.attrs.id, node);
    }
    if (unsupported.has(node.tag)) context.skipped.add(`Unsupported SVG ${node.tag}`);
    const href = node.attrs.href ?? node.attrs['xlink:href'];
    if (node.tag === 'use' && href && !href.startsWith('#')) context.skipped.add('Unsupported external use');
    if (node.attrs.filter || node.attrs.mask || node.attrs['clip-path'] || /(?:filter|mask|clip-path)\s*:/i.test(node.attrs.style ?? '')) context.skipped.add('Unsupported SVG filter, mask or clip-path');
    node.children.forEach(index);
  }
  index(root);
  function walk(node, base, parent, stack = [], referenced = false, parentOpacity = 1) {
    if (metadata.has(node.tag) || node.tag === 'style' || node.tag === 'defs' || node.tag === 'linearGradient' || node.tag === 'radialGradient' || node.tag === 'stop') return;
    if (unsupported.has(node.tag)) return;
    if (node.tag === 'symbol' && !referenced) return;
    if (stack.length >= svgLimits.depth) { context.skipped.add('SVG use reference nests too deeply'); return; }
    const style = styleOf(node, base, ruleset);
    if (style.display === 'none') return;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') {
      if (node.tag !== 'g' && node.tag !== 'svg') return;
    }
    const ownOpacity = style.opacity === undefined ? 1 : opacity(style.opacity, 'SVG opacity');
    const effectiveOpacity = parentOpacity * ownOpacity;
    if (ownOpacity !== 1 && (node.tag === 'g' || node.tag === 'svg') && node.children.length > 1) context.approximations.add('Group opacity is applied to individual paths');
    const childStyle = { ...style };
    delete childStyle.opacity;
    let matrix = multiply(parent, transform(node.attrs.transform));
    if (node.tag === 'use') {
      const href = node.attrs.href ?? node.attrs['xlink:href'] ?? '';
      if (!href.startsWith('#')) { context.skipped.add('Unsupported external use'); return; }
      const target = context.ids.get(href.slice(1));
      if (!target) { context.skipped.add(`Unknown SVG use #${href.slice(1)}`); return; }
      if (stack.includes(target)) { context.skipped.add('SVG use reference cycle'); return; }
      const [x, y] = [number(node.attrs.x ?? '0', 'SVG use x'), number(node.attrs.y ?? '0', 'SVG use y')];
      matrix = multiply(matrix, [1, 0, 0, 1, x, y]);
      if (target.tag === 'symbol' && target.attrs.viewBox !== undefined && node.attrs.width !== undefined && node.attrs.height !== undefined) {
        const [vx, vy, vw, vh] = viewBox(target);
        const width = length(node.attrs.width, 'SVG use width');
        const height = length(node.attrs.height, 'SVG use height');
        const scale = Math.min(width / vw, height / vh);
        matrix = multiply(matrix, [scale, 0, 0, scale, (width - vw * scale) / 2 - vx * scale, (height - vh * scale) / 2 - vy * scale]);
      }
      walk(target, childStyle, matrix, [...stack, target], true, effectiveOpacity);
      return;
    }
    if (svgElements.has(node.tag)) {
      const commands = primitive(node);
      if (commands.length < 2 && commands[0]?.[0] !== 'M') return;
      const d = data(transformed(commands, matrix, context));
      if (!d.match(/[LCQAZ]/)) return;
      const paintValue = effectivePaint({ ...style, opacity: String(effectiveOpacity) }, matrix, context);
      if (paintValue.fill === 'none' && paintValue.stroke === 'none') return;
      context.paths.push({ ...paintValue, icon: { viewBox: box, d } });
      return;
    }
    if (containers.has(node.tag)) {
      if (node.tag === 'a' && (node.attrs.href || node.attrs['xlink:href'])) context.skipped.add('Unsupported SVG link');
      node.children.forEach(child => walk(child, childStyle, matrix, stack, false, effectiveOpacity));
      return;
    }
    context.skipped.add(`Unsupported SVG ${node.tag}`);
  }
  walk(root, {}, identity);
  const merged = [];
  for (const entry of context.paths) {
    const previous = merged.at(-1);
    const paintValue = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'icon'));
    const previousPaint = previous && Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'icon'));
    if (previous && JSON.stringify(canonical(paintValue)) === JSON.stringify(canonical(previousPaint))) previous.icon.d += ` ${entry.icon.d}`;
    else merged.push(entry);
  }
  if (merged.length > packLimits.paths) context.skipped.add(`More than ${packLimits.paths} paths after merging adjacent identical paint`);
  if (merged.some(entry => entry.icon.d.length > packLimits.icon)) context.skipped.add(`A merged path exceeds ${packLimits.icon} characters`);
  if (!merged.length) context.skipped.add('SVG has no drawable geometry');
  return { paths: merged, skipped: [...context.skipped].sort(compare), approximations: [...context.approximations].sort(compare) };
}

function slug(value, fallback = 'icon') {
  const result = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!result) return fallback;
  return /^[a-z]/.test(result) ? result : `${fallback}-${result}`;
}

function friendly(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ').trim().split(/\s+/).filter(Boolean)
    .map(word => word === word.toUpperCase() ? word : word[0].toUpperCase() + word.slice(1)).join(' ') || 'Icon';
}

function iconStem(file) {
  const stem = file.split('/').at(-1).replace(/\.svg$/i, '');
  if (/^(?:arch|res)_/i.test(stem)) {
    return stem.replace(/^(?:arch|res)_/i, '').replace(/(?:^|_)(?:16|32|48|64)(?:_(?:dark|light))?$/i, '');
  }
  return stem.replace(/^\d+-icon-service-(?=.+$)/i, '');
}

function filenameName(file) {
  const stem = iconStem(file);
  if (/(?:^|\/)(?:arch|res)_/i.test(file)) {
    const words = stem.replace(/[_\-.]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (words.length) words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    return (words.join(' ') || 'Icon').slice(0, 80).trim();
  }
  return friendly(stem).slice(0, 80).trim();
}

function category(value) {
  if (value === undefined) return { id: 'icons', name: 'Icons' };
  const label = text(value, 'mapping category');
  const id = slug(label, 'category').slice(0, 32).replace(/-+$/, '');
  return { id, name: label === id ? friendly(id) : label };
}

function shapeOf(id, name, categoryId, keywords, size, paths) {
  const small = size < 32;
  return {
    id, name, category: categoryId, ...(keywords.length ? { keywords: [...new Set(keywords)].sort(compare) } : {}),
    size: [size, Math.min(packLimits.size, size + 24)], resize: 'aspect', outline: 'box',
    geometry: paths.map(entry => ({ ...entry, frame: { x: 0, y: 0, width: 'w', height: small ? 'h-min(24,h/4)' : 'h-24' } })),
    ports: [{ id: 'north', x: 'w/2', y: 0, dir: 'north' }, { id: 'east', x: 'w', y: small ? '(h-min(24,h/4))/2' : '(h-24)/2', dir: 'east' },
      { id: 'south', x: 'w/2', y: small ? 'h-min(24,h/4)' : 'h-24', dir: 'south' }, { id: 'west', x: 0, y: small ? '(h-min(24,h/4))/2' : '(h-24)/2', dir: 'west' }],
    textBox: { x: 2, y: small ? 'h-min(22,h/4)' : 'h-22', width: 'w-4', height: small ? 'min(22,h/4)' : 22 },
  };
}

export function convertSvg(source, options = {}) {
  const id = options.id ?? 'fixture';
  const name = options.name ?? 'Fixture';
  const size = options.size ?? 64;
  if (!idPattern.test(id)) fail(`Invalid shape id "${id}"`);
  text(name, 'shape name');
  if (!Number.isInteger(size) || size < 1 || size > packLimits.size) fail(`--size must be an integer from 1 to ${packLimits.size}`);
  const keywords = options.keywords ?? [];
  if (!Array.isArray(keywords) || keywords.length > packLimits.keywords || keywords.some(word => blank(word) || word.trim().length > packLimits.keyword)) fail('mapping keywords must contain at most 24 words of at most 40 characters');
  if (!options.paths) {
    inspectIconSvg(source);
    const root = /<svg\b[^>]*>/i.exec(source)?.[0];
    if (!root) fail('SVG root must be an svg element');
    if (!/<(?:path|rect|circle|ellipse|line|polyline|polygon|use|image|text)\b/i.test(source)) return { status: 'skipped', reasons: ['SVG has no drawable geometry'] };
    const shape = shapeOf(id, name, options.category ?? 'icons', keywords.map(word => word.trim()), size,
      [{ svg: source, ...(options.tile ? { tile: true } : {}), frame: { x: 0, y: 0, width: 'w', height: size < 32 ? 'h-min(24,h/4)' : 'h-24' } }]);
    shape.labelTitle = true;
    return { status: 'exact', reasons: [], shape };
  }
  const root = xml(source);
  const box = viewBox(root);
  const result = geometryPaths(root, box);
  if (result.skipped.length) return { status: 'skipped', reasons: result.skipped };
  const shape = shapeOf(id, name, options.category ?? 'icons', keywords.map(word => word.trim()), size, result.paths);
  return { status: result.approximations.length ? 'approximated' : 'exact', reasons: result.approximations, shape };
}

function glob(pattern) {
  if (blank(pattern) || pattern.length > 240 || pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').some(part => part === '..')) fail('mapping patterns must be relative file patterns of at most 240 characters');
  let source = '';
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === '*' && pattern[index + 1] === '*') {
      if (pattern[index + 2] === '/') { source += '(?:.*/)?'; index += 2; }
      else { source += '.*'; index++; }
    } else if (character === '*') source += '[^/]*';
    else if (character === '?') source += '[^/]';
    else if (character === '[') {
      const end = pattern.indexOf(']', index + 1);
      if (end < 0) fail(`Invalid mapping pattern "${pattern}"`);
      const content = pattern.slice(index + 1, end);
      if (!/^[A-Za-z0-9_-]+$/.test(content)) fail(`Invalid mapping pattern "${pattern}"`);
      source += `[${content}]`;
      index = end;
    } else source += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'i');
}

function mapping(source) {
  if (source === undefined) return [];
  const data = JSON.parse(source);
  scanJsonKeys(source);
  let entries;
  if (Array.isArray(data)) {
    entries = data.map(entry => {
      if (!isRecord(entry)) fail('mapping entries must be objects');
      const { pattern, file, match, ...fields } = entry;
      return [pattern ?? file ?? match, fields];
    });
  } else if (isRecord(data)) {
    if (typeof (data.pattern ?? data.file ?? data.match) === 'string') return mapping(JSON.stringify([data]));
    const wrapper = ['files', 'patterns', 'mappings', 'mapping'].find(key => Array.isArray(data[key]) || isRecord(data[key]));
    if (wrapper && Object.keys(data).every(key => key === wrapper || key === 'version' || key === 'packId')) {
      if (data.version !== undefined) text(data.version, 'mapping version');
      if (data.packId !== undefined && (typeof data.packId !== 'string' || !idPattern.test(data.packId))) fail(`Invalid mapping pack ID "${data.packId}"`);
      return mapping(JSON.stringify(data[wrapper]));
    }
    entries = Object.entries(data);
  } else {
    fail('mapping must be an object or array');
  }
  if (entries.length > 4096) fail('mapping has more than 4096 patterns');
  return entries.map(([pattern, fields]) => {
    if (blank(pattern) || !isRecord(fields)) fail('mapping must associate a filename pattern with an object');
    for (const key of Object.keys(fields)) if (!['id', 'name', 'category', 'keywords'].includes(key)) fail(`Unknown mapping field "${key}"`);
    if (fields.id !== undefined && (typeof fields.id !== 'string' || !idPattern.test(fields.id))) fail(`Invalid mapping id "${fields.id}"`);
    if (fields.name !== undefined) text(fields.name, 'mapping name');
    if (fields.category !== undefined) text(fields.category, 'mapping category');
    if (fields.keywords !== undefined && (!Array.isArray(fields.keywords) || fields.keywords.length > packLimits.keywords
      || fields.keywords.some(word => blank(word) || word.trim().length > packLimits.keyword))) fail('mapping keywords must contain at most 24 words of at most 40 characters');
    const filename = pattern.split('/').at(-1);
    const specific = !/[?*]/.test(filename) && !filename.includes('[');
    return { pattern, regex: glob(pattern), fields, specific,
      rank: (pattern.match(/[A-Za-z0-9_-]/g) ?? []).length + (pattern.includes('/') ? 1 : 0) };
  });
}

function matched(file, ruleset) {
  const basename = file.split('/').at(-1);
  const stem = basename.replace(/\.svg$/i, '');
  return ruleset.filter(rule => rule.regex.test(file) || (!rule.pattern.includes('/') && (rule.regex.test(basename)
    || (!rule.pattern.includes('.') && rule.regex.test(stem)))))
    .sort((a, b) => Number(b.specific) - Number(a.specific) || b.rank - a.rank)[0]?.fields ?? {};
}

function metadataFor(files, ruleset) {
  const explicit = new Set();
  for (const file of files) {
    file.fields = matched(file.name, ruleset);
    if (file.fields.id) {
      if (explicit.has(file.fields.id)) fail(`Duplicate mapped shape id "${file.fields.id}"`);
      explicit.add(file.fields.id);
    }
  }
  const used = new Set(explicit);
  return files.map(file => {
    if (file.fields.id) file.id = file.fields.id;
    else {
      const base = slug(iconStem(file.name), 'icon').slice(0, 32).replace(/-+$/, '');
      let candidate = base;
      for (let suffix = 2; used.has(candidate); suffix++) candidate = `${base.slice(0, 32 - String(suffix).length - 1).replace(/-+$/, '')}-${suffix}`;
      used.add(candidate);
      file.id = candidate;
    }
    file.friendly = file.fields.name?.trim() ?? filenameName(file.name);
    file.category = category(file.fields.category);
    return file;
  });
}

async function exists(file) {
  try {
    return await lstat(file);
  } catch (error) {
    // Linux reports ENOTDIR for a child of a regular file; walking parents gives the same diagnostic everywhere.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

async function read(file, max) {
  const initial = await lstat(file);
  if (initial.isSymbolicLink()) fail(`${file}: symbolic links are not read`);
  if (!initial.isFile()) fail(`${file}: expected a regular file`);
  if (initial.size > max) fail(`${file}: exceeds the ${max}-byte file limit`);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== initial.dev || stat.ino !== initial.ino || stat.size !== initial.size) fail(`${file}: file changed while opening`);
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = (await handle.read(buffer, length, buffer.length - length)).bytesRead;
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) fail(`${file}: file size changed while reading`);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
  } finally { await handle.close(); }
}

async function collect(directory) {
  const initial = await lstat(directory);
  if (initial.isSymbolicLink() || !initial.isDirectory()) fail(`${directory}: input must be a regular directory, not a symbolic link`);
  const files = [];
  let entries = 0;
  async function walk(current, relative, depth) {
    if (depth > svgLimits.depth) fail(`SVG input exceeds ${svgLimits.depth} directory levels`);
    const children = await readdir(current, { withFileTypes: true });
    children.sort((a, b) => compare(a.name, b.name));
    for (const child of children) {
      if (++entries > svgLimits.entries) fail(`SVG input exceeds ${svgLimits.entries} directory entries`);
      if (child.isSymbolicLink()) continue;
      const local = relative ? `${relative}/${child.name}` : child.name;
      const target = path.join(current, child.name);
      if (child.isDirectory()) await walk(target, local, depth + 1);
      else if (child.isFile() && /\.svg$/i.test(child.name)) {
        if (files.length >= svgLimits.files) fail(`SVG input exceeds ${svgLimits.files} files`);
        files.push({ name: local, path: target });
      }
    }
  }
  await walk(directory, '', 0);
  if (!files.length) fail('No SVG files found in the input directory');
  return files.sort((a, b) => compare(a.name, b.name));
}

function contained(parent, target) {
  const relative = path.relative(parent, target);
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function outputLocation(input, output) {
  const inputPath = path.resolve(input);
  const outputPath = path.resolve(output);
  if (contained(inputPath, outputPath)) fail('Output directory must not be inside the SVG input directory');
  if (await exists(outputPath)) fail(`${output}: already exists; nothing was overwritten`);
  let current = path.dirname(outputPath);
  while (true) {
    const stat = await exists(current);
    if (stat) {
      if (stat.isSymbolicLink()) fail(`${current}: output must not traverse a symbolic link`);
      if (!stat.isDirectory()) fail(`${current}: output parent must be a directory`);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const resolvedInput = await realpath(inputPath);
  const parent = path.dirname(outputPath);
  const resolvedParent = await nearestParent(parent);
  if (contained(resolvedInput, path.join(resolvedParent, path.relative(parent, outputPath)))) fail('Output directory must not be inside the SVG input directory');
  return outputPath;
}

async function nearestParent(directory) {
  let current = directory;
  let suffix = '';
  while (!(await exists(current))) {
    suffix = path.join(path.basename(current), suffix);
    current = path.dirname(current);
  }
  return path.join(await realpath(current), suffix);
}

function argumentsOf(args) {
  if (args.length < 2) fail('pack-from-svg requires INPUT_DIR and OUT_DIR');
  const [input, output, ...rest] = args;
  const flags = {};
  for (let index = 0; index < rest.length; index++) {
    const option = rest[index];
    const equals = option.indexOf('=');
    const key = equals < 0 ? option : option.slice(0, equals);
    if (!['--id', '--name', '--license', '--origin', '--map', '--size', '--split', '--strict', '--paths'].includes(key)) fail(`Unknown option "${key}"`);
    if (Object.hasOwn(flags, key)) fail(`Duplicate option "${key}"`);
    if (key === '--strict' || key === '--paths') {
      if (equals >= 0) fail(`${key} takes no value`);
      flags[key] = true;
    } else {
      const value = equals >= 0 ? option.slice(equals + 1) : rest[++index];
      if (blank(value) || value.startsWith('--')) fail(`${key} requires a value`);
      flags[key] = value;
    }
  }
  for (const key of ['--id', '--name', '--license', '--origin']) if (blank(flags[key])) fail(`${key} is required and must not be empty`);
  if (!idPattern.test(flags['--id'])) fail('--id must match [a-z][a-z0-9-]{0,31}');
  if (['basic', 'flowchart', 'symbols', 'annotation', 'azure-groups', 'aws-groups'].includes(flags['--id'])) fail(`--id "${flags['--id']}" is reserved for a built-in pack`);
  text(flags['--name'], '--name');
  text(flags['--license'], '--license');
  text(flags['--origin'], '--origin');
  if (flags['--size'] !== undefined && !/^\d+$/.test(flags['--size'])) fail(`--size must be an integer from 1 to ${packLimits.size}`);
  const size = flags['--size'] === undefined ? 64 : Number(flags['--size']);
  if (!Number.isInteger(size) || size < 1 || size > packLimits.size) fail(`--size must be an integer from 1 to ${packLimits.size}`);
  if (flags['--split'] !== undefined && !['category', 'count'].includes(flags['--split'])) fail('--split must be category or count');
  return { input, output, id: flags['--id'], name: flags['--name'].trim(), license: flags['--license'].trim(), origin: flags['--origin'].trim(),
    map: flags['--map'], size, split: flags['--split'] ?? 'count', strict: flags['--strict'] === true, paths: flags['--paths'] === true };
}

function bins(shapes, { size, icon } = {}) {
  const groups = [];
  let current = [];
  let iconLength = 0;
  const categories = new Set();
  const original = shapes.some(shape => shape.geometry.some(entry => entry.svg !== undefined));
  size ??= original ? packLimits.shapes : 512;
  icon ??= original ? packLimits.svgTotal : packLimits.iconTotal;
  function reset() { current = []; iconLength = 0; categories.clear(); }
  for (const shape of shapes) {
    const length = shape.geometry.reduce((sum, entry) => sum + (entry.svg ? packByteLength(JSON.stringify(entry.svg)) + 2 : entry.icon.d.length), 0);
    const nextCategories = new Set(categories);
    nextCategories.add(shape.category);
    if (current.length && (current.length >= size || iconLength + length > Math.min(icon, packLimits.bytes - 65536) || nextCategories.size > packLimits.categories)) {
      groups.push(current);
      reset();
      categories.add(shape.category);
    } else categories.add(shape.category);
    current.push(shape);
    iconLength += length;
  }
  if (current.length) groups.push(current);
  return groups;
}

function packId(prefix, suffix) {
  const id = suffix ? `${prefix}-${suffix}` : prefix;
  if (!idPattern.test(id)) fail(`Generated pack id "${id}" exceeds 32 characters; use a shorter --id`);
  return id;
}

function packName(name, suffix) {
  if (!suffix) return name;
  const tail = ` - ${suffix}`;
  if (name.length + tail.length <= 80) return name + tail;
  if (tail.length >= 80) return suffix.slice(0, 80);
  return `${name.slice(0, 80 - tail.length).trimEnd()}${tail}`;
}

function groupsOf(shapes, options) {
  const categories = new Map();
  for (const shape of shapes) {
    if (!categories.has(shape.category)) categories.set(shape.category, []);
    categories.get(shape.category).push(shape);
  }
  if (options.split === 'category' && categories.size > 1) {
    return [...categories].sort(([a], [b]) => compare(a, b)).flatMap(([id, entries]) => {
      const groups = bins(entries);
      return groups.map((shapes, index) => ({ shapes, id, suffix: groups.length > 1 ? String(index + 1) : '', category: true }));
    });
  }
  if (options.split === 'category' && categories.size === 1) {
    const [id, entries] = [...categories][0];
    const groups = bins(entries);
    return groups.map((shapes, index) => ({ shapes, id, suffix: groups.length > 1 ? String(index + 1) : '', category: groups.length > 1 && id !== 'icons' }));
  }
  const groups = bins(shapes);
  return groups.map((shapes, index) => ({ shapes, suffix: groups.length > 1 ? String(index + 1) : '', category: false }));
}

export function makePacks(shapes, categories, options) {
  const groups = groupsOf(shapes, options);
  return groups.map(group => {
    const id = packId(options.id, group.category ? [group.id, group.suffix].filter(Boolean).join('-') : group.suffix);
    const label = group.category ? categories.get(group.id) : group.suffix;
    const name = packName(options.name, label);
    const names = [...new Set(group.shapes.map(shape => shape.category))].sort(compare).map(id => ({ id, name: categories.get(id) }));
    const pack = { format: 1, id, name, version: '1.0.0', license: options.license, origin: options.origin, categories: names,
      shapes: group.shapes.slice().sort((a, b) => compare(a.id, b.id)) };
    const validation = validatePack(pack);
    if (!validation.ok) fail(`Invalid generated shape pack "${id}": ${validation.errors.join('; ')}`);
    return { pack, filename: `${id}.ledgerpack.json`, source: json(pack) };
  });
}

function summary(icons) {
  return { total: icons.length, exact: icons.filter(icon => icon.status === 'exact').length,
    approximated: icons.filter(icon => icon.status === 'approximated').length, skipped: icons.filter(icon => icon.status === 'skipped').length };
}

async function writeOutputs(output, packs, report) {
  await mkdir(path.dirname(output), { recursive: true });
  await mkdir(output);
  const created = [];
  try {
    for (const [name, source] of [...packs.map(pack => [pack.filename, pack.source]), ['report.json', json(report)]]) {
      await writeFile(path.join(output, name), source, { flag: 'wx' });
      created.push(name);
    }
  } catch (error) {
    for (const name of created.reverse()) await unlink(path.join(output, name)).catch(failure => { if (failure.code !== 'ENOENT') throw failure; });
    await rmdir(output).catch(failure => { if (failure.code !== 'ENOTEMPTY' && failure.code !== 'EEXIST') throw failure; });
    throw error;
  }
}

export async function packFromSvg(args) {
  const options = argumentsOf(args);
  const output = await outputLocation(options.input, options.output);
  const files = await collect(path.resolve(options.input));
  const ruleset = mapping(options.map === undefined ? undefined : await read(path.resolve(options.map), svgLimits.fileBytes));
  const icons = [];
  const categories = new Map();
  const shapes = [];
  for (const file of metadataFor(files, ruleset)) {
    const source = await read(file.path, svgLimits.fileBytes);
    const result = convertSvg(source, { id: file.id, name: file.friendly, category: file.category.id, keywords: file.fields.keywords,
      size: options.size, paths: options.paths, tile: /_dark\.svg$/i.test(file.name) });
    const icon = { file: file.name, id: file.id, status: result.status, reasons: result.reasons };
    icons.push(icon);
    if (result.shape) {
      if (categories.has(file.category.id) && categories.get(file.category.id) !== file.category.name) fail(`Conflicting names for category "${file.category.id}"`);
      categories.set(file.category.id, file.category.name);
      shapes.push(result.shape);
    }
  }
  const packs = makePacks(shapes, categories, options);
  for (const item of packs) for (const shape of item.pack.shapes) icons.find(icon => icon.id === shape.id).pack = item.pack.id;
  const report = { version: 1, summary: summary(icons), icons, packs: packs.map(item => ({ id: item.pack.id, file: item.filename, shapes: item.pack.shapes.length })) };
  const counts = report.summary;
  const lines = [`SVG packs: ${counts.total} icons: ${counts.exact} exact, ${counts.approximated} approximated, ${counts.skipped} skipped.`];
  for (const icon of icons) if (icon.reasons.length) lines.push(`${icon.file}: ${icon.status}: ${icon.reasons.join('; ')}`);
  if (options.strict && (counts.approximated || counts.skipped)) return { lines, strict: true };
  await writeOutputs(output, packs, report);
  if (packs.length) lines.push(`Wrote ${packs.length} shape pack${packs.length === 1 ? '' : 's'} and report.json.`);
  else lines.push('Wrote report.json; no convertible icons.');
  return { lines, strict: false };
}
