const assert = require('node:assert/strict');
const test = require('node:test');
const { svgDocument, svgFixture, svgPath } = require('../fixtures/diagram-svg-fixtures.js');

const modulePath = '../../scripts/diagram-svg-pack.mjs';
const convert = async (source, options) => (await import(modulePath)).convertSvg(source, { paths: true, ...options });

test('each supported SVG element is translated to bounded icon geometry', async () => {
  const result = await convert(svgFixture('elements'));
  assert.equal(result.status, 'exact');
  assert.deepEqual(result.reasons, []);
  assert.deepEqual(result.shape.geometry[0].icon.viewBox, [-2, -3, 28, 30]);
  assert.equal(result.shape.geometry.length, 1, 'adjacent paths with identical paint merge');
  const d = result.shape.geometry[0].icon.d;
  assert.match(d, /^M3 4 L11 4 L11 12 L3 12 Z/);
  assert.match(d, /A6 6/);
  assert.match(d, /A8 4/);
  assert.match(d, /M3 6 L7 10/);
  assert.match(d, /M3 6 L7 10 L11 14 Z/);
  assert.equal(result.shape.geometry[0].fill, '#123456');
  assert.equal(result.shape.geometry[0].stroke, '#abcdef');
  assert.equal(result.shape.geometry[0].strokeWidth, 4);
  assert.deepEqual(result.shape.size, [64, 88]);
  assert.equal(result.shape.resize, 'aspect');
  assert.deepEqual(result.shape.ports.map(port => port.id), ['north', 'east', 'south', 'west']);
  assert.equal(result.shape.textBox.y, 'h-22');
  assert.equal(result.shape.geometry[0].frame.height, 'h-24');
});

test('paths normalize relative commands, reflected controls and multiple subpaths', async () => {
  const result = await convert(svgPath('m1 2 3 4 h2 v3 c1 2 3 4 5 6 s3 4 5 6 q1 2 3 4 t3 4 z m2 3 l4 5'));
  assert.equal(result.status, 'exact');
  assert.match(result.shape.geometry[0].icon.d, /M1 2 L4 6 L6 6 L6 9 C7 11 9 13 11 15 C13 17 14 19 16 21 Q17 23 19 25 Q21 27 22 29 Z M3 5 L7 10/);
});

test('translate, scale, rotate and matrix compose in SVG order, including negative scales', async () => {
  const cases = [
    ['translate(2,3) scale(2)', 'M4 5 L8 9'],
    ['scale(2) translate(2,3)', 'M6 8 L10 12'],
    ['rotate(90 1 1)', 'M1 1 L-1 3'],
    ['matrix(1 0 0 1 2 3)', 'M3 4 L5 6'],
    ['scale(-1 1)', 'M-1 1 L-3 3'],
  ];
  for (const [transform, expected] of cases) {
    const result = await convert(svgPath('M1 1L3 3', `transform="${transform}"`));
    assert.equal(result.status, 'exact', transform);
    assert.equal(result.shape.geometry[0].icon.d, expected, transform);
  }
  const group = await convert(svgDocument('<g transform="translate(4 5)"><g transform="scale(2)"><path d="M1 1L3 3"/></g></g>'));
  assert.equal(group.shape.geometry[0].icon.d, 'M6 7 L10 11');
});

test('uniform arcs retain their SVG form and non-uniform arcs become bounded cubic curves', async () => {
  const uniform = await convert(svgPath('M0 0 A4 2 0 0 1 8 0', 'transform="scale(2)"'));
  assert.equal(uniform.status, 'exact');
  assert.equal(uniform.shape.geometry[0].icon.d, 'M0 0 A8 4 0 0 1 16 0');
  const nonUniform = await convert(svgPath('M0 0 A4 2 0 0 1 8 0', 'transform="scale(2 1)"'));
  assert.equal(nonUniform.status, 'approximated');
  assert.ok(nonUniform.reasons.some(reason => /arc.*cubic/i.test(reason)));
  assert.doesNotMatch(nonUniform.shape.geometry[0].icon.d, /A/);
  assert.match(nonUniform.shape.geometry[0].icon.d, /C/);
  assert.ok(nonUniform.shape.geometry[0].icon.d.split('C').length <= 9);
  const reflection = await convert(svgPath('M0 0 A4 2 30 0 1 8 0', 'transform="scale(-1 1)"'));
  assert.match(reflection.shape.geometry[0].icon.d, /A4 2 -30 0 0 -8 0/);
});

