import { createRequire } from 'node:module';

import { expect } from '@playwright/test';

import { checkoutSource, editor, openSeeded, openStudio as openHost, parse, saveStatus, treeSource } from './studio-persistence-helpers.mjs';

const require = createRequire(import.meta.url);
const { containerDiagram, drawingDiagram, largeDrawing } = require('../../fixtures/diagram-fixtures.js');

export { checkoutSource, containerDiagram, drawingDiagram, largeDrawing };

/** A small writable drawing: three labelled boxes and one arrow on a single page. */
export function simpleDiagram() {
  return {
    version: 2,
    id: 'simple',
    title: 'Simple',
    tickets: [],
    pages: {
      p1: {
        name: 'Page 1',
        objects: {
          a: { kind: 'rect', text: 'Alpha', box: [0, 0, 120, 60], style: { fill: '#e7f5ff', stroke: '#1971c2' } },
          b: { kind: 'ellipse', text: 'Beta', box: [240, 0, 120, 60], style: { fill: '#ffe3e3', stroke: '#e03131' } },
          c: { kind: 'rect', text: 'Gamma', box: [0, 160, 120, 60] },
          ab: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'calls' },
        },
        order: ['a', 'b', 'c', 'ab'],
      },
    },
    pageOrder: ['p1'],
  };
}

