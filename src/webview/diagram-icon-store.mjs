import { listPacks, packByteLength, packLimits, parsePackSource, projectIconPack, registerDeviceIconPack, registerProjectIconPack, unregisterProjectIconPack } from './diagram-packs.mjs';

const providers = Object.freeze({ azure: 'azure-icons', aws: 'aws-icons', google: 'google-icons' });
const providerNames = Object.freeze({ azure: 'Azure', aws: 'AWS', google: 'Google Cloud' });
const fragmentName = (ref) => `${ref.replace('.', '-')}.ledgerpack.json`;
const fragmentFiles = new Map();
const fragmentReads = new Map();
const loadedDevices = new Set();
let thumbnailProject = null;
let thumbnailListing = null;
const thumbnailPacks = new Map();
let fragmentGeneration = 0;

export function iconPackId(provider) { return providers[provider] ?? null; }

function iconStorageError(operation, provider) {
  const name = providerNames[provider] ?? 'Icon';
  const message = operation === 'list' ? 'The icon sets on this device could not be read. Add the ZIP again.'
    : operation === 'read' ? `The ${name} icons on this device could not be read. Add the ZIP again.`
      : operation === 'write' ? `The ${name} icons could not be kept on this device.`
        : `The ${name} icons could not be removed from this device. Try again.`;
  return Object.assign(new Error(message), { code: 'icon-storage' });
}

function iconDefinition(shape) {
  const definition = { ...shape };
  delete definition.ref;
  delete definition.pack;
  return definition;
}