test('simple class and inline paints, fixed colours and evenodd fills survive; gradients are approximated', async () => {
  const result = await convert(svgFixture('paint'));
  assert.equal(result.status, 'approximated');
  assert.ok(result.reasons.some(reason => /gradient.*solid/i.test(reason)));
  const paths = result.shape.geometry;
  assert.equal(paths.length, 4);
  assert.deepEqual(paths.map(path => [path.fill, path.stroke]), [
    ['#aabbcc', '#112233'], ['#0a141e', 'none'], ['#123abc', 'none'], ['#ff0000', 'none'],
  ]);
  assert.equal(paths[0].fillRule, 'evenodd');
  assert.equal(paths[0].round, true);
  assert.equal(paths[0].strokeWidth, 2);
  const css = await convert(svgDocument('<style>#item {fill:green} .item {fill:red} path {fill:blue}</style><path id="item" class="item" d="M0 0h5v5H0z"/>'));
  assert.equal(css.shape.geometry[0].fill, '#008000');
});

test('unsupported content is reported and excludes the icon, including external use', async () => {
  const result = await convert(svgFixture('unsupported'));
  assert.equal(result.status, 'skipped');
  assert.equal(result.shape, undefined);
  for (const tag of ['image', 'text', 'filter', 'mask', 'clipPath', 'external use']) {
    assert.ok(result.reasons.some(reason => reason.toLowerCase().includes(tag.toLowerCase())), tag);
  }
  const local = await convert(svgDocument('<defs><path id="part" d="M1 1h3v3H1z"/></defs><use href="#part" x="2" y="3"/>'));
  assert.equal(local.status, 'exact');
  assert.equal(local.shape.geometry[0].icon.d, 'M3 4 L6 4 L6 7 L3 7 Z');
  const cycle = await convert(svgDocument('<defs><g id="loop"><use href="#loop"/></g></defs><use href="#loop"/>'));
  assert.equal(cycle.status, 'skipped');
  assert.ok(cycle.reasons.some(reason => /cycle/i.test(reason)));
});

test('malformed SVG, unsafe declarations and invalid geometry fail rather than being treated as artwork', async () => {
  for (const [source, diagnostic] of [
    ['<!DOCTYPE svg><svg/>', /doctype/i],
    ['<!ENTITY item "unsafe"><svg/>', /entit/i],
    [svgPath('M0 0', 'id="a&amp;b"'), /entit/i],
    [svgDocument('<path d="M0 0">'), /unclosed|close/i],
    [svgPath('M0 0 L1'), /path.*argument|invalid.*path/i],
    [svgPath('M0 0', 'transform="translate(nan)"'), /transform/i],
    [svgDocument('<path d="M0 0h2"/>', 'viewBox="0 0 0 1"'), /viewBox/i],
    [svgDocument('<path d="M0 0h2"/>', 'width="bad"'), /width|dimension/i],
  ]) await assert.rejects(convert(source), diagnostic);
});

test('a path count or merged data over a pack limit is reported without creating an invalid shape', async () => {
  const different = Array.from({ length: 17 }, (_, i) => `<path d="M${i} 0h1" fill="${i % 2 ? '#000000' : '#ffffff'}" stroke="${i % 3 ? 'none' : '#ff0000'}"/>`).join('');
  const many = await convert(svgDocument(different));
  assert.equal(many.status, 'skipped');
  assert.ok(many.reasons.some(reason => /16 paths/i.test(reason)));
  const long = await convert(svgPath(`M0 0${' L1 1'.repeat(4000)}`));
  assert.equal(long.status, 'skipped');
  assert.ok(long.reasons.some(reason => /16384|16,384/i.test(reason)));
  const empty = await convert(svgDocument('<g/>'));
  assert.equal(empty.status, 'skipped');
  assert.ok(empty.reasons.some(reason => /geometry/i.test(reason)));
});

