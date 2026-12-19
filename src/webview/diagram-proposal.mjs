import { compact, fields, has, limits, limitsV2, nodeKinds, requireDiagram, shapes } from './diagram-document.mjs';
import { decodeDiagram, writeDiagram } from './diagram-codec.mjs';
import { pageObjectChanges } from './diagram-diff.mjs';
import { applyTransaction, requireId, setRecord } from './diagram-transaction.mjs';

// A proposal must stay small enough to review, so it keeps the version 1 transaction cap for every
// drawing version. Its final setOrder operation is the 500th.
const proposalOperations = limits.operations;

async function hash(source) {
  const result = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return `sha256:${Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function diagramDigest(document) {
  return hash(writeDiagram(document));
}

function place(objects, between) {
  requireDiagram(Array.isArray(between) && between.length === 2 && between[0] !== between[1],
    'between must name two different nodes');
  for (const id of between) {
    requireId(id, 'between');
    requireDiagram(has(objects, id) && nodeKinds.includes(objects[id]?.kind) && Array.isArray(objects[id].box),
      `Unknown placement node ${id}`);
  }
  const [a, b] = between.map(id => objects[id].box);
  const width = 100;
  const height = 50;
  const x = (a[0] + a[2] / 2 + b[0] + b[2] / 2 - width) / 2;
  const y = (a[1] + a[3] / 2 + b[1] + b[3] / 2 - height) / 2;
  const boxes = Object.values(objects).filter(object => nodeKinds.includes(object?.kind) && Array.isArray(object.box))
    .map(object => object.box);
  for (const [dx, dy] of [[0, 0], [0, -70], [0, 70], [-120, 0], [120, 0]]) {
    const left = Number((x + dx).toFixed(2));
    const top = Number((y + dy).toFixed(2));
    if (left < -limits.coordinate || left + width > limits.coordinate
      || top < -limits.coordinate || top + height > limits.coordinate) continue;
    if (boxes.every(([bx, by, bw, bh]) => left + width <= bx || bx + bw <= left
      || top + height <= by || by + bh <= top)) return [left, top, width, height];
  }
  throw new Error('No space between nodes; supply an explicit box');
}

function referencedIds(object) {
  if (object.kind === 'group') return object.members;
  if (object.kind === 'line' || object.kind === 'arrow') return [object.from[0], object.to[0]];
  return [];
}

function protect(before, after, protectedIds) {
  const protectedSet = new Set(protectedIds);
  for (const id of protectedSet) {
    requireId(id, 'Protected ID');
    requireDiagram(has(before, id) && has(after, id) && compact(before[id]) === compact(after[id]),
      `Protected object ${id} changed or does not exist`);
  }
  for (const [left, right] of [[before, after], [after, before]]) {
    for (const [id, object] of Object.entries(left)) {
      if (referencedIds(object).some(target => protectedSet.has(target))) {
        requireDiagram(has(right, id) && compact(object) === compact(right[id]),
          `Relationship ${id} touches a protected object`);
      }
    }
  }
}

function operation(command, page, objects, order, version) {
  const { op, id } = command ?? {};
  requireId(id, 'Proposal operation');
  const present = has(objects, id);
  if (op === 'removeEdge' || op === 'removeObject') {
    fields(command, ['op', 'id'], op);
    requireDiagram(present, `Unknown object ${id}`);
    if (op === 'removeEdge') requireDiagram(objects[id]?.kind === 'arrow' || objects[id]?.kind === 'line', `${id} is not an edge`);
    delete objects[id];
    order.delete(id);
    return { op: 'removeObject', page, id };
  }
  let object;
  if (op === 'addNode') {
    fields(command, ['op', 'id', 'shape', 'text', 'between', 'box'], op);
    // Version 2 drawings also take pack shape references such as "flowchart.decision".
    const packShape = version === 2 && typeof command.shape === 'string' && command.shape.includes('.');
    requireDiagram(shapes.includes(command.shape) || packShape, 'Unsupported node shape');
    requireDiagram(has(command, 'box') !== has(command, 'between'), 'Supply either box or between');
    const box = has(command, 'box') ? command.box : place(objects, command.between);
    object = packShape ? { kind: 'shape', shape: command.shape, box } : { kind: command.shape, box };
  } else if (op === 'connect') {
    fields(command, ['op', 'id', 'from', 'to', 'text'], op);
    const end = value => typeof value === 'string' ? [value, 'center'] : value;
    object = { kind: 'arrow', from: end(command.from), to: end(command.to) };
  } else if (op === 'addObject' || op === 'replaceObject') {
    fields(command, ['op', 'id', 'object'], op);
    object = command.object;
  } else {
    throw new Error('Unsupported proposal operation');
  }
  requireDiagram(present === (op === 'replaceObject'), present ? `Duplicate object ${id}` : `Unknown object ${id}`);
  if (has(command, 'text')) object.text = command.text;
  setRecord(objects, id, object);
  order.add(id);
  return { op: 'putObject', page, id, object };
}

async function evaluate(document, proposal, protectedIds, mode) {
  const snapshot = writeDiagram(document);
  const envelope = structuredClone(proposal);
  const protection = structuredClone(protectedIds);
  fields(envelope, ['version', 'base', 'page', 'ops'], 'proposal');
  requireDiagram(envelope.version === 1, 'Unsupported proposal version');
  requireId(envelope.page, 'Proposal page');
  requireDiagram(Array.isArray(envelope.ops) && envelope.ops.length > 0
    && envelope.ops.length < proposalOperations, 'Invalid proposal operation count');
  const objectLimit = (document.version === 2 ? limitsV2 : limits).objects;
  requireDiagram(Array.isArray(protection) && protection.length <= objectLimit, 'Invalid protected object list');
  const base = await hash(snapshot);
  if (mode === 'apply') {
    requireDiagram(typeof envelope.base === 'string' && /^sha256:[0-9a-f]{64}$/.test(envelope.base), 'Invalid proposal base');
    requireDiagram(envelope.base === base, 'Stale proposal base');
  }
  // Version 2 text normalises color case and member order, so the proposal works on the saved form.
  const original = document.version === 2 ? decodeDiagram(snapshot) : JSON.parse(snapshot);
  const page = envelope.page;
  requireDiagram(has(original.pages, page), `Unknown proposal page ${page}`);
  const before = original.pages[page];
  const objects = { ...before.objects };
  const order = new Set(before.order);
  const operations = Array.from(envelope.ops, command => operation(command, page, objects, order, original.version));
  operations.push({ op: 'setOrder', page, order: [...order] });
  const result = applyTransaction(original, operations);
  if (protection.length) protect(before.objects, result.document.pages[page].objects, protection);
  return { result, operations, before, proposal: { ...envelope, base } };
}

export async function makeProposal(document, page, ops, { protectedIds = [] } = {}) {
  const { proposal } = await evaluate(document, { version: 1, page, ops }, protectedIds, 'make');
  return { version: proposal.version, base: proposal.base, page: proposal.page, ops: proposal.ops };
}

export async function applyProposal(document, proposal, { protectedIds = [] } = {}) {
  const { result } = await evaluate(document, proposal, protectedIds, 'apply');
  return result;
}

export async function reviewProposal(document, proposal, { protectedIds = [] } = {}) {
  const { result, operations, before, proposal: { page } } = await evaluate(document, proposal, protectedIds, 'apply');
  const after = result.document.pages[page];
  const beforeOrder = before.order.filter(id => has(after.objects, id));
  const afterOrder = after.order.filter(id => has(before.objects, id));
  const orderChange = beforeOrder.some((id, index) => id !== afterOrder[index])
    ? { before: beforeOrder, after: afterOrder } : null;
  return { document: result.document, pageId: page, operations, changes: pageObjectChanges(before, after), orderChange };
}