export function mergeIconPacks(first, second) {
  if (!first) return second;
  if (!second) return first;
  if (first.id !== second.id || first.iconSet?.provider !== second.iconSet?.provider) throw new Error('These icon sets are not from the same vendor.');
  const shapes = new Map(first.shapes.map(shape => [shape.id, iconDefinition(shape)]));
  for (const shape of second.shapes) {
    const previous = shapes.get(shape.id);
    const modern = entry => entry?.geometry?.some(path => path.svg && /<svg\b[^>]*\bviewBox\s*=\s*["']0\s+0\s+512\s+512["']/i.test(path.svg.slice(0, 2048)));
    if (first.iconSet?.provider === 'google' && !first.iconSet?.fragment && !second.iconSet?.fragment && modern(previous) && !modern(shape)) continue;
    shapes.set(shape.id, iconDefinition(shape));
  }
  const categories = new Map(first.categories.map(category => [category.id, category]));
  for (const category of second.categories) if (!categories.has(category.id)) categories.set(category.id, category);
  return { ...first, ...second, iconSet: { ...second.iconSet }, categories: [...categories.values()], shapes: [...shapes.values()] };
}

export function projectIconFragment(ref) {
  const pack = listPacks().find(entry => entry.iconSet && ref.startsWith(`${entry.id}.`));
  if (!pack) return null;
  const shape = pack.shapes.find(entry => entry.ref === ref);
  if (!shape) return null;
  const id = shape.category;
  const category = pack.categories.find(entry => entry.id === id);
  const definition = { ...shape };
  delete definition.ref;
  delete definition.pack;
  return { name: fragmentName(ref), pack: { ...pack, iconSet: { provider: pack.iconSet.provider, fragment: true },
    categories: category ? [category] : [], shapes: [definition] } };
}

export function registerProjectIconFragments(packs, { replace = false } = {}) {
  const grouped = new Map();
  if (replace) thumbnailPacks.clear();
  const valid = packs.filter(pack => pack?.iconSet?.fragment === true && providers[pack.iconSet.provider] === pack.id);
  const changed = new Set();
  for (const pack of valid) {
    const previous = grouped.get(pack.id);
    grouped.set(pack.id, mergeIconPacks(previous, pack));
    for (const shape of pack.shapes) {
      const ref = `${pack.id}.${shape.id}`;
      const project = projectIconPack(pack.id)?.shapes.find(entry => entry.id === shape.id);
      if (project?.geometry?.[0]?.svg !== shape.geometry?.[0]?.svg || project?.geometry?.[0]?.darkSvg !== shape.geometry?.[0]?.darkSvg) changed.add(pack.id);
      thumbnailPacks.set(ref, { ...pack, shapes: [shape] });
    }
  }
  for (const id of Object.values(providers)) {
    if (grouped.has(id)) {
      if (changed.has(id) || replace) {
        const pack = mergeIconPacks(replace ? null : projectIconPack(id), grouped.get(id));
        registerProjectIconPack({ ...pack, iconSet: { ...pack.iconSet, fragment: true } }, { stored: true });
      }
    } else if (replace) unregisterProjectIconPack(id);
  }
  return [...grouped.values()];
}

export function invalidateProjectIconFragments({ clearRegistry = true } = {}) {
  fragmentGeneration++;
  thumbnailListing = null;
  fragmentFiles.clear();
  fragmentReads.clear();
  thumbnailPacks.clear();
  if (clearRegistry) for (const id of Object.values(providers)) unregisterProjectIconPack(id);
}

function fragmentKey(name, entry = {}, project = thumbnailProject) {
  return `${project ?? ''}|${name}:${entry.size ?? ''}:${entry.modified ?? ''}`;
}

export function cachedProjectIconFragment(name, entry, project = thumbnailProject) {
  return fragmentFiles.get(fragmentKey(name, entry, project));
}

export function readProjectIconFragment(request, name, entry, boardOnly = false, project = thumbnailProject) {
  const key = fragmentKey(name, entry, project);
  const cached = fragmentFiles.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = fragmentReads.get(key);
  if (pending) return pending;
  const promise = (async () => {
    const reply = await request('diagramPackRead', { name, ...(boardOnly ? { boardOnly: true } : {}) });
    if (!reply?.ok || typeof reply.file?.source !== 'string') return reply?.message ? { message: reply.message } : null;
    const source = reply.file.source;
    const parsed = parsePackSource(source);
    const value = { source, parsed, pack: parsed.ok && parsed.pack.iconSet?.fragment ? parsed.pack : null };
    if (fragmentReads.get(key) === promise) fragmentFiles.set(key, value);
    return value;
  })().finally(() => { if (fragmentReads.get(key) === promise) fragmentReads.delete(key); });
  fragmentReads.set(key, promise);
  return promise;
}

export async function loadProjectIconFragments(request, refs = [], project = null) {
  if (!refs.some(ref => typeof ref === 'string' && Object.values(providers).some(id => ref.startsWith(`${id}.`)))) return [];
  if (project !== thumbnailProject) {
    invalidateProjectIconFragments();
    thumbnailProject = project;
  }
  const generation = fragmentGeneration;
  if (!thumbnailListing) thumbnailListing = request('diagramPackList', { boardOnly: true });
  const listing = await thumbnailListing;
  if (!listing?.ok || listing.rootAvailable === false) { thumbnailListing = null; return []; }
  if (generation !== fragmentGeneration) return [];
  const packs = [];
  const expected = new Set(refs.map(fragmentName));
  const reads = [];
  for (const entry of listing.entries ?? []) {
    if (entry.error || !expected.has(entry.name)) continue;
    reads.push(readProjectIconFragment(request, entry.name, entry, true).then(value => { if (value?.pack) packs.push(value.pack); }));
    if (reads.length >= 8) { await Promise.all(reads.splice(0)); }
  }
  await Promise.all(reads);
  if (generation !== fragmentGeneration) return [];
  return registerProjectIconFragments(packs);
}

export function loadDocumentIconFragments(document, request = globalThis.LedgerBoardDiagramLinksRequest, project = globalThis.LedgerBoardDiagramLinksProject) {
  const refs = Object.values(document?.pages?.[document.pageOrder?.[0]]?.objects ?? {})
    .filter(object => object.kind === 'shape').map(object => object.shape);
  return loadProjectIconFragments((type, payload) => request?.(type, payload) ?? Promise.resolve({ ok: false }), refs, project);
}

export function repaintIconPictures(files, paint, document = globalThis.document) {
  for (const art of document.querySelectorAll('[data-diagram-file]')) {
    const file = files.get(art.dataset.diagramFile);
    if (file) paint(art, file);
  }
}

function database() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('This browser cannot keep icon sets on this device.')); return; }
    const open = globalThis.indexedDB.open('ledgerboard-diagram-icons', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('sets');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('The icon storage could not be opened.'));
  });
}

async function stored(operation, key, value) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('sets', operation === 'get' || operation === 'getAllKeys' ? 'readonly' : 'readwrite');
      const store = transaction.objectStore('sets');
      const action = operation === 'getAllKeys' ? store.getAllKeys() : operation === 'put' ? store.put(value, key) : store[operation](key);
      transaction.oncomplete = () => resolve(action.result);
      transaction.onerror = () => reject(transaction.error ?? new Error('The icon set could not be stored.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('The icon set could not be stored.'));
    });
  } finally { db.close(); }
}