test('XML comments, CDATA, dimensions and simple selectors are bounded and safe', async () => {
  const decorated = await convert(`\ufeff<?xml version="1.0"?><!-- comment --><svg xmlns:xlink="http://www.w3.org/1999/xlink" width="1in" height="2cm"><style><![CDATA[
    /* note */ .accent { fill: red } path { fill: blue } @media all { .accent { fill: green } }
  ]]></style><path class="accent" d="M0 0L2 2"/></svg>`);
  assert.equal(decorated.status, 'exact');
  assert.deepEqual(decorated.shape.geometry[0].icon.viewBox.slice(0, 3), [0, 0, 96]);
  assert.ok(Math.abs(decorated.shape.geometry[0].icon.viewBox[3] - 75.590551) < 1e-6);
  assert.equal(decorated.shape.geometry[0].fill, '#ff0000');
  const fallback = await convert('<svg><path d="M0 0L2 2"/></svg>');
  assert.deepEqual(fallback.shape.geometry[0].icon.viewBox, [0, 0, 300, 150]);
  const percent = await convert('<svg width="100%" height="100%" viewBox="0 0 2 2"><path d="M0 0L2 2"/></svg>');
  assert.equal(percent.status, 'exact');
  assert.equal((await convert('<!-- <!DOCTYPE svg> --><svg><path d="M0 0L2 2"/></svg>')).status, 'exact');
  for (const [source, diagnostic] of [
    [null, /text/i], ['x'.repeat(256 * 1024 + 1), /256|text/i], ['before<svg/>', /outside/i],
    ['<!-- bad', /comment/i], ['<![CDATA[x]]><svg/>', /CDATA/i],
    ['<svg><style><![CDATA[bad</style></svg>', /CDATA/i], ['<?xml bad', /processing/i],
    ['<?xml-stylesheet href="remote"?> <svg/>', /external/i], ['<!bogus><svg/>', /declaration/i],
    ['<svg bad="1" bad="2"/>', /duplicate/i], ['<svg bad=1/>', /attribute/i],
    ['<svg bad="&amp;"/>', /entit/i], ['<svg><title>&amp;</title></svg>', /entit/i],
    ['<svg a="unterminated>', /unclosed/i], ['<svg></g>', /unmatched|unclosed/i],
    ['<svg></svg><svg/>', /more than one/i], ['<not-svg/>', /root/i],
    [`<svg ${Array.from({ length: 129 }, (_, index) => `a${index}="x"`).join(' ')}/>`, /attributes/i],
    [`<svg>${'<g>'.repeat(33)}${'</g>'.repeat(33)}</svg>`, /nest/i],
    [`<svg>${'<g/>'.repeat(8192)}</svg>`, /elements/i],
    ['<svg><style>@import "remote";</style></svg>', /external/i],
    ['<svg><path id="a" d="M0 0L1 1"/><path id="a" d="M0 0L1 1"/></svg>', /duplicate/i],
  ]) await assert.rejects(convert(source), diagnostic);
});

