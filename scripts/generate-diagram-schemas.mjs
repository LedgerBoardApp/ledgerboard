import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  anchorPrecision, classicShapes, colorPattern, containerExtension, containerPaddingLimit, idPattern, limits, limitsV2, namespacePattern, optionalColorPattern,
  packPortPattern, packShapePattern, portAliases, reservedPorts, rotationLimit, standardPortsV2, styleChoices,
  styleOptionKeys, styleRanges, ticketLimit, ticketPattern, unitPrecision,
} from '../src/webview/diagram-document.mjs';

const directory = fileURLToPath(new URL('../docs/diagrams/spec/schema/', import.meta.url));
const ref = (name, definition) => ({ $ref: `${name}.schema.json${definition ? `#/$defs/${definition}` : ''}` });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const grid = 10 ** -unitPrecision;
const units = (minimum = -limitsV2.coordinate, maximum = limitsV2.coordinate) => ({
  type: 'number', minimum, maximum, multipleOf: grid,
});
const string = (maximum = limitsV2.text) => ({ type: 'string', maxLength: maximum });
const array = (items, minItems = 0, maxItems) => ({
  type: 'array', items, minItems, ...(maxItems === undefined ? {} : { maxItems }),
});
const object = (properties, required = []) => ({
  type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false,
});
const record = (tag, prefix, options, minimum = prefix.length) => ({
  type: 'array',
  prefixItems: [{ const: tag }, ...prefix],
  items: options ? ref('options', options) : false,
  minItems: minimum + 1,
  maxItems: prefix.length + 1 + (options ? 1 : 0),
});
const meta = (name, title, description) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `${name}.schema.json`,
  title,
  description,
});
const point = () => ({ type: 'array', prefixItems: [units(), units()], items: false, minItems: 2, maxItems: 2 });
const positive = () => ({ ...units(0, limitsV2.coordinate), exclusiveMinimum: 0 });
const reservedLayer = 'app.ledgerboard.layers';
const idPart = idPattern.source.slice(1, -1);
const aliases = standardPortsV2.map(name => `(?:${name}|${portAliases[name]})`);
const packPort = packPortPattern.source.slice(1, -1);
const reserved = reservedPorts.join('');
const standard = standardPortsV2.join('|');
const anchorFraction = `0+(?:\\.(?:0+|[0-9]{1,${anchorPrecision}}0*))?|0*1(?:\\.0+)?`;
const endpoint = spelling => `^${idPart}:(?:${spelling})$`;
const shapeRef = `^(?:${classicShapes.join('|')}|${packShapePattern.source.slice(1, -1)})$`;

const styleKeys = Object.fromEntries(Object.entries(styleOptionKeys).map(([field, key]) => [key, field]));
const styles = Object.fromEntries(Object.entries(styleKeys).map(([key, field]) => {
  if (field === 'fill' || field === 'stroke') return [key, { type: 'string', pattern: optionalColorPattern.source }];
  if (field === 'textColor') return [key, { type: 'string', pattern: colorPattern.source }];
  const range = styleRanges.find(([name]) => name === field);
  if (range) return [key, units(range[1], range[2])];
  return [key, { enum: styleChoices[field] }];
}));
const commonOptions = {
  t: string(), n: string(), d: string(), ...styles, lk: { const: true }, g: ref('id'), L: ref('json'),
  x: { allOf: [ref('extensions'), { not: { required: [reservedLayer] } }] },
};
const options = (properties) => object(properties);
const recordOptions = options(commonOptions);
const shapeOptions = options({ ...commonOptions, r: { ...units(0, rotationLimit), exclusiveMaximum: rotationLimit } });
const connectorOptions = options({ ...commonOptions, b: array(point(), 0, limits.chunk) });

