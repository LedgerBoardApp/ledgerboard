import { expect, test } from '@playwright/test';

import { openBoard } from './helpers.mjs';
import { diagramSource, openDiagrams } from './studio-chrome-fixture.mjs';
import { openInspector, simpleDiagram } from './studio-panels-fixture.mjs';

const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const add = (page) => page.locator('.kanban-column[data-column="inbox"] .column-add-button');
const picture = (page) => page.locator('#studioHome').getByRole('button', { name: /^Alpha(?: |$)/ });
const link = (page) => page.locator('#studioHome').getByRole('button', { name: 'Link Alpha to tickets', exact: true });
const fill = (page) => page.locator('#studioInspector').getByRole('group', { name: 'Fill', exact: true })
  .getByRole('button', { name: 'Light red', exact: true });

async function frames(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function remember(target) {
  await target.evaluate((node) => { window.__heldControl = node; });
}

async function same(target) {
  return target.evaluate((node) => node === window.__heldControl);
}

async function press(page, target, method) {
  if (method === 'Space') {
    await target.focus();
    await page.keyboard.down('Space');
    return () => page.keyboard.up('Space');
  }
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (method === 'mouse') {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    return () => page.mouse.up();
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
  return async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  };
}

async function externalTitle(page) {
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.externalWrite({ boardSource: harness.boardSource().replace('Define reporting signal', 'Define reporting signal externally') });
  });
}

async function galleryFile(page) {
  await page.evaluate((entry) => window.ledgerboardHarness.seedDiagramTree([entry]), {
    path: 'Beta.ledgerdraw', source: diagramSource('beta', 'Beta'),
  });
  await page.evaluate(() => document.getElementById('studioHome').__studioHome.render());
}

async function gallery(page) {
  const errors = await openDiagrams(page, { seed: [{ path: 'Alpha.ledgerdraw', source: diagramSource('alpha', 'Alpha') }], sidebar: false });
  await expect(picture(page)).toBeVisible();
  return errors;
}

test('the project menu and save action keep their pressed text through identical project updates', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  const active = () => page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active())?.id);
  await expect.poll(active).toBeTruthy();
  const id = await active();
  const update = async (place = null, state = 'local') => page.evaluate(({ id, place, state }) => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'projectState',
      project: { id, kind: 'board', name: 'My project', place, persistent: true }, state } }));
  }, { id, place, state });
  await update();
  await expect(page.locator('#projectName')).toHaveText('My project');
  await page.evaluate(() => {
    window.__projectText = document.getElementById('projectName').firstChild;
    document.addEventListener('pointerdown', (event) => { window.__pressedId = event.target.id; }, { capture: true });
  });
  const menu = page.locator('#projectName');
  const releaseMenu = await press(page, menu, 'mouse');
  expect(await page.evaluate(() => window.__pressedId)).toBe('boardActionsToggle');
  await update();
  expect(await page.evaluate(() => document.getElementById('projectName').firstChild === window.__projectText)).toBe(true);
  await releaseMenu();
  await expect(page.locator('#boardActionsMenu')).toBeVisible();
  await page.keyboard.press('Escape');
  await update('onedrive', 'auth');
  const action = page.locator('#saveStateAction');
  await expect(action).toHaveText('Sign in to OneDrive');
  await action.evaluate((node) => { window.__saveText = node.firstChild; });
  const releaseSave = await press(page, action, 'mouse');
  await update('onedrive', 'auth');
  expect(await action.evaluate((node) => node.firstChild === window.__saveText)).toBe(true);
  await releaseSave();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
});

test('the sample button keeps its pressed text through a matching redraw', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#landingSample span').click();
  const target = page.locator('#sampleStartOwnButton');
  await expect(target).toBeVisible();
  await target.evaluate((node) => { window.__sampleText = node.firstChild; });
  const release = await press(page, target, 'mouse');
  await page.evaluate(() => document.getElementById('boardTab').click());
  expect(await target.evaluate((node) => node.firstChild === window.__sampleText)).toBe(true);
  await release();
  await expect(page.locator('#sampleFooter')).toBeHidden();
  await expect(page.locator('#boardView')).toBeVisible();
});

