import { listPacks, packByteLength, packLimits, parsePackSource, registerPack, resolveShape, unregisterPack, validatePack } from './diagram-packs.mjs';
import { cachedProjectIconFragment, mergeIconPacks, readProjectIconFragment } from './diagram-icon-store.mjs';
import { projectIconPack, registerProjectIconPack, unregisterProjectIconPack } from './diagram-packs.mjs';

const preferenceKey = 'ledgerboard.studio.hiddenPacks';
const packExtension = '.ledgerpack.json';
const namePattern = /^[a-z][a-z0-9-]{0,31}$/;
const refPattern = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

function key(name) {
  return typeof name === 'string' ? name.normalize('NFC').toLowerCase() : '';
}
function fileProblem(name) {
  if (typeof name !== 'string' || !name) return 'Enter a shape pack filename.';
  const shared = globalThis.LedgerBoardDiagramTreeRules?.packFileNameProblem;
  if (shared) return shared(name);
  if (name.length > 120 || /[/\\:*?"<>|\u0000-\u001f\u007f]/.test(name) || /^[. ]|[. ]$/.test(name)
    || /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i.test(name.split('.')[0].trimEnd())) {
    return 'Choose a portable shape pack filename, not a path.';
  }
  return name.toLowerCase().endsWith(packExtension) && name.length > packExtension.length
    ? null : `A shape pack filename must end in ${packExtension}.`;
}

function readHidden(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(preferenceKey) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string' && namePattern.test(id)) : []);
  } catch {
    return new Set();
  }
}

function safeLabel(value) {
  return typeof value === 'string' && value.trim() && value.length <= 80 ? value : '';
}

function metadata(name, parsed) {
  const pack = parsed?.pack;
  return {
    name,
    id: parsed?.id ?? '',
    title: safeLabel(pack?.name) || '',
    version: safeLabel(pack?.version),
    license: safeLabel(pack?.license),
    origin: safeLabel(pack?.origin),
    shapes: Array.isArray(pack?.shapes) ? pack.shapes.length : 0,
    ...(pack?.iconSet ? { iconSet: pack.iconSet } : {}),
  };
}

function capError(listing) {
  if (listing.error) return listing.error;
  if (listing.truncated || listing.count > packLimits.files) return `The packs folder can hold at most ${packLimits.files} shape packs.`;
  if (listing.total > packLimits.total) return 'The packs folder can hold at most 64 MiB of shape packs in total.';
  return '';
}

/** IDs of packs that are actually absent; a registered but hidden pack still renders. */
export function missingShapePacks(document, registry = { listPacks, resolveShape }) {
  const registered = new Set(registry.listPacks().map(pack => pack.id));
  const missing = new Set();
  for (const page of Object.values(document?.pages ?? {})) {
    for (const object of Object.values(page?.objects ?? {})) {
      if (object?.kind !== 'shape' || typeof object.shape !== 'string' || !refPattern.test(object.shape)) continue;
      const id = object.shape.split('.')[0];
      if (!registered.has(id) || /^(?:azure|aws|google)-icons$/.test(id) && registry.resolveShape && !registry.resolveShape(object.shape)) missing.add(id);
    }
  }
  return [...missing].sort();
}

/**
 * Loads local pack files without writing, owns only its registrations and keeps device-only palette
 * preferences separate from the registry. A collision never replaces a built-in or another owner.
 */
