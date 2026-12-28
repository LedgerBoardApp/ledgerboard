import { has, requireDiagram } from './diagram-document.mjs';
import { lockedObject, visibleDiagramPage } from './diagram-layers.mjs';
import { flattenPathData, resolveShape, shapeGeometry, shapeParams, shapeRef, svgImageUrl } from './diagram-packs.mjs';
import { symbolOf } from './diagram-catalog.mjs';
import { distanceToPolyline, isConnector, isNode, nodeBounds, nodeOutline, pointInPolygon, polygonIntersectsBounds, polylineIntersectsBounds, objectRotation, pointsBounds, roundUnits } from './diagram-geometry.mjs';
import { connectorBundle, connectorGeometry, nearestPathPosition, pageBounds, roundedConnectorPath } from './diagram-routing.mjs';
import { containerOf, containerPaintOrder } from './diagram-containers.mjs';

// Pure scene rendering. Objects become plain element records `{tag, attrs, text?, children?}` that
// the editor turns into DOM nodes and `serializeElement` turns into standalone SVG. Text is always
// data, never markup. Version 1 documents render in legacy mode (`ctx.version === 1`): labels and
// connectors keep their v1 layout so existing exports stay byte for byte the same.
//
// Forced colours: when `matchMedia('(forced-colors: active)')` matches, the canvas renders with
// `forcedTheme` and sets `forced-color-adjust: none` on the scene, so the browser keeps the CSS system
// colours it names instead of guessing replacements for every fill and stroke. In that theme default
// fills use `Canvas`; every stroke, arrowhead and label uses `CanvasText`; label halos use `Canvas`;
// authored fills stay, with their labels in black or white for contrast; shadows and translucency
// are dropped. Exports never use system colours: `sceneSvg` and `allPagesSvg` substitute `lightTheme`.

export const lightTheme = Object.freeze({
  background: '#ffffff', fill: '#ffffff', stroke: '#17202a', text: '#17202a',
  fontFamily: 'Segoe UI, Helvetica, Arial, sans-serif', shadow: '#0b1220',
});
export const darkTheme = Object.freeze({
  background: '#121417', fill: '#1e2227', stroke: '#e6e9ef', text: '#e6e9ef',
  fontFamily: 'Segoe UI, Helvetica, Arial, sans-serif', shadow: '#000000',
});
/** CSS system colours for forced colours mode; `selection` and `selectionText` are for editor overlays. */
export const forcedTheme = Object.freeze({
  background: 'Canvas', fill: 'Canvas', stroke: 'CanvasText', text: 'CanvasText',
  fontFamily: 'Segoe UI, Helvetica, Arial, sans-serif', shadow: 'CanvasText',
  selection: 'Highlight', selectionText: 'HighlightText', forced: true,
});

const fontStacks = Object.freeze({
  sans: 'Segoe UI, Helvetica, Arial, sans-serif',
  serif: 'Georgia, Cambria, Times New Roman, Times, serif',
  mono: 'ui-monospace, Cascadia Code, Consolas, Menlo, monospace',
  hand: 'Segoe Print, Bradley Hand, Chalkboard SE, Comic Sans MS, cursive',
});
const defaultFontSize = 14;
const defaultLineHeight = 1.2;
const alignFactors = Object.freeze({ left: 0, center: 0.5, right: 1 });
const verticalFactors = Object.freeze({ top: 0, middle: 0.5, bottom: 1 });
const textAnchors = Object.freeze({ left: 'start', center: 'middle', right: 'end' });
const shapeText = Object.freeze({ textAlign: 'center', verticalAlign: 'middle' });
const titleText = Object.freeze({ textAlign: 'center', verticalAlign: 'top', lineHeight: 1.35 });
const freeText = Object.freeze({ textAlign: 'left', verticalAlign: 'top' });
const dashPatterns = Object.freeze({ dashed: '8 5', dotted: '2 4' });
const roughAmplitudes = Object.freeze({ 1: 0.9, 2: 2 });
const smoothTurn = Math.PI / 6;
const shadowLayers = Object.freeze([[1.5, 2, 0.12], [3, 4, 0.1]]);
const haloPadding = 4;
// Connector labels: the widest a label grows before it wraps, the room kept around the end shapes and
// arrowheads, and the gap between a label moved off its path and the path.
const labelCap = 240;
const labelClearance = 3;
const labelGap = 3;
const labelLeaderGap = 24;
const nearLabel = 36;
const styledNearLabel = 48;
const nearOffsets = [];
for (let x = -styledNearLabel; x <= styledNearLabel; x += 4) {
  for (let y = -styledNearLabel; y <= styledNearLabel; y += 4) {
    if (Math.hypot(x, y) <= styledNearLabel) nearOffsets.push([x, y]);
  }
}
nearOffsets.sort(([ax, ay], [bx, by]) => Math.hypot(ax, ay) - Math.hypot(bx, by));
// Settling labels against each other: how far a label may move from its anchor, the step it slides
// along its path in, and the cell size of the grid of placed labels.
const labelShift = 160;
const labelSlideStep = 4;
const labelGridCell = 256;
const labelSideTolerance = 4;
const fallbackTitle = 'Obstacle route unavailable; showing the authored path';

// Per-character advance widths in ems for the default estimator: close to common sans-serif
// system fonts, and identical everywhere so Node, the CLI and every export agree.
const zeroWidth = /[\u0300-\u036f\u200b-\u200f\u20d0-\u20ff\ufe00-\ufe0f]/u;
const wideCharacter = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
const proportionalWidths = Object.freeze([
  [/\s/u, 0.28], [/[ijlI.,:;'`|!]/u, 0.27], [/[()[\]{}frt\-"*/\\]/u, 0.36], [/[mwMW@%]/u, 0.86],
  [/[A-Z]/u, 0.66], [/[0-9]/u, 0.56],
]);

let textMeasurer = null;

/** The CSS font stack for a logical font id (`sans`, `serif`, `mono` or `hand`); unknown ids get `sans`. */
export function fontStack(family) {
  return has(fontStacks, family) ? fontStacks[family] : fontStacks.sans;
}

/**
 * Replaces the text measurer every layout uses by default: `fn(text, {fontSize, fontFamily, fontStack,
 * fontWeight, fontStyle})` returns a width in page units. The browser injects canvas `measureText`;
 * `null` restores the deterministic estimator. A measurer that returns a non-finite or negative width
 * falls back to the estimate for that string. Exported SVG uses the measurer of the editor exporting it.
 */
export function setTextMeasurer(fn) {
  textMeasurer = typeof fn === 'function' ? fn : null;
}

function characterWidth(character, mono) {
  if (zeroWidth.test(character)) return 0;
  if (wideCharacter.test(character)) return mono ? 1.2 : 1;
  if (mono) return 0.6;
  for (const [pattern, width] of proportionalWidths) if (pattern.test(character)) return width;
  return 0.53;
}

function estimateWidth(text, { fontSize, fontFamily, fontWeight }) {
  let units = 0;
  for (const character of text) units += characterWidth(character, fontFamily === 'mono');
  return units * fontSize * (fontWeight === 'bold' ? 1.05 : 1) * (fontFamily === 'hand' ? 1.12 : 1);
}

function positive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function factor(table, key, fallback) {
  return has(table, key) ? table[key] : fallback;
}

// The largest prefix (at least one character) of an overlong word that fits the width.
function fittingPrefix(characters, width, measure) {
  let [low, high] = [1, characters.length - 1];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(characters.slice(0, middle).join('')) <= width) low = middle;
    else high = middle - 1;
  }
  return low;
}

function wrapParagraph(paragraph, width, measure) {
  if (measure(paragraph) <= width) return [paragraph];
  const lines = [];
  let line = null;
  for (const word of paragraph.split(' ')) {
    const candidate = line === null ? word : `${line} ${word}`;
    if (measure(candidate) <= width) {
      line = candidate;
      continue;
    }
    if (line !== null) lines.push(line);
    let characters = [...word];
    while (characters.length > 1 && measure(characters.join('')) > width) {
      const count = fittingPrefix(characters, width, measure);
      lines.push(characters.slice(0, count).join(''));
      characters = characters.slice(count);
    }
    line = characters.join('');
  }
  lines.push(line);
  return lines;
}

/**
 * Lays out `text` in a box: hard breaks, then greedy word wrap at `width` (words longer than a line
 * break between characters). Returns `{lines: [{text, x, y, width}], width, height, overflow}` in box
 * coordinates: `x` is the line's anchor for its alignment and `y` its vertical centre. Without a finite
 * `width` nothing wraps and `x` is 0; without a finite `height` the box is as tall as the text.
 */
export function layoutText(text, options = {}, measure = textMeasurer) {
  const fontSize = positive(options.fontSize, defaultFontSize);
  const fontFamily = has(fontStacks, options.fontFamily) ? options.fontFamily : 'sans';
  const font = Object.freeze({
    fontSize, fontFamily, fontStack: fontStacks[fontFamily],
    fontWeight: options.fontWeight === 'bold' ? 'bold' : 'normal',
    fontStyle: options.fontStyle === 'italic' ? 'italic' : 'normal',
  });
  const widths = new Map();
  const measureLine = line => {
    if (!widths.has(line)) {
      const value = typeof measure === 'function' ? measure(line, font) : NaN;
      widths.set(line, Number.isFinite(value) && value >= 0 ? value : estimateWidth(line, font));
    }
    return widths.get(line);
  };
  const width = Number.isFinite(options.width) ? Math.max(0, options.width) : Infinity;
  const lines = String(text ?? '').split(/\r\n|\r|\n/)
    .flatMap(paragraph => (width === Infinity ? [paragraph] : wrapParagraph(paragraph, width, measureLine)));
  const step = fontSize * positive(options.lineHeight, defaultLineHeight);
  const height = lines.length * step;
  const boxHeight = Number.isFinite(options.height) ? Math.max(0, options.height) : height;
  const top = (boxHeight - height) * factor(verticalFactors, options.verticalAlign, 0.5);
  const anchor = width === Infinity ? 0 : width * factor(alignFactors, options.textAlign, 0.5);
  const laid = lines.map((line, index) => ({ text: line, x: anchor, y: top + step * (index + 0.5), width: measureLine(line) }));
  const widest = Math.max(0, ...laid.map(line => line.width));
  return { lines: laid, width: widest, height, overflow: height > boxHeight + 0.01 || widest > width + 0.01 };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return hash;
}

function format([x, y]) {
  return `${roundUnits(x)} ${roundUnits(y)}`;
}

function straightPath(points, closed) {
  if (!points.length) return '';
  return `M${format(points[0])}${points.slice(1).map(point => ` L${format(point)}`).join('')}${closed ? ' Z' : ''}`;
}

function distinctPoints(points, closed) {
  const result = points.filter((point, index) => index === 0 || point[0] !== points[index - 1][0] || point[1] !== points[index - 1][1]);
  if (closed && result.length > 1 && result[0][0] === result.at(-1)[0] && result[0][1] === result.at(-1)[1]) result.pop();
  return result;
}

function turnAngle(a, b, c) {
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
}

// Splits a path at sharp corners so each run is drawn as one stroke; closed paths start at a corner.
function splitRuns(points, closed) {
  let loop = points;
  if (closed) {
    const count = points.length;
    const corner = points.findIndex((point, index) => turnAngle(points[(index + count - 1) % count], point, points[(index + 1) % count]) > smoothTurn);
    const start = Math.max(0, corner);
    loop = [...points.slice(start), ...points.slice(0, start), points[start]];
  }
  const runs = [[loop[0]]];
  for (let index = 1; index < loop.length; index++) {
    runs.at(-1).push(loop[index]);
    if (index < loop.length - 1 && turnAngle(loop[index - 1], loop[index], loop[index + 1]) > smoothTurn) runs.push([loop[index]]);
  }
  return runs;
}

function densify(run) {
  const points = [run[0]];
  for (let index = 1; index < run.length; index++) {
    const [a, b] = [run[index - 1], run[index]];
    const pieces = Math.min(8, Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 18)));
    for (let piece = 1; piece <= pieces; piece++) points.push([a[0] + (b[0] - a[0]) * piece / pieces, a[1] + (b[1] - a[1]) * piece / pieces]);
  }
  return points;
}