test('paint supports named, hex, RGB, inherited and opacity forms without allowing unknown colours', async () => {
  const samples = [
    ['#1234', '#112233', 0.266667],
    ['#12345678', '#123456', 0.470588],
    ['rgb(100%, 0%, 50%)', '#ff0080', 1],
    ['rgba(1, 2, 3, 50%)', '#010203', 0.5],
    ['transparent', 'none', 1],
  ];
  for (const [input, expected, alpha] of samples) {
    const result = await convert(svgPath('M0 0h4v4H0z', `fill="${input}"${input === 'transparent' ? ' stroke="red"' : ''}`));
    assert.equal(result.shape?.geometry[0].fill, expected, input);
    if (alpha < 1) assert.ok(Math.abs((result.shape.geometry[0].opacity ?? 1) - alpha) < 1e-6);
    if (alpha < 1) assert.equal(result.status, 'approximated');
  }
  const inherited = await convert(svgDocument('<g fill="red" color="blue"><path d="M0 0h4v4H0z" fill="inherit" stroke="currentColor" style="stroke-width:2;stroke-linecap:round;stroke-linejoin:round"/><path d="M5 0h4v4H5z" fill="initial"/></g>'));
  assert.deepEqual(inherited.shape.geometry.map(path => [path.fill, path.stroke]), [['#ff0000', '#0000ff'], ['#000000', 'none']]);
  assert.equal(inherited.shape.geometry[0].round, true);
  const group = await convert(svgDocument('<g opacity=".5"><path opacity=".5" d="M0 0h4v4H0z"/><path d="M5 0h4v4H5z"/></g>'));
  assert.equal(group.status, 'approximated');
  assert.deepEqual(group.shape.geometry.map(path => path.opacity), [0.25, 0.5]);
  const split = await convert(svgPath('M0 0h4v4H0z', 'fill="red" stroke="blue" fill-opacity=".5" stroke-opacity=".25" stroke-linecap="square" stroke-linejoin="bevel"'));
  assert.equal(split.status, 'approximated');
  assert.ok(split.reasons.some(reason => /separate/i.test(reason)));
  assert.ok(split.reasons.some(reason => /caps/i.test(reason)));
  assert.ok(split.reasons.some(reason => /joins/i.test(reason)));
  assert.equal(split.shape.geometry[0].opacity, 0.5);
  const hidden = await convert(svgDocument('<g visibility="hidden"><path d="M0 0h4v4H0z"/><path visibility="visible" d="M5 0h4v4H5z"/></g><path display="none" d="M0 0h2v2H0z"/>'));
  assert.equal(hidden.shape.geometry.length, 1);
  assert.match(hidden.shape.geometry[0].icon.d, /M5 0/);
  for (const [attrs, reason] of [
    ['fill="not-a-colour"', /fill colour/i], ['stroke="rgb(1,2)"', /stroke colour/i],
    ['fill="rgba(1,2,3,2)"', /fill colour/i], ['fill="none" stroke="none"', /geometry/i],
    ['color="not-a-colour" fill="currentColor"', /color/i],
  ]) assert.ok((await convert(svgPath('M0 0h4v4H0z', attrs))).reasons.some(value => reason.test(value)));
  for (const [attrs, reason] of [
    ['fill-rule="other"', /fill-rule/i], ['stroke="red" stroke-width="-1"', /stroke-width/i],
    ['stroke="red" stroke-width="101"', /limit of 100/i], ['stroke="red" stroke-linecap="bad"', /linecap/i],
    ['stroke="red" stroke-linejoin="bad"', /linejoin/i], ['opacity="2"', /opacity/i],
  ]) {
    if (attrs.includes('101')) assert.equal((await convert(svgPath('M0 0h4v4H0z', attrs))).status, 'skipped');
    else await assert.rejects(convert(svgPath('M0 0h4v4H0z', attrs)), reason);
  }
});

test('gradient references and stops are bounded, ordered and never fetched', async () => {
  const gradient = await convert(svgDocument('<defs><linearGradient id="shade"><stop offset="100%" stop-color="blue"/><stop offset="25%" style="stop-color:#123;stop-opacity:.5"/><stop offset="0" stop-color="none"/></linearGradient></defs><path d="M0 0h4v4H0z" fill="url(\'#shade\')"/>'));
  assert.equal(gradient.status, 'approximated');
  assert.equal(gradient.shape.geometry[0].fill, '#112233');
  assert.equal(gradient.shape.geometry[0].opacity, 0.5);
  for (const [source, reason] of [
    [svgDocument('<path d="M0 0h4v4H0z" fill="url(https://example.invalid/a)"/>'), /external/i],
    [svgDocument('<path d="M0 0h4v4H0z" fill="url(#missing)"/>'), /reference/i],
    [svgDocument('<defs><linearGradient id="empty"><stop stop-color="none"/></linearGradient></defs><path d="M0 0h4v4H0z" fill="url(#empty)"/>'), /solid/i],
  ]) assert.ok((await convert(source)).reasons.some(value => reason.test(value)));
  await assert.rejects(convert(svgDocument('<defs><linearGradient id="bad"><stop offset="2"/></linearGradient></defs><path d="M0 0h4v4H0z" fill="url(#bad)"/>')), /offset/i);
});

