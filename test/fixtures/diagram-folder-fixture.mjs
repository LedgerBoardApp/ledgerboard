/* global window, navigator, DOMException -- the callbacks below run inside the page. */

/**
 * A local diagrams folder for the web app host, backed by the browser's origin
 * private file system. Chromium implements the File System Access directory
 * API there (`values()`, nested `getDirectoryHandle`, `removeEntry`, and
 * `move()` for files), so specs drive the host against real handles and inject
 * only the permission state and the failures they need.
 */

const ROOT = 'workspace';

/**
 * Installs the folder picker and the injection points before the page loads.
 * With `move: false` the browser behaves like one without
 * `FileSystemHandle.move()`, so the host must copy and then remove.
 */
export async function installDiagramFolder(page, { move = true } = {}) {
  await page.addInitScript(({ root, move }) => {
    const control = {
      permission: 'granted',
      failWrites: new Set(),
      failRemovals: new Set(),
      appear: [],
      moves: 0,
    };
    window.__diagramFolder = control;
    window.FileSystemDirectoryHandle.prototype.queryPermission = async () => control.permission;
    // Adds a file to a folder just before its nth listing or removal, as another program could.
    const appearBefore = async (folder, before) => {
      for (const hook of control.appear) {
        if (hook.folder !== folder.name || hook.before !== before) continue;
        hook.seen += 1;
        if (hook.seen === hook.at) await folder.getFileHandle(hook.name, { create: true });
      }
    };
    const values = window.FileSystemDirectoryHandle.prototype.values;
    window.FileSystemDirectoryHandle.prototype.values = function injectedValues(...args) {
      if (!control.appear.some((hook) => hook.folder === this.name && hook.before === 'listing')) return values.apply(this, args);
      const folder = this;
      return (async function* listing() {
        await appearBefore(folder, 'listing');
        yield* values.apply(folder, args);
      })();
    };
    // Chromium defines move() for files only, so folders always take the host's copy fallback.
    const movable = [window.FileSystemHandle, window.FileSystemFileHandle, window.FileSystemDirectoryHandle]
      .map((type) => type.prototype)
      .filter((prototype) => Object.prototype.hasOwnProperty.call(prototype, 'move'));
    if (move) {
      if (movable.length === 0) throw new Error('This browser has no FileSystemHandle.move().');
      for (const prototype of movable) {
        const nativeMove = prototype.move;
        prototype.move = function countedMove(...args) {
          control.moves += 1;
          return nativeMove.apply(this, args);
        };
      }
    } else {
      for (const prototype of movable) delete prototype.move;
    }
    const createWritable = window.FileSystemFileHandle.prototype.createWritable;
    window.FileSystemFileHandle.prototype.createWritable = function injectedCreateWritable(...args) {
      if (control.failWrites.has(this.name)) {
        return Promise.reject(new DOMException(`Injected write failure for ${this.name}`, 'InvalidModificationError'));
      }
      return createWritable.apply(this, args);
    };
    const removeEntry = window.FileSystemDirectoryHandle.prototype.removeEntry;
    window.FileSystemDirectoryHandle.prototype.removeEntry = async function injectedRemoveEntry(name, ...args) {
      await appearBefore(this, 'removal');
      if (control.failRemovals.has(name)) {
        throw new DOMException(`Injected removal failure for ${name}`, 'InvalidModificationError');
      }
      return removeEntry.call(this, name, ...args);
    };
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory())
      .getDirectoryHandle(root, { create: true });
  }, { root: ROOT, move });
}

/** Sets what `queryPermission` reports for the authorized folder: granted, prompt or denied. */
export async function setDiagramFolderPermission(page, permission) {
  await page.evaluate((value) => { window.__diagramFolder.permission = value; }, permission);
}

/**
 * Makes every later write to a file named in `writes`, and every later removal
 * of an entry named in `removals`, fail. Each `appear` hook
 * (`{ folder, before: 'listing' | 'removal', at, name }`) creates an empty file
 * `name` in the folder named `folder` just before the `at`-th later listing of
 * that folder or removal from it, to race the host. Each call replaces the
 * previous lists and hooks.
 */