function extendEnd(points, index, neighbour, distance) {
  const [x, y] = points[index];
  const [dx, dy] = [x - points[neighbour][0], y - points[neighbour][1]];
  const length = Math.max(Math.hypot(dx, dy), 1e-9);
  points[index] = [x + dx / length * distance, y + dy / length * distance];
}

// Offsets a run along its normals by a smooth, low-frequency wobble, optionally overshooting its ends.
function jitterRun(run, random, amplitude, overshoot) {
  const dense = densify(run);
  const lengths = [0];
  for (let index = 1; index < dense.length; index++) {
    lengths.push(lengths[index - 1] + Math.hypot(dense[index][0] - dense[index - 1][0], dense[index][1] - dense[index - 1][1]));
  }
  const total = lengths.at(-1);
  const scale = amplitude * Math.min(1, 0.3 + total / 100);
  const [start, end, bow, wave, phase] = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1, random() * 2 - 1, random() * Math.PI * 2];
  const points = dense.map((point, index) => {
    const t = lengths[index] / total;
    const [previous, next] = [dense[Math.max(0, index - 1)], dense[Math.min(dense.length - 1, index + 1)]];
    const [dx, dy] = [next[0] - previous[0], next[1] - previous[1]];
    const length = Math.max(Math.hypot(dx, dy), 1e-9);
    const offset = scale * (0.6 * (start * (1 - t) + end * t) + bow * Math.sin(Math.PI * t) + 0.35 * wave * Math.sin(2 * Math.PI * t + phase));
    return [point[0] - dy / length * offset, point[1] + dx / length * offset];
  });
  if (overshoot) {
    extendEnd(points, 0, 1, overshoot * random());
    extendEnd(points, points.length - 1, points.length - 2, overshoot * random());
  }
  return points;
}

function smoothPath(points) {
  const parts = [`M${format(points[0])}`];
  for (let index = 1; index < points.length - 1; index++) {
    const [point, next] = [points[index], points[index + 1]];
    parts.push(`Q${format(point)} ${format([(point[0] + next[0]) / 2, (point[1] + next[1]) / 2])}`);
  }
  parts.push(`L${format(points.at(-1))}`);
  return parts.join(' ');
}

/**
 * Hand-drawn path data through `points` ([x, y] pairs). `level` 1 sketches and 2 is rough; any other
 * level, or fewer than two distinct points, gives clean straight segments. The jitter comes only from
 * `seed`, so the same input always produces the same path. Strokes split at sharp corners and overshoot
 * them slightly; `fill` gives one closed outline without overshoot for the fill pass.
 */
export function roughPath(points, seed, level, { closed = false, fill = false } = {}) {
  const clean = distinctPoints(points, closed || fill);
  const amplitude = has(roughAmplitudes, level) ? roughAmplitudes[level] : 0;
  if (!amplitude || clean.length < 2) return straightPath(clean, closed || fill);
  const random = mulberry32(seed);
  const runs = splitRuns(clean, closed || fill);
  if (fill) return straightPath(runs.flatMap((run, index) => jitterRun(run, random, amplitude, 0).slice(index ? 1 : 0)), true);
  return runs.map(run => smoothPath(jitterRun(run, random, amplitude, amplitude * 2))).join(' ');
}

function pointList(points) {
  return points.map(point => `${roundUnits(point[0])},${roundUnits(point[1])}`).join(' ');
}

function dashOf(style) {
  return has(dashPatterns, style.dash) ? dashPatterns[style.dash] : undefined;
}

function styleAttributes(object, theme, kind, withOpacity) {
  const style = object.style ?? {};
  const attrs = {
    fill: kind === 'open' ? 'none' : style.fill ?? (kind === 'text' ? 'none' : theme.fill),
    stroke: kind === 'text' ? style.stroke ?? 'none' : style.stroke ?? theme.stroke,
    'stroke-width': String(style.strokeWidth ?? (kind === 'ink' ? 2 : 1)),
  };
  if (withOpacity && has(style, 'opacity')) attrs.opacity = String(style.opacity);
  const dash = dashOf(style);
  if (dash) attrs['stroke-dasharray'] = dash;
  if (kind === 'ink' || kind === 'open') {
    attrs['stroke-linecap'] = 'round';
    attrs['stroke-linejoin'] = 'round';
  }
  return attrs;
}

// The v1 label: unwrapped lines centred on a point.
function legacyLabel(text, x, y, object, theme) {
  const size = object.style?.fontSize ?? defaultFontSize;
  const lines = text.split('\n');
  return {
    tag: 'text',
    attrs: {
      x: String(roundUnits(x)), y: String(roundUnits(y - (lines.length - 1) * size * 0.6)),
      'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-size': String(size),
      'font-family': theme.fontFamily, fill: theme.text,
    },
    children: lines.map((line, index) => ({
      tag: 'tspan', attrs: { x: String(roundUnits(x)), dy: index ? String(roundUnits(size * defaultLineHeight)) : '0' }, text: line,
    })),
  };
}

function fontOf(style, theme) {
  const family = has(fontStacks, style.fontFamily) ? style.fontFamily : 'sans';
  return { family, attribute: family === 'sans' ? theme.fontFamily : fontStacks[family] };
}

function textElement(layout, [left, top], style, defaults, colour, ctx) {
  const textAlign = has(textAnchors, style.textAlign) ? style.textAlign : defaults.textAlign;
  const { attribute } = fontOf(style, ctx.theme);
  const [first] = layout.lines;
  const attrs = {
    x: String(roundUnits(left + first.x)), y: String(roundUnits(top + first.y)), 'text-anchor': textAnchors[textAlign],
    'dominant-baseline': 'middle', 'font-size': String(style.fontSize ?? defaultFontSize), 'font-family': attribute, fill: colour,
  };
  if (style.fontWeight === 'bold') attrs['font-weight'] = 'bold';
  if (style.fontStyle === 'italic') attrs['font-style'] = 'italic';
  return {
    tag: 'text', attrs,
    children: layout.lines.map(line => ({
      tag: 'tspan', attrs: { x: String(roundUnits(left + line.x)), y: String(roundUnits(top + line.y)) }, text: line.text,
    })),
  };
}

function layoutOptions(style, defaults, box) {
  return {
    width: box?.width, height: box?.height, fontSize: style.fontSize, fontFamily: fontOf(style, lightTheme).family,
    fontWeight: style.fontWeight, fontStyle: style.fontStyle, lineHeight: defaults.lineHeight,
    textAlign: has(textAnchors, style.textAlign) ? style.textAlign : defaults.textAlign,
    verticalAlign: has(verticalFactors, style.verticalAlign) ? style.verticalAlign : defaults.verticalAlign,
  };
}

/** A node label wrapped inside `box` (page coordinates). */
function boxLabel(text, box, object, defaults, colour, ctx, title = false) {
  const style = object.style ?? {};
  const options = layoutOptions(style, defaults, box);
  if (!title) return textElement(layoutText(text, options, ctx.measure), [box.x, box.y], style, defaults, colour, ctx);
  const size = style.fontSize ?? defaultFontSize;
  const step = size * defaults.lineHeight;
  const [first, ...rest] = String(text).split(/\r\n|\r|\n/);
  const head = layoutText(first, { ...options, height: undefined, fontSize: size + 1, fontWeight: 'bold',
    lineHeight: step / (size + 1) }, ctx.measure);
  const tail = rest.length ? layoutText(rest.join('\n'), { ...options, height: undefined }, ctx.measure) : null;
  const height = head.height + (tail?.height ?? 0);
  const top = (Math.max(0, box.height) - height) * factor(verticalFactors, options.verticalAlign, 0.5);
  const lines = [...head.lines, ...(tail?.lines ?? []).map(line => ({ ...line, y: line.y + head.height }))]
    .map(line => ({ ...line, y: line.y + top }));
  const label = textElement({ lines }, [box.x, box.y], style, defaults, colour, ctx);
  for (const line of label.children.slice(0, head.lines.length)) {
    line.attrs = { ...line.attrs, 'font-size': String(size + 1), 'font-weight': 'bold' };
  }
  if (style.fontWeight === 'bold') {
    for (const line of label.children.slice(head.lines.length)) {
      line.attrs = { ...line.attrs, 'font-weight': 'normal' };
    }
  }
  return label;
}

function paintOf(role, colours, channel) {
  if (role === 'fill' || role === 'stroke') return colours[role];
  return colours.system && channel === 'stroke' && role !== 'none' ? colours.system : role;
}

const hexColour = /^#[0-9a-fA-F]{6}$/;

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

// Near-black or white, whichever contrasts more with a #RRGGBB fill.
function contrastingText(fill) {
  return contrast(lightTheme.text, fill) >= contrast('#ffffff', fill) ? lightTheme.text : '#ffffff';
}

// Label colour on a filled body: the theme's text colour unless it falls below the WCAG AA ratio
// against the fill (a light fill in the dark theme, say), in which case near-black or white.
function readableText(fill, preferred) {
  if (!hexColour.test(fill) || !hexColour.test(preferred) || contrast(preferred, fill) >= 4.5) return preferred;
  return contrastingText(fill);
}

// Ink for a small glyph on a filled body, chosen like a label's: the stroke colour unless it falls below
// the WCAG AA ratio against a #RRGGBB fill, then near-black or white; in forced colours, near-black or
// white on an authored fill and the system colour otherwise.
function glyphInk(fill, stroke, forced) {
  if (forced) return hexColour.test(fill) ? contrastingText(fill) : stroke;
  return readableText(fill, stroke);
}

// Forced colours keep authored fills but draw every visible stroke in the system text colour and drop
// authored text colours, translucency and shadows.
function forcedStyle(style, theme) {
  const result = { ...style };
  for (const key of ['textColor', 'opacity', 'shadow']) delete result[key];
  if (has(result, 'stroke') && result.stroke !== 'none' && result.stroke !== 'transparent') result.stroke = theme.stroke;
  return result;
}

function cleanPathElement(path, fill, stroke, style) {
  const attrs = { d: path.d, fill, stroke };
  if (path.transform) {
    attrs.transform = `translate(${path.transform.x} ${path.transform.y}) scale(${path.transform.scale})`;
    attrs['stroke-width'] = String(path.strokeWidth ?? 1.5);
  } else {
    attrs['stroke-width'] = String(style.strokeWidth ?? path.strokeWidth ?? 1);
    const dash = dashOf(style);
    if (dash) attrs['stroke-dasharray'] = dash;
  }
  attrs['stroke-linejoin'] = 'round';
  if (path.round) attrs['stroke-linecap'] = 'round';
  if (path.opacity !== undefined) attrs.opacity = String(path.opacity);
  if (path.fillRule !== undefined) attrs['fill-rule'] = path.fillRule;
  return { tag: 'path', attrs };
}