test('path edge cases and singular transforms stay bounded and preserve arc flags', async () => {
  for (const [source, diagnostic] of [
    ['M0 0 X1 2', /command/i], ['L0 0', /start.*move/i], ['M0 0 L1', /arguments/i],
    ['M0 0 A4 2 0 2 1 8 0', /arc flags/i], ['M0 0 L1e999 2', /number/i],
    ['M200001 0 L1 1', /coordinate/i],
    [`M0 0${' L1 1'.repeat(32768)}`, /commands/i],
  ]) await assert.rejects(convert(svgPath(source)), diagnostic);
  const zero = await convert(svgPath('M0 0 A0 2 0 0 1 8 0 A4 2 0 0 1 8 0'));
  assert.equal(zero.shape.geometry[0].icon.d, 'M0 0 L8 0');
  for (const path of ['M0 0 A1 1 0 1 0 8 0', 'M0 0 A4 2 0 0 0 8 0', 'M0 0 A4 2 0 1 1 8 0']) {
    const exact = await convert(svgPath(path));
    assert.equal(exact.status, 'exact');
    assert.match(exact.shape.geometry[0].icon.d, /A/);
  }
  const singular = await convert(svgPath('M0 0L8 8', 'transform="scale(0)"'));
  assert.equal(singular.status, 'approximated');
  assert.ok(singular.reasons.some(reason => /singular/i.test(reason)));
  for (const [transform, diagnostic] of [
    ['skewX(2)', /transform/i], ['translate(1 2 3)', /transform/i],
    ['rotate(1 2)', /transform/i], ['translate(1) broken', /transform/i],
    [`${'translate(1) '.repeat(129)}`, /operations/i],
  ]) await assert.rejects(convert(svgPath('M0 0L2 2', `transform="${transform}"`)), diagnostic);
});

test('primitive edge cases and local symbol uses preserve the source viewport', async () => {
  const primitives = await convert(svgDocument('<rect width="0" height="2"/><rect x="1" y="2" width="4" height="5"/><polyline points=""/><circle r="0"/><ellipse rx="0" ry="2"/>'));
  assert.equal(primitives.shape.geometry.length, 1);
  assert.equal(primitives.shape.geometry[0].icon.d, 'M1 2 L5 2 L5 7 L1 7 Z');
  const symbol = await convert(svgDocument('<defs><symbol id="part" viewBox="0 0 10 10"><path d="M0 0L10 10"/></symbol></defs><use xlink:href="#part" x="2" y="3" width="20" height="10"/>'));
  assert.equal(symbol.status, 'exact');
  assert.equal(symbol.shape.geometry[0].icon.d, 'M7 3 L17 13');
  const missing = await convert(svgDocument('<use href="#missing"/>'));
  assert.equal(missing.status, 'skipped');
  assert.ok(missing.reasons.some(reason => /unknown/i.test(reason)));
  for (const [body, diagnostic] of [
    ['<rect width="-1" height="2"/>', /width/i], ['<rect rx="-1" width="2" height="2"/>', /radii/i],
    ['<circle r="-1"/>', /radii/i], ['<polyline points="1 2 3"/>', /pairs/i],
  ]) await assert.rejects(convert(svgDocument(body)), diagnostic);
});

test('invalid numeric, XML and style edges are rejected and harmless variants stay exact', async () => {
  for (const [source, diagnostic] of [
    [svgDocument('<rect x="bad" width="2" height="2"/>'), /finite/i],
    [svgDocument('<rect x="1abc" width="2" height="2"/>'), /finite/i],
    [svgDocument('<path d="M0 0L1 1"/>', 'viewBox="1e999 0 2 2"'), /finite/i],
    [svgDocument('<path d="M0 0L1 1"/>', `viewBox="${'1 '.repeat(32769)}"`), /too many/i],
    [svgDocument('<path d="M0 0L1 1"/>', 'width="1e999px"'), /finite/i],
    [svgDocument('<path d="M0 0L1 1"/>', 'width="0"'), /positive/i],
    [svgDocument('<path d="M0 0L1 1"/>', 'height="200001"'), /within/i],
    [svgDocument('<path d="M0 0L1 1"/>', 'viewBox="0 0 2 2" width="bad"'), /dimension/i],
    [svgPath('M0 0L1 1', 'transform="scale(1e308) scale(1e308)"'), /finite/i],
    ['<svg><1/></svg>', /element/i],
    ['<svg><g>', /unclosed/i],
    [svgPath('M0 x'), /arguments/i],
  ]) await assert.rejects(convert(source), diagnostic);
  const quoted = await convert("<svg><path d='M0 0L1 1 '/></svg>");
  assert.equal(quoted.status, 'exact');
  const css = await convert(svgDocument('<style>.accent {fill:red} .accent {fill:blue}</style><path class="accent" d="M0 0L1 1" stroke="red"/>'));
  assert.equal(css.shape.geometry[0].fill, '#0000ff');
  const percent = await convert(svgPath('M0 0h2v2H0z', 'opacity="50%"'));
  assert.equal(percent.shape.geometry[0].opacity, 0.5);
  const gradient = await convert(svgDocument('<defs><linearGradient id="a"><stop stop-color="red"/></linearGradient></defs><path d="M0 0h2v2H0z" fill="url(#a)"/>'));
  assert.equal(gradient.shape.geometry[0].fill, '#ff0000');
  const strokeAlpha = await convert(svgPath('M0 0h2v2H0z', 'fill="none" stroke="#1234"'));
  assert.equal(strokeAlpha.shape.geometry[0].opacity, 0.266667);
  const empty = await convert(svgDocument('<path/><polyline/>'));
  assert.equal(empty.status, 'skipped');
  assert.equal((await convert(svgPath('M0 0'))).status, 'skipped');
  assert.equal((await convert(svgDocument('<polyline points="1 2 3 4 "/>'))).status, 'exact');
  const rect = await convert(svgDocument('<rect width="4" height="4" ry="1"/>'));
  assert.match(rect.shape.geometry[0].icon.d, /A1 1/);
  await assert.rejects(convert(svgPath('M0 0L1 1,')), /comma/i);
  await assert.rejects(convert(svgPath('M0 0L1 1', 'stroke="red" stroke-width="50%"')), /percentage/i);
});