export async function injectDiagramFailures(page, { writes = [], removals = [], appear = [] } = {}) {
  await page.evaluate(({ writes, removals, appear }) => {
    window.__diagramFolder.failWrites = new Set(writes);
    window.__diagramFolder.failRemovals = new Set(removals);
    window.__diagramFolder.appear = appear.map((hook) => {
      if (!['listing', 'removal'].includes(hook.before) || !(hook.at >= 1) || !hook.folder || !hook.name) {
        throw new Error(`Invalid appear hook: ${JSON.stringify(hook)}`);
      }
      return { ...hook, seen: 0 };
    });
  }, { writes, removals, appear });
}

export async function nativeMoveCount(page) {
  return page.evaluate(() => window.__diagramFolder.moves);
}

/**
 * Writes files (`{ path, source }`) and folders (`{ path }`) below
 * `workspace/diagrams` directly, bypassing the host, so a spec can lay out
 * anything a user's file manager could, including entries the host refuses.
 * A file with an empty source is only created, which keeps large seeds fast.
 */
export async function seedDiagramFolder(page, entries) {
  await page.evaluate(async ({ root, entries }) => {
    const origin = await navigator.storage.getDirectory();
    const diagrams = await (await origin.getDirectoryHandle(root, { create: true }))
      .getDirectoryHandle('diagrams', { create: true });
    for (const { path, source } of entries) {
      const segments = path.split('/');
      const leaf = source === undefined ? null : segments.pop();
      let folder = diagrams;
      for (const segment of segments) folder = await folder.getDirectoryHandle(segment, { create: true });
      if (leaf === null) continue;
      const handle = await folder.getFileHandle(leaf, { create: true });
      if (source === '') continue;
      const writable = await handle.createWritable();
      await writable.write(source);
      await writable.close();
    }
  }, { root: ROOT, entries });
}

/**
 * Snapshots everything below `workspace/diagrams`, including files the host
 * ignores, as sorted `[path, source]` pairs; a folder's source is null. Returns
 * null when the diagrams folder does not exist.
 */
export async function readDiagramFolder(page, { sources = true } = {}) {
  return page.evaluate(async ({ root, sources }) => {
    const origin = await navigator.storage.getDirectory();
    let diagrams;
    try {
      diagrams = await (await origin.getDirectoryHandle(root)).getDirectoryHandle('diagrams');
    } catch (error) {
      if (error.name === 'NotFoundError') return null;
      throw error;
    }
    const entries = [];
    const visit = async (folder, prefix) => {
      for await (const handle of folder.values()) {
        const path = prefix ? `${prefix}/${handle.name}` : handle.name;
        if (handle.kind === 'directory') {
          entries.push([path, null]);
          await visit(handle, path);
        } else {
          entries.push([path, sources ? await (await handle.getFile()).text() : null]);
        }
      }
    };
    await visit(diagrams, '');
    return entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  }, { root: ROOT, sources });
}

/**
 * Posts one request to the host through the page's own webview API and
 * resolves with its `diagramResult` reply, without the reply envelope.
 */
export async function diagramHost(page, message) {
  return page.evaluate((request) => new Promise((resolve) => {
    window.__diagramFolderRequests = (window.__diagramFolderRequests ?? 0) + 1;
    const requestId = `diagram-folder-${window.__diagramFolderRequests}`;
    const listener = (event) => {
      if (event.data?.type !== 'diagramResult' || event.data.requestId !== requestId) return;
      window.removeEventListener('message', listener);
      const result = { ...event.data };
      delete result.type;
      delete result.requestId;
      resolve(result);
    };
    window.addEventListener('message', listener);
    window.acquireVsCodeApi().postMessage({ ...request, requestId });
  }), message);
}

/** Authorizes `workspace` as the diagram folder, as the folder picker would. */
export async function authorizeDiagramFolder(page) {
  const result = await diagramHost(page, { type: 'diagramChooseFolder' });
  if (!result.ok) throw new Error(`The diagram folder was not authorized: ${JSON.stringify(result)}`);
  if (result.question) {
    await page.locator('#projectFolderStart').click();
    await page.locator('#projectPlaceDialog').waitFor({ state: 'hidden' });
  }
}