// Pack paths in box coordinates. Rough mode draws a jittered fill pass and two jittered stroke passes
// per path; icon paths stay clean so small pictograms remain legible, and draw their strokes in
// `colours.ink` so they stay readable on the body's fill. In forced colours (`colours.system`) literal
// pack strokes use the system colour too.
function packPaths(paths, colours, style, level, seed) {
  return paths.flatMap((path, index) => {
    if (path.svg) {
      const image = colours.dark && path.darkImage ? path.darkImage : path.image;
      const href = svgImageUrl(colours.dark && path.darkSvg ? path.darkSvg : path.svg);
      const result = [];
      if (path.tile && colours.dark) { result.push({ tag: 'rect', attrs: {
        x: String(image.x - 3), y: String(image.y - 3), width: String(image.width + 6), height: String(image.height + 6),
        rx: '6', fill: '#ffffff', stroke: 'none', 'data-icon-tile': 'true',
      } }); }
      result.push({ tag: 'image', attrs: { x: String(image.x), y: String(image.y), width: String(image.width), height: String(image.height),
        href, preserveAspectRatio: 'xMidYMid meet', 'data-icon-image': 'true', ...(path.opacity !== undefined ? { opacity: String(path.opacity) } : {}) } });
      return result;
    }
    const paints = path.transform ? { ...colours, stroke: colours.ink, system: colours.system && colours.ink } : colours;
    const fill = paintOf(path.fill, paints, 'fill');
    const stroke = paintOf(path.stroke, paints, 'stroke');
    if (path.transform || !level) return [cleanPathElement(path, fill, stroke, style)];
    const subpaths = path.d.split(/(?=M)/).flatMap(piece => flattenPathData(piece).map(points => [points, piece.includes('Z')]));
    const pathSeed = seed + index * 7919;
    const opacity = path.opacity === undefined ? {} : { opacity: String(path.opacity) };
    const fillRule = path.fillRule === undefined ? {} : { 'fill-rule': path.fillRule };
    const elements = [];
    if (fill !== 'none') {
      elements.push({ tag: 'path', attrs: {
        d: subpaths.map(([points], part) => roughPath(points, pathSeed + part * 31, level, { fill: true })).join(' '),
        fill, stroke: 'none', ...opacity, ...fillRule,
      } });
    }
    if (stroke !== 'none') {
      const attrs = {
        d: [0, 1].flatMap(pass => subpaths.map(([points, closed], part) => roughPath(points, pathSeed + part * 31 + pass * 104729, level, { closed }))).join(' '),
        fill: 'none', stroke, 'stroke-width': String(style.strokeWidth ?? path.strokeWidth ?? 1),
        'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...opacity,
      };
      const dash = dashOf(style);
      if (dash) attrs['stroke-dasharray'] = dash;
      elements.push({ tag: 'path', attrs });
    }
    return elements;
  });
}

function nativeShape(object) {
  const [x, y, width, height] = object.box;
  if (object.kind === 'ellipse') {
    return { tag: 'ellipse', attrs: { cx: String(roundUnits(x + width / 2)), cy: String(roundUnits(y + height / 2)), rx: String(roundUnits(width / 2)), ry: String(roundUnits(height / 2)) } };
  }
  if (object.kind === 'diamond') {
    return { tag: 'polygon', attrs: { points: pointList([[x + width / 2, y], [x + width, y + height / 2], [x + width / 2, y + height], [x, y + height / 2]]) } };
  }
  const attrs = { x: String(x), y: String(y), width: String(width), height: String(height) };
  const radius = object.kind === 'text' ? undefined : shapeParams(object)?.r;
  if (radius > 0) attrs.rx = String(roundUnits(Math.min(radius, width / 2, height / 2)));
  return { tag: 'rect', attrs };
}

function recolour(element, colour) {
  const attrs = Object.fromEntries(Object.entries(element.attrs).map(([key, value]) => [key,
    (key === 'fill' || key === 'stroke') && value !== 'none' && value !== 'transparent' ? colour : value]));
  return element.children ? { tag: element.tag, attrs, children: element.children.map(child => recolour(child, colour)) } : { tag: element.tag, attrs };
}

// Two soft offset copies of the body. The offset is counter-rotated so the shadow always falls
// down and to the right on the page, whatever the object's rotation.
function shadowElement(body, colour, rotation) {
  const radians = -rotation * Math.PI / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return {
    tag: 'g', attrs: { 'data-shadow': 'true' },
    children: shadowLayers.map(([dx, dy, alpha]) => ({
      tag: 'g', attrs: { transform: `translate(${format([dx * cos - dy * sin, dx * sin + dy * cos])})`, opacity: String(alpha) },
      children: [recolour(body, colour)],
    })),
  };
}

function roughLevel(object, ctx) {
  const level = ctx.roughness ?? object.style?.roughness;
  return has(roughAmplitudes, level) ? level : 0;
}

function placeholderChildren(object, ctx, attrs) {
  const [x, y, width, height] = object.box;
  attrs['data-unknown-shape'] = String(object.shape);
  const names = { 'ai-search': 'Azure AI Search', 'key-vault': 'Key Vault', 'cloud-run': 'Cloud Run', 'pub-sub': 'Pub/Sub', 'gke': 'GKE' };
  const slug = String(object.shape ?? '').split('.').at(-1);
  const iconName = /^(?:azure|aws|google)-icons\./.test(object.shape) ? names[slug] ?? slug.replace(/-/g, ' ').replace(/\b[a-z]/g, value => value.toUpperCase()) : '?';
  const label = ctx.legacy
    ? legacyLabel(object.text || iconName, x + width / 2, y + height / 2, object, ctx.theme)
    : boxLabel(object.text || iconName, { x, y, width, height }, object, shapeText, object.style?.textColor ?? ctx.theme.text, ctx);
  return [
    { tag: 'title', text: `Shape ${object.shape} is not available` },
    { tag: 'rect', attrs: {
      x: String(x), y: String(y), width: String(width), height: String(height),
      fill: 'none', stroke: ctx.theme.stroke, 'stroke-width': '1', 'stroke-dasharray': '6 4',
    } },
    label,
  ];
}

function nodeChildren(id, object, ctx, attrs) {
  if (object.kind === 'shape' && !resolveShape(object.shape)) return placeholderChildren(object, ctx, attrs);
  const style = object.style ?? {};
  const { theme } = ctx;
  const [x, y, width, height] = object.box;
  const definition = object.kind === 'shape' ? resolveShape(object.shape) : undefined;
  const level = object.kind === 'text' ? 0 : roughLevel(object, ctx);
  const children = [];
  let body = null;
  let fill;
  if (object.kind === 'shape' || level) {
    // Pack style defaults are design colours; forced colours replace them with the system palette.
    const preset = ctx.forced ? { stroke: definition?.style?.stroke === 'none' ? 'none' : undefined } : definition?.style ?? {};
    const colours = {
      fill: style.fill ?? preset.fill ?? (definition?.pack === 'cloud-boundaries' ? theme.boundaryFill : undefined) ?? theme.fill,
      stroke: style.stroke ?? preset.stroke ?? theme.stroke,
      system: ctx.forced ? theme.stroke : undefined,
      dark: theme.background === darkTheme.background,
    };
    colours.ink = glyphInk(colours.fill, colours.stroke, ctx.forced);
    fill = colours.fill;
    const geometry = shapeGeometry(object.kind === 'shape' ? object.shape : object.kind, width, height, shapeParams(object));
    body = { tag: 'g', attrs: { transform: `translate(${x} ${y})` },
      children: packPaths(geometry.paths, colours, { dash: definition?.style?.dash, ...style }, level, fnv1a(`${id}|${object.kind}|${width},${height}`)) };
  } else if (object.kind !== 'text' || ctx.interactive || (!ctx.legacy && (has(style, 'fill') || has(style, 'stroke')))) {
    body = nativeShape(object);
    Object.assign(body.attrs, styleAttributes(object, theme, object.kind === 'text' ? 'text' : 'shape', ctx.legacy));
    if (object.kind === 'text' && ctx.interactive && (ctx.legacy || body.attrs.fill === 'none')) body.attrs.fill = 'transparent';
    fill = body.attrs.fill;
  }
  if (body && style.shadow === true) children.push(shadowElement(body, theme.shadow ?? '#000000', objectRotation(object)));
  if (body) children.push(body);
  const symbol = symbolOf(object);
  let labelOffset = 0;
  if (symbol) {
    const size = Math.min(20, width / 4, height / 2);
    const left = object.text ? x + size / 3 : x + (width - size) / 2;
    children.push({ tag: 'path', attrs: {
      d: symbol.path, transform: `translate(${left} ${y + (height - size) / 2}) scale(${size / 20})`,
      fill: 'none', stroke: ctx.legacy ? style.stroke ?? theme.stroke : glyphInk(fill, style.stroke ?? theme.stroke, ctx.forced),
      'stroke-width': '1.5', 'stroke-linecap': 'round',
    } });
    labelOffset = size / 2;
  }
  if (!object.text) return children;
  if (ctx.legacy) {
    children.push(legacyLabel(object.text, x + width / 2 + labelOffset, y + height / 2, object, theme));
    return children;
  }
  const colour = ctx.forced
    ? (hexColour.test(fill) ? contrastingText(fill) : theme.text)
    : style.textColor ?? definition?.style?.textColor ?? (definition?.geometry?.some(path => path.svg) ? theme.text : readableText(fill, theme.text));
  if (object.kind === 'text') {
    // Text with a visible background gets a small inset so it does not touch the border.
    const inset = has(style, 'fill') || has(style, 'stroke') ? Math.min(4, width / 4, height / 4) : 0;
    children.push(boxLabel(object.text, { x: x + inset, y: y + inset, width: width - inset * 2, height: height - inset * 2 }, object, freeText, colour, ctx));
  } else {
    const box = shapeGeometry(shapeRef(object), width, height, shapeParams(object)).textBox;
    const title = definition?.labelTitle === true;
    const alignment = definition?.style?.textAlign || definition?.style?.verticalAlign
      ? { ...(title ? titleText : shapeText), ...Object.fromEntries(['textAlign', 'verticalAlign'].filter(key => definition.style[key]).map(key => [key, definition.style[key]])) }
      : title ? titleText : shapeText;
    children.push(boxLabel(object.text, { x: x + box.x, y: y + box.y, width: box.width, height: box.height },
      object, alignment, colour, ctx, title));
  }
  return children;
}

function arrowHead(kind, { x, y, angle }, size, colour, width) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (back, side) => [x - cos * back - sin * side, y - sin * back + cos * side];
  const wing = side => [x - size * Math.cos(angle + side * 0.45), y - size * Math.sin(angle + side * 0.45)];
  const filled = (tag, attrs) => ({ tag, attrs: { ...attrs, fill: colour, stroke: 'none' } });
  const outlined = (tag, attrs) => ({ tag, attrs: {
    ...attrs, fill: 'none', stroke: colour, 'stroke-width': String(width), 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  } });
  const diamond = () => pointList([[x, y], at(size * 0.65, size * 0.4), at(size * 1.3, 0), at(size * 0.65, -size * 0.4)]);
  const circle = () => {
    const [cx, cy] = at(size * 0.36, 0);
    return { cx: String(roundUnits(cx)), cy: String(roundUnits(cy)), r: String(roundUnits(size * 0.36)) };
  };
  // `setback` is how far the line stops short of the tip; `reach` how far back from the tip the head extends.
  switch (kind) {
    case 'triangle': return { setback: size * 0.5, reach: size * Math.cos(0.45), element: filled('polygon', { points: pointList([[x, y], wing(1), wing(-1)]) }) };
    case 'triangleOpen': return { setback: size * Math.cos(0.45), reach: size * Math.cos(0.45), element: outlined('polygon', { points: pointList([[x, y], wing(1), wing(-1)]) }) };
    case 'arrow': return { setback: 0, reach: size * Math.cos(0.45), element: outlined('polyline', { points: pointList([wing(1), [x, y], wing(-1)]) }) };
    case 'diamond': return { setback: size * 0.65, reach: size * 1.3, element: filled('polygon', { points: diamond() }) };
    case 'diamondOpen': return { setback: size * 1.3, reach: size * 1.3, element: outlined('polygon', { points: diamond() }) };
    case 'circle': return { setback: size * 0.36, reach: size * 0.72, element: filled('circle', circle()) };
    case 'circleOpen': return { setback: size * 0.72, reach: size * 0.72, element: outlined('circle', circle()) };
    case 'bar': return { setback: 0, reach: size * 0.35, element: outlined('polyline', { points: pointList([at(size * 0.35, size * 0.5), at(size * 0.35, -size * 0.5)]) }) };
    case 'crowFoot': return { setback: 0, reach: size * 0.9, element: outlined('path', {
      d: `M${format(at(0, size * 0.5))} L${format(at(size * 0.9, 0))} L${format(at(0, -size * 0.5))}`,
    }) };
    default: return { setback: 0, reach: 0, element: null };
  }
}