for (const method of ['mouse', 'Space']) {
  test(`a ${method} click immediately focuses the new column field and still applies the queued board redraw`, async ({ page }) => {
    await openBoard(page);
    const column = page.locator('.kanban-column[data-column="next"]');
    const title = column.getByRole('button', { name: 'Edit Next column name' });
    await remember(title);
    const release = await press(page, title, method);
    await externalTitle(page);
    await frames(page);
    expect(await same(title)).toBe(true);
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal');
    await page.evaluate(() => {
      document.getElementById('kanbanBoard').addEventListener('click', (event) => {
        if (!event.target.closest('.column-title-edit')) return;
        window.__columnClickNode = document.activeElement;
        window.__columnClick = {
          field: document.activeElement?.classList.contains('column-header-edit'),
          selected: document.activeElement?.value === 'Next'
            && document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === 4,
        };
      }, { once: true });
    });
    await release();
    await expect.poll(() => page.evaluate(() => window.__columnClick)).toEqual({ field: true, selected: true });
    const input = column.getByRole('textbox', { name: 'Edit Next column name' });
    await expect(input).toBeFocused();
    await frames(page);
    expect(await input.evaluate((node) => node === window.__columnClickNode)).toBe(false);
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await expect(input).toBeFocused();
    await page.keyboard.type('Renamed');
    await page.keyboard.press('Enter');
    await expect(column.getByRole('button', { name: 'Edit Renamed column name' })).toBeFocused();
    await expect(column.locator('h2')).toHaveText('Renamed');
  });

  test(`a ${method} click immediately clears and redraws the gallery search`, async ({ page }) => {
    const errors = await gallery(page);
    const search = page.locator('#studioHomeSearch');
    await search.fill('Missing');
    const clear = page.getByRole('button', { name: 'Clear search', exact: true });
    await expect(clear).toBeVisible();
    await remember(clear);
    const release = await press(page, clear, method);
    await galleryFile(page);
    await frames(page);
    expect(await same(clear)).toBe(true);
    await page.evaluate(() => {
      document.getElementById('studioHomeContent').addEventListener('click', (event) => {
        if (!event.target.closest('[data-testid="home-clear-search"]')) return;
        window.__galleryClick = {
          focus: document.activeElement?.id === 'studioHomeSearch',
          alpha: [...document.querySelectorAll('.studio-home__card-name')].some((node) => node.textContent === 'Alpha'),
        };
      }, { once: true });
    });
    await release();
    await expect.poll(() => page.evaluate(() => window.__galleryClick)).toEqual({ focus: true, alpha: true });
    await expect(search).toBeFocused();
    await expect(picture(page)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Beta(?: |$)/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`a ${method} click immediately renders the Format tab it opens`, async ({ page }) => {
    const errors = await openInspector(page, { doc: simpleDiagram(), selection: ['a'] });
    const inspector = page.locator('#studioInspector');
    const outline = inspector.getByRole('tab', { name: 'Outline' });
    await remember(outline);
    const release = await press(page, outline, method);
    await page.evaluate(() => window.__studio.setSettings({ grid: !window.__studio.getState().settings.grid }));
    await frames(page);
    expect(await same(outline)).toBe(true);
    await page.evaluate(() => {
      document.getElementById('studioInspector').addEventListener('click', (event) => {
        if (!event.target.closest('[role="tab"]')) return;
        window.__inspectorClick = {
          selected: event.target.closest('[role="tab"]').getAttribute('aria-selected'),
          objects: document.querySelector('#studioInspector [data-panel="outline"]').querySelectorAll('[role="option"]').length,
        };
      }, { once: true });
    });
    await release();
    await expect.poll(() => page.evaluate(() => window.__inspectorClick)).toEqual({ selected: 'true', objects: 4 });
    await expect(inspector.getByRole('listbox', { name: /in reading order/ })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

for (const method of ['mouse', 'touch', 'Space']) {
  test(`opening a board ticket counts when an external redraw arrives during a ${method} press`, async ({ page }) => {
    await openBoard(page);
    const target = card(page, 'AO-001');
    await remember(target);
    const release = await press(page, target, method);
    await externalTitle(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal');
    await expect(page.locator('#externalChangeSummary')).toHaveCount(0);
    await release();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardDialog')).toHaveAccessibleName('AO-001, Confirm research themes');
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeSummary')).toHaveCount(0);
  });

  test(`the column Add counts when an external redraw arrives during a ${method} press`, async ({ page }) => {
    await openBoard(page);
    const target = add(page);
    await remember(target);
    const release = await press(page, target, method);
    await externalTitle(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await expect(page.locator('#externalChangeSummary')).toHaveCount(0);
    await release();
    await expect(page.locator('#quickAddComposer')).toBeVisible();
    await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeSummary')).toHaveCount(0);
  });

  test(`opening a gallery picture counts when a tree redraw arrives during a ${method} press`, async ({ page }) => {
    const errors = await gallery(page);
    const target = picture(page);
    await remember(target);
    const release = await press(page, target, method);
    await galleryFile(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await release();
    await expect(page.getByTestId('topbar-title')).toHaveText('Alpha');
    await page.getByTestId('topbar-home').click();
    await expect(page.locator('#studioHome').getByRole('button', { name: /^Beta(?: |$)/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`the gallery link button counts when a tree redraw arrives during a ${method} press`, async ({ page }) => {
    const errors = await gallery(page);
    const target = link(page);
    await remember(target);
    const release = await press(page, target, method);
    await galleryFile(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await release();
    await expect(page.getByRole('dialog', { name: 'Which tickets should show it?' })).toBeVisible();
    await expect(page.locator('#studioHome').getByRole('button', { name: /^Beta(?: |$)/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

}

test('a Format control counts for Space, mouse and touch when a store redraw arrives during the press', async ({ page }) => {
  const errors = await openInspector(page, { doc: simpleDiagram(), selection: ['a'] });
  for (const method of ['Space', 'mouse', 'touch']) {
    const target = fill(page);
    await page.evaluate(() => window.__studio.applyStyle({ fill: '#e7f5ff' }, ['a']));
    await frames(page);
    await expect(target).toHaveAttribute('aria-pressed', 'false');
    await remember(target);
    const release = await press(page, target, method);
    await page.evaluate((enabled) => window.__studio.setSettings({ grid: enabled }), method === 'Space');
    await frames(page);
    expect(await same(target), `The Format control must stay mounted during the ${method} press.`).toBe(true);
    await expect(target).toHaveAttribute('aria-pressed', 'false');
    await release();
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.__studio.getState().page.objects.a.style.fill)).toBe('#ffc9c9');
    expect(await page.evaluate(() => window.__studio.getState().settings.grid)).toBe(method === 'Space');
    await frames(page);
  }
  expect(errors).toEqual([]);
});

test('losing window focus releases board and gallery presses without waiting for their missing release', async ({ page }) => {
  await openBoard(page);
  const boardTarget = card(page, 'AO-001');
  await remember(boardTarget);
  await press(page, boardTarget, 'Space');
  await externalTitle(page);
  await frames(page);
  expect(await same(boardTarget)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await page.keyboard.up('Space');

  await page.locator('#diagramsTab').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([{ path: 'Alpha.ledgerdraw', source }]), diagramSource('alpha', 'Alpha'));
  await expect(picture(page)).toBeVisible();
  await remember(picture(page));
  const release = await press(page, picture(page), 'mouse');
  await galleryFile(page);
  await frames(page);
  expect(await same(picture(page))).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('#studioHome').getByRole('button', { name: /^Beta(?: |$)/ })).toBeVisible();
  await page.mouse.move(1, 1);
  await release();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.locator('#boardTab').click();
  await add(page).click();
  const input = page.locator('#quickAddComposer textarea');
  await input.fill('Typing');
  await page.keyboard.down('Space');
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.externalWrite({ boardSource: harness.boardSource().replace('Define reporting signal externally', 'Typing stays live') });
  });
  await expect(card(page, 'AO-002')).toContainText('Typing stays live');
  await page.keyboard.up('Space');
  await expect(input).toHaveValue('Typing ');
  await expect(input).toBeFocused();
});

test('a finger scrolling away from a board control releases it without opening the control', async ({ page }) => {
  await openBoard(page);
  const target = add(page);
  await remember(target);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await externalTitle(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y + 60 }] });
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('#quickAddComposer')).toBeHidden();
  } finally {
    await cdp.detach();
  }
});
