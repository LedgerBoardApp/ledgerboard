import { fields, has, idPattern, limits, limitsV2, requireDiagram } from './diagram-document.mjs';
import { writeDiagram } from './diagram-codec.mjs';

/**
 * @typedef {{op:'putPage', id:string, page:object}
 * | {op:'removePage', id:string}
 * | {op:'setPageMetadata', id:string, metadata:{name:string, description?:string, extensions?:object}}
 * | {op:'putObject', page:string, id:string, object:object}
 * | {op:'removeObject', page:string, id:string}
 * | {op:'setOrder', page:string, order:string[]}
 * | {op:'setPageOrder', order:string[]}
 * | {op:'setMetadata', metadata:{title:string, tickets:string[], description?:string, extensions?:object}}} Operation
 */

export function requireId(id, path) {
  requireDiagram(typeof id === 'string' && idPattern.test(id), `${path}: invalid ID`);
}

export function setRecord(map, id, value) {
  Object.defineProperty(map, id, { value, writable: true, enumerable: true, configurable: true });
}

export function pageMetadata(page) {
  const metadata = { name: page.name };
  for (const key of ['description', 'extensions']) {
    if (has(page, key)) metadata[key] = page[key];
  }
  return metadata;
}

function replaceRecord(map, id, remove, value, restore, discard) {
  const present = has(map, id);
  const inverse = present ? restore(map[id]) : discard;
  if (remove) {
    requireDiagram(present, `Unknown ID ${id}`);
    delete map[id];
  } else {
    setRecord(map, id, structuredClone(value));
  }
  return inverse;
}

/**
 * @param {object} document
 * @param {Operation[]} operations
 * @returns {{document:object, inverse:Operation[]}}
 */
export function applyTransaction(document, operations) {
  const cap = (document?.version === 2 ? limitsV2 : limits).operations;
  requireDiagram(Array.isArray(operations) && operations.length <= cap, 'Invalid transaction length');
  writeDiagram(document);
  let next = structuredClone(document);
  const inverse = [];
  for (const command of operations) {
    const op = command?.op;
    if (op === 'putPage' || op === 'removePage') {
      fields(command, op === 'putPage' ? ['op', 'id', 'page'] : ['op', 'id'], op);
      requireId(command.id, op);
      const { id } = command;
      inverse.push(replaceRecord(next.pages, id, op === 'removePage', command.page,
        page => ({ op: 'putPage', id, page }), { op: 'removePage', id }));
    } else if (op === 'setPageMetadata') {
      fields(command, ['op', 'id', 'metadata'], op);
      fields(command.metadata, ['name', 'description', 'extensions'], `${op}.metadata`);
      const { id } = command;
      requireId(id, op);
      requireDiagram(has(next.pages, id), `Unknown page ${id}`);
      const { objects, order } = next.pages[id];
      inverse.push({ op, id, metadata: pageMetadata(next.pages[id]) });
      setRecord(next.pages, id, { ...structuredClone(command.metadata), objects, order });
    } else if (op === 'putObject' || op === 'removeObject' || op === 'setOrder') {
      const allowed = op === 'setOrder' ? ['op', 'page', 'order'] : ['op', 'page', 'id'];
      if (op === 'putObject') allowed.push('object');
      fields(command, allowed, op);
      const { page, id } = command;
      requireId(page, op);
      requireDiagram(has(next.pages, page), `Unknown page ${page}`);
      const target = next.pages[page];
      requireDiagram(target && typeof target.objects === 'object' && target.objects !== null,
        `Page ${page} is missing its object map`);
      if (op === 'setOrder') {
        inverse.push({ op, page, order: target.order });
        target.order = structuredClone(command.order);
      } else {
        requireId(id, op);
        inverse.push(replaceRecord(target.objects, id, op === 'removeObject', command.object,
          object => ({ op: 'putObject', page, id, object }), { op: 'removeObject', page, id }));
      }
    } else if (op === 'setPageOrder') {
      fields(command, ['op', 'order'], op);
      inverse.push({ op, order: next.pageOrder });
      next.pageOrder = structuredClone(command.order);
    } else if (op === 'setMetadata') {
      fields(command, ['op', 'metadata'], op);
      fields(command.metadata, ['title', 'tickets', 'description', 'extensions'], `${op}.metadata`);
      const { version, id, pages, pageOrder, ...metadata } = next;
      inverse.push({ op, metadata });
      next = { version, id, pages, pageOrder, ...structuredClone(command.metadata) };
    } else {
      throw new Error('Unsupported transaction operation');
    }
  }
  writeDiagram(next);
  return { document: next, inverse: inverse.reverse() };
}