// Page bounds of a drawn arrowhead: the rectangle `reach` back from the tip and `size` across.
function headBounds({ x, y, angle }, head, size) {
  if (!head.element) return null;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const corners = [0, head.reach].flatMap(back => [1, -1].map(side => [
    x - cos * back - sin * side * size / 2, y - sin * back + cos * side * size / 2,
  ]));
  return pointsBounds(corners);
}

function segmentLength(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function cutStart(points, distance) {
  let remaining = distance;
  let index = 1;
  let length = segmentLength(points[0], points[1]);
  while (length < remaining) {
    remaining -= length;
    index++;
    length = segmentLength(points[index - 1], points[index]);
  }
  const [a, b] = [points[index - 1], points[index]];
  const t = remaining / length;
  return [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], ...points.slice(index)];
}

// Shortens a polyline at both ends so the line stops under its arrowheads; each cut is capped at
// 45% of the length so short connectors keep a visible stroke.
function trimPolyline(points, startDistance, endDistance) {
  let total = 0;
  for (let index = 1; index < points.length; index++) total += segmentLength(points[index - 1], points[index]);
  const head = Math.min(startDistance, total * 0.45);
  const tail = Math.min(endDistance, total * 0.45);
  const trimmed = head > 0 ? cutStart(points, head) : points;
  return tail > 0 ? cutStart([...trimmed].reverse(), tail).reverse() : trimmed;
}

function cubicSegments(path) {
  const values = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
  const segments = [];
  let from = [values[0], values[1]];
  for (let index = 2; index + 5 < values.length; index += 6) {
    const segment = [from, [values[index], values[index + 1]], [values[index + 2], values[index + 3]], [values[index + 4], values[index + 5]]];
    segments.push(segment);
    from = segment[3];
  }
  return segments;
}

function cubicAt([a, b, c, d], t) {
  const u = 1 - t;
  const weights = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1].map(axis => weights[0] * a[axis] + weights[1] * b[axis] + weights[2] * c[axis] + weights[3] * d[axis]);
}

// The curve parameter where the arc length from the segment's start reaches `distance` (capped at 45%).
function cubicParameter(segment, distance) {
  const samples = [[0, 0]];
  let previous = segment[0];
  for (let step = 1; step <= 24; step++) {
    const point = cubicAt(segment, step / 24);
    samples.push([step / 24, samples.at(-1)[1] + segmentLength(previous, point)]);
    previous = point;
  }
  const target = Math.min(distance, samples.at(-1)[1] * 0.45);
  const index = samples.findIndex(([, length], position) => position > 0 && length >= target);
  const [[t0, l0], [t1, l1]] = [samples[index - 1], samples[index]];
  return t0 + (t1 - t0) * (target - l0) / Math.max(l1 - l0, 1e-9);
}

function splitCubic([a, b, c, d], t) {
  const lerp = (p, q) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const [ab, bc, cd] = [lerp(a, b), lerp(b, c), lerp(c, d)];
  const [abc, bcd] = [lerp(ab, bc), lerp(bc, cd)];
  const middle = lerp(abc, bcd);
  return [[a, ab, abc, middle], [middle, bcd, cd, d]];
}

function trimCurve(path, startDistance, endDistance) {
  const segments = cubicSegments(path);
  if (startDistance > 0) segments[0] = splitCubic(segments[0], cubicParameter(segments[0], startDistance))[1];
  if (endDistance > 0) {
    const last = [...segments.at(-1)].reverse();
    segments[segments.length - 1] = splitCubic(last, cubicParameter(last, endDistance))[1].reverse();
  }
  return `M${format(segments[0][0])}${segments.map(([, b, c, d]) => ` C${format(b)} ${format(c)} ${format(d)}`).join('')}`;
}