export function generateDiagramSchemas() {
  const schemas = {
    'record': {
      ...meta('record', 'Drawing record', 'One JSON line. Whole-file checks are specified separately.'),
      oneOf: ['header', 'page', 'shape', 'text', 'arrow', 'line', 'ink', 'group'].map(name => ref(name)),
    },
    'header': {
      ...meta('header', 'Header record', 'The first line of a version 2 drawing.'),
      ...record('ledgerdraw', [integer(2, 2), ref('options', 'header')]),
    },
    'page': {
      ...meta('page', 'Page record', 'A page ID and name, followed by optional metadata.'),
      ...record('page', [ref('id'), string()], 'page'),
    },
    'shape': {
      ...meta('shape', 'Shape record', 'A classic shape or an opaque pack.shape reference.'),
      ...record('s', [ref('id'), { type: 'string', pattern: shapeRef },
        units(), units(), positive(), positive()], 'shape'),
    },
    'text': {
      ...meta('text', 'Text record', 'A free-text box.'),
      ...record('t', [ref('id'), units(), units(), positive(), positive()], 'shape'),
    },
    'arrow': {
      ...meta('arrow', 'Arrow record', 'A directed connector.'),
      ...record('a', [ref('id'), ref('endpoint'), ref('endpoint')], 'connector'),
    },
    'line': {
      ...meta('line', 'Line record', 'An undirected connector.'),
      ...record('l', [ref('id'), ref('endpoint'), ref('endpoint')], 'connector'),
    },
    'ink': {
      ...meta('ink', 'Ink record', 'Independent chunks of flat, relative coordinates.'),
      ...record('i', [ref('id'), array(ref('ink', 'chunk'), 1, limitsV2.points)], 'object'),
      $defs: {
        chunk: {
          type: 'array', items: units(-2 * limits.coordinate, 2 * limits.coordinate),
          minItems: 2, maxItems: 2 * limits.chunk,
          anyOf: Array.from({ length: limits.chunk }, (_, index) => ({
            minItems: (index + 1) * 2, maxItems: (index + 1) * 2,
          })),
        },
      },
    },
    'group': {
      ...meta('group', 'Group record', 'A group without geometry; members store the parent ID.'),
      ...record('g', [ref('id')], 'object'),
    },
    'options': {
      ...meta('options', 'Options', 'The root is the union of object options; records select their own subset.'),
      ...options({ ...commonOptions, r: shapeOptions.properties.r, b: connectorOptions.properties.b }),
      $defs: {
        header: object({ id: ref('id'), title: string(), tickets: {
          ...array({ type: 'string', pattern: ticketPattern.source, maxLength: limits.text }, 0, ticketLimit),
          uniqueItems: true,
        }, d: string(), x: ref('extensions') }, ['id', 'title']),
        page: object({ d: string(), L: ref('json'), x: commonOptions.x }),
        object: recordOptions, shape: shapeOptions, connector: connectorOptions,
      },
    },
    'endpoint': {
      ...meta('endpoint', 'Endpoint', 'A free point or a binding to a node on the same page.'),
      oneOf: [
        ref('endpoint', 'point'), ref('endpoint', 'side'), ref('endpoint', 'center'),
        ref('endpoint', 'automatic'), ref('endpoint', 'anchor'), ref('endpoint', 'port'),
      ],
      $defs: {
        point: point(),
        side: { type: 'string', pattern: endpoint(aliases.slice(0, 4).join('|')) },
        center: { type: 'string', pattern: endpoint(aliases[4]) },
        automatic: { type: 'string', pattern: endpoint(aliases[5]) },
        anchor: { type: 'string', pattern: endpoint(`@(?:${anchorFraction}),(?:${anchorFraction})`) },
        port: { type: 'string', pattern: endpoint(`(?![${reserved}]$|(?:${standard})$)${packPort}`) },
      },
    },
    'id': {
      ...meta('id', 'Identifier', 'Case-sensitive opaque drawing, page, object and group identifiers.'),
      type: 'string', pattern: idPattern.source,
    },
    'extensions': {
      ...meta('extensions', 'Extension namespaces', 'Namespaced, opaque JSON data. The reserved layer key is checked by record options.'),
      type: 'object', properties: { [containerExtension]: ref('container') },
      patternProperties: { [namespacePattern.source]: ref('json') }, additionalProperties: false,
    },
    'container': {
      ...meta('container', 'LedgerBoard container', 'Container data on a group; frame membership and uniqueness are semantic rules.'),
      type: 'object', properties: { frame: ref('id'), fit: { type: 'boolean' }, pad: units(0, containerPaddingLimit) },
      required: ['frame'], additionalProperties: ref('json'),
    },
    'json': {
      ...meta('json', 'JSON value', 'The recursive extension data type; line depth is a semantic rule.'),
      anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
        array(ref('json')), { type: 'object', additionalProperties: ref('json') }],
    },
    'layers': {
      ...meta('layers', 'LedgerBoard layers (advisory)', 'LedgerBoard-specific layer data; generic record schemas preserve L as opaque JSON.'),
      oneOf: [
        ref('id'),
        array(object({ id: ref('id'), name: { ...string(), minLength: 1 }, hidden: { type: 'boolean' },
          locked: { type: 'boolean' } }, ['id', 'name']), 0, 32),
      ],
    },
    'schema': {
      ...meta('schema', 'LedgerBoard drawing format, version 2', 'Entry point for validation of one record.'),
      $ref: 'record.schema.json',
    },
  };
  // Every generated file is UTF-8 JSON with one LF. No generated file depends on this script at runtime.
  return Object.fromEntries(Object.entries(schemas).map(([name, schema]) =>
    [`${name}.schema.json`, `${JSON.stringify(schema, null, 2)}\n`]));
}

export function writeDiagramSchemas() {
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(generateDiagramSchemas())) {
    writeFileSync(path.join(directory, name), content);
  }
}

export function checkDiagramSchemas() {
  return Object.entries(generateDiagramSchemas()).flatMap(([name, content]) => {
    try {
      return readFileSync(path.join(directory, name), 'utf8') === content ? [] : [name];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return [name];
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeDiagramSchemas();