export function createIconDeviceStore({ request, standalone = false } = {}) {
  if (standalone || !request) {
    const browser = (operation, provider, value) => {
      const action = { list: 'getAllKeys', read: 'get', write: 'put', remove: 'delete' }[operation];
      return stored(action, provider, value).catch(error => {
        if (!globalThis.indexedDB) throw Object.assign(new Error('This browser cannot keep icon sets on this device.'), { code: 'icon-storage' });
        if (error?.code === 'icon-storage') throw error;
        throw iconStorageError(operation, provider);
      });
    };
    return Object.freeze({
      browser: true,
      list: () => browser('list'),
      read: (provider) => browser('read', provider),
      write: (provider, pack) => browser('write', provider, pack),
      remove: (provider) => browser('remove', provider),
    });
  }
  const call = async (type, payload = {}) => {
    const operation = { diagramIconList: 'list', diagramIconRead: 'read', diagramIconWrite: 'write', diagramIconDelete: 'remove' }[type];
    try {
      const result = await request(type, payload);
      if (result?.ok) return result;
    } catch (error) {
      if (error?.code === 'icon-storage') throw error;
    }
    throw iconStorageError(operation, payload.provider);
  };
  return Object.freeze({
    browser: false,
    list: async () => (await call('diagramIconList')).providers ?? [],
    read: async (provider) => (await call('diagramIconRead', { provider })).pack ?? null,
    write: async (provider, pack) => { await call('diagramIconWrite', { provider, pack }); },
    remove: async (provider) => { await call('diagramIconDelete', { provider }); },
  });
}

export function markIconDeviceLoaded(provider, loaded = true) {
  if (loaded) loadedDevices.add(provider);
  else loadedDevices.delete(provider);
}

export async function loadDeviceIconPacks(store, providersToLoad) {
  if (providersToLoad ? providersToLoad.every(provider => loadedDevices.has(provider)) : Object.keys(providers).every(provider => loadedDevices.has(provider))) return;
  let ids;
  try { ids = await store.list(); }
  catch (error) { if (error?.code === 'icon-storage') throw error; throw iconStorageError('list'); }
  for (const provider of ids.filter(id => !providersToLoad || providersToLoad.includes(id))) {
    if (loadedDevices.has(provider)) continue;
    let pack;
    try { pack = await store.read(provider); }
    catch (error) { if (error?.code === 'icon-storage') throw error; throw iconStorageError('read', provider); }
    if (pack?.format === 1 && pack.id === providers[provider] && pack.iconSet?.provider === provider && Array.isArray(pack.shapes)) {
      try { registerDeviceIconPack(pack, { stored: true }); }
      catch { throw iconStorageError('read', provider); }
      loadedDevices.add(provider);
    }
  }
}

export async function ensureIconFragments(refs, { request, manager } = {}) {
  if (!request) return [];
  const results = [];
  const shared = [];
  try {
    for (const ref of new Set(refs)) {
      const fragment = projectIconFragment(ref);
      if (!fragment) continue;
      if (packByteLength(JSON.stringify(fragment.pack)) > packLimits.bytes) throw new Error('This icon is too large for the project.');
      const result = await request('diagramPackWrite', { name: fragment.name, source: JSON.stringify(fragment.pack) });
      if (result?.file?.existing || !result?.ok && result?.code === 'exists') {
        const existing = await request('diagramPackRead', { name: fragment.name });
        const parsed = existing?.ok ? parsePackSource(existing.file?.source) : null;
        if (!parsed?.ok || parsed.id !== fragment.pack.id || parsed.pack.iconSet?.fragment !== true
          || parsed.pack.shapes[0]?.id !== fragment.pack.shapes[0].id) {
          throw new Error(result.message ?? 'This icon file could not be shared in the project.');
        }
        shared.push(parsed.pack);
      } else if (!result?.ok) throw new Error(result?.message ?? 'The icon could not be shared in this project.');
      else shared.push(fragment.pack);
      results.push(fragment);
    }
  } finally {
    if (shared.length) registerProjectIconFragments(shared);
    if (results.length && manager) await manager.refresh();
  }
  return results;
}