test('additional arc, reference and paint branches preserve safe outcomes', async () => {
  for (const d of ['M0 0 A1 1 0 1 1 8 0', 'M0 0 A4 2 0 0 0 8 0', 'M0 0 A4 2 0 1 0 8 0', 'M8 0 A4 2 0 0 0 0 0']) {
    const result = await convert(svgPath(d, 'transform="scale(2 1)"'));
    assert.equal(result.status, 'approximated');
    assert.match(result.shape.geometry[0].icon.d, /C/);
  }
  const winding = await convert(svgPath('M0 0 A8 8 0 0 0 0 8', 'transform="scale(2 1)"'));
  assert.equal(winding.status, 'approximated');
  assert.match(winding.shape.geometry[0].icon.d, /C/);
  for (const attr of ['mask="url(#m)"', 'clip-path="url(#m)"', 'style="mask:url(#m)"']) {
    const result = await convert(svgPath('M0 0h2v2H0z', attr));
    assert.equal(result.status, 'skipped');
    assert.ok(result.reasons.some(reason => /mask|clip/i.test(reason)));
  }
  const symbol = await convert(svgDocument('<symbol id="unused"><path d="M0 0L1 1"/></symbol>'));
  assert.equal(symbol.status, 'skipped');
  const nested = Array.from({ length: 33 }, (_, index) => `<g id="n${index}"><use href="#n${index + 1}"/></g>`).join('');
  const cycle = await convert(svgDocument(`<defs>${nested}</defs><use href="#n0"/>`));
  assert.equal(cycle.status, 'skipped');
  assert.ok(cycle.reasons.some(reason => /deep|unknown/i.test(reason)));
  const link = await convert(svgDocument('<a href="https://example.invalid"><path d="M0 0L1 1"/></a>'));
  assert.equal(link.status, 'skipped');
  const linked = await convert(svgDocument('<a xlink:href="https://example.invalid"><path d="M0 0L1 1"/></a>'));
  assert.equal(linked.status, 'skipped');
  const unknown = await convert(svgDocument('<unknown><path d="M0 0L1 1"/></unknown>'));
  assert.equal(unknown.status, 'skipped');
  assert.ok(unknown.reasons.some(reason => /unknown/i.test(reason)));
  const fallback = await convert(svgDocument('<path d="M0 0h2v2H0z" fill="url(#missing) red"/>'));
  assert.equal(fallback.status, 'approximated');
  assert.equal(fallback.shape.geometry[0].fill, '#ff0000');
});

test('invalid pure converter options fail before returning a shape', async () => {
  for (const [options, diagnostic] of [
    [{ id: 'Bad' }, /shape id/i], [{ name: '' }, /shape name/i], [{ size: 0 }, /--size/i],
    [{ keywords: 'bad' }, /keywords/i], [{ keywords: [''] }, /keywords/i],
  ]) await assert.rejects(convert(svgPath(), options), diagnostic);
  await assert.rejects(convert(svgDocument('<rect x="" width="2" height="2"/>')), /number/i);
});
