'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const STYLE_FILES = [
  ...fs.readdirSync(path.join(ROOT, 'src', 'webview'))
    .filter((name) => name.endsWith('.css') && name !== 'theme.css')
    .map((name) => path.join('src', 'webview', name)),
  path.join('.github', 'pages', 'pwa.css'),
];

// Named colours are literal; system colours are allowed only in forced-colours blocks.
// The drawing library's sentinel selectors and SVG cursor artwork are not colour declarations.
const COLOR_KEYWORDS = new Set([
  'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black',
  'blanchedalmond', 'blue', 'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse',
  'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan', 'darkblue', 'darkcyan',
  'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta',
  'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen',
  'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink',
  'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen',
  'fuchsia', 'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow',
  'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory', 'khaki', 'lavender',
  'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
  'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon',
  'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue',
  'lightyellow', 'lime', 'limegreen', 'linen', 'magenta', 'maroon', 'mediumaquamarine',
  'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen', 'mediumslateblue',
  'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream',
  'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange',
  'orangered', 'orchid', 'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred',
  'papayawhip', 'peachpuff', 'peru', 'pink', 'plum', 'powderblue', 'purple', 'rebeccapurple',
  'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown', 'seagreen', 'seashell',
  'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen',
  'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet', 'wheat', 'white',
  'whitesmoke', 'yellow', 'yellowgreen',
]);

const SYSTEM_COLORS = new Set([
  'accentcolor', 'accentcolortext', 'activetext', 'buttonborder', 'buttonface', 'buttontext',
  'canvas', 'canvastext', 'field', 'fieldtext', 'graytext', 'highlight', 'highlighttext', 'linktext',
  'mark', 'marktext', 'selecteditem', 'selecteditemtext', 'visitedtext',
]);

// Printed drawing titles retain their pre-theme system font; the token itself is defined centrally.
const FONT_TOKENS = new Set(['var(--font)', 'var(--mono)', 'var(--print-font)', 'inherit', 'initial', 'unset', 'revert', 'revert-layer']);

function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, (part) => (
    part.startsWith('/*') ? part.replace(/[^\n]/g, ' ') : part
  ));
}

function declarations(source) {
  const text = withoutComments(source);
  const result = [];
  let start = 0;
  let quote = '';
  let escaped = false;
  let depth = 0;
  const blocks = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
    } else if (depth === 0 && (char === '{' || char === '}' || char === ';')) {
      const segment = text.slice(start, index);
      const match = segment.match(/^\s*([-\w]+)\s*:\s*([\s\S]*?)\s*$/);
      if (match) result.push({ property: match[1], value: match[2], line: text.slice(0, start).split('\n').length, forced: blocks.some(Boolean) });
      if (char === '{') blocks.push(/@media\b[^{}]*\bforced-colors\s*:\s*active/i.test(segment));
      if (char === '}') blocks.pop();
      start = index + 1;
    }
  }
  return result;
}

function colorProperty(property) {
  return property.startsWith('--') || /(?:^|[-])(color|shadow|fill|stroke)$/.test(property)
    || /^(?:background|border|outline|column-rule|text-decoration|caret|accent|scrollbar|filter|flood|lighting)(?:-|$)/.test(property);
}

function maskArtwork(value) {
  return value.replace(/url\(\s*(?:"data:image\/svg\+xml(?:\\.|[^"\\])*"|'data:image\/svg\+xml(?:\\.|[^'\\])*'|data:image\/svg\+xml[^\s)]*)\s*\)/gi, 'url()');
}

function literalColors(property, value, forced) {
  if (!colorProperty(property)) return [];
  const clean = maskArtwork(value);
  const colors = [...clean.matchAll(/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|device-cmyk)\([^()]*\)/gi)]
    .map((match) => match[0])
    .filter((color) => !color.includes('var('));
  const names = [...clean.matchAll(/(?<![-\w])([a-z]+)(?![-\w])/gi)]
    .filter((match) => COLOR_KEYWORDS.has(match[1].toLowerCase()) || (SYSTEM_COLORS.has(match[1].toLowerCase()) && !forced))
    .map((match) => match[1]);
  return [...colors, ...names];
}

function literalFonts(property, value) {
  if (property !== 'font' && property !== 'font-family') return [];
  const clean = value.replace(/var\(\s*--(?:font|mono|print-font)\s*\)/gi, 'inherit').trim();
  if (FONT_TOKENS.has(clean.toLowerCase())) return [];
  if (property === 'font') {
    return /(?:^|\s)inherit$/i.test(clean) ? [] : [clean];
  }
  return [clean];
}

function inspectStyles(file, source) {
  const issues = [];
  for (const declaration of declarations(source)) {
    for (const color of literalColors(declaration.property, declaration.value, declaration.forced)) {
      issues.push(`${file}:${declaration.line}: literal colour ${color} in ${declaration.property}; use a token from theme.css`);
    }
    for (const font of literalFonts(declaration.property, declaration.value)) {
      issues.push(`${file}:${declaration.line}: literal font family ${font}; use var(--font), var(--mono), or inherit`);
    }
  }
  return issues;
}

function inspectRepository() {
  return STYLE_FILES.flatMap((file) => inspectStyles(file, fs.readFileSync(path.join(ROOT, file), 'utf8')));
}

module.exports = { inspectRepository, inspectStyles };