/** A drawing with no objects. */
export function emptyDiagram(pages = 1) {
  const ids = Array.from({ length: pages }, (_, index) => `p${index + 1}`);
  return {
    version: 2,
    id: 'empty',
    title: 'Empty',
    tickets: [],
    pages: Object.fromEntries(ids.map((id, index) => [id, { name: `Page ${index + 1}`, objects: {}, order: [] }])),
    pageOrder: ids,
  };
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/**
 * Opens the Diagrams view, loads `doc` into the Studio store and makes sure the shape library, the
 * inspector and the page tabs are mounted. The real shell mounts them once it is wired; until then the
 * panels are mounted here with the same context the shell passes, so the specs exercise the real store.
 * Returns the list of page errors and console errors seen so far (it keeps filling as the test runs).
 */
export async function openStudio(page, {
  doc = drawingDiagram(), pageId, selection, readOnly = false, panel = 'library', theme = 'light', inspector = false,
} = {}) {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await page.evaluate(({ source, pageId: page, selection: ids, readOnly: locked, panel: tab, theme: scheme }) => {
    document.body.classList.toggle('vscode-dark', scheme === 'dark');
    const studio = window.LedgerBoardStudio;
    const model = window.LedgerBoardDiagram;
    const store = studio.store ?? studio.createStore({ model });
    const view = document.getElementById('diagramsView');
    const ctx = {
      store,
      editor: null,
      root: view,
      announce: (message) => studio.ui?.announce?.(message),
      showToast: () => undefined,
      standalone: false,
    };
    if (!document.getElementById('studioLibraryPanel').classList.contains('studio-lib-panel')) studio.library.mount(ctx);
    if (!document.getElementById('studioInspector').classList.contains('studio-insp-host')) studio.inspector.mount(ctx);
    if (!document.getElementById('studioPages').classList.contains('studio-pages-host')) studio.pages.mount(ctx);
    const file = { fileId: null, path: null, name: 'Fixture.ledgerdraw', readOnly: locked };
    store.host.load(model.readDiagram(model.encodeDiagram(source)).document, { file, pageId: page, selection: ids });
    if (tab === 'library') {
      const tabButton = [...document.querySelectorAll('#studioSidebarTabs [role="tab"]')]
        .find((button) => /shape/i.test(button.textContent));
      if (tabButton) tabButton.click();
      else {
        document.getElementById('studioTreePanel').hidden = true;
        document.getElementById('studioLibraryPanel').hidden = false;
      }
    }
    document.getElementById('studioHome').hidden = true;
    window.__studio = store;
  }, { source: doc, pageId, selection, readOnly, panel, theme });
  await inspectorMounted(page);
  if (inspector) await showPanel(page, 'inspector');
  return errors;
}

/** Opens Format through the real More button for specs that test the inspector itself. */
export async function openInspector(page, options) {
  return openStudio(page, { ...options, inspector: true });
}

/** Reveals Arrange through its real folding button. */
export async function showArrange(page) {
  const button = page.locator('#studioInspector').getByRole('button', { name: 'Arrange', exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

/**
 * Seeds `path` with `source` in the fake host's diagrams folder and opens it the way the diagrams tree
 * does, so every edit autosaves to that file. Motion is reduced so view changes are immediate.
 * Returns `{entry, errors}`: the tree entry to reopen and the page and console errors (it keeps filling).
 */
export async function openFile(page, path, source) {
  const errors = watchErrors(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openHost(page);
  const entry = await openSeeded(page, path, source);
  await page.evaluate(() => {
    window.__studio = window.LedgerBoardStudio.store;
  });
  await page.waitForFunction(() => Boolean(window.__studio.canvas));
  await inspectorMounted(page);
  return { entry, errors };
}

/** Closes the open diagram and opens `entry` again, so the Studio reads it back from the fake host. */
export async function reopenFile(page, entry) {
  expect(await editor(page, 'closeDiagram')).toBe(true);
  expect(await editor(page, 'openEntry', entry)).toMatchObject({ ok: true });
  await expect.poll(() => saveStatus(page)).toBe('saved');
}

/** The document written to `path`, once autosave has written every edit. */
export async function savedFile(page, path) {
  await expect.poll(() => saveStatus(page)).toBe('saved');
  return parse(await treeSource(page, path));
}

/** The current store state, reduced to plain JSON. */
export function studioState(page, pick = (state) => state) {
  return page.evaluate((source) => {
    const fn = new Function(`return (${source});`)();
    return JSON.parse(JSON.stringify(fn(window.__studio.getState())));
  }, pick.toString());
}

/** The object `id` on the current page. */
export function studioObject(page, id) {
  return page.evaluate((key) => {
    const state = window.__studio.getState();
    const object = state.document.pages[state.pageId].objects[key];
    return object ? JSON.parse(JSON.stringify(object)) : null;
  }, id);
}

/** Selects objects through the store, as a canvas click would. */
export async function select(page, ids) {
  await page.evaluate((list) => window.__studio.setSelection(list), ids);
}

/** Opens one of the inspector tabs: Format, Outline or Layers. */
export async function inspectorTab(page, name) {
  const tab = page.locator('#studioInspector [role="tab"]', { hasText: name });
  if (!await page.locator('#studioInspector').isVisible()) await showPanel(page, name);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/** Opens Shapes through the real shell's More menu, including when the sidebar was hidden. */
export async function showShapes(page) {
  if (await page.locator('#studioLibraryPanel').isVisible()) {
    await page.locator('#studioLibrarySearch').focus();
    return;
  }
  await page.getByTestId('topbar-more').click();
  await page.locator('.studio-menu').last().getByRole('menuitem').filter({
    has: page.locator('.studio-menu-label', { hasText: /^Shapes$/ }),
  }).click();
}

/** Opens or closes a panel through More; the old direct bar toggles are no longer visible. */
export async function showPanel(page, name, open = true) {
  const selector = name === 'sidebar' ? '#studioSidebar' : '#studioInspector';
  if (await page.locator(selector).isVisible() === open) return;
  await page.getByTestId('topbar-more').click();
  if (name === 'sidebar') {
    await page.locator('.studio-menu').last().getByRole('menuitem').filter({
      has: page.locator('.studio-menu-label', { hasText: /^View options$/ }),
    }).click();
    await page.locator('.studio-menu').last().getByRole('menuitemcheckbox').filter({
      has: page.locator('.studio-menu-label', { hasText: /^Show sidebar$/ }),
    }).click();
  } else {
    const label = !open ? 'Hide panel' : name === 'inspector' ? 'Format' : name;
    await page.locator('.studio-menu').last().getByRole('menuitem').filter({
      has: page.locator('.studio-menu-label', { hasText: new RegExp(`^${label}$`) }),
    }).click();
  }
}

/** Waits for the inspector to mount without changing the real shell's visibility. */
async function inspectorMounted(page) {
  const tabs = page.locator('#studioInspector .studio-insp-tabs');
  await expect(tabs).toBeAttached();
}