function middleOf(points) {
  const middle = Math.floor((points.length - 1) / 2);
  const [a, b] = [points[middle], points[middle + 1]];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function hitLine(points, geometry) {
  const attrs = { fill: 'none', stroke: 'transparent', 'stroke-width': '14', class: 'diagram-hit' };
  return geometry?.routing === 'curve' || (geometry?.routing === 'elbow' && geometry.path?.includes('Q'))
    ? { tag: 'path', attrs: { d: geometry.path, ...attrs } }
    : { tag: 'polyline', attrs: { points: pointList(points), ...attrs } };
}

function widen([left, top, right, bottom]) {
  return [left - labelClearance, top - labelClearance, right + labelClearance, bottom + labelClearance];
}

// The nodes a connector joins and its drawn arrowheads. Rectangles keep their exact clearance; other
// outlines keep their empty corners (notably diamonds) available to a nearby label.
function labelObstacles(objects, object, heads) {
  const rects = [...heads];
  for (const [end] of [object.from, object.to]) {
    if (typeof end !== 'string' || !has(objects, end) || !isNode(objects[end])) continue;
    const node = objects[end];
    const box = nodeBounds(node);
    const outline = nodeOutline(node);
    const rectangular = outline.length === 4 && outline.every(([x, y]) =>
      (x === box[0] || x === box[2]) && (y === box[1] || y === box[3]));
    rects.push(rectangular ? box : { outline, box: widen(box) });
  }
  return rects.map(rect => Array.isArray(rect) ? widen(rect) : rect);
}

function haloBounds(x, y, layout) {
  const [halfWidth, halfHeight] = [layout.width / 2 + haloPadding, layout.height / 2 + haloPadding];
  return [x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight];
}

function outlineHits(outline, [left, top, right, bottom]) {
  return polygonIntersectsBounds(outline, [left - labelClearance + 1e-6, top - labelClearance + 1e-6,
    right + labelClearance - 1e-6, bottom + labelClearance - 1e-6]);
}

function clearOf([left, top, right, bottom], obstacles) {
  return obstacles.every(rect => {
    if (!Array.isArray(rect)) return !outlineHits(rect.outline, [left, top, right, bottom]);
    return left >= rect[2] || right <= rect[0] || top >= rect[3] || bottom <= rect[1];
  });
}

// How far a label centred at the anchor can reach sideways before it meets an obstacle in its band.
function freeHalfWidth({ x, y }, halfHeight, obstacles) {
  let free = Infinity;
  for (const obstacle of obstacles) {
    if (!Array.isArray(obstacle)) {
      const [, top, , bottom] = obstacle.box;
      if (top >= y + halfHeight || bottom <= y - halfHeight) continue;
      if (pointInPolygon([x, y], obstacle.outline)) return 0;
      for (const sign of [-1, 1]) {
        const hits = distance => outlineHits(obstacle.outline, sign < 0
          ? [x - distance, y - halfHeight, x, y + halfHeight] : [x, y - halfHeight, x + distance, y + halfHeight]);
        if (!hits(labelCap / 2)) continue;
        let low = 0, high = labelCap / 2;
        while (high - low > 0.25) {
          const middle = (low + high) / 2;
          if (hits(middle)) high = middle;
          else low = middle;
        }
        free = Math.min(free, high);
      }
      continue;
    }
    const [left, top, right, bottom] = obstacle;
    if (top >= y + halfHeight || bottom <= y - halfHeight) continue;
    free = Math.min(free, left > x ? left - x : right < x ? x - right : 0);
  }
  return free;
}

function wordCount(text) {
  return text.split(/\s+/).filter(Boolean).length;
}

// The connectors the router spreads apart with connector `id` (itself included): those without bends
// that join the same or near-coincident ends in either direction.
function bundleOf(page, id) {
  return connectorBundle(page, id);
}

const pairCache = new WeakMap();

function pairKey(objects, object) {
  const [from, to] = [object.from[0], object.to[0]];
  const joins = end => typeof end === 'string' && has(objects, end) && isNode(objects[end]);
  return joins(from) && joins(to) && from !== to ? [from, to].sort().join('|') : null;
}

function pathSegments(geometry) {
  return geometry.points.slice(1).map((point, index) => [geometry.points[index], point]);
}

// The drawn segments of the other visible connectors that join the same two shapes as connector `id`
// but are not in its bundle (the router spreads those, and `bundleRoom` keeps their labels apart),
// such as a retry arrow pinned to one side beside an automatic one. A label avoids them.
function siblingSegments(page, id) {
  if (!pairCache.has(page)) {
    const scope = visibleDiagramPage(page);
    const pairs = new Map();
    for (const [key, object] of Object.entries(scope.objects)) {
      const pair = isConnector(object) ? pairKey(page.objects, object) : null;
      if (pair !== null) pairs.set(pair, [...(pairs.get(pair) ?? []), key]);
    }
    pairCache.set(page, pairs);
  }
  const pair = pairKey(page.objects, page.objects[id]);
  const bundle = bundleOf(page, id);
  const siblings = (pairCache.get(page).get(pair) ?? []).filter(other => !bundle.includes(other));
  return siblings.flatMap(other => pathSegments(connectorGeometry(page, other)));
}

// A wrap that keeps the label centred on its path between the obstacles, or null when that would take
// more lines than the room allows (in a bundle, more than wrapping at `labelCap` takes, which is what
// the router spaces bundles for), split a word or still not fit.
function centredWrap(text, options, single, anchor, obstacles, bundled, measure) {
  const maxLines = bundled ? layoutText(text, { ...options, width: labelCap }, measure).lines.length : single.lines.length + 2;
  const band = single.height / single.lines.length * maxLines / 2 + haloPadding;
  const width = Math.min(labelCap, 2 * (freeHalfWidth(anchor, band, obstacles) - haloPadding));
  if (!(width > 0)) return null;
  const layout = layoutText(text, { ...options, width }, measure);
  const fits = layout.lines.length <= maxLines && !layout.overflow && clearOf(haloBounds(anchor.x, anchor.y, layout), obstacles);
  return fits && wordCount(layout.lines.map(line => line.text).join(' ')) === wordCount(text) ? layout : null;
}

function siblingPlacement(geometry, layouts, obstacles, segments, previous, offset) {
  let best = null;
  const better = (candidate, chosen) => {
    if (!chosen || candidate.placement !== chosen.placement) return !chosen || candidate.placement === 'center';
    if (candidate.placement === 'center') return candidate.cost < chosen.cost;
    const difference = candidate.pathDistance - chosen.pathDistance;
    if (Math.abs(difference) > labelSideTolerance) return difference < 0;
    return candidate.layout.width !== chosen.layout.width ? candidate.layout.width > chosen.layout.width : candidate.cost < chosen.cost;
  };
  for (const layout of layouts) {
    if (!crossesSegments(geometry.label, layout, segments)) {
      if (clearOf(haloBounds(geometry.label.x, geometry.label.y, layout), obstacles)) {
        const candidate = { x: geometry.label.x, y: geometry.label.y, placement: 'center', layout, cost: 0 };
        if (better(candidate, best)) best = candidate;
      }
      continue;
    }
    for (const spot of slideSpots(geometry, layout, obstacles, segments, [])) {
      const candidate = { ...spot, layout, cost: spotCost({ geometry }, spot, [], previous) };
      if (better(candidate, best)) best = candidate;
    }
    const spot = offset(layout);
    const candidate = { ...spot, pathDistance: nearestPathPosition(geometry, [spot.x, spot.y]).distance,
      cost: Math.hypot(spot.x - geometry.label.x, spot.y - geometry.label.y) };
    if (better(candidate, best)) best = candidate;
  }
  return { layout: best.layout, x: best.x, y: best.y, placement: best.placement };
}

function slab(origin, direction, low, high) {
  if (Math.abs(direction) < 1e-9) return origin > low && origin < high ? [-Infinity, Infinity] : [Infinity, -Infinity];
  const [a, b] = [(low - origin) / direction, (high - origin) / direction];
  return a < b ? [a, b] : [b, a];
}

// The open range [low, high] of distances along `direction` at which a label centred there (by its
// half extents) overlaps the segment `[a, b]` widened by `labelClearance`: the label rectangle and the
// segment are separated on the x axis, the y axis or the segment's normal everywhere else.
function segmentSpan({ x, y }, direction, halfWidth, halfHeight, [a, b]) {
  const [width, height] = [halfWidth + labelClearance, halfHeight + labelClearance];
  const across = slab(x, direction[0], Math.min(a.x, b.x) - width, Math.max(a.x, b.x) + width);
  const down = slab(y, direction[1], Math.min(a.y, b.y) - height, Math.max(a.y, b.y) + height);
  const normal = [a.y - b.y, b.x - a.x];
  const [offset, reach] = [normal[0] * a.x + normal[1] * a.y, Math.abs(normal[0]) * width + Math.abs(normal[1]) * height];
  const side = slab(normal[0] * x + normal[1] * y, normal[0] * direction[0] + normal[1] * direction[1], offset - reach, offset + reach);
  return [Math.max(across[0], down[0], side[0]), Math.min(across[1], down[1], side[1])];
}

function outlineSpans(anchor, direction, halfWidth, halfHeight, outline) {
  const [dx, dy] = direction;
  const crossings = [];
  for (let index = 0; index < outline.length; index++) {
    const [ax, ay] = outline[index];
    const [bx, by] = outline[(index + 1) % outline.length];
    const [ex, ey] = [bx - ax, by - ay];
    const determinant = dx * ey - dy * ex;
    if (Math.abs(determinant) < 1e-9) continue;
    const along = ((ax - anchor.x) * ey - (ay - anchor.y) * ex) / determinant;
    const across = ((ax - anchor.x) * dy - (ay - anchor.y) * dx) / determinant;
    if (across >= -1e-6 && across <= 1 + 1e-6 && !crossings.some(value => Math.abs(value - along) < 1e-6)) crossings.push(along);
  }
  crossings.sort((a, b) => a - b);
  const pad = Math.abs(dx) * halfWidth + Math.abs(dy) * halfHeight + labelClearance;
  const spans = [];
  let inside = false;
  let enter = 0;
  for (const crossing of crossings) {
    if (inside) spans.push([enter, crossing + pad]);
    else enter = crossing - pad;
    inside = !inside;
  }
  if (inside) spans.push([enter, Infinity]);
  return spans;
}

function crossesSegments({ x, y }, layout, segments) {
  const [halfWidth, halfHeight] = [layout.width / 2 + haloPadding, layout.height / 2 + haloPadding];
  return segments.some(segment => {
    const [low, high] = segmentSpan({ x, y }, [1, 0], halfWidth, halfHeight, segment);
    return low < 0 && high > 0;
  });
}

// The shortest distance along `direction` that takes a label (by its half extents) off its path, with
// a small gap, and clear of every obstacle and segment.
function clearDistance(anchor, direction, halfWidth, halfHeight, obstacles, segments = []) {
  const { x, y } = anchor;
  const blocked = segments.map(segment => segmentSpan(anchor, direction, halfWidth, halfHeight, segment));
  for (const obstacle of obstacles) {
    if (!Array.isArray(obstacle)) {
      const { outline } = obstacle;
      for (let index = 0; index < outline.length; index++) {
        const [a, b] = [outline[index], outline[(index + 1) % outline.length]].map(([x, y]) => ({ x, y }));
        blocked.push(segmentSpan(anchor, direction, halfWidth, halfHeight, [a, b]));
      }
      blocked.push(...outlineSpans(anchor, direction, halfWidth, halfHeight, outline));
      continue;
    }
    const [left, top, right, bottom] = obstacle;
    const across = slab(x, direction[0], left - halfWidth, right + halfWidth);
    const down = slab(y, direction[1], top - halfHeight, bottom + halfHeight);
    blocked.push([Math.max(across[0], down[0]), Math.min(across[1], down[1])]);
  }
  let distance = Math.abs(direction[0]) * halfWidth + Math.abs(direction[1]) * halfHeight + labelGap;
  for (let moved = true; moved;) {
    moved = false;
    for (const [low, high] of blocked) {
      if (distance > low && distance < high) [distance, moved] = [high, true];
    }
  }
  return distance;
}

// The signed distance of each bundle member's label anchor from the bundle's centre line, along `normal`.
function bundleOffsets(page, ids, normal) {
  const labels = ids.map(other => connectorGeometry(page, other).label);
  const [mx, my] = [0, 1].map(axis => labels.reduce((sum, label) => sum + (axis ? label.y : label.x), 0) / labels.length);
  return new Map(ids.map((other, index) => [other, (labels[index].x - mx) * normal[0] + (labels[index].y - my) * normal[1]]));
}

// The labels a bundled label must avoid: those further from the centre on its own side, or all the
// others for a label on the centre line. They never depend on this one in turn, so placement ends.
function outerHalos(page, ids, id, offsets, prefer) {
  const along = offsets.get(id);
  const side = Math.abs(along) < 0.5 ? 0 : Math.sign(along);
  const outer = ids.filter(other => {
    const offset = offsets.get(other);
    if (other === id || !page.objects[other].text || Math.abs(offset) < 0.5) return false;
    return side === 0 || (Math.sign(offset) === side && Math.abs(offset) > Math.abs(along));
  });
  return outer.map(other => widen(placementBounds(prefer(other))));
}

// The unit normal of a path direction, turned to point up (or right, on a vertical path).
function pathNormal(angle) {
  const normal = [-Math.sin(angle), Math.cos(angle)];
  return normal[1] > 1e-9 || (Math.abs(normal[1]) <= 1e-9 && normal[0] < 0) ? [-normal[0], -normal[1]] : normal;
}

function previousLabel(previous, id) {
  if (!previous || typeof previous !== 'object') return null;
  return previous instanceof Map ? previous.get(id) : has(previous, id) ? previous[id] : null;
}

function previousSide(previous, anchor, direction) {
  const dx = previous.x + previous.width / 2 - anchor.x;
  const dy = previous.y + previous.height / 2 - anchor.y;
  const side = dx * direction[0] + dy * direction[1];
  return Math.abs(side) <= labelClearance ? 0 : Math.sign(side);
}

// Moves the label off its path along the path normal: away from the centre of a bundle, so reciprocal
// arrows label opposite sides, otherwise to its previous side while it fits, then the shorter move,
// above (or right of a vertical path) on a near tie.
function offsetLabel(page, id, layout, anchor, nearby, prefer, segments, previous) {
  const [halfWidth, halfHeight] = [layout.width / 2 + haloPadding, layout.height / 2 + haloPadding];
  const normal = pathNormal(anchor.angle);
  const reverse = [-normal[0], -normal[1]];
  const ids = bundleOf(page, id);
  const offsets = ids.length > 1 ? bundleOffsets(page, ids, normal) : new Map([[id, 0]]);
  const obstacles = [...nearby, ...outerHalos(page, ids, id, offsets, prefer)];
  const ahead = clearDistance(anchor, normal, halfWidth, halfHeight, obstacles, segments);
  const behind = clearDistance(anchor, reverse, halfWidth, halfHeight, obstacles, segments);
  const along = offsets.get(id);
  const side = Math.abs(along) < 0.5 ? 0 : Math.sign(along);
  const prior = previous?.placement === 'offset' ? previousSide(previous, anchor, normal) : 0;
  const retained = prior < 0 && behind <= labelShift ? [reverse, behind] : prior > 0 && ahead <= labelShift ? [normal, ahead] : null;
  const sideways = side ? (side < 0 ? [reverse, behind] : [normal, ahead])
    : retained ?? (behind < ahead - labelSideTolerance ? [reverse, behind] : [normal, ahead]);
  // Off a short run between close shapes (an elbow's jog) the normal can lead past a whole shape, out
  // of `labelShift`; going along the run past the shapes' ends then wins if it leaves a smaller gap
  // between the label and its path.
  const gap = ([way, distance]) => distance - Math.abs(way[0]) * halfWidth - Math.abs(way[1]) * halfHeight;
  const tangent = [Math.cos(anchor.angle), Math.sin(anchor.angle)];
  const [direction, distance] = sideways[1] <= labelShift ? sideways : [tangent, [-tangent[0], -tangent[1]]]
    .map(way => [way, clearDistance(anchor, way, halfWidth, halfHeight, obstacles, segments)])
    .reduce((best, option) => (gap(option) < gap(best) - 0.01 ? option : best), sideways);
  return { layout, x: anchor.x + direction[0] * distance, y: anchor.y + direction[1] * distance, placement: 'offset' };
}

/**
 * Where connector `id`'s label goes on its own, before other labels are considered. A label that fits
 * stays centred on its anchor exactly as drawn before; one that is too wide or would touch an end shape
 * or arrowhead wraps to stay centred between them; failing that it wraps at `labelCap` and moves off
 * the path. In a bundle a label stays centred only while it clears the neighbouring paths, which the
 * router spaces for labels wrapped at `labelCap`; where it cannot, labels move outward. `prefer` gives
 * the same for another connector (bundled labels avoid the outer ones). The result keeps the route and
 * the end obstacles for `settleLabels`. Every step is deterministic.
 */
function labelPlacement(page, id, prefer, ctx) {
  const object = page.objects[id];
  const geometry = connectorGeometry(page, id);
  const options = layoutOptions(object.style ?? {}, shapeText);
  const anchor = geometry.label;
  const single = layoutText(object.text, options, ctx.measure);
  const obstacles = labelObstacles(page.objects, object, connectorHeads(object, geometry, '').bounds);
  const segments = siblingSegments(page, id);
  const placed = placement => ({ ...placement, geometry, obstacles, segments });
  const room = bundleRoom(page, id, anchor.angle);
  const [across, down] = pathNormal(anchor.angle).map(Math.abs);
  const extent = layout => across * layout.width + down * layout.height + 2 * haloPadding + labelClearance;
  const fits = layout => extent(layout) <= room && !crossesSegments(anchor, layout, segments);
  if (single.width <= labelCap && fits(single) && clearOf(haloBounds(anchor.x, anchor.y, single), obstacles)) {
    return placed(nearbyLabel(page, id, { layout: single, x: anchor.x, y: anchor.y, placement: 'center', geometry }, obstacles, prefer, segments));
  }
  const centred = centredWrap(object.text, options, single, anchor, obstacles, room < Infinity, ctx.measure);
  if (centred && fits(centred)) return placed(nearbyLabel(page, id, { layout: centred, x: anchor.x, y: anchor.y, placement: 'center', geometry }, obstacles, prefer, segments));
  const layout = single.width <= labelCap ? single : layoutText(object.text, { ...options, width: labelCap }, ctx.measure);
  const previous = typeof object.style?.labelPosition === 'number' ? null : previousLabel(ctx.previous, id);
  if (segments.length && crossesSegments(anchor, layout, segments)) {
    const narrower = [160, 120, 100, 80].filter(width => layout.width > width).map(width => layoutText(object.text, { ...options, width }, ctx.measure))
      .filter(choice => wordCount(choice.lines.map(line => line.text).join(' ')) === wordCount(object.text));
    const choices = [layout, ...narrower];
    const sibling = siblingPlacement(geometry, choices, obstacles, segments, previous,
      choice => offsetLabel(page, id, choice, anchor, obstacles, prefer, segments, previous));
    return placed(nearbyLabel(page, id, { ...sibling, geometry }, obstacles, prefer, segments));
  }
  const offset = offsetLabel(page, id, layout, anchor, obstacles, prefer, segments, previous);
  return placed(nearbyLabel(page, id, { ...offset, geometry }, obstacles, prefer, segments));
}

// How far the nearest other path of connector `id`'s bundle runs from its own along the path normal,
// or Infinity outside a bundle.
function bundleRoom(page, id, angle) {
  const ids = bundleOf(page, id);
  const offsets = bundleOffsets(page, ids, pathNormal(angle));
  return Math.min(...ids.filter(other => other !== id).map(other => Math.abs(offsets.get(other) - offsets.get(id))));
}

function placementBounds({ x, y, layout }) {
  return haloBounds(x, y, layout);
}

function overlapArea([left, top, right, bottom], rects) {
  let area = 0;
  for (const rect of rects) {
    area += Math.max(0, Math.min(right, rect[2]) - Math.max(left, rect[0])) * Math.max(0, Math.min(bottom, rect[3]) - Math.max(top, rect[1]));
  }
  return area;
}

function gridCells([left, top, right, bottom]) {
  const keys = [];
  for (let x = Math.floor(left / labelGridCell); x <= Math.floor(right / labelGridCell); x += 1) {
    for (let y = Math.floor(top / labelGridCell); y <= Math.floor(bottom / labelGridCell); y += 1) keys.push(`${x},${y}`);
  }
  return keys;
}

// Records where label `id` now sits (its halo widened by the clearance), moving it if already placed.
// A moved entry stays listed in its old cells too: that only adds a candidate the overlap tests drop.
function gridPlace(grid, id, placement, fixed = false) {
  if (!grid.entries.has(id)) grid.entries.set(id, { id, fixed });
  const entry = Object.assign(grid.entries.get(id), { placement, rect: widen(placementBounds(placement)) });
  for (const key of gridCells(entry.rect)) {
    if (!grid.cells.has(key)) grid.cells.set(key, []);
    grid.cells.get(key).push(entry);
  }
}

function gridNear(grid, region) {
  const found = new Set();
  for (const key of gridCells(region)) for (const entry of grid.cells.get(key) ?? []) found.add(entry);
  return [...found];
}

// The page region a label can reach: its own placement and every spot within `labelShift` of its anchor.
function labelReach(placement) {
  const { layout, geometry: { label: anchor } } = placement;
  const own = placementBounds(placement);
  const [halfWidth, halfHeight] = [layout.width / 2 + haloPadding + labelShift, layout.height / 2 + haloPadding + labelShift];
  return [Math.min(own[0], anchor.x - halfWidth), Math.min(own[1], anchor.y - halfHeight),
    Math.max(own[2], anchor.x + halfWidth), Math.max(own[3], anchor.y + halfHeight)];
}

function inRegion([a, b], [left, top, right, bottom]) {
  return Math.max(a.x, b.x) >= left && Math.min(a.x, b.x) <= right && Math.max(a.y, b.y) >= top && Math.min(a.y, b.y) <= bottom;
}

function crossing([a, b], [c, d], first, second) {
  const [dx, dy, ex, ey] = [b.x - a.x, b.y - a.y, d.x - c.x, d.y - c.y];
  const determinant = dx * ey - dy * ex;
  if (Math.abs(determinant) < 1e-9) return false;
  const along = ((c.x - a.x) * ey - (c.y - a.y) * ex) / determinant;
  const across = ((c.x - a.x) * dy - (c.y - a.y) * dx) / determinant;
  if (along < 0 || along > 1 || across < 0 || across > 1) return false;
  const firstEnd = (along === 0 && a === first.points[0]) || (along === 1 && b === first.points.at(-1));
  const secondEnd = (across === 0 && c === second.points[0]) || (across === 1 && d === second.points.at(-1));
  return !firstEnd || !secondEnd;
}

// Only colliding nearby labels are inspected. Their crossing strokes are obstacles for alternative
// spots, not for the first label at the crossing; a label then prefers a clear spot on its own line.
function crossingSegments(placement, nearby) {
  const region = labelReach(placement);
  const own = pathSegments(placement.geometry).filter(segment => inRegion(segment, region));
  const strokes = [];
  for (const entry of nearby) {
    const other = entry.placement.geometry;
    if (!overlapArea(placementBounds(placement), [entry.rect])) continue;
    const segments = pathSegments(other).filter(segment => inRegion(segment, region));
    if (own.some(first => segments.some(second => crossing(first, second, placement.geometry, other)))) strokes.push(...segments);
  }
  return strokes;
}

// The distance along the polyline to the point nearest `point`.
function arcPosition(points, lengths, { x, y }) {
  let best = [Infinity, 0];
  for (let index = 1; index < points.length; index += 1) {
    const [a, b] = [points[index - 1], points[index]];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / Math.max(dx * dx + dy * dy, 1e-12)));
    const distance = Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
    if (distance < best[0]) best = [distance, lengths[index - 1] + t * (lengths[index] - lengths[index - 1])];
  }
  return best[1];
}