export function createDiagramPackManager({
  registry = { validatePack, registerPack, unregisterPack, listPacks, resolveShape, projectIconPack, registerProjectIconPack, unregisterProjectIconPack },
  builtIns = [], request, storage, project, notify = () => undefined,
} = {}) {
  const builtinIds = new Set(builtIns.map(pack => pack.id));
  const hidden = readHidden(storage);
  const owned = new Map();
  const sources = new Map();
  const fragments = new Map();
  const fragmentFiles = new Map();
  const fragmentSignatures = new Map();
  const subscribers = new Set();
  let entries = [];
  let rootAvailable = true;
  let error = '';
  let ready = false;
  let inFlight = null;
  let again = false;
  let projectKey = project?.();

  function signal() {
    const state = { entries: entries.slice(), hidden: [...hidden], rootAvailable, error, ready };
    notify(state);
    for (const listener of subscribers) listener(state);
  }

  function requestPack(type, payload) { return request(type, payload); }

  function release(name) {
    const id = [...owned].find(([, owner]) => key(owner) === key(name))?.[0];
    if (!id) return;
    owned.delete(id);
    sources.delete(key(name));
    registry.unregisterPack(id);
  }

  function clear() {
    for (const name of [...owned.values()]) release(name);
    for (const id of fragments.keys()) registry.unregisterProjectIconPack?.(id);
    fragments.clear();
    fragmentFiles.clear();
    fragmentSignatures.clear();
  }

  function preview(name, source) {
    const problem = fileProblem(name);
    if (problem) return { ok: false, code: 'invalid', errors: [problem], totalErrors: 1 };
    const parsed = parsePackSource(source);
    if (!parsed.ok) return { ...parsed, code: 'invalid' };
    if (builtinIds.has(parsed.id)) {
      return { ...parsed, ok: false, code: 'exists', errors: [`Shape pack "${parsed.id}" is built in; built-in packs always win.`], totalErrors: 1 };
    }
    if (entries.some(entry => key(entry.name) === key(name))) {
      return { ...parsed, ok: false, code: 'exists', errors: [`${name} already exists. Nothing was overwritten.`], totalErrors: 1 };
    }
    const collision = entries.find(entry => entry.id === parsed.id && entry.status === 'Installed');
    if (collision) {
      return { ...parsed, ok: false, code: 'exists', errors: [`Shape pack "${parsed.id}" is already registered by ${collision.name}.`], totalErrors: 1 };
    }
    if (registry.listPacks().some(pack => pack.id === parsed.id) && !owned.has(parsed.id)) {
      return { ...parsed, ok: false, code: 'exists', errors: [`Shape pack "${parsed.id}" is already registered.`], totalErrors: 1 };
    }
    return { ...parsed, ...metadata(name, parsed) };
  }

  async function reconcile(listing) {
    if (listing.rootAvailable === false) {
      clear();
      entries = [];
      rootAvailable = false;
      error = '';
      return;
    }
    rootAvailable = true;
    error = capError(listing);
    const raw = Array.isArray(listing.entries) ? listing.entries.filter(entry => typeof entry?.name === 'string') : [];
    const present = new Set(raw.map(entry => key(entry.name)));
    for (const name of [...owned.values()]) if (!present.has(key(name))) release(name);
    const candidates = [];
    const reads = [];
    const examine = async (entry) => {
      const problem = entry.error || fileProblem(entry.name);
      if (problem) {
        candidates.push({ ...metadata(entry.name), status: 'Invalid', errors: [problem], size: entry.size ?? 0 });
        return;
      }
      const size = Number(entry.size);
      if (Number.isFinite(size) && size > packLimits.bytes) {
        candidates.push({ ...metadata(entry.name), status: 'Invalid', errors: [`${entry.name} exceeds the 4 MiB pack limit.`], size });
        return;
      }
      if (error) {
        candidates.push({ ...metadata(entry.name), status: 'Not loaded', errors: [error], size: size || 0 });
        return;
      }
      const fragment = /^(?:azure|aws|google)-icons-[a-z0-9-]+\.ledgerpack\.json$/i.test(entry.name);
      const prior = fragment ? fragmentFiles.get(key(entry.name)) : null;
      const shared = fragment ? cachedProjectIconFragment(entry.name, entry, projectKey) : null;
      if (shared?.parsed?.ok && !prior) fragmentFiles.set(key(entry.name), { size, modified: entry.modified, source: shared.source, parsed: shared.parsed });
      if (prior && prior.size === size && prior.modified === entry.modified) {
        candidates.push({ ...metadata(entry.name, prior.parsed), status: 'Installed', errors: [], totalErrors: 0,
          source: prior.source, parsed: prior.parsed, size: size || packByteLength(prior.source) });
        return;
      }
      const reply = fragment ? await readProjectIconFragment(request, entry.name, entry, false, projectKey) : await request('diagramPackRead', { name: entry.name });
      const source = fragment ? reply?.source : reply?.ok && typeof reply.file?.source === 'string' ? reply.file.source : null;
      if (typeof source !== 'string') {
        candidates.push({ ...metadata(entry.name), status: 'Invalid', errors: [reply?.message || `${entry.name} could not be read.`], size: size || 0 });
        return;
      }
      const parsed = fragment ? reply.parsed : parsePackSource(source);
      if (fragment && parsed.ok && parsed.pack.iconSet?.fragment) fragmentFiles.set(key(entry.name), { size, modified: entry.modified, source, parsed });
      candidates.push({ ...metadata(entry.name, parsed), status: parsed.ok ? 'Installed' : 'Invalid',
        errors: parsed.errors, totalErrors: parsed.totalErrors, source, parsed, size: size || packByteLength(source) });
    };
    for (const entry of raw) {
      reads.push(examine(entry));
      if (reads.length >= 8) await Promise.all(reads.splice(0));
    }
    await Promise.all(reads);
    candidates.sort((left, right) => key(left.name).localeCompare(key(right.name), 'en') || (left.name < right.name ? -1 : Number(left.name > right.name)));
    for (const entry of candidates) {
      const previous = [...owned].find(([, owner]) => key(owner) === key(entry.name));
      if (previous && (!entry.parsed?.ok || previous[0] !== entry.id)) release(entry.name);
    }
    const names = new Set();
    const groups = new Map();
    const iconGroups = new Map();
    for (const entry of candidates) {
      if (names.has(key(entry.name))) {
        entry.status = 'Conflict';
        entry.errors = [`More than one file has the name "${entry.name}". Nothing was changed.`];
        continue;
      }
      names.add(key(entry.name));
      if (entry.status !== 'Installed') continue;
      if (entry.parsed.pack.iconSet?.fragment === true) {
        if (!iconGroups.has(entry.id)) iconGroups.set(entry.id, []);
        iconGroups.get(entry.id).push(entry);
        continue;
      }
      if (builtinIds.has(entry.id)) {
        entry.status = 'Conflict';
        entry.errors = [`Shape pack "${entry.id}" is built in; built-in packs always win.`];
        continue;
      }
      if (!groups.has(entry.id)) groups.set(entry.id, []);
      groups.get(entry.id).push(entry);
    }
    for (const [id, group] of groups) {
      const current = owned.get(id);
      const winner = group.find(entry => key(entry.name) === key(current)) ?? group[0];
      const external = registry.listPacks().some(pack => pack.id === id) && !owned.has(id);
      for (const entry of group) {
        if (entry !== winner || external) {
          entry.status = 'Conflict';
          entry.errors = [`Shape pack "${id}" is already registered${entry !== winner ? ` by ${winner.name}` : ''}.`];
          continue;
        }
        if (error && !owned.has(id)) {
          entry.status = 'Not loaded';
          entry.errors = [error];
          continue;
        }
        if (sources.get(key(entry.name)) !== entry.source || !registry.listPacks().some(pack => pack.id === id)) {
          if (owned.has(id)) release(entry.name);
          try {
            registry.registerPack(entry.parsed.pack);
            owned.set(id, entry.name);
            sources.set(key(entry.name), entry.source);
          } catch (failure) {
            entry.status = 'Invalid';
            entry.errors = [failure.message ?? String(failure)];
          }
        }
      }
    }
    for (const [id, group] of iconGroups) {
      const signature = group.map(entry => `${entry.name}:${entry.size}:${entry.modified ?? ''}`).join('|');
      if (fragmentSignatures.get(id) === signature && (!registry.projectIconPack || registry.projectIconPack(id))) continue;
      const next = group.reduce((previous, entry) => mergeIconPacks(previous, entry.parsed.pack), null);
      if (fragments.get(id) !== JSON.stringify(next) || registry.projectIconPack && !registry.projectIconPack(id)) {
        try {
          registry.registerProjectIconPack?.(next, { stored: true });
          fragments.set(id, JSON.stringify(next));
        } catch (failure) {
          for (const entry of group) { entry.status = 'Invalid'; entry.errors = [failure.message ?? String(failure)]; }
        }
      }
      fragmentSignatures.set(id, signature);
    }
    for (const id of fragments.keys()) {
      if (!iconGroups.has(id)) {
        registry.unregisterProjectIconPack?.(id);
        fragments.delete(id);
        fragmentSignatures.delete(id);
      }
    }
    for (const name of fragmentFiles.keys()) {
      if (!present.has(name)) fragmentFiles.delete(name);
    }
    entries = candidates.map(({ source: _source, parsed: _parsed, ...entry }) => entry);
  }

  function refresh() {
    const nextProject = project?.();
    if (nextProject !== projectKey) {
      clear();
      projectKey = nextProject;
    }
    if (inFlight) {
      again = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        again = false;
        try {
          const listing = await request('diagramPackList', {});
          if (listing?.ok) await reconcile(listing);
          else if (listing?.rootAvailable === false) await reconcile(listing);
          else error = listing?.message || 'The shape packs could not be listed.';
        } catch (failure) {
          error = failure.message ?? String(failure);
        }
        ready = true;
        signal();
      } while (again);
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  async function add(name, source) {
    const candidate = preview(name, source);
    if (!candidate.ok) return candidate;
    const reply = await request('diagramPackWrite', { name, source });
    if (reply?.ok) {
      await refresh();
      const entry = entries.find(item => key(item.name) === key(name));
      if (entry?.status === 'Installed') return { ok: true, file: reply.file, entry };
      if (entry?.status && entry.status !== 'Installed') return { ok: false, code: 'invalid', message: entry.errors.join('\n') };
      return { ok: false, code: 'error', message: 'The pack was written but could not be listed. Refresh Shapes and icons to retry.' };
    }
    return reply ?? { ok: false, code: 'error', message: 'The pack could not be added.' };
  }

  async function remove(name) {
    const problem = fileProblem(name);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    const reply = await request('diagramPackDelete', { name });
    if (reply?.ok) {
      release(name);
      entries = entries.filter(entry => key(entry.name) !== key(name));
      signal();
      await refresh();
    }
    return reply ?? { ok: false, code: 'error', message: 'The pack could not be removed.' };
  }

  function hide(id, value) {
    if (typeof id !== 'string' || !namePattern.test(id) || typeof value !== 'boolean') return false;
    if (value) hidden.add(id);
    else hidden.delete(id);
    let persistent = true;
    try {
      storage?.setItem(preferenceKey, JSON.stringify([...hidden].sort()));
    } catch {
      persistent = false;
    }
    signal();
    return persistent;
  }

  return Object.freeze({
    refresh, preview, add, remove, hide, signal, request: requestPack,
    pickIcons: (provider, folder = false) => request('diagramIconOpen', { provider, ...(folder ? { folder: true } : {}) }),
    pick: () => request('diagramPackOpen', {}),
    chooseFolder: async () => {
      const reply = await request('diagramChooseFolder', {});
      if (reply?.ok) await refresh();
      return reply;
    },
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    registry: () => registry,
    entries: () => entries.slice(),
    builtIns: () => builtIns.slice(),
    hidden: id => hidden.has(id),
    hiddenIds: () => [...hidden],
    palette: () => registry.listPacks().filter(pack => !hidden.has(pack.id)),
    state: () => ({ ready, rootAvailable, error }),
  });
}
