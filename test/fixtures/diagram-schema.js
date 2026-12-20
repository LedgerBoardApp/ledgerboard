const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { schemaDirectory } = require('./diagram-conformance.js');

const cache = new Map();
const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function load(file) {
  if (!cache.has(file)) cache.set(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  return cache.get(file);
}

function resolve(reference, file) {
  const [name, fragment] = reference.split('#');
  const target = name ? path.resolve(path.dirname(file), name) : file;
  if (!target.startsWith(`${schemaDirectory}${path.sep}`)) throw new Error(`External schema reference: ${reference}`);
  let value = load(target);
  if (fragment) {
    for (const part of fragment.slice(1).split('/')) value = value[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  if (!value) throw new Error(`Missing schema reference: ${reference}`);
  return [value, target];
}

function matchesType(value, type) {
  switch (type) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return Number.isInteger(value);
    case 'array': return Array.isArray(value);
    case 'object': return object(value);
    default: throw new Error(`Unsupported schema type: ${type}`);
  }
}

function grid(value, increment) {
  const precision = String(increment).split('.')[1]?.length ?? 0;
  return Number(value.toFixed(precision)) === value;
}

function validate(schema, value, file, at = '$') {
  if (schema === true) return [];
  if (schema === false) return [`${at}: forbidden`];
  const errors = [];
  const add = message => errors.push(`${at}: ${message}`);
  const check = (child, item, location) => validate(child, item, file, location);
  if (schema.$ref) {
    const [target, location] = resolve(schema.$ref, file);
    return validate(target, value, location, at);
  }
  if (schema.type && !matchesType(value, schema.type)) return [`${at}: expected ${schema.type}`];
  if (own(schema, 'const') && !isDeepStrictEqual(value, schema.const)) add(`expected ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some(item => isDeepStrictEqual(value, item))) add('not in enum');
  if (schema.allOf) for (const child of schema.allOf) errors.push(...check(child, value, at));
  if (schema.anyOf && !schema.anyOf.some(child => !check(child, value, at).length)) add('no anyOf branch matched');
  if (schema.oneOf && schema.oneOf.filter(child => !check(child, value, at).length).length !== 1) add('expected one oneOf branch');
  if (schema.not && !check(schema.not, value, at).length) add('forbidden by not');
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) add('too short');
    if (schema.maxLength !== undefined && value.length > schema.maxLength) add('too long');
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) add('pattern mismatch');
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) add('below minimum');
    if (schema.maximum !== undefined && value > schema.maximum) add('above maximum');
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) add('not above exclusive minimum');
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) add('not below exclusive maximum');
    if (schema.multipleOf !== undefined && !grid(value, schema.multipleOf)) add('not on grid');
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) add('too few items');
    if (schema.maxItems !== undefined && value.length > schema.maxItems) add('too many items');
    if (schema.uniqueItems && value.some((item, index) => value.slice(0, index).some(previous => isDeepStrictEqual(item, previous)))) {
      add('duplicate items');
    }
    const prefix = schema.prefixItems ?? [];
    value.forEach((item, index) => {
      const child = index < prefix.length ? prefix[index] : schema.items;
      if (child !== undefined) errors.push(...check(child, item, `${at}[${index}]`));
    });
  }
  if (object(value)) {
    for (const key of schema.required ?? []) if (!own(value, key)) add(`missing ${key}`);
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties && own(schema.properties, key)) {
        errors.push(...check(schema.properties[key], item, `${at}.${key}`));
      } else if (schema.patternProperties && Object.keys(schema.patternProperties).some(pattern => new RegExp(pattern).test(key))) {
        for (const [pattern, child] of Object.entries(schema.patternProperties)) {
          if (new RegExp(pattern).test(key)) errors.push(...check(child, item, `${at}.${key}`));
        }
      } else if (schema.additionalProperties !== undefined) {
        errors.push(...check(schema.additionalProperties, item, `${at}.${key}`));
      }
    }
  }
  return errors;
}

function validateRecord(value, name = 'schema') {
  const file = path.join(schemaDirectory, `${name}.schema.json`);
  return validate(load(file), value, file);
}

module.exports = { load, validate, validateRecord };