function pointAlong(points, lengths, along) {
  let index = 1;
  while (index < points.length - 1 && lengths[index] < along) index += 1;
  const [a, b] = [points[index - 1], points[index]];
  const t = (along - lengths[index - 1]) / Math.max(lengths[index] - lengths[index - 1], 1e-12);
  return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
}

// Spots centred on the path (curves follow their flattened polyline), every `labelSlideStep` out to
// `labelShift` along it from the anchor, toward the end with more path left first. Each records how
// much it overlaps the placed labels; spots under an end shape, arrowhead or sibling path are skipped.
function slideSpots({ points: route, label: anchor }, layout, obstacles, segments, placed) {
  const points = route.map(({ x, y }) => ({ x, y }));
  const lengths = [0];
  for (let index = 1; index < points.length; index += 1) {
    lengths.push(lengths[index - 1] + Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y));
  }
  const total = lengths.at(-1);
  const start = arcPosition(points, lengths, anchor);
  const spots = [];
  for (const direction of total - start >= start ? [1, -1] : [-1, 1]) {
    for (let shift = labelSlideStep; shift <= labelShift; shift += labelSlideStep) {
      const along = start + direction * shift;
      if (along < 0 || along > total) break;
      const [x, y] = pointAlong(points, lengths, along);
      const halo = haloBounds(x, y, layout);
      if (clearOf(halo, obstacles) && !crossesSegments({ x, y }, layout, segments)) spots.push({ x, y, placement: 'center', overlap: overlapArea(halo, placed) });
    }
  }
  return spots;
}

// The nearest clear spots off the path along its normal, either side, within `labelShift`.
function pushSpots(anchor, layout, blockers, segments) {
  const [halfWidth, halfHeight] = [layout.width / 2 + haloPadding, layout.height / 2 + haloPadding];
  const normal = pathNormal(anchor.angle);
  return [normal, [-normal[0], -normal[1]]].flatMap(direction => {
    const distance = clearDistance(anchor, direction, halfWidth, halfHeight, blockers, segments);
    return distance <= labelShift ? [{ x: anchor.x + direction[0] * distance, y: anchor.y + direction[1] * distance, placement: 'offset', overlap: 0 }] : [];
  });
}

function movedSpots(placement, placed, crossings = []) {
  const { layout, geometry, obstacles, segments } = placement;
  const strokes = [...segments, ...crossings];
  return [...slideSpots(geometry, layout, obstacles, strokes, placed), ...pushSpots(geometry.label, layout, [...obstacles, ...placed], strokes)];
}

function moveTo(placement, { x, y, placement: kind }) {
  return { ...placement, x, y, placement: kind };
}

function spotCost(placement, spot, crossings, previous) {
  const distance = Math.hypot(spot.x - placement.geometry.label.x, spot.y - placement.geometry.label.y);
  const anchor = placement.geometry.label;
  const direction = spot.placement === 'center' ? [Math.cos(anchor.angle), Math.sin(anchor.angle)] : pathNormal(anchor.angle);
  const prior = previous?.placement === spot.placement ? previousSide(previous, anchor, direction) : 0;
  const side = (spot.x - anchor.x) * direction[0] + (spot.y - anchor.y) * direction[1];
  const opposite = prior && Math.abs(side) > labelClearance && Math.sign(side) !== prior;
  // A crossing's own line outranks side continuity, which in turn outranks distance.
  return distance + (crossings.length && spot.placement !== 'center' ? 4 * labelShift : 0) + (opposite ? 2 * labelShift : 0);
}

// Where a label goes among the placed halos `placed`: where it is when that is clear (cost 0), else the
// clear spot nearest its anchor. At a crossing it prefers its own line to stepping off it, even when
// that is farther; it also keeps a previous side while it is clear. In either case it stays within
// `labelShift`. Null when no spot in reach is clear.
function clearSpot(placement, placed, crossings = [], previous = null) {
  if (overlapArea(placementBounds(placement), placed) === 0) return { placement, cost: 0 };
  let best = null;
  for (const spot of movedSpots(placement, placed, crossings)) {
    const cost = spotCost(placement, spot, crossings, previous);
    if (spot.overlap === 0 && !(best && best.cost <= cost)) best = { placement: moveTo(placement, spot), cost };
  }
  return best;
}

// A label with no clear spot of its own may move the placed label it overlaps most as well: the pair
// takes the clear spots with the smallest combined move, such as both sliding apart along coincident
// paths or each moving to its own side. A label at an authored position never moves. Null when no
// pair of spots in reach is clear.
function settlePair(id, placement, nearby, grid, previous) {
  const own = placementBounds(placement);
  const movable = nearby.filter(entry => !entry.fixed && overlapArea(own, [entry.rect]) > 0);
  if (!movable.length) return null;
  const blocker = movable.reduce((chosen, entry) => (overlapArea(own, [entry.rect]) > overlapArea(own, [chosen.rect]) ? entry : chosen));
  const others = gridNear(grid, labelReach(blocker.placement)).filter(entry => entry !== blocker).map(entry => entry.rect);
  const mine = nearby.filter(entry => entry !== blocker).map(entry => entry.rect);
  const moves = movedSpots(blocker.placement, others).filter(spot => spot.overlap === 0)
    .map(spot => ({ moved: moveTo(blocker.placement, spot), cost: spotCost(blocker.placement, spot, [], previousLabel(previous, blocker.id)) }))
    .sort((first, second) => first.cost - second.cost);
  let best = null;
  for (const { moved, cost } of moves) {
    if (best && cost >= best.cost) break;
    const spot = clearSpot(placement, [...mine, widen(placementBounds(moved))], [], previousLabel(previous, id));
    if (spot && !(best && best.cost <= cost + spot.cost)) best = { cost: cost + spot.cost, moved: [[blocker.id, moved], [id, spot.placement]] };
  }
  return best?.moved ?? null;
}

// With no clear spot in reach, a label takes the spot it overlaps placed labels least at, its own first.
function leastOverlap(placement, placed) {
  const spots = [{ ...placement, overlap: overlapArea(placementBounds(placement), placed) }, ...movedSpots(placement, placed)];
  return moveTo(placement, spots.reduce((chosen, spot) => (spot.overlap < chosen.overlap ? spot : chosen)));
}

/**
 * Places every visible connector label of the page. Each label takes its own placement first. Labels at
 * an authored `style.labelPosition` are placed first and stay put: that is the author's escape hatch,
 * and the other labels make room. Then, in paint order (back to front), a label that would overlap one
 * already placed slides along its path or moves off it, staying within `labelShift` of its anchor
 * (`clearSpot`); failing that it moves the label in its way too (`settlePair`), and failing both it
 * overlaps as little as it can. A grid of placed labels keeps each look-up local, so the pass grows
 * with the number of labels rather than its square.
 */
function settleLabels(page, ctx) {
  const scope = visibleDiagramPage(page);
  const preferred = new Map();
  const prefer = id => {
    if (!preferred.has(id)) preferred.set(id, labelPlacement(page, id, prefer, ctx));
    return preferred.get(id);
  };
  const grid = { cells: new Map(), entries: new Map() };
  const labelled = scope.order.filter(id => isConnector(scope.objects[id]) && scope.objects[id].text && connectorGeometry(page, id));
  const authored = id => typeof scope.objects[id].style?.labelPosition === 'number';
  for (const id of labelled.filter(authored)) gridPlace(grid, id, prefer(id), true);
  for (const id of labelled.filter(id => !authored(id))) {
    const placement = prefer(id);
    const nearby = gridNear(grid, labelReach(placement));
    const placed = nearby.map(entry => entry.rect);
    const crossings = overlapArea(placementBounds(placement), placed) ? crossingSegments(placement, nearby) : [];
    const previous = previousLabel(ctx.previous, id);
    const alone = clearSpot(placement, placed, crossings, previous);
    const moves = alone ? [[id, alone.placement]] : settlePair(id, placement, nearby, grid, ctx.previous) ?? [[id, leastOverlap(placement, placed)]];
    for (const [moved, settled] of moves) gridPlace(grid, moved, settled);
  }
  return new Map([...grid.entries].map(([id, entry]) => [id, entry.placement]));
}

const settledLabels = new WeakMap();

