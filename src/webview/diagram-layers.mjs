import { has, idPattern, limits, requireDiagram } from './diagram-document.mjs';
import { pageMetadata } from './diagram-transaction.mjs';

const namespace = 'app.ledgerboard.layers';
export const baseLayer = 'base';
export const layerLimit = 32;
const layerCache = new WeakMap();
const defaultLayer = Object.freeze({ id: baseLayer, name: 'Base', hidden: false, locked: false });

function layerData(page) {
  if (!layerCache.has(page)) {
    const records = page.extensions?.[namespace];
    const layers = new Map();
    if (Array.isArray(records) && records.length <= layerLimit) {
      for (const layer of records) {
        if (typeof layer?.id !== 'string' || !idPattern.test(layer.id) || layers.has(layer.id)
          || typeof layer.name !== 'string' || !layer.name.trim() || layer.name.length > limits.text) continue;
        layers.set(layer.id, Object.freeze({ id: layer.id, name: layer.name, hidden: layer.hidden === true, locked: layer.locked === true }));
      }
    }
    if (!layers.has(baseLayer)) {
      if (layers.size === layerLimit) layers.delete([...layers.keys()].at(-1));
      layers.set(baseLayer, defaultLayer);
    }
    layerCache.set(page, layers);
  }
  return layerCache.get(page);
}

export function pageLayers(page) {
  return [...layerData(page).values()];
}

export function objectLayer(page, object) {
  const layers = layerData(page);
  return layers.get(object?.extensions?.[namespace]) ?? layers.get(baseLayer);
}

export function withObjectLayer(object, layer) {
  if ((object.extensions?.[namespace] ?? baseLayer) === layer) return object;
  const extensions = { ...object.extensions };
  if (layer === baseLayer) delete extensions[namespace];
  else extensions[namespace] = layer;
  const next = { ...object };
  if (Object.keys(extensions).length) next.extensions = extensions;
  else delete next.extensions;
  return next;
}

export function shiftOrder(order, id, step) {
  const index = order.indexOf(id);
  const target = index + step;
  if (index < 0 || target < 0 || target >= order.length) return order;
  const next = [...order];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function layerEdit(document, pageId, action, id, value) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  const page = document.pages[pageId];
  const layers = layerData(page);
  const current = layers.get(id);
  let order = [...layers.keys()];
  if (action === 'add') {
    requireDiagram(layers.size < layerLimit, `A page can have at most ${layerLimit} layers`);
    let number = 1;
    while (layers.has(`layer${number}`)) number++;
    id = `layer${number}`;
    order.push(id);
  } else {
    requireDiagram(current, `Unknown layer ${id}`);
  }
  const name = action === 'rename' ? String(value).trim() : current?.name ?? `Layer ${id.slice(5)}`;
  requireDiagram(name, 'Enter a layer name');
  if (name.length > limits.text) return { operations: [], layerId: id, reason: 'too-long' };
  if (action === 'move') order = shiftOrder(order, id, value);
  const updated = {
    id, name, hidden: action === 'hide' ? !current.hidden : current?.hidden ?? false,
    locked: action === 'lock' ? !current.locked : current?.locked ?? false,
  };
  return {
    operations: [{ op: 'setPageMetadata', id: pageId, metadata: {
      ...pageMetadata(page), extensions: { ...page.extensions, [namespace]: order.map(key => key === id ? updated : layers.get(key)) },
    } }],
    layerId: id,
  };
}

const parentCache = new WeakMap();

/** Maps each grouped object ID to the ID of the group that directly contains it. */
export function parentGroups(page) {
  if (!parentCache.has(page)) {
    const parents = new Map();
    for (const [id, object] of Object.entries(page.objects)) {
      if (object?.kind !== 'group') continue;
      for (const member of object.members) {
        if (!parents.has(member)) parents.set(member, id);
      }
    }
    parentCache.set(page, parents);
  }
  return parentCache.get(page);
}

/** The outermost group containing `id`, or `id` itself when it is not grouped. */
export function rootGroup(page, id) {
  const parents = parentGroups(page);
  const seen = new Set([id]);
  let root = id;
  while (parents.has(root) && !seen.has(parents.get(root))) {
    root = parents.get(root);
    seen.add(root);
  }
  return root;
}

/** Whether an object is locked itself, sits on a locked layer, or belongs to a locked group. */
export function lockedObject(page, id) {
  const parents = parentGroups(page);
  const seen = new Set();
  for (let current = id; current !== undefined && !seen.has(current); current = parents.get(current)) {
    seen.add(current);
    const object = page.objects[current];
    if (object?.locked === true || objectLayer(page, object).locked) return true;
  }
  return false;
}

export function lockedInSelection(page, ids) {
  const pending = [...ids];
  const seen = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    if (lockedObject(page, id)) return true;
    const object = page.objects[id];
    if (object?.kind === 'group') pending.push(...object.members);
  }
  return false;
}

export function assignLayerEdit(document, pageId, ids, layerId) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  const page = document.pages[pageId];
  const destination = layerData(page).get(layerId);
  requireDiagram(destination && !destination.locked && !destination.hidden, 'Choose a visible, unlocked layer');
  requireDiagram(!lockedInSelection(page, ids), 'Unlock the selection before moving it to another layer');
  const operations = ids.flatMap(id => {
    const current = page.objects[id];
    if (objectLayer(page, current).id === layerId) return [];
    return [{ op: 'putObject', page: pageId, id, object: withObjectLayer(current, layerId) }];
  });
  return { operations, select: ids };
}

const visibleCache = new WeakMap();

export function visibleDiagramPage(page) {
  if (!visibleCache.has(page)) {
    const layers = pageLayers(page);
    if (layers.length === 1 && !layers[0].hidden) return page;
    const buckets = new Map(layers.map(({ id }) => [id, []]));
    const memberships = new Map(page.order.map(id => [id, objectLayer(page, page.objects[id])]));
    for (const id of page.order) {
      const { kind, from, to } = page.objects[id];
      const layer = memberships.get(id);
      if (layer.hidden || ((kind === 'arrow' || kind === 'line')
        && (memberships.get(from[0])?.hidden || memberships.get(to[0])?.hidden))) continue;
      buckets.get(layer.id).push(id);
    }
    const order = layers.flatMap(({ id }) => buckets.get(id));
    const objects = Object.fromEntries(order.map(id => [id, page.objects[id]]));
    visibleCache.set(page, { ...page, order, objects });
  }
  return visibleCache.get(page);
}