// Placements are pure functions of the page value and the text measurer, so they are kept per page.
function pageLabels(page, ctx) {
  if (!settledLabels.has(page)) settledLabels.set(page, new Map());
  const byMeasure = settledLabels.get(page);
  if (!byMeasure.has(ctx.measure)) byMeasure.set(ctx.measure, new Map());
  const byPrevious = byMeasure.get(ctx.measure);
  if (!byPrevious.has(ctx.previous)) byPrevious.set(ctx.previous, settleLabels(page, ctx));
  return byPrevious.get(ctx.previous);
}

function haloRect({ layout, x, y }) {
  return {
    x: roundUnits(x - layout.width / 2 - haloPadding), y: roundUnits(y - layout.height / 2 - haloPadding),
    width: roundUnits(layout.width + haloPadding * 2), height: roundUnits(layout.height + haloPadding * 2),
  };
}

function leaderLine(placement) {
  if (placement.placement !== 'offset') return null;
  const { x, y } = placement;
  const nearest = nearestPathPosition(placement.geometry, [x, y]);
  const halo = haloRect(placement);
  const centre = [halo.x + halo.width / 2, halo.y + halo.height / 2];
  const [dx, dy] = [nearest.x - centre[0], nearest.y - centre[1]];
  const scale = Math.min(dx ? halo.width / 2 / Math.abs(dx) : Infinity, dy ? halo.height / 2 / Math.abs(dy) : Infinity);
  if (scale >= 1) return null;
  const start = [roundUnits(Math.max(halo.x, Math.min(halo.x + halo.width, centre[0] + dx * scale))),
    roundUnits(Math.max(halo.y, Math.min(halo.y + halo.height, centre[1] + dy * scale)))];
  if (Math.hypot(nearest.x - start[0], nearest.y - start[1]) <= labelLeaderGap) return null;
  return [start, [nearest.x, nearest.y]];
}

function segmentCrosses([ax, ay], [bx, by], [cx, cy], [dx, dy]) {
  const [ex, ey, fx, fy] = [bx - ax, by - ay, dx - cx, dy - cy];
  const cross = ex * fy - ey * fx;
  if (Math.abs(cross) <= 1e-9) return false;
  const along = ((cx - ax) * fy - (cy - ay) * fx) / cross;
  const across = ((cx - ax) * ey - (cy - ay) * ex) / cross;
  return along > 1e-6 && along < 1 - 1e-6 && across >= -1e-6 && across <= 1 + 1e-6;
}

const labelNodeIndex = new WeakMap();
const labelNodeCell = 128;

function labelNodes(page, [left, top, right, bottom]) {
  if (!labelNodeIndex.has(page)) {
    const frames = new Set(Object.values(page.objects).flatMap(object => {
      const frame = containerOf(object)?.frame;
      return frame ? [frame] : [];
    }));
    const index = new Map();
    for (const [id, object] of Object.entries(page.objects)) {
      if (frames.has(id) || !isNode(object)) continue;
      const box = nodeBounds(object);
      const outline = nodeOutline(object);
      for (let x = Math.floor(box[0] / labelNodeCell); x <= Math.floor(box[2] / labelNodeCell); x++) {
        for (let y = Math.floor(box[1] / labelNodeCell); y <= Math.floor(box[3] / labelNodeCell); y++) {
          const key = `${x},${y}`;
          if (!index.has(key)) index.set(key, []);
          index.get(key).push({ id, box, outline });
        }
      }
    }
    labelNodeIndex.set(page, index);
  }
  const index = labelNodeIndex.get(page);
  const found = new Set();
  for (let x = Math.floor(left / labelNodeCell); x <= Math.floor(right / labelNodeCell); x++) {
    for (let y = Math.floor(top / labelNodeCell); y <= Math.floor(bottom / labelNodeCell); y++) {
      for (const node of index.get(`${x},${y}`) ?? []) {
        const box = node.box;
        if (box[0] < right && box[2] > left && box[1] < bottom && box[3] > top) found.add(node);
      }
    }
  }
  return [...found];
}

function outlineOverlapArea(outline, [left, top, right, bottom]) {
  let polygon = outline;
  for (const [axis, value, sign] of [[0, left, 1], [0, right, -1], [1, top, 1], [1, bottom, -1]]) {
    const clipped = [];
    for (let index = 0; index < polygon.length; index++) {
      const a = polygon[index], b = polygon[(index + 1) % polygon.length];
      const insideA = sign * (a[axis] - value) >= 0, insideB = sign * (b[axis] - value) >= 0;
      if (insideA) clipped.push(a);
      if (insideA !== insideB) {
        const ratio = (value - a[axis]) / (b[axis] - a[axis]);
        clipped.push([a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio]);
      }
    }
    polygon = clipped;
    if (!polygon.length) return 0;
  }
  let area = 0;
  for (let index = 0; index < polygon.length; index++) {
    const a = polygon[index], b = polygon[(index + 1) % polygon.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) / 2;
}

function coveredByNode(page, placement) {
  const bounds = placementBounds(placement);
  return labelNodes(page, bounds).some(({ outline }) => outlineOverlapArea(outline, bounds) > 8);
}

function leaderThroughNode(page, placement) {
  const line = leaderLine(placement);
  if (!line) return false;
  const [a, b] = line;
  const [left, top, right, bottom] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  for (const { outline } of labelNodes(page, [left, top, right, bottom])) {
    const midpoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if ([a, b, midpoint].some(point => pointInPolygon(point, outline) && distanceToPolyline(point, outline, true) > 1)) return true;
    if (outline.some((point, index) => segmentCrosses(a, b, point, outline[(index + 1) % outline.length]))) return true;
  }
  return false;
}

function nearbyLabel(page, id, placement, obstacles, prefer, segments) {
  const { geometry, layout } = placement;
  const anchor = geometry.label;
  const distance = nearestPathPosition(geometry, [placement.x, placement.y]).distance;
  const short = layout.width <= 120 && layout.height <= 40;
  const bent = geometry.points.length > 2;
  const styled = page.objects[id].style?.routing === 'elbow' && page.objects[id].style?.cornerRadius > 0;
  if (!short || (!(bent || styled) && placement.placement !== 'offset')) return placement;
  const covered = (bent || styled) && coveredByNode(page, placement);
  const through = placement.placement === 'offset' && leaderThroughNode(page, placement);
  if (!(short && (bent || styled) && (distance > nearLabel || covered)) && !through) return placement;
  const outer = outerHalos(page, bundleOf(page, id), id, bundleOffsets(page, bundleOf(page, id), pathNormal(anchor.angle)), prefer);
  const blockers = [...obstacles, ...outer];
  let best = null;
  for (const [dx, dy] of nearOffsets) {
    if (Math.hypot(dx, dy) > (styled ? styledNearLabel : nearLabel)) break;
    if (best && Math.hypot(dx, dy) > best.cost + 2) break;
    const [x, y] = [anchor.x + dx, anchor.y + dy];
    const point = nearestPathPosition(geometry, [x, y]);
    if (styled && point.distance > 40) continue;
    const onLine = point.distance <= 2 && clearOf(haloBounds(point.x, point.y, layout), blockers);
    const spot = { ...placement, x: onLine ? point.x : x, y: onLine ? point.y : y, placement: onLine ? 'center' : 'offset' };
    if (!clearOf(haloBounds(spot.x, spot.y, layout), blockers) || coveredByNode(page, spot)
      || crossesSegments(spot, layout, segments) || leaderThroughNode(page, spot)) continue;
    const cost = Math.hypot(spot.x - anchor.x, spot.y - anchor.y) + (onLine ? 0 : 0.1);
    if (!best || cost < best.cost) best = { spot, cost };
    if (best && cost <= 0.1) break;
  }
  return best?.spot ?? (bent || styled ? { ...placement, x: anchor.x, y: anchor.y, placement: 'center' } : placement);
}

function labelLeader(placement, object, ctx, page) {
  const line = leaderLine(placement);
  if (!line || leaderThroughNode(page, placement)) return null;
  const [start, nearest] = line;
  const stroke = object.style?.stroke && object.style.stroke !== 'none' ? object.style.stroke : ctx.theme.stroke;
  return { tag: 'line', attrs: {
    x1: String(start[0]), y1: String(start[1]), x2: String(nearest[0]), y2: String(nearest[1]),
    stroke, 'stroke-width': '1', 'stroke-dasharray': '3 3', 'stroke-linecap': 'round',
    'pointer-events': 'none', 'aria-hidden': 'true', 'data-label-leader': 'true',
  } };
}

const labelFrames = new WeakMap();

function boundaryLabelFill(page, halo, ctx) {
  if (ctx.forced) return undefined;
  if (!labelFrames.has(page)) {
    const visible = visibleDiagramPage(page);
    const frames = Object.values(page.objects).flatMap(object => {
      const data = containerOf(object);
      const frame = page.objects[data?.frame];
      return data && isNode(frame) && has(visible.objects, data.frame) ? [{ frame, area: frame.box[2] * frame.box[3] }] : [];
    }).sort((a, b) => a.area - b.area);
    labelFrames.set(page, frames);
  }
  const bounds = [halo.x, halo.y, halo.x + halo.width, halo.y + halo.height];
  const corners = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[2], bounds[3]], [bounds[0], bounds[3]]];
  for (const { frame } of labelFrames.get(page)) {
    const outline = nodeOutline(frame);
    if (!corners.every(corner => pointInPolygon(corner, outline)) || polylineIntersectsBounds(outline, bounds, true)) continue;
    const definition = frame.kind === 'shape' ? resolveShape(frame.shape) : undefined;
    const fill = frame.style?.fill ?? definition?.style?.fill
      ?? (definition?.pack === 'cloud-boundaries' ? ctx.theme.boundaryFill : undefined) ?? ctx.theme.fill;
    if (fill && fill !== 'none' && fill !== 'transparent') return fill;
  }
  return undefined;
}

function connectorLabel(page, placement, object, ctx) {
  const style = object.style ?? {};
  const { layout, x, y } = placement;
  const halo = haloRect(placement);
  const leader = labelLeader(placement, object, ctx, page);
  // Lines align within the label block, which is centred on the placement point.
  const shift = (factor(alignFactors, style.textAlign, 0.5) - 0.5) * layout.width;
  const lines = layout.lines.map(line => ({ ...line, x: x + shift }));
  const { background, fill, labelBackground } = ctx.theme;
  const haloFill = boundaryLabelFill(page, halo, ctx) ?? labelBackground ?? (background && background !== 'none' ? background : fill);
  return [
    ...(leader ? [leader] : []),
    { tag: 'rect', attrs: {
      x: String(halo.x), y: String(halo.y), width: String(halo.width), height: String(halo.height),
      rx: '3', fill: haloFill, stroke: 'none', 'data-label-halo': 'true',
    } },
    textElement({ ...layout, lines }, [0, y - layout.height / 2], style, shapeText, style.textColor ?? ctx.theme.text, ctx),
  ];
}

function legacyConnector(object, geometry, points, ctx, attrs) {
  const { theme } = ctx;
  const children = [];
  if (ctx.interactive) children.push(hitLine(points, geometry));
  const stroke = styleAttributes(object, theme, 'open', true);
  if (geometry.fallback || geometry.routeUnavailable) {
    attrs['data-route-fallback'] = 'true';
    stroke['stroke-dasharray'] = '3 6';
    children.push({ tag: 'title', text: fallbackTitle });
    const [mx, my] = middleOf(points);
    children.push(legacyLabel('!', mx, my + 12, object, theme));
  }
  if (object.style?.cornerRadius > 0 && geometry.routing === 'elbow') children.push({ tag: 'path', attrs: { d: geometry.path, ...stroke } });
  else children.push({ tag: 'polyline', attrs: { points: pointList(points), ...stroke } });
  if ((object.style?.arrowhead ?? (object.kind === 'arrow' ? 'end' : 'none')) === 'end') {
    children.push(arrowHead('triangle', geometry.end, 10 + (object.style?.strokeWidth ?? 1) * 2, object.style?.stroke ?? theme.stroke).element);
  }
  if (object.text) {
    const [mx, my] = middleOf(points);
    children.push(legacyLabel(object.text, mx, my - 12, object, theme));
  }
  return children;
}

// A connector's arrowheads (legacy `arrowhead: 'end'` maps to a triangle) and their page bounds.
function connectorHeads(object, geometry, colour) {
  const style = object.style ?? {};
  const width = style.strokeWidth ?? 1;
  const size = 10 + width * 2;
  const legacyEnd = (style.arrowhead ?? (object.kind === 'arrow' ? 'end' : 'none')) === 'end' ? 'triangle' : 'none';
  const start = arrowHead(style.arrowStart ?? 'none', geometry.start, size, colour, width);
  const end = arrowHead(style.arrowEnd ?? legacyEnd, geometry.end, size, colour, width);
  return { start, end, bounds: [headBounds(geometry.start, start, size), headBounds(geometry.end, end, size)].filter(Boolean) };
}

function connectorChildren(page, id, object, ctx, attrs) {
  const geometry = connectorGeometry(page, id);
  if (!geometry) return null;
  const points = geometry.points.map(({ x, y }) => [x, y]);
  if (ctx.legacy) return legacyConnector(object, geometry, points, ctx, attrs);
  const { theme } = ctx;
  const { start, end } = connectorHeads(object, geometry, object.style?.stroke ?? theme.stroke);
  const children = [];
  if (ctx.interactive) children.push(hitLine(points, geometry));
  const stroke = styleAttributes(object, theme, 'open', false);
  if (geometry.fallback) {
    attrs['data-route-fallback'] = 'true';
    stroke['stroke-dasharray'] = '3 6';
    children.push({ tag: 'title', text: fallbackTitle });
    children.push(legacyLabel('!', geometry.label.x, geometry.label.y + 18, object, theme));
  }
  const level = roughLevel(object, ctx);
  if (level) {
    const trimmed = trimPolyline(points, start.setback, end.setback);
    const seed = fnv1a(`${id}|${object.kind}`);
    children.push({ tag: 'path', attrs: { d: [0, 1].map(pass => roughPath(trimmed, seed + pass * 104729, level)).join(' '), ...stroke } });
  } else if (geometry.routing === 'curve') {
    children.push({ tag: 'path', attrs: { d: trimCurve(geometry.path, start.setback, end.setback), ...stroke } });
  } else if (geometry.routing === 'elbow' && object.style?.cornerRadius > 0) {
    const trimmed = trimPolyline(points, start.setback, end.setback);
    children.push({ tag: 'path', attrs: { d: roundedConnectorPath(trimmed, object.style.cornerRadius), ...stroke } });
  } else {
    children.push({ tag: 'polyline', attrs: { points: pointList(trimPolyline(points, start.setback, end.setback)), ...stroke } });
  }
  for (const head of [start, end]) if (head.element) children.push(head.element);
  const label = object.text ? pageLabels(page, ctx).get(id) : null;
  if (label) children.push(...connectorLabel(page, label, object, ctx));
  return children;
}

/**
 * The page rectangle `{x, y, width, height, placement}` of connector `id`'s label halo as `renderPage`
 * draws it, for hit testing and inline editing; `placement` is `'center'` (on the path) or `'offset'`
 * (moved off the path to stay clear of its ends or of another label). Labels settle page-wide, so the
 * box of one connector can change when another connector's label moves. Null for legacy documents,
 * connectors without text or route, hidden connectors, and anything that is not a connector. `ctx`
 * takes the same `measure` as `renderPage`; `previous` may map IDs to their last boxes, keeping a
 * clear side through successive previews without storing anything in the drawing.
 */
export function connectorLabelBox(page, id, ctx = {}) {
  const context = contextOf(ctx);
  if (context.legacy) return null;
  const placement = pageLabels(page, context).get(id);
  return placement ? Object.freeze({ ...haloRect(placement), placement: placement.placement }) : null;
}

function inkChildren(object, ctx) {
  const points = object.chunks.flat();
  const children = [];
  if (ctx.interactive) children.push(hitLine(points));
  children.push(points.length === 1
    ? { tag: 'circle', attrs: { cx: String(points[0][0]), cy: String(points[0][1]), r: '1.5', fill: object.style?.stroke ?? ctx.theme.stroke } }
    : { tag: 'polyline', attrs: { points: pointList(points), ...styleAttributes(object, ctx.theme, 'ink', ctx.legacy), fill: 'none' } });
  return children;
}

function contextOf(ctx) {
  return {
    theme: ctx.theme ?? lightTheme,
    interactive: ctx.interactive === true,
    selection: new Set(ctx.selection ?? []),
    hover: ctx.hover,
    measure: typeof ctx.measure === 'function' ? ctx.measure : textMeasurer,
    previous: ctx.previous ?? null,
    roughness: ctx.roughness,
    legacy: ctx.version === 1,
    forced: ctx.theme?.forced === true,
  };
}

function objectRecord(page, scope, id, ctx) {
  const source = scope.objects[id];
  // Geometry reads the page itself; only the drawing sees the forced-colours view of the style.
  const object = ctx.forced && source.style ? { ...source, style: forcedStyle(source.style, ctx.theme) } : source;
  const attrs = { 'data-object-id': id };
  let children;
  if (isNode(object)) {
    const rotation = objectRotation(object);
    const [x, y, width, height] = object.box;
    if (rotation) attrs.transform = `rotate(${rotation} ${roundUnits(x + width / 2)} ${roundUnits(y + height / 2)})`;
    children = nodeChildren(id, object, ctx, attrs);
  } else if (isConnector(object)) {
    children = connectorChildren(page, id, object, ctx, attrs);
  } else if (object.kind === 'ink') {
    children = inkChildren(object, ctx);
  }
  if (!children) return null;
  if (!ctx.legacy && has(object.style ?? {}, 'opacity')) attrs.opacity = String(object.style.opacity);
  if (ctx.interactive && lockedObject(page, id)) attrs['data-locked'] = 'true';
  if (ctx.selection.has(id)) attrs['data-selected'] = 'true';
  if (ctx.hover === id) attrs['data-hovered'] = 'true';
  return { tag: 'g', attrs, children };
}

/**
 * The element record for object `id`, or null for groups (they draw nothing), objects on hidden
 * layers, unknown ids and connectors whose nodes are missing. `ctx` is `{theme, interactive, selection,
 * hover, measure, roughness, version}`: `interactive` adds transparent hit targets and `data-locked`,
 * `selection` (ids) and `hover` (an id) add `data-selected` and `data-hovered`, `measure` overrides the
 * text measurer, `roughness` overrides every object's sketch level and `version: 1` selects legacy mode.
 * `previous` optionally maps connector IDs to their last label boxes for successive previews.
 */
export function renderObject(page, id, ctx = {}) {
  const scope = visibleDiagramPage(page);
  return has(scope.objects, id) ? objectRecord(page, scope, id, contextOf(ctx)) : null;
}

/** Element records for every visible object of a page in paint order (back to front). */
export function renderPage(page, ctx = {}) {
  const context = contextOf(ctx);
  const scope = visibleDiagramPage(page);
  return containerPaintOrder(scope).map(id => objectRecord(page, scope, id, context)).filter(Boolean);
}

/** `renderPage` with the theme as its own argument, kept for existing callers. */
export function sceneElements(page, theme = lightTheme, options = {}) {
  return renderPage(page, { ...options, theme });
}

function escapeXml(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '\uFFFD')
    .replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

export function serializeElement(element) {
  const attrs = Object.entries(element.attrs ?? {}).map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('');
  const compatibility = element.tag === 'image' && element.attrs?.href ? ` xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="${escapeXml(element.attrs.href)}"` : '';
  const content = (element.text !== undefined ? escapeXml(element.text) : '')
    + (element.children ?? []).map(serializeElement).join('');
  return `<${element.tag}${attrs}${compatibility}>${content}</${element.tag}>`;
}

function pageOf(document, pageId) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  return document.pages[pageId];
}

// Page bounds estimate each connector label on its path; version 2 labels may wrap or move off the
// path, so the frame also takes in every drawn label box.
function svgFrame(page, padding, version) {
  let bounds = pageBounds(page) ?? [0, 0, 1, 1];
  for (const id of visibleDiagramPage(page).order) {
    const label = connectorLabelBox(page, id, { version });
    if (label) {
      bounds = [Math.min(bounds[0], label.x), Math.min(bounds[1], label.y),
        Math.max(bounds[2], label.x + label.width), Math.max(bounds[3], label.y + label.height)];
    }
  }
  return [bounds[0] - padding, bounds[1] - padding, bounds[2] - bounds[0] + padding * 2,
    bounds[3] - bounds[1] + padding * 2].map(value => Number(value.toFixed(2)));
}

function svgPageRecord(page, title, description, theme, [x, y, width, height], version) {
  return {
    tag: 'svg',
    attrs: { xmlns: 'http://www.w3.org/2000/svg', viewBox: `${x} ${y} ${width} ${height}`, width: String(width), height: String(height), role: 'img' },
    children: [
      { tag: 'title', text: title },
      ...(description ? [{ tag: 'desc', text: description }] : []),
      { tag: 'rect', attrs: { x: String(x), y: String(y), width: String(width), height: String(height), fill: theme.background } },
      ...renderPage(page, { theme, version }),
    ],
  };
}

function svgSource(root) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serializeElement(root)}\n`;
}

// System colours mean nothing outside the viewer's forced palette, so exports draw forced-colours
// requests in the light theme.
function exportTheme(theme) {
  return theme?.forced === true ? lightTheme : theme;
}

/** A standalone SVG document for one page, with no scripts, links or external references. */
export function sceneSvg(document, pageId, { theme = lightTheme, padding = 20 } = {}) {
  const page = pageOf(document, pageId);
  return svgSource(svgPageRecord(page, document.title, page.description ?? document.description, exportTheme(theme), svgFrame(page, padding, document.version), document.version));
}

/** The same standalone SVG scenes used for export, in print order, with current page as the default. */
export function printScenes(document, pageId, { scope = 'current' } = {}) {
  const ids = scope === 'all' ? document.pageOrder : [pageId];
  return Object.freeze(ids.map(id => Object.freeze({ id, name: pageOf(document, id).name, svg: sceneSvg(document, id) })));
}

export function scenePngPlan(document, pageId, { scale = 1, background = 'white' } = {}) {
  requireDiagram([0.5, 1, 2, 3].includes(scale), 'Choose a supported PNG scale.');
  requireDiagram(background === 'white' || background === 'transparent', 'Choose a supported PNG background.');
  const page = pageOf(document, pageId);
  const frame = svgFrame(page, 20, document.version);
  const width = Math.ceil(frame[2] * scale);
  const height = Math.ceil(frame[3] * scale);
  requireDiagram(width <= 4096 && height <= 4096 && width * height <= 8 * 1024 * 1024,
    'This page is too large for PNG at that scale. Choose a smaller scale or export SVG.');
  const theme = background === 'transparent' ? { ...lightTheme, background: 'none' } : lightTheme;
  return { width, height, svg: svgSource(svgPageRecord(page, document.title, page.description ?? document.description, theme, frame, document.version)) };
}

export function allPagesSvg(document, { theme: requested = lightTheme, padding = 20 } = {}) {
  const theme = exportTheme(requested);
  let width = 300;
  let height = 0;
  const children = [{ tag: 'title', text: document.title }];
  for (const id of document.pageOrder) {
    const page = document.pages[id];
    const record = svgPageRecord(page, page.name, page.description, theme, svgFrame(page, padding, document.version), document.version);
    width = Math.max(width, Number(record.attrs.width));
    children.push({
      tag: 'text', attrs: { x: String(padding), y: String(height + 22), fill: theme.text, 'font-family': theme.fontFamily },
      text: page.name,
    });
    record.attrs.y = String(height + 32);
    children.push(record);
    height += Number(record.attrs.height) + 32 + padding;
  }
  children.splice(1, 0, { tag: 'rect', attrs: { width: String(width), height: String(height), fill: theme.background } });
  return svgSource({
    tag: 'svg', attrs: { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height), role: 'img' },
    children,
  });
}